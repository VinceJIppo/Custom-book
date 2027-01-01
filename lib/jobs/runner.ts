import crypto from "node:crypto";
import os from "node:os";
import type { GenerationJob, Prisma } from "@prisma/client";
import {
  claimNext,
  complete,
  extendLease,
  fail,
  putBack,
  reclaimExpired,
  type JobType,
  type RecordedUsage,
} from "./queue";
import { jobCeilingUsd } from "../spending/hold";
import { withCostCeiling } from "../cost/ceiling";
import { getConfig } from "../config";
import { db } from "../db";
import { isAdminEmail } from "../admin";
import { isHouseAccount } from "../samples/account";
import { isPayer } from "../payments/payer";
import { BUY_FIRST, giveChangeBack, givesChangeBack, isBookPaid, mustPayFirst, stopUnpaidBook, UNPAID } from "../books/paid";
import { freeBudgetUsedUp, startOfToday } from "../cost/siteBudget";
import { AI_JOB_SET, stopAccountWork } from "./aiJobs";
import { NotYetError } from "./types";
import { handlers } from "./handlers";
import { errorMessage, log } from "../log";
import { CostCeilingError, type Usage } from "../providers/types";
import { accountBlockOf } from "../ai/accountBlocked";


/**
 * The worker's backstop behind the checks made when work is started: whether this account's
 * paid job may run now. Blocked accounts never; work on a book that isn't bought (or whose
 * payment was refunded or disputed meanwhile) neither; accounts that haven't paid not once today's free budget is spent. Admins and paying
 * customers always may (apart from being blocked).
 */
async function paidJobProblem(userId: string, { type, bookId }: Pick<GenerationJob, "type" | "bookId">): Promise<"blocked" | "unpaid" | "budget" | null> {
  const u = await db.user.findUnique({ where: { id: userId }, select: { approval: true, email: true } });
  if (!u) return null;
  if (u.approval === "rejected" && !isAdminEmail(u.email)) return "blocked";
  // The first pages shown before buying: their cost was set aside when they started, so they never wait
  // for tomorrow half painted, and they are finished when the book is bought meanwhile.
  if (type.startsWith("preview.")) return null;
  // A bought book's own work is paid for by its order: it never waits for the free accounts' budget.
  if (bookId && mustPayFirst(u.email)) return (await isBookPaid(bookId)) ? null : "unpaid";
  if (isHouseAccount(u.email) || (await isPayer(userId))) return null;
  if (await freeBudgetUsedUp()) return "budget";
  return null;
}

/**
 * Optional extras on a book that is otherwise finished: the whole-book check and its continuity
 * redraws. They never make a book wait until tomorrow for the free budget: they give up at once.
 */
function optionalExtra(job: Pick<GenerationJob, "type" | "payload">) {
  return job.type === "book.check" || (job.type === "page.illustrate" && !!(job.payload as { fix?: unknown } | null)?.fix);
}

const NO_HANDLER = "No handler for job type";

/**
 * Around a deploy the copy of the site that is being replaced may take a job of a kind it doesn't know, and
 * fails it. This copy does know it: the job goes back in the queue, unless someone asked for it again since, or
 * it is for the first pages of a book that was bought meanwhile (its story was planned without them).
 */
async function takeBackUnknown(now: Date) {
  const { db } = await import("../db");
  const lost = await db.generationJob.findMany({
    where: { status: "failed", runAfter: { gte: new Date(now.getTime() - 3600_000) }, error: { startsWith: NO_HANDLER }, type: { in: Object.keys(handlers) } },
    select: { id: true, type: true, bookId: true, userId: true, finishedAt: true },
  });
  for (const { id, type, bookId, userId, finishedAt } of lost) {
    if (type.startsWith("preview.") && !(bookId && (await db.book.count({ where: { id: bookId, status: UNPAID } })))) continue;
    const again = await db.generationJob.count({ where: { type, bookId, userId, createdAt: { gt: finishedAt ?? now } } });
    if (!again) await db.generationJob.updateMany({ where: { id, status: "failed" }, data: { status: "queued", error: null, finishedAt: null, attempts: { decrement: 1 } } });
  }
}

export async function runJob(job: GenerationJob) {
  const handler = handlers[job.type as JobType];
  if (!handler) {
    await fail(job, new Error(`${NO_HANDLER} ${job.type}`), {
      permanent: true,
    });
    return;
  }
  if (job.userId && AI_JOB_SET.has(job.type)) {
    const holdUp = await paidJobProblem(job.userId, job);
    if (holdUp === "blocked") {
      // A blocked account's AI work doesn't run (blocking stops its queued jobs; this catches the rest).
      await fail(job, new Error("This account was blocked."), { permanent: true });
      if (job.bookId && givesChangeBack(job.payload)) await giveChangeBack(job.bookId);
      await stopAccountWork(job.userId, "This account was blocked.");
      return;
    }
    if (holdUp === "unpaid") {
      await fail(job, new Error(BUY_FIRST), { permanent: true });
      if (!(await stopUnpaidBook(job.bookId!))) await onJobGaveUp(job, new Error(BUY_FIRST));
      else if (givesChangeBack(job.payload)) await giveChangeBack(job.bookId!);
      return;
    }
    if (holdUp === "budget" && optionalExtra(job)) {
      // Nothing is paid: the check is recorded as skipped (or the page keeps its picture, flagged) and the book finishes today.
      const skipped = new Error("Skipped: today's free budget is used up.");
      await fail(job, skipped, { permanent: true });
      await onJobGaveUp(job, skipped);
      // The book is finished without this optional extra: not a failure to offer "Try again" for.
      await db.generationJob.updateMany({ where: { id: job.id, status: "failed" }, data: { status: "cancelled" } });
      return;
    }
    if (holdUp === "budget") {
      // The free accounts' budget for today is spent: this waits until tomorrow.
      const tomorrow = startOfToday();
      tomorrow.setDate(tomorrow.getDate() + 1);
      await db.generationJob.updateMany({ where: { id: job.id }, data: { status: "queued", runAfter: tomorrow, lockedBy: null, lockedUntil: null, attempts: { decrement: 1 } } });
      log.info(`Job ${job.type} ${job.id} waits until tomorrow: the free budget is used up`);
      return;
    }
  }
  const started = Date.now();
  // Heartbeat: long picture jobs must not outlive their lease, or another worker
  // would start a second (also billed) copy of the same picture.
  const lease = getConfig().JOB_LEASE_SECONDS;
  const beat = setInterval(
    () =>
      void extendLease(job, lease).catch((e) =>
        log.warn("Couldn't extend job lease", { err: errorMessage(e) }),
      ),
    leaseBeatSeconds(lease) * 1000,
  );
  beat.unref?.();
  try {
    // A cost ceiling for this try (lib/cost/ceiling.ts). The job's earlier automatic tries count
    // against it; "Try again" (retryJob) starts a fresh one.
    const cap = await jobCeilingUsd(job);
    const before = Math.max(0, job.costUsd - ((job.usage as RecordedUsage | null)?.earlierCostUsd ?? 0));
    const outcome = await withCostCeiling(job.type, cap == null ? null : cap - before, () => handler(job));
    await complete(job, outcome.result, outcome.usage);
    log.info(`Job ${job.type} ${job.id} done in ${Date.now() - started}ms`);
  } catch (err) {
    // The worker is stopping and gave this job back while it ran (handBackJobs): whatever ended it here
    // (its print browser closing) isn't a failed try, and its place in the queue is no longer ours to change.
    if (handedBack.has(job.id)) return;
    // A print render the memory watch stopped didn't fail: it waits for memory, without using a try.
    if ((err as { memoryStop?: boolean }).memoryStop && (await waitForMemory(job))) return;
    if (err instanceof NotYetError) return await putBack(job, err);
    if (err instanceof CostCeilingError) {
      log.warn(`Job ${job.type} ${job.id} stopped at its cost ceiling`, { jobId: job.id, type: job.type, capUsd: err.capUsd, spentUsd: err.spentUsd, earlierTriesUsd: job.costUsd });
    }
    // The AI service refused StoryStar's own account (a revoked key, no credits, the spend limit):
    // the job's next tries, seconds apart, would be refused the same, so it fails now. The block was
    // recorded and the admins emailed where the call failed (lib/providers/anthropic/client.ts,
    // lib/ai/accountBlocked.ts); "Try again" works once it's fixed.
    const blocked = accountBlockOf(err);
    if (blocked) log.warn(`Job ${job.type} ${job.id} stopped: the AI service refused StoryStar's account (${blocked.reason})`, { jobId: job.id, requestId: blocked.requestId });
    const permanent = !!(err as { permanent?: boolean }).permanent || !!blocked;
    // complete() charges even when its own write fails, so only a handler's cost comes through here.
    const usage = (err as { usage?: Usage }).usage;
    const willRetry = await fail(job, err, { permanent, usage });
    if (!willRetry) await onJobGaveUp(job, err);
  } finally {
    clearInterval(beat);
  }
}

/** Times a print render stopped for memory goes back in the queue without using one of its tries. */
export const MEMORY_STOPS_PER_JOB = 2;
/** How long a print render stopped for memory waits before it starts again. */
export const MEMORY_STOP_WAIT_MS = 10 * 60_000;

/**
 * A print render the memory watch stopped (lib/jobs/memoryWatch.ts) goes back in the queue for later,
 * like one held for the free budget, at most MEMORY_STOPS_PER_JOB times. Past that it fails like any
 * other try. False when it wasn't put back.
 */
async function waitForMemory(job: GenerationJob): Promise<boolean> {
  const payload = (job.payload ?? {}) as Record<string, unknown>;
  const stops = typeof payload.memoryStops === "number" ? payload.memoryStops : 0;
  if (stops >= MEMORY_STOPS_PER_JOB) return false;
  const r = await db.generationJob.updateMany({
    where: { id: job.id, status: "running" },
    data: { status: "queued", runAfter: new Date(Date.now() + MEMORY_STOP_WAIT_MS), lockedBy: null, lockedUntil: null, attempts: { decrement: 1 }, payload: { ...payload, memoryStops: stops + 1 } as Prisma.InputJsonValue },
  });
  if (r.count !== 1) return false;
  log.warn(`Job ${job.type} ${job.id} was stopped to free memory: it starts again in ${MEMORY_STOP_WAIT_MS / 60_000} minutes`, { memoryStops: stops + 1 });
  return true;
}

/** Jobs this process gave back while they were still running here (handBackJobs). */
const handedBack = new Set<string>();

/**
 * The worker is stopping and out of time: the jobs it still runs go back in the queue, without using
 * one of their tries, so the next worker starts them within seconds instead of after their lease runs
 * out. None may start before `delayMs` has passed: this process must be gone by then, so that two
 * workers never run one job at the same time (lib/jobs/shutdown.ts sets both times). A job that still
 * finishes in the moments before the process ends is recorded as done, as always.
 *
 * Sending an order to the printer (order.submit) keeps its try, as after a crash: the printer may
 * already have the order with only its answer still on the way, and submitOrder (lib/orders/service.ts)
 * asks the printer for it from the second try on. Counted as a first try again, a paid order would be
 * printed and billed twice.
 */
export async function handBackJobs(workerId: string, delayMs: number): Promise<number> {
  const held = await db.generationJob.findMany({ where: { status: "running", lockedBy: workerId }, select: { id: true, type: true } });
  if (!held.length) return 0;
  for (const job of held) handedBack.add(job.id);
  const where = { id: { in: held.map((j) => j.id) }, status: "running", lockedBy: workerId };
  const back = { status: "queued", runAfter: new Date(Date.now() + delayMs), lockedBy: null, lockedUntil: null };
  const orders = await db.generationJob.updateMany({ where: { ...where, type: "order.submit" }, data: back });
  const others = await db.generationJob.updateMany({ where: { ...where, type: { not: "order.submit" } }, data: { ...back, attempts: { decrement: 1 } } });
  const count = orders.count + others.count;
  log.warn(`Gave ${count} running job(s) back for the next worker`, { jobs: held.map((j) => `${j.type} ${j.id}`), startAfterSeconds: Math.round(delayMs / 1000) });
  return count;
}

/**
 * Jobs whose worker vanished mid-run (a crash, running out of memory, a restart). One with
 * tries left goes back in the queue; one that has used its tries fails for good, with the
 * usual clean-up, instead of being picked up again and again (a job that kills the worker
 * every time would otherwise loop forever, and its book would wait forever).
 */
export async function reclaimAbandonedJobs(now = new Date()) {
  const { db } = await import("../db");
  const stale = await db.generationJob.findMany({ where: { status: "running", lockedUntil: { lt: now } } });
  const exhausted = stale.filter((j) => j.attempts >= j.maxAttempts);
  const reason = "The worker stopped while doing this (it may have run out of memory or restarted).";
  for (const job of exhausted) {
    const r = await db.generationJob.updateMany({
      where: { id: job.id, status: "running", lockedUntil: { lt: now } },
      data: { status: "failed", error: reason, lockedBy: null, lockedUntil: null, finishedAt: now },
    });
    if (r.count !== 1) continue;
    log.warn(`Job ${job.type} ${job.id} failed: its worker stopped on every try`, { attempts: job.attempts });
    await onJobGaveUp(job, new Error(reason)).catch((err) => log.error("Clean-up after an abandoned job failed", { jobId: job.id, err: errorMessage(err) }));
  }
  await takeBackUnknown(now);
  return { requeued: await reclaimExpired(now), failed: exhausted.length };
}

/** When a job fails for good, mark the related book or page so the UI can show it. */
async function onJobGaveUp(job: GenerationJob, _err: unknown) {
  const { db } = await import("../db");
  if (job.bookId && givesChangeBack(job.payload)) await giveChangeBack(job.bookId);
  if (
    (job.type === "page.illustrate" || job.type === "page.edit") &&
    job.pageId
  ) {
    // A failed redraw or edit keeps the previous picture. A continuity redraw that gave up keeps it
    // flagged: the whole-book check's note is already on the page.
    await db.page.updateMany({
      where: { id: job.pageId, imageKey: { not: null } },
      data: { imageStatus: optionalExtra(job) ? "flagged" : "ready" },
    });
    await db.page.updateMany({
      where: { id: job.pageId, imageKey: null },
      data: { imageStatus: "failed" },
    });
    const { maybeFinalizeBook } = await import("./handlers/finalize");
    if (job.bookId) await maybeFinalizeBook(job.bookId);
  } else if (
    job.bookId &&
    (job.type === "book.outline" || job.type === "book.pages")
  ) {
    await db.book.updateMany({
      where: { id: job.bookId },
      data: { status: "failed" },
    });
    const { notifyPaidBookStopped } = await import("../books/notify");
    await notifyPaidBookStopped(job.bookId);
  } else if (job.type === "book.export" || job.type === "export.validate" || job.type === "export.booklet") {
    const { exportJobGaveUp } = await import("./handlers/export");
    await exportJobGaveUp(job, errorMessage(_err));
  } else if (job.type === "character.sheet") {
    const sheetId = (job.payload as { sheetId?: string }).sheetId;
    if (sheetId)
      await db.characterSheet.updateMany({
        where: { id: sheetId },
        data: { status: "failed", error: errorMessage(_err) },
      });
  } else if (job.type === "character.bible") {
    const sheetId = (job.payload as { sheetId?: string }).sheetId;
    if (sheetId)
      await db.characterSheet.updateMany({
        where: { id: sheetId, bibleStatus: "pending" },
        data: { bibleStatus: "failed" },
      });
  } else if (job.type === "sample.make") {
    const { sampleMakeGaveUp } = await import("../samples/make");
    await sampleMakeGaveUp(job, _err);
  } else if (job.type === "order.submit") {
    const orderId = (job.payload as { orderId?: string }).orderId;
    const { submitGaveUp } = await import("../orders/service");
    if (orderId)
      await submitGaveUp(
        orderId,
        `Couldn't send the order to the printer: ${errorMessage(_err)}`,
      );
  } else if (job.type === "book.artdirect") {
    const { artDirectGaveUp } = await import("../books/review");
    await artDirectGaveUp(job);
  } else if (job.type === "book.check") {
    // No whole-book check: recorded as failed, and the book finishes without it.
    const { bookCheckGaveUp } = await import("./handlers/bookCheck");
    await bookCheckGaveUp(job, _err);
  } else if (job.type === "book.set") {
    // The pages go ahead with the drawings there are, and the set's words for the rest.
    const { setGaveUp } = await import("./handlers/set");
    await setGaveUp(job);
  } else if (job.type === "book.batch" || job.type === "book.batch.poll") {
    // The overnight batch couldn't be sent or checked: draw the pictures the normal way.
    const { batchGaveUp } = await import("./handlers/batch");
    await batchGaveUp(job);
  } else if ((job.type === "preview.words" || job.type === "preview.picture") && job.bookId) {
    const { tellIfStopped } = await import("../books/preview");
    await tellIfStopped(job.bookId);
  } else if (job.type === "book.cover" && job.bookId) {
    const { maybeFinalizeBook } = await import("./handlers/finalize");
    await maybeFinalizeBook(job.bookId);
  }
}

/** Process jobs in this process until none are runnable. Used by tests and scripts. */
export async function drainQueue(
  opts: { workerId?: string; maxJobs?: number } = {},
) {
  const workerId = opts.workerId ?? `inline-${crypto.randomUUID().slice(0, 8)}`;
  let n = 0;
  await reclaimAbandonedJobs();
  for (;;) {
    if (opts.maxJobs && n >= opts.maxJobs) break;
    const job = await claimNext(workerId, 300);
    if (!job) break;
    await runJob(job);
    n++;
  }
  return n;
}

/** Job kinds that open a headless browser (lib/print/render.tsx). A worker runs one of these at a time. */
export const PRINT_RENDER_JOBS: JobType[] = ["book.export"];
const isPrintRender = (job: Pick<GenerationJob, "type">) => PRINT_RENDER_JOBS.includes(job.type as JobType);

/**
 * The only jobs a worker starts while a print render runs. A render keeps the processor busy for
 * minutes and takes about a gigabyte with its browser, on the machine the website uses too, so the
 * other slots keep to work that mostly waits on another service: the story's words and picture
 * plans, the admin story maker's steps, order and clean-up steps, and the printer's check of finished files. Pictures, drawings,
 * the whole-book check and collecting overnight pictures (all image work) wait until it is done.
 * PRINT_RENDER_SIDE_JOBS "all" lifts this (anything but a second render).
 */
export const LIGHT_JOBS: JobType[] = ["preview.words", "book.outline", "book.pages", "book.artdirect", "page.revise", "book.finalize", "export.validate", "order.submit", "order.status", "account.sweep", "book.sweep", "story.draft"];

/** What a slot may claim now: beside a print render, while print renders wait for memory, or anything. */
export function claimFilter(printing: boolean, holdPrints: boolean): { only?: JobType[]; skip?: JobType[] } {
  if (printing) return getConfig().PRINT_RENDER_SIDE_JOBS === "all" ? { skip: PRINT_RENDER_JOBS } : { only: LIGHT_JOBS };
  return holdPrints ? { skip: PRINT_RENDER_JOBS } : {};
}

/**
 * A worker's id: its host name, process id and a short random tag. Jobs it runs carry it (lockedBy),
 * so after a restart the next worker on the same host can tell that the earlier one has gone
 * (reclaimEarlierWorkersJobs).
 */
export function workerIdFor(host = os.hostname(), pid = process.pid): string {
  // The end of a long name is kept: that is where container names carry what tells them apart.
  const name = host.replace(/[^A-Za-z0-9.-]/g, "").slice(-60) || "host";
  return `worker-${name}-${pid}-${crypto.randomUUID().slice(0, 6)}`;
}

/** The host and process id in a worker's id, or null for any other id (older workers, scripts). */
export function parseWorkerId(id: string): { host: string; pid: number } | null {
  const m = /^worker-(.+)-(\d+)-[0-9a-f]{6}$/.exec(id);
  return m ? { host: m[1], pid: Number(m[2]) } : null;
}

/** Whether a process with this id runs on this machine. Unsure counts as running. */
function processRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** How often a running job's lease is renewed (runJob's heartbeat). */
export const leaseBeatSeconds = (leaseSeconds: number) => Math.max(5, Math.floor(leaseSeconds / 3));

/**
 * At start, after a restart in the same container (a crash, running out of memory): jobs an earlier
 * worker on this host still holds go back in the queue (or fail for good, if that was their last try)
 * instead of after their lease runs out, up to JOB_LEASE_SECONDS later, so book progress doesn't look
 * frozen. A job held by a worker on another host is never touched here: during a deploy the old and
 * the new instance run side by side, and only its lease running out shows that worker has gone.
 * - A worker with another process id: now, once this machine says that process is gone.
 * - A worker with this one's process id: a new container counts its processes from the start again,
 *   but so does another live container whose name came out the same. A live worker renews its leases
 *   every leaseBeatSeconds, so `later` looks again after one beat (and 10 s) and takes back only the
 *   jobs whose lease hasn't moved. Nothing waits for it.
 */
export async function reclaimEarlierWorkersJobs(
  workerId: string,
  opts: { running?: (pid: number) => boolean; now?: Date; settleMs?: number } = {},
): Promise<{ requeued: number; failed: number; later: Promise<{ requeued: number; failed: number }> | null }> {
  const none = { requeued: 0, failed: 0 };
  const me = parseWorkerId(workerId);
  if (!me) return { ...none, later: null };
  const running = opts.running ?? processRunning;
  const held = await db.generationJob.findMany({ where: { status: "running", lockedBy: { startsWith: `worker-${me.host}-` } }, select: { id: true, lockedBy: true, lockedUntil: true } });
  const earlier = (id: string) => {
    const w = parseWorkerId(id);
    return !!w && w.host === me.host && id !== workerId ? w : null;
  };
  const gone = [...new Set(held.map((j) => j.lockedBy!))].filter((id) => {
    const w = earlier(id);
    return !!w && w.pid !== me.pid && !running(w.pid);
  });
  const samePid = held.filter((j) => earlier(j.lockedBy!)?.pid === me.pid);
  const later = samePid.length ? reclaimUnrenewed(samePid, opts.settleMs ?? (leaseBeatSeconds(getConfig().JOB_LEASE_SECONDS) + 10) * 1000) : null;
  if (!gone.length) return { ...none, later };
  const now = opts.now ?? new Date();
  const ended = await db.generationJob.updateMany({ where: { status: "running", lockedBy: { in: gone } }, data: { lockedUntil: new Date(now.getTime() - 1000) } });
  log.warn(`Found ${ended.count} job(s) still held by an earlier worker on this host that has stopped`, { workers: gone.length });
  return { ...(await reclaimAbandonedJobs(now)), later };
}

/** Takes back the jobs whose lease nobody renewed in `settleMs` (see reclaimEarlierWorkersJobs). */
async function reclaimUnrenewed(jobs: Array<{ id: string; lockedBy: string | null; lockedUntil: Date | null }>, settleMs: number) {
  await new Promise<void>((done) => setTimeout(done, settleMs).unref?.());
  let ended = 0;
  const now = new Date();
  for (const j of jobs) {
    const r = await db.generationJob.updateMany({ where: { id: j.id, status: "running", lockedBy: j.lockedBy, lockedUntil: j.lockedUntil }, data: { lockedUntil: new Date(now.getTime() - 1000) } });
    ended += r.count;
  }
  if (!ended) return { requeued: 0, failed: 0 };
  log.warn(`Found ${ended} job(s) still held by an earlier worker on this host with this worker's process id, and nothing renewed them`);
  return reclaimAbandonedJobs(now);
}

/** How often an idle worker slot looks for work: soon after its last job, then less and less often, up to every 5 seconds. */
export const IDLE_POLL_MS = 700;
export const IDLE_POLL_MAX_MS = 5000;

export interface WorkerLoop {
  /** Runs the job slots until `stopping()` is true; resolves once the jobs they hold (and any look for abandoned jobs) have finished. */
  run(): Promise<void>;
  /** Jobs running in this process right now. */
  running(): number;
  /** Back to the normal polling rate, and every idle slot looks for work at once. */
  wake(): void;
  /** How long the next idle slot will wait before looking again. */
  idleMs(): number;
}

/**
 * The worker's job slots (scripts/worker.ts). Each slot claims a job, runs it, and claims the next.
 * - A slot that finds nothing waits, longer each time the queue is found empty (up to
 *   IDLE_POLL_MAX_MS), so an idle worker barely touches the database. A job found or finished
 *   brings every slot back to the normal rate at once, since one job often queues the next.
 * - Print renders (PRINT_RENDER_JOBS) run one at a time: while one runs, the other slots take only
 *   LIGHT_JOBS (never a second render). Claims in this process are made one at a time, so two slots
 *   can never both take a print render.
 * - While `paused()` is true (the memory watch, lib/jobs/memoryWatch.ts) no slot claims a job; jobs
 *   already running carry on, and wake() ends the wait once it is false again. While `holdPrints()`
 *   is true, slots take anything but a print render.
 * - Once `stopping()` is true no slot takes another job, not even one it was in the middle of taking.
 * - Every 30 seconds a claim also starts a look for abandoned jobs (reclaimAbandonedJobs), on its
 *   own and one at a time. Claims never wait for it: its clean-up for a job that used up its tries
 *   can send emails or make print files, and those may be slow.
 */
export function createWorkerLoop(opts: {
  workerId: string;
  concurrency: number;
  leaseSeconds: number;
  stopping: () => boolean;
  paused?: () => boolean;
  holdPrints?: () => boolean;
  idleMs?: number;
  idleMaxMs?: number;
}): WorkerLoop {
  const minMs = opts.idleMs ?? IDLE_POLL_MS;
  const maxMs = opts.idleMaxMs ?? IDLE_POLL_MAX_MS;
  let idleMs = minMs;
  let running = 0;
  let printing = 0;
  let lastReclaim = 0;
  let reclaiming: Promise<void> | null = null;
  let claims: Promise<unknown> = Promise.resolve();
  const sleepers = new Set<() => void>();

  const wake = () => {
    idleMs = minMs;
    for (const done of [...sleepers]) done();
  };
  /** An idle wait that wake() cuts short. */
  const idle = (ms: number) =>
    new Promise<void>((go) => {
      const done = () => {
        clearTimeout(timer);
        sleepers.delete(done);
        go();
      };
      const timer = setTimeout(done, ms);
      sleepers.add(done);
    });

  /** Starts a look for abandoned jobs at most every 30 seconds, never two at once; nothing waits for it. */
  const reclaimSoon = () => {
    if (reclaiming || opts.stopping() || Date.now() - lastReclaim <= 30_000) return;
    lastReclaim = Date.now();
    reclaiming = reclaimAbandonedJobs()
      .then(({ requeued }) => {
        // Jobs put back in the queue are picked up at once, not after an idle slot's wait.
        if (requeued) wake();
      })
      .catch((err) => log.error("Looking for abandoned jobs failed", { err: errorMessage(err) }))
      .finally(() => {
        reclaiming = null;
      });
  };

  const claim = () => {
    reclaimSoon();
    const turn = claims.then(async () => {
      if (opts.stopping()) return null;
      const job = await claimNext(opts.workerId, opts.leaseSeconds, claimFilter(printing > 0, !!opts.holdPrints?.()));
      if (job && opts.stopping()) {
        // The worker was asked to stop while this job was being taken: nothing of it has run, so it goes
        // straight back to its place in the queue.
        await db.generationJob.updateMany({ where: { id: job.id, status: "running", lockedBy: job.lockedBy }, data: { status: "queued", lockedBy: null, lockedUntil: null, attempts: { decrement: 1 } } });
        return null;
      }
      // Counted before the next claim starts, so that claim already skips a second print render.
      if (job) {
        running++;
        if (isPrintRender(job)) printing++;
      }
      return job;
    });
    claims = turn.catch(() => undefined);
    return turn;
  };

  const slot = async () => {
    while (!opts.stopping()) {
      try {
        if (opts.paused?.()) {
          await idle(maxMs);
          continue;
        }
        const job = await claim();
        if (!job) {
          if (opts.stopping()) break;
          const ms = idleMs;
          idleMs = Math.min(maxMs, idleMs * 2);
          await idle(ms);
          continue;
        }
        wake();
        try {
          await runJob(job);
        } finally {
          running--;
          if (isPrintRender(job)) printing--;
          wake();
        }
      } catch (err) {
        log.error("Worker loop error", { err });
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  };

  return {
    run: async () => {
      await Promise.all(Array.from({ length: opts.concurrency }, slot));
      // A look for abandoned jobs still on its way finishes its clean-up before the worker exits.
      await reclaiming;
    },
    running: () => running,
    wake,
    idleMs: () => idleMs,
  };
}
