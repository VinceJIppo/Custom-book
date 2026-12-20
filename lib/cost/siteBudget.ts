/**
 * The site-wide AI budget for free accounts, and the spend log behind it and the alerts.
 *
 * Every charged cost is also written to SpendLog, which is never deleted with an account,
 * child or book, and is dated when the cost was charged. So deleting things can't reset the
 * daily numbers, and a retried job's cost counts on the day it was spent. The budget also
 * counts what free accounts' unfinished work may still cost (lib/credits/hold.ts), so many
 * books started at once can't all fit under it.
 */
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { isAdminEmail } from "../admin";
import { isPayer } from "../payments/payer";
import { heldByUser } from "../credits/hold";

/** Midnight at the start of today, server time (UTC on the hosting servers). */
export function startOfToday(now = new Date()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d;
}

/**
 * The day of the server's own clock a moment falls on, like "2026-12-20": the same clock as
 * startOfToday, so a day that starts at the server's midnight is labelled with that day (in UTC on
 * the hosting servers, and on a machine set to another zone too).
 */
export function serverDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Writes one charged cost to the log (inside the caller's transaction when given). */
export async function logSpend(userId: string | null, costUsd: number, kind: string, tx?: Prisma.TransactionClient) {
  if (!(costUsd > 0)) return;
  const client = tx ?? db;
  const user = userId ? await client.user.findUnique({ where: { id: userId }, select: { email: true } }) : null;
  // An admin's own testing never counts against the free accounts' budget.
  const admin = !!user && isAdminEmail(user.email);
  const payer = !admin && (await isPayer(userId, client));
  await client.spendLog.create({ data: { userId, costUsd, kind, payer, admin } });
}

/** Today's AI spend: accounts that haven't paid, paying customers, and admins' own use. */
export async function siteSpendToday(): Promise<{ free: number; paid: number; admin: number; total: number }> {
  const rows = await db.spendLog.groupBy({ by: ["payer", "admin"], where: { createdAt: { gte: startOfToday() } }, _sum: { costUsd: true } });
  const sum = (pick: (r: (typeof rows)[number]) => boolean) => rows.filter(pick).reduce((s, r) => s + (r._sum.costUsd ?? 0), 0);
  const free = sum((r) => !r.payer && !r.admin);
  const paid = sum((r) => r.payer && !r.admin);
  const admin = sum((r) => r.admin);
  return { free, paid, admin, total: free + paid + admin };
}


/** What free accounts' unfinished work may still cost, all together. */
export async function freeReservedUsd(): Promise<number> {
  const held = await heldByUser();
  if (!held.size) return 0;
  const users = await db.user.findMany({ where: { id: { in: [...held.keys()] } }, select: { id: true, email: true } });
  let reserved = 0;
  for (const u of users) if (!isAdminEmail(u.email) && !(await isPayer(u.id))) reserved += held.get(u.id) ?? 0;
  return reserved;
}

/** Free accounts' spend today plus what their unfinished work may still cost. */
export async function freeCommittedToday(): Promise<number> {
  const [{ free }, reserved] = await Promise.all([siteSpendToday(), freeReservedUsd()]);
  return free + reserved;
}

/** True once free accounts together have spent (or set aside) today's FREE_DAILY_BUDGET_USD. */
export async function freeBudgetUsedUp(): Promise<boolean> {
  return (await freeCommittedToday()) >= getConfig().FREE_DAILY_BUDGET_USD;
}

/**
 * Null when this account may start work estimated at `estimateUsd` under the site's budget
 * for free accounts, else a friendly message. Paying customers and admins are never held up.
 */
export async function freeBudgetProblem(user: { id: string; email: string }, estimateUsd: number): Promise<string | null> {
  if (isAdminEmail(user.email) || (await isPayer(user.id))) return null;
  if ((await freeCommittedToday()) + Math.max(estimateUsd, 0) <= getConfig().FREE_DAILY_BUDGET_USD) return null;
  return "StoryStar is very busy today, so new free books and pictures are paused until tomorrow. Everything you've made is safe. Please come back tomorrow.";
}
