import { db } from "../db";
import { heldUsd } from "../spending/hold";
import { startOfToday } from "./siteBudget";
import { isHouseAccount } from "../samples/account";

/** False for an admin and for the sample books: what they make is charged but never held to the daily limits. */
export async function heldToDailyLimit(userId: string): Promise<boolean> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
  return !user || !isHouseAccount(user.email);
}

/**
 * When this account's day started for its daily limits: midnight, or later when an admin reset
 * the limits today (User.dailyLimitFrom).
 */
export async function dailyLimitStart(userId: string, now = new Date()): Promise<Date> {
  const midnight = startOfToday(now);
  const user = await db.user.findUnique({ where: { id: userId }, select: { dailyLimitFrom: true } });
  const from = user?.dailyLimitFrom;
  return from && from > midnight ? from : midnight;
}

/**
 * Today's generation spend and books started, for the daily caps. Spend comes from the spend
 * log (deleting a child or a book doesn't lower it) plus what unfinished work may still cost.
 * Books started come from the start counter, which deleting a book doesn't lower either. Both
 * count from midnight, or from the moment an admin reset this account's limits today.
 */
export async function dailyUsage(userId: string) {
  const since = await dailyLimitStart(userId);
  const [spent, held, books] = await Promise.all([
    db.spendLog.aggregate({ where: { userId, createdAt: { gte: since } }, _sum: { costUsd: true } }).then((r) => r._sum.costUsd ?? 0),
    heldUsd(userId),
    db.rateEvent.count({ where: { kind: "book.start", key: userId, createdAt: { gte: since } } }),
  ]);
  return { costUsd: spent + held, books };
}

/**
 * An admin resets one account's daily limits: from now on today's AI spend and books started count
 * from zero again (work still being made keeps counting until it's done). Nothing is deleted: the
 * spend log and the site-wide free budget are untouched.
 */
export async function resetDailyLimit(userId: string): Promise<boolean> {
  const done = await db.user.updateMany({ where: { id: userId, deletedAt: null }, data: { dailyLimitFrom: new Date() } });
  return done.count === 1;
}
