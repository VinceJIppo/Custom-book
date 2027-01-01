import type { GenerationJob, Prisma } from "@prisma/client";
import { recordCost } from "../spending";
import { db } from "../db";
import { errorMessage, log } from "../log";
import { SAMPLES_EMAIL } from "../samples/account";
import type { Usage } from "../providers/types";
import type { NotYetError } from "./types";

/**
 * DB-backed job queue. Jobs survive restarts and page refreshes. Workers claim
 * a job with a conditional update so two workers never run the same job; a job
 * whose worker dies is reclaimed when its lease expires.
 */

export type JobType =
  | "book.outline"
  | "book.pages"
  | "page.illustrate"
  | "page.edit"
  | "page.revise"
  | "book.cover"
  | "book.batch"
  | "book.artdirect"
  | "book.set"
  | "book.check"
  | "book.batch.poll"
  | "book.finalize"
  | "character.sheet"
  | "character.bible"
  | "preview.words"
  | "preview.picture"
  | "sample.make"
  | "sample.voice"
  | "book.export"
  | "export.validate"
  | "export.booklet"
  | "order.submit"
  | "order.status"
  | "account.sweep"
  | "story.draft"
  | "book.sweep";

/**
 * Jobs on a book that don't make it: print files, a shop's booklet, orders and clean-up. When one fails
 * the book is still finished: the Print files page or the order says so instead. The book page never
 * counts them as part of the book that didn't finish, and its Try again never touches them (it would
 * set the finished book back to being made, with nothing left to finish it). The first pages shown before
 * a book is bought (lib/books/preview.ts) are made beside it too, with their own Try again.
 */
export const NOT_BOOK_JOBS: JobType[] = ["preview.words", "preview.picture", "book.export", "export.validate", "export.booklet", "order.submit", "order.status", "account.sweep", "book.sweep"];

export interface EnqueueOptions {
  userId: string;
  childId?: string;
  bookId?: string;
  pageId?: string;
  maxAttempts?: number;
  runAfter?: Date;
  /** A fixed job id, so a job that must run once (the whole-book check) can't be queued twice: a second create fails with P2002. */
  id?: string;
}

export async function enqueue(
  type: JobType,
  payload: Prisma.InputJsonValue,
  opts: EnqueueOptions,
  tx: Prisma.TransactionClient = db,
) {
  return tx.generationJob.create({
    data: {
      ...(opts.id ? { id: opts.id } : {}),
      type,
      payload,
      userId: opts.userId,
      childId: opts.childId,
      bookId: opts.bookId,
      pageId: opts.pageId,
      maxAttempts: opts.maxAttempts ?? 3,
      runAfter: opts.runAfter ?? new Date(),
    },
  });
}

/**
 * Several jobs in one insert (a book's pictures), with the same defaults as enqueue. Each is due a
 * millisecond after the one before it, so they are taken in the order given. Returns how many.
 */
export async function enqueueMany(jobs: Array<{ type: JobType; payload: Prisma.InputJsonValue; opts: Omit<EnqueueOptions, "id"> }>, tx: Prisma.TransactionClient = db): Promise<number> {
  if (!jobs.length) return 0;
  const now = Date.now();
  const r = await tx.generationJob.createMany({
    data: jobs.map(({ type, payload, opts }, i) => ({
      type,
      payload,
      userId: opts.userId,
      childId: opts.childId,
      bookId: opts.bookId,
      pageId: opts.pageId,
      maxAttempts: opts.maxAttempts ?? 3,
      runAfter: opts.runAfter ?? new Date(now + i),
    })),
  });
  return r.count;
}

/** Return jobs whose worker vanished to the queue. */
export async function reclaimExpired(now = new Date()) {
  const res = await db.generationJob.updateMany({
    where: { status: "running", lockedUntil: { lt: now } },
    data: { status: "queued", lockedBy: null, lockedUntil: null },
  });
  if (res.count) log.warn(`Reclaimed ${res.count} job(s) with expired leases`);
  return res.count;
}

/**
 * Claims the next runnable job. `only` limits it to some kinds of job; `skip` leaves some kinds
 * in the queue (the worker skips print renders while one is already running in its process).
 */
export async function claimNext(
  workerId: string,
  leaseSeconds: number,
  filter: { only?: JobType[]; skip?: JobType[] } = {},
): Promise<GenerationJob | null> {
  const kinds: Prisma.StringFilter = {
    ...(filter.only ? { in: filter.only } : {}),
    ...(filter.skip?.length ? { notIn: filter.skip } : {}),
  };
  for (let tries = 0; tries < 5; tries++) {
    const now = new Date();
    const ready: Prisma.GenerationJobWhereInput = {
      status: "queued",
      runAfter: { lte: now },
      ...(Object.keys(kinds).length ? { type: kinds } : {}),
    };
    // Take turns between accounts: first choose the account (the one with the fewest jobs
    // running, then the one waiting longest), then its oldest job. Choosing the account first
    // means one account's long queue (a script, or a parent redrawing every page) can't fill
    // the view and hold up everyone else's books. Jobs with no account (orders) go first.
    const accounts = await db.generationJob.groupBy({ by: ["userId"], where: ready, _min: { runAfter: true } });
    if (!accounts.length) return null;
    const running = await db.generationJob.groupBy({ by: ["userId"], where: { status: "running" }, _count: { _all: true } });
    const busy = new Map(running.map((r) => [r.userId, r._count._all]));
    const load = (userId: string | null) => (userId ? (busy.get(userId) ?? 0) : -1);
    const waitedSince = (a: (typeof accounts)[number]) => a._min.runAfter?.getTime() ?? 0;
    // The site's own sample books (lib/samples) wait while anyone else's work does: "Make all samples" queues hours of it.
    const samples = accounts.length > 1 ? await db.user.findUnique({ where: { email: SAMPLES_EMAIL }, select: { id: true } }) : null;
    const pick = accounts.filter((a) => !samples || a.userId !== samples.id).reduce((best, a) => {
      const d = load(a.userId) - load(best.userId);
      return d < 0 || (d === 0 && waitedSince(a) < waitedSince(best)) ? a : best;
    });
    const candidate = await db.generationJob.findFirst({
      where: { ...ready, userId: pick.userId },
      orderBy: [{ runAfter: "asc" }, { createdAt: "asc" }],
      select: { id: true },
    });
    if (!candidate) continue;
    const claimed = await db.generationJob.updateMany({
      where: { id: candidate.id, status: "queued" },
      data: {
        status: "running",
        lockedBy: workerId,
        lockedUntil: new Date(now.getTime() + leaseSeconds * 1000),
        attempts: { increment: 1 },
        startedAt: now,
      },
    });
    if (claimed.count === 1)
      return db.generationJob.findUnique({ where: { id: candidate.id } });
    // Another worker won the race; try the next one.
  }
  return null;
}

export type RecordedUsage = Partial<Usage> & {
  imageCalls?: number;
  earlierDraws?: number;
  /** What the job had cost before its latest "Try again" (so the next round's cost is known). */
  earlierCostUsd?: number;
  /** The version of StoryStar that did it, for finding out later why a story or a picture came out as it did. */
  site?: string;
};

/**
 * Adds this try's pictures to the ones earlier tries of the same job drew, and keeps what "Try
 * again" set aside (earlierDraws, earlierCostUsd), so the next automatic try still gets the fresh
 * picture budget and cost ceiling that "Try again" gave it.
 */
function withPriorDraws(job: GenerationJob, usage: Usage) {
  const prior = (job.usage ?? {}) as RecordedUsage;
  const site = process.env.RENDER_GIT_COMMIT?.slice(0, 12);
  return {
    ...usage,
    ...(site ? { site } : {}),
    imageCalls: (prior.imageCalls ?? 0) + (usage.imageCalls ?? 0),
    ...(prior.earlierDraws ? { earlierDraws: prior.earlierDraws } : {}),
    ...(prior.earlierCostUsd ? { earlierCostUsd: prior.earlierCostUsd } : {}),
  } as unknown as Prisma.InputJsonValue;
}

export async function complete(
  job: GenerationJob,
  result: Prisma.InputJsonValue | undefined,
  usage?: Usage,
) {
  try {
    // updateMany: if the job's book or child was deleted while it ran, there's no row to update,
    // but the AI call still cost money, so it is charged below all the same.
    await db.generationJob.updateMany({
      where: { id: job.id },
      data: {
      status: "succeeded",
      result: result ?? undefined,
      provider: usage?.provider,
      costUsd: { increment: usage?.costUsd ?? 0 },
      usage: usage ? withPriorDraws(job, usage) : undefined,
      lockedBy: null,
      lockedUntil: null,
      finishedAt: new Date(),
      error: null,
      },
    });
  } finally {
    if (usage?.costUsd) await recordCost(job.userId, usage.costUsd, { bookId: job.bookId, jobId: job.id, note: job.type });
  }
}

/** Exponential backoff: 2s, 4s, 8s ... capped at 2 minutes. */
export function backoffMs(attempt: number) {
  return Math.min(120_000, 2000 * 2 ** Math.max(0, attempt - 1));
}

export async function fail(
  job: GenerationJob,
  err: unknown,
  opts: { permanent?: boolean; usage?: Usage } = {},
) {
  let retry = !opts.permanent && job.attempts < job.maxAttempts;
  const msg = errorMessage(err);
  // Failed tries are billed by the provider too, so they're charged like any other call, even
  // if the job's row is gone (its book or child was deleted while it ran).
  if (opts.usage?.costUsd) await recordCost(job.userId, opts.usage.costUsd, { bookId: job.bookId, jobId: job.id, note: `${job.type} (failed try)` });
  const updated = await db.generationJob.updateMany({
    where: { id: job.id },
    data: {
      status: retry ? "queued" : "failed",
      error: msg,
      runAfter: retry
        ? new Date(Date.now() + backoffMs(job.attempts))
        : undefined,
      costUsd: { increment: opts.usage?.costUsd ?? 0 },
      // Keep what failed tries drew, so spend reports and the per-picture limit see it.
      usage: opts.usage ? withPriorDraws(job, opts.usage) : undefined,
      lockedBy: null,
      lockedUntil: null,
      finishedAt: retry ? null : new Date(),
    },
  });
  if (updated.count === 0) retry = false; // the job is gone: nothing to try again
  log.warn(
    `Job ${job.type} ${job.id} ${retry ? "will retry" : "failed"}: ${msg}`,
    { attempt: job.attempts },
  );
  return retry;
}

/** Puts a job back for later without using one of its tries. What it bought before it had to wait is charged. */
export async function putBack(job: GenerationJob, err: NotYetError) {
  const usage = (err as { usage?: Usage }).usage;
  if (usage?.costUsd) await recordCost(job.userId, usage.costUsd, { bookId: job.bookId, jobId: job.id, note: job.type });
  await db.generationJob.updateMany({
    where: { id: job.id, status: "running", lockedBy: job.lockedBy },
    data: {
      status: "queued",
      error: err.message || null,
      runAfter: new Date(Date.now() + err.waitMs),
      payload: err.payload,
      attempts: { decrement: 1 },
      costUsd: { increment: usage?.costUsd ?? 0 },
      usage: usage ? withPriorDraws(job, usage) : undefined,
      lockedBy: null,
      lockedUntil: null,
    },
  });
  if (err.message) log.info(`Job ${job.type} ${job.id} goes on in ${Math.round(err.waitMs / 1000)}s: ${err.message}`);
}

/**
 * Re-queue a failed job (from the UI "Retry" button). A person asking again gets a
 * fresh picture budget; the earlier draws stay on record as earlierDraws.
 */
export async function retryJob(jobId: string, userId: string) {
  const job = await db.generationJob.findFirst({
    where: { id: jobId, userId, status: "failed" },
  });
  if (!job) return { count: 0 };
  const u = (job.usage ?? {}) as RecordedUsage;
  const usage =
    job.usage || job.costUsd > 0
      ? ({
          ...u,
          imageCalls: 0,
          earlierDraws: (u.earlierDraws ?? 0) + (u.imageCalls ?? 0),
          earlierCostUsd: job.costUsd,
        } as unknown as Prisma.InputJsonValue)
      : undefined;
  return db.generationJob.updateMany({
    where: { id: jobId, userId, status: "failed" },
    data: {
      status: "queued",
      attempts: 0,
      error: null,
      runAfter: new Date(),
      finishedAt: null,
      usage,
    },
  });
}

/** Keeps a running job's lease alive so no second copy starts while it works. */
export async function extendLease(job: GenerationJob, leaseSeconds: number) {
  await db.generationJob.updateMany({
    where: { id: job.id, status: "running", lockedBy: job.lockedBy },
    data: { lockedUntil: new Date(Date.now() + leaseSeconds * 1000) },
  });
}
