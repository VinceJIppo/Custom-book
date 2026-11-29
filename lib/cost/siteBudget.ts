/**
 * The site-wide AI budget for free accounts, and the spend log behind it and the alerts.
 *
 * Every charged cost is also written to SpendLog, which is never deleted with an account,
 * child or book, and is dated when the cost was charged. So deleting things can't reset the
 * daily numbers, and a retried job's cost counts on the day it was spent.
 */
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { isAdminEmail } from "../admin";
import { isPayer } from "../payments/payer";

/** Midnight at the start of today, server time (UTC on the hosting servers). */
export function startOfToday(now = new Date()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** Writes one charged cost to the log (inside the caller's transaction when given). */
export async function logSpend(userId: string | null, costUsd: number, kind: string, tx?: Prisma.TransactionClient) {
  if (!(costUsd > 0)) return;
  const client = tx ?? db;
  const payer = await isPayer(userId, client);
  await client.spendLog.create({ data: { userId, costUsd, kind, payer } });
}

/** Today's AI spend, split into accounts that have paid and accounts that haven't. */
export async function siteSpendToday(): Promise<{ free: number; paid: number; total: number }> {
  const rows = await db.spendLog.groupBy({ by: ["payer"], where: { createdAt: { gte: startOfToday() } }, _sum: { costUsd: true } });
  const free = rows.find((r) => !r.payer)?._sum.costUsd ?? 0;
  const paid = rows.find((r) => r.payer)?._sum.costUsd ?? 0;
  return { free, paid, total: free + paid };
}

/** One account's AI spend today, from the log (deleting a child or book doesn't lower it). */
export async function userSpendToday(userId: string): Promise<number> {
  const r = await db.spendLog.aggregate({ where: { userId, createdAt: { gte: startOfToday() } }, _sum: { costUsd: true } });
  return r._sum.costUsd ?? 0;
}

/** True once free accounts together have spent today's FREE_DAILY_BUDGET_USD. */
export async function freeBudgetUsedUp(): Promise<boolean> {
  return (await siteSpendToday()).free >= getConfig().FREE_DAILY_BUDGET_USD;
}

/**
 * Null when this account may start work estimated at `estimateUsd` under the site's budget
 * for free accounts, else a friendly message. Paying customers and admins are never held up.
 */
export async function freeBudgetProblem(user: { id: string; email: string }, estimateUsd: number): Promise<string | null> {
  if (isAdminEmail(user.email) || (await isPayer(user.id))) return null;
  const { free } = await siteSpendToday();
  if (free + Math.max(estimateUsd, 0) <= getConfig().FREE_DAILY_BUDGET_USD) return null;
  return "StoryStar is very busy today, so new free books and pictures are paused until tomorrow. Everything you've made is safe. Please come back tomorrow.";
}
