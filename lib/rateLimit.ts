/**
 * Simple rate limits kept in the database (RateEvent), so they hold across the web and worker
 * processes and across restarts. Each attempt is written first and counted after, so many
 * requests sent at the same moment can't all slip under the limit: they all count each other.
 */
import { db } from "./db";

export type RateKind =
  | "signin.link.network"
  | "book.stopped"
  | "signin.link.new"
  | "signin.unchecked"
  | "signin.link.unchecked"
  | "signin.code.network"
  | "signin.code.email"
  | "signin.code.email.day"
  | "signin.code.all"
  | "signin.code.notice"
  | "signup.auto.network"
  | "signup.auto.day"
  | "photo.check"
  | "moderation.check"
  | "moderation.unfunded"
  | "book.retry"
  | "preview.retry"
  | "book.start"
  | "admin.approval.email"
  | "admin.alert"
  | "worker.heartbeat"
  | "family.run"
  | "coupon.try"
  | "feedback.send";

/**
 * Records one attempt and says whether it is within `limit` attempts per `windowMs` (this one
 * included). Once a key is over its limit, further attempts are refused without being written,
 * so hammering one key can't grow the table (or the count) without end; the limit reopens as
 * the window moves past the recorded attempts.
 */
export async function hit(kind: RateKind, key: string, limit: number, windowMs: number): Promise<boolean> {
  const where = { kind, key, createdAt: { gte: new Date(Date.now() - windowMs) } };
  // Counts stop at limit + 1: all that matters is whether the limit is passed.
  if ((await db.rateEvent.count({ where, take: limit + 1 })) > limit) return false;
  await db.rateEvent.create({ data: { kind, key } });
  return (await db.rateEvent.count({ where, take: limit + 1 })) <= limit;
}

/**
 * Takes a hold on `key` for `holdMs`, for work that only one process may do at a time. Exactly
 * one of any callers racing for a free hold gets it (unlike hit(), where racing callers can all
 * be refused): the hold is one RateEvent row with a fixed id, made if it doesn't exist, or taken
 * over once it is older than `holdMs` by an update that only one caller can match. A hold is
 * never released early: it runs out `holdMs` after it was taken.
 */
export async function claim(kind: RateKind, key: string, holdMs: number): Promise<boolean> {
  const id = `claim:${kind}:${key}`;
  try {
    await db.rateEvent.create({ data: { id, kind, key } });
    return true;
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err;
  }
  const now = new Date();
  const taken = await db.rateEvent.updateMany({ where: { id, createdAt: { lt: new Date(now.getTime() - holdMs) } }, data: { createdAt: now } });
  return taken.count === 1;
}

/** Attempts in the window, without recording one. With `cap`, counting stops there (enough to answer "any?" or "at least n?"). */
export async function recent(kind: RateKind, key: string, windowMs: number, cap?: number): Promise<number> {
  return db.rateEvent.count({ where: { kind, key, createdAt: { gte: new Date(Date.now() - windowMs) } }, take: cap });
}

/**
 * When `kind` for `key` is allowed again: null while fewer than `limit` attempts are in the window,
 * else the createdAt of the (count - limit)th oldest attempt in the window (0-based) plus windowMs.
 * hit() writes the attempt that first goes over the limit, so count can be limit + 1.
 */
export async function nextAllowedAt(kind: RateKind, key: string, limit: number, windowMs: number, now = new Date()): Promise<Date | null> {
  const where = { kind, key, createdAt: { gte: new Date(now.getTime() - windowMs) } };
  const count = await db.rateEvent.count({ where });
  if (count < limit) return null;
  // hit() passes only while fewer than `limit` attempts are in the window, so count - limit + 1 of
  // the oldest must leave it: the answer is when the (count - limit)th oldest (0-based) does.
  const row = await db.rateEvent.findFirst({ where, orderBy: { createdAt: "asc" }, skip: count - limit, select: { createdAt: true } });
  return row ? new Date(row.createdAt.getTime() + windowMs) : null;
}

/** Deletes counters older than two days (the worker calls this now and then). */
export async function pruneRateEvents() {
  await db.rateEvent.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 2 * 86400_000) } } });
}

export const HOUR = 3600_000;
export const DAY = 86400_000;
