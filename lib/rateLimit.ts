/**
 * Simple rate limits kept in the database (RateEvent), so they hold across the web and worker
 * processes and across restarts. Each attempt is written first and counted after, so many
 * requests sent at the same moment can't all slip under the limit: they all count each other.
 */
import { db } from "./db";

export type RateKind =
  | "signin.link.network"
  | "signin.link.new"
  | "signin.unchecked"
  | "signup.auto.network"
  | "signup.auto.day"
  | "photo.check"
  | "moderation.check"
  | "moderation.unfunded"
  | "book.retry"
  | "book.start"
  | "admin.approval.email"
  | "admin.alert";

/**
 * Records one attempt and says whether it is within `limit` attempts per `windowMs` (this one
 * included). An attempt over the limit is still recorded, so hammering keeps it closed.
 */
export async function hit(kind: RateKind, key: string, limit: number, windowMs: number): Promise<boolean> {
  await db.rateEvent.create({ data: { kind, key } });
  const count = await db.rateEvent.count({ where: { kind, key, createdAt: { gte: new Date(Date.now() - windowMs) } } });
  return count <= limit;
}

/** Attempts in the window, without recording one. */
export async function recent(kind: RateKind, key: string, windowMs: number): Promise<number> {
  return db.rateEvent.count({ where: { kind, key, createdAt: { gte: new Date(Date.now() - windowMs) } } });
}

/** Deletes counters older than two days (the worker calls this now and then). */
export async function pruneRateEvents() {
  await db.rateEvent.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 2 * 86400_000) } } });
}

export const HOUR = 3600_000;
export const DAY = 86400_000;
