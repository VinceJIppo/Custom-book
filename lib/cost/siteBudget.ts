/**
 * The site-wide AI budget for free accounts, and the spend log behind it and the alerts.
 *
 * Every charged cost is also written to SpendLog, which is never deleted with an account,
 * child or book, and is dated when the cost was charged. So deleting things can't reset the
 * daily numbers, and a retried job's cost counts on the day it was spent. The budget also
 * counts what free accounts' unfinished work may still cost (lib/spending/hold.ts), so many
 * books started at once can't all fit under it.
 */
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { isHouseAccount } from "../samples/account";
import { isPayer } from "../payments/payer";
import { heldByUser } from "../spending/hold";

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
  // An admin's own testing and the sample books never count against the free accounts' budget.
  const admin = !!user && isHouseAccount(user.email);
  const payer = !admin && (await isPayer(userId, client));
  await client.spendLog.create({ data: { userId, costUsd, kind, payer, admin } });
}

/** Today's AI spend: accounts that haven't paid, paying customers, and admins' own use (the sample books too). */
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
  for (const u of users) if (!isHouseAccount(u.email) && !(await isPayer(u.id))) reserved += held.get(u.id) ?? 0;
  return reserved;
}

/** Free accounts' spend today plus what their unfinished work may still cost. */
export async function freeCommittedToday(): Promise<number> {
  const [{ free }, reserved] = await Promise.all([siteSpendToday(), freeReservedUsd()]);
  return free + reserved;
}

/**
 * freeCommittedToday reads every job and every book being made, site-wide, and it is asked on every
 * free start and before every free AI job the worker runs. So its answer is reused for
 * FREE_BUDGET_CACHE_SECONDS, with every estimate freeBudgetProblem let through since added on top
 * (work this process started, or a paid check it made, that the reused answer can't know about).
 * Within NEAR_BUDGET_SHARE of the budget every check reads it afresh: the last check before a book is
 * saved (inside withSiteLock), so books started together near the end of the day's budget still
 * can't all fit under it; the checks of work started without that lock (a character drawing, a
 * photo check); and the worker's, so a stale answer never holds a book's pictures until tomorrow.
 */
export const NEAR_BUDGET_SHARE = 0.2;
let committed: { usd: number; at: number; day: string; config: object } | null = null;
let reading: Promise<number> | null = null;
// Estimates freeBudgetProblem let through, with when. A fresh look keeps those let through after it
// started: its reads may have been made before that work was saved.
let setAside: Array<{ at: number; usd: number }> = [];
const setAsideUsd = () => setAside.reduce((s, a) => s + a.usd, 0);

/** A fresh look, shared by callers that ask at the same moment. */
function readCommitted(): Promise<number> {
  const startedAt = Date.now();
  reading ??= freeCommittedToday()
    .then((usd) => {
      committed = { usd, at: Date.now(), day: serverDay(new Date()), config: getConfig() };
      setAside = setAside.filter((a) => a.at >= startedAt);
      return usd + setAsideUsd();
    })
    .finally(() => (reading = null));
  return reading;
}

/** The reused answer while it is recent, from today and from the same settings, else a fresh one. */
async function committedSoon(): Promise<{ usd: number; fresh: boolean }> {
  const c = committed;
  const cfg = getConfig();
  if (c && c.config === cfg && Date.now() - c.at < cfg.FREE_BUDGET_CACHE_SECONDS * 1000 && c.day === serverDay(new Date())) return { usd: c.usd + setAsideUsd(), fresh: false };
  return { usd: await readCommitted(), fresh: true };
}

/** Near the budget, an answer that wasn't just read is read again. */
async function committedFor(estimateUsd: number): Promise<number> {
  const soon = await committedSoon();
  if (soon.fresh || soon.usd + estimateUsd <= getConfig().FREE_DAILY_BUDGET_USD * (1 - NEAR_BUDGET_SHARE)) return soon.usd;
  return readCommitted();
}

/** Forgets the reused answer (tests, and anything that must see the very latest). */
export function forgetFreeBudget() {
  committed = null;
  setAside = [];
}

/** True once free accounts together have spent (or set aside) today's FREE_DAILY_BUDGET_USD. */
export async function freeBudgetUsedUp(): Promise<boolean> {
  return (await committedFor(0)) >= getConfig().FREE_DAILY_BUDGET_USD;
}

/**
 * Null when this account may start work estimated at `estimateUsd` under the site's budget
 * for free accounts, else a friendly message. Paying customers and admins are never held up.
 */
export async function freeBudgetProblem(user: { id: string; email: string }, estimateUsd: number): Promise<string | null> {
  if (isHouseAccount(user.email) || (await isPayer(user.id))) return null;
  const estimate = Math.max(estimateUsd, 0);
  if ((await committedFor(estimate)) + estimate <= getConfig().FREE_DAILY_BUDGET_USD) {
    // The caller starts this work next: later reused answers count it until a fresh look that started after it.
    if (estimate > 0) setAside.push({ at: Date.now(), usd: estimate });
    return null;
  }
  return "StoryStar is very busy today, so new free drawings are paused until tomorrow. Everything you've made is safe. Please come back tomorrow.";
}
