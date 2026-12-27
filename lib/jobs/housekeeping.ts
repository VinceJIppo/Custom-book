/**
 * Clean-up of old finished jobs, so the database's small disk doesn't fill with them (a full disk
 * suspends the database, and the whole site with it).
 *
 * After JOB_KEEP_DAYS, a succeeded or cancelled job keeps only its kind, state, cost and dates: its
 * payload, result and usage are emptied. Those hold most of a job's size, and an edit's payload holds
 * the words a parent typed. The rows themselves stay, because a book's progress panel
 * (lib/books/progress.ts) and what a book has cost so far (lib/spending/hold.ts) read every job of a
 * book, old ones too, when an old book is drawn again. Failed jobs are left alone ("Try again" uses
 * them). A cover redraw keeps `{ redraw: true }`: the "ready" email reads it to tell an account's
 * first finished book from one finished before (lib/books/notify.ts).
 *
 * It runs once a day at a quiet hour, a batch at a time with a rest after each, walking the jobs by
 * id from where its last batch ended.
 */
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { log } from "../log";

/** How long a finished job keeps everything. */
export const JOB_KEEP_DAYS = 90;
/** The hour (UTC) of the daily clean-up: 2 AM in California and 5 AM in New York, when few parents are about. */
export const PRUNE_HOUR_UTC = 10;
const BATCH = 200;
/** At most this many batches a day; anything left waits for the next day. */
const MAX_BATCHES = 50;
const REST_MS = 1000;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** All an old cover redraw keeps of its payload. */
const KEPT_COVER = { redraw: true };
const redrawnCover = (j: { type: string; payload: Prisma.JsonValue }) => j.type === "book.cover" && (j.payload as { redraw?: unknown } | null)?.redraw === true;

/** Empties the payload, result and usage of finished jobs older than JOB_KEEP_DAYS. Returns how many. */
export async function emptyOldJobs(opts: { now?: Date; batch?: number; maxBatches?: number; restMs?: number; stopping?: () => boolean } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  const batch = opts.batch ?? BATCH;
  const before = new Date(now.getTime() - JOB_KEEP_DAYS * 86_400_000);
  // updatedAt, not finishedAt: some ways of cancelling a job set no finishedAt, and every later change to a job moves its updatedAt.
  const old: Prisma.GenerationJobWhereInput = {
    status: { in: ["succeeded", "cancelled"] },
    updatedAt: { lt: before },
    OR: [{ AND: [{ NOT: { payload: { equals: {} } } }, { NOT: { payload: { equals: KEPT_COVER } } }] }, { NOT: { result: { equals: Prisma.DbNull } } }, { NOT: { usage: { equals: Prisma.DbNull } } }],
  };
  let after: string | null = null;
  let emptied = 0;
  for (let i = 0; i < (opts.maxBatches ?? MAX_BATCHES); i++) {
    if (opts.stopping?.()) break;
    const rows: Array<{ id: string; type: string; payload: Prisma.JsonValue }> = await db.generationJob.findMany({ where: { ...old, ...(after ? { id: { gt: after } } : {}) }, select: { id: true, type: true, payload: true }, orderBy: { id: "asc" }, take: batch });
    if (!rows.length) break;
    const covers = rows.filter(redrawnCover).map((j) => j.id);
    const rest = rows.filter((j) => !redrawnCover(j)).map((j) => j.id);
    for (const [ids, payload] of [[rest, {}], [covers, KEPT_COVER]] as const) {
      if (!ids.length) continue;
      const r = await db.generationJob.updateMany({ where: { id: { in: [...ids] }, ...old }, data: { payload, result: Prisma.DbNull, usage: Prisma.DbNull } });
      emptied += r.count;
    }
    after = rows[rows.length - 1].id;
    if (rows.length < batch) break;
    await sleep(opts.restMs ?? REST_MS);
  }
  if (emptied) log.info(`Emptied ${emptied} finished job(s) older than ${JOB_KEEP_DAYS} days`);
  return emptied;
}

let lastRunDay: string | null = null;

/** Starts the daily clean-up when it is due (the worker asks every 5 minutes). Null when it isn't due. */
export function emptyOldJobsIfDue(now = new Date(), run: () => Promise<number> = () => emptyOldJobs({ now })): Promise<number> | null {
  const day = now.toISOString().slice(0, 10);
  if (now.getUTCHours() !== PRUNE_HOUR_UTC || lastRunDay === day) return null;
  lastRunDay = day;
  return run();
}

/** Forgets the last run (tests). */
export function resetJobCleanupDay() {
  lastRunDay = null;
}
