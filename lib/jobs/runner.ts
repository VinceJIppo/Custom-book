import crypto from "node:crypto";
import type { GenerationJob } from "@prisma/client";
import {
  claimNext,
  complete,
  extendLease,
  fail,
  reclaimExpired,
  type JobType,
  type RecordedUsage,
} from "./queue";
import { jobCeilingUsd } from "../credits/hold";
import { withCostCeiling } from "../cost/ceiling";
import { getConfig } from "../config";
import { db } from "../db";
import { isAdminEmail } from "../admin";
import { isPayer } from "../payments/payer";
import { creditsEnabled, getCredits } from "../credits";
import { freeBudgetUsedUp, startOfToday } from "../cost/siteBudget";
import { AI_JOB_SET, stopAccountWork } from "./aiJobs";
import { handlers } from "./handlers";
import { errorMessage, log } from "../log";
import { CostCeilingError, type Usage } from "../providers/types";


/**
 * The worker's backstop behind the checks made when work is started: whether this account's
 * paid job may run now. Blocked accounts never; accounts that haven't paid not while they are
 * more than $1 past their balance, nor once today's free budget is spent. Admins and paying
 * customers always may (apart from being blocked).
 */
async function paidJobProblem(userId: string): Promise<"blocked" | "deficit" | "budget" | null> {
  const u = await db.user.findUnique({ where: { id: userId }, select: { approval: true, email: true } });
  if (!u) return null;
  if (u.approval === "rejected" && !isAdminEmail(u.email)) return "blocked";
  if (isAdminEmail(u.email) || (await isPayer(userId))) return null;
  if (creditsEnabled() && (await getCredits(userId)).balanceUsd < -1) return "deficit";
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

export async function runJob(job: GenerationJob) {
  const handler = handlers[job.type as JobType];
  if (!handler) {
    await fail(job, new Error(`No handler for job type ${job.type}`), {
      permanent: true,
    });
    return;
  }
  if (job.userId && AI_JOB_SET.has(job.type)) {
    const holdUp = await paidJobProblem(job.userId);
    if (holdUp === "blocked") {
      // A blocked account's AI work doesn't run (blocking stops its queued jobs; this catches the rest).
      await fail(job, new Error("This account was blocked."), { permanent: true });
      await stopAccountWork(job.userId, "This account was blocked.");
      return;
    }
    if (holdUp === "deficit") {
      await fail(job, new Error("Out of credits."), { permanent: true });
      await onJobGaveUp(job, new Error("Out of credits."));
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
    Math.max(5, Math.floor(lease / 3)) * 1000,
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
    if (err instanceof CostCeilingError) {
      log.warn(`Job ${job.type} ${job.id} stopped at its cost ceiling`, { jobId: job.id, type: job.type, capUsd: err.capUsd, spentUsd: err.spentUsd, earlierTriesUsd: job.costUsd });
    }
    const permanent = !!(err as { permanent?: boolean }).permanent;
    // complete() charges even when its own write fails, so only a handler's cost comes through here.
    const usage = (err as { usage?: Usage }).usage;
    const willRetry = await fail(job, err, { permanent, usage });
    if (!willRetry) await onJobGaveUp(job, err);
  } finally {
    clearInterval(beat);
  }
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
  return { requeued: await reclaimExpired(now), failed: exhausted.length };
}

/** When a job fails for good, mark the related book or page so the UI can show it. */
async function onJobGaveUp(job: GenerationJob, _err: unknown) {
  const { db } = await import("../db");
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
  } else if (job.type === "book.export" || job.type === "export.validate") {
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
    // No set picture: the pages are drawn with the set's words only.
    const { setGaveUp } = await import("./handlers/illustrate");
    await setGaveUp(job);
  } else if (job.type === "book.batch" || job.type === "book.batch.poll") {
    // The overnight batch couldn't be sent or checked: draw the pictures the normal way.
    const { batchGaveUp } = await import("./handlers/batch");
    await batchGaveUp(job);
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
 * - Print renders (PRINT_RENDER_JOBS) run one at a time: while one runs, the other slots skip
 *   them and keep running every other kind of job. Claims in this process are made one at a time,
 *   so two slots can never both take a print render.
 * - Every 30 seconds a claim also starts a look for abandoned jobs (reclaimAbandonedJobs), on its
 *   own and one at a time. Claims never wait for it: its clean-up for a job that used up its tries
 *   can send emails or make print files, and those may be slow.
 */
export function createWorkerLoop(opts: {
  workerId: string;
  concurrency: number;
  leaseSeconds: number;
  stopping: () => boolean;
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
      const job = await claimNext(opts.workerId, opts.leaseSeconds, printing ? { skip: PRINT_RENDER_JOBS } : {});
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
        const job = await claim();
        if (!job) {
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
