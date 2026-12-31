/**
 * One money decision at a time per account. Every check that lets paid work start (the free allowance,
 * what's set aside, the daily caps, the free budget) reads the database and the work is saved
 * after it, so requests sent at the same moment could all pass before any of them was saved.
 * Holding this short lease while checking and saving makes each request see the ones before it.
 *
 * A lease column on the account works the same on SQLite and Postgres and in every process
 * (web and worker). It expires on its own after LEASE_MS if a process dies holding it.
 */
import { db } from "../db";

const LEASE_MS = 120_000;

export const LOCK_BUSY = "We're still starting your last request. Please wait a moment, then try again.";

/** The longest a request waits its turn for the site-wide budget decision. */
export const SITE_LOCK_WAIT_MS = 10_000;
export const SITE_BUSY = "StoryStar is very busy right now, so nothing was started. Please try again in a minute.";

/** A request that waited SITE_LOCK_WAIT_MS for its turn and gave up. Nothing was started or charged. */
export class SiteLockBusyError extends Error {
  constructor() {
    super(SITE_BUSY);
    this.name = "SiteLockBusyError";
  }
}

// Settles once every section that started before the next caller has finished. Never rejects.
let siteQueue: Promise<unknown> = Promise.resolve();

/**
 * Runs `fn` after any other site-wide budget decision in this server process has finished.
 * Used only around the last check of the free accounts' budget and the save that reserves
 * money, so many free accounts starting books at once can't all fit under the budget. These
 * sections are short (no AI calls). The site runs one web process, which makes this site-wide;
 * the worker's backstop (lib/jobs/runner.ts) covers anything that still slips through.
 *
 * A request waits at most SITE_LOCK_WAIT_MS for its turn (a slow database could otherwise queue
 * every new book behind it with no end), then gives `busy` when the caller passed one, or throws
 * SiteLockBusyError, whose message says nothing was started.
 */
export function withSiteLock<T>(fn: () => Promise<T>, opts: { busy?: T; waitMs?: number } = {}): Promise<T> {
  const before = siteQueue;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const turn = new Promise<boolean>((go) => {
    timer = setTimeout(() => go(false), opts.waitMs ?? SITE_LOCK_WAIT_MS);
    void before.then(() => go(true));
  });
  const run = turn.then((got) => {
    clearTimeout(timer);
    if (got) return fn();
    if ("busy" in opts) return opts.busy as T;
    throw new SiteLockBusyError();
  });
  // The next caller waits for this section, or, when this one gave up waiting, for the ones before it.
  siteQueue = turn.then((got) => (got ? run.then(() => undefined, () => undefined) : before));
  return run;
}

/** Runs `fn` while holding this account's lease, or returns `busy` if another request holds it. */
export async function withMoneyLock<T>(userId: string, busy: T, fn: () => Promise<T>): Promise<T> {
  const now = new Date();
  const until = new Date(now.getTime() + LEASE_MS);
  const got = await db.user.updateMany({ where: { id: userId, OR: [{ moneyLockUntil: null }, { moneyLockUntil: { lt: now } }] }, data: { moneyLockUntil: until } });
  if (got.count !== 1) return busy;
  try {
    return await fn();
  } finally {
    await db.user.updateMany({ where: { id: userId, moneyLockUntil: until }, data: { moneyLockUntil: null } }).catch(() => undefined);
  }
}
