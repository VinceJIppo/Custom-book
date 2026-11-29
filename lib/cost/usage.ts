import { db } from "../db";
import { heldUsd } from "../credits/hold";
import { startOfToday, userSpendToday } from "./siteBudget";

/**
 * Today's generation spend and books started, for the daily caps. Spend comes from the spend
 * log (deleting a child or a book doesn't lower it) plus what unfinished work may still cost.
 * Books started come from the start counter, which deleting a book doesn't lower either.
 */
export async function dailyUsage(userId: string) {
  const since = startOfToday();
  const [spent, held, books] = await Promise.all([
    userSpendToday(userId),
    heldUsd(userId),
    db.rateEvent.count({ where: { kind: "book.start", key: userId, createdAt: { gte: since } } }),
  ]);
  return { costUsd: spent + held, books };
}
