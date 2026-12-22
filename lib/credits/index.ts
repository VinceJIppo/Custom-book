/**
 * Usage credits (US dollars).
 *
 * - Every new account starts with CREDIT_SIGNUP_USD; every printed book bought
 *   adds CREDIT_PER_BOOK_USD; parents can buy packs any time.
 * - Every Claude and Gemini call is charged at its actual recorded cost.
 * - Each grant is a lot that expires CREDIT_EXPIRY_MONTHS after it's added.
 *   Usage draws from the lot that expires soonest.
 * - Usage that runs past the balance (a job already in flight) becomes a
 *   "deficit" lot, paid off by the next grant. New work is blocked while the
 *   balance can't cover its estimate. Admins are charged but never blocked.
 * - At checkout, credits can pay toward a book as long as CREDIT_REDEEM_KEEP_USD stays.
 */
import { cache } from "react";
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { isAdminEmail } from "../admin";
import { log } from "../log";
import { wasDeletedBefore } from "../accounts/deleted";
import { paymentsGiveCredits } from "../payments/realMoney";
import { isApproved } from "../accounts/mode";
import { inboxHadEarlierAccount } from "../accounts/signupLog";
import { freeBudgetProblem, logSpend } from "../cost/siteBudget";
import { heldUsd } from "./hold";

type Tx = Prisma.TransactionClient;
const DEFICIT_EXPIRY = new Date("9999-12-31T00:00:00Z");
const round = (n: number) => Math.round(n * 1e6) / 1e6;

export function creditsEnabled() {
  return getConfig().CREDITS_ENABLED;
}

export function expiryFrom(date: Date) {
  const d = new Date(date);
  d.setMonth(d.getMonth() + getConfig().CREDIT_EXPIRY_MONTHS);
  return d;
}

export function creditPacks(): number[] {
  return getConfig()
    .CREDIT_PACKS_USD.split(",")
    .map((x) => Number(x.trim()))
    .filter((n) => Number.isFinite(n) && n >= 1 && n <= 500);
}

/**
 * Adds a lot. Idempotent per sourceKey. Pays off any deficit first.
 * Returns false when this grant was already made.
 */
export async function grantCredits(
  userId: string,
  amountUsd: number,
  kind: "signup" | "order" | "purchase" | "admin" | "refund",
  opts: { sourceKey?: string; note?: string; orderId?: string } = {},
  tx?: Tx,
): Promise<boolean> {
  const run = async (t: Tx) => {
    if (opts.sourceKey && (await t.creditLot.findUnique({ where: { sourceKey: opts.sourceKey } }))) return false;
    let left = round(amountUsd);
    const deficit = await t.creditLot.findFirst({ where: { userId, kind: "deficit", remainingUsd: { lt: 0 } } });
    if (deficit) {
      const pay = Math.min(left, -deficit.remainingUsd);
      await t.creditLot.update({ where: { id: deficit.id }, data: { remainingUsd: round(deficit.remainingUsd + pay) } });
      left = round(left - pay);
    }
    await t.creditLot.create({ data: { userId, kind, amountUsd: round(amountUsd), remainingUsd: left, expiresAt: expiryFrom(new Date()), sourceKey: opts.sourceKey, note: opts.note } });
    await t.creditEntry.create({ data: { userId, kind: "grant", amountUsd: round(amountUsd), orderId: opts.orderId, note: opts.note ?? kind } });
    return true;
  };
  return tx ? run(tx) : db.$transaction(run);
}

/** Every account gets its starting credits once (also for accounts made before credits existed). */
export async function ensureSignupCredits(userId: string) {
  if (!creditsEnabled()) return;
  const amount = getConfig().CREDIT_SIGNUP_USD;
  if (amount <= 0) return;
  // Already given (the usual case): one quick lookup.
  if (await db.creditLot.findUnique({ where: { sourceKey: `signup:${userId}` }, select: { id: true } })) return;
  const u = await db.user.findUnique({ where: { id: userId }, select: { approval: true, email: true, deletedAt: true } });
  if (!u || u.deletedAt) return;
  // Accounts waiting for approval get their welcome credits when they're approved; blocked ones never.
  if (!isApproved(u)) return;
  // Welcome credits are once per email: not again after deleting an account and signing up anew,
  if (await wasDeletedBefore(u.email)) return;
  // and once per inbox: not for a Gmail dot or "+tag" copy of an account that came first.
  if (!isAdminEmail(u.email) && (await inboxHadEarlierAccount(userId, u.email))) return;
  try {
    await grantCredits(userId, amount, "signup", { sourceKey: `signup:${userId}`, note: "Welcome credits" });
  } catch (err) {
    // Two requests at once: the unique sourceKey lets only one through.
    if (!/Unique constraint/i.test(String(err))) throw err;
  }
}

/**
 * The history note for credits that ran out. It names the moment they came (not a day), so the
 * Credits page can write that day in the viewer's own time zone, like every other date there.
 */
export const expiredNote = (createdAt: Date) => `Credits from ${createdAt.toISOString()} expired`;
const EXPIRED_NOTE = /^Credits from (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) expired$/;

/**
 * When the credits in an expiredNote came, or null. An older note names only a day ("Credits from
 * 2026-12-14 expired", the server's UTC day): that one is shown as it was written.
 */
export function expiredNoteFrom(note: string | null | undefined): Date | null {
  const m = EXPIRED_NOTE.exec(note ?? "");
  const d = m ? new Date(m[1]) : null;
  return d && Number.isFinite(d.getTime()) ? d : null;
}

/** Records lots that have expired since the last look (once each), so history shows them. */
async function settleExpired(userId: string, now = new Date()) {
  const expired = await db.creditLot.findMany({ where: { userId, kind: { not: "deficit" }, expiresAt: { lte: now }, remainingUsd: { gt: 0 } } });
  for (const lot of expired) {
    const r = await db.creditLot.updateMany({ where: { id: lot.id, remainingUsd: lot.remainingUsd }, data: { remainingUsd: 0 } });
    if (r.count) await db.creditEntry.create({ data: { userId, kind: "expire", amountUsd: -lot.remainingUsd, note: expiredNote(lot.createdAt) } });
  }
}

export interface CreditSummary {
  enabled: boolean;
  balanceUsd: number;
  /** Lots with money left, soonest to expire first. */
  lots: Array<{ id: string; kind: string; remainingUsd: number; amountUsd: number; expiresAt: Date; createdAt: Date }>;
  /** Credits expiring within 30 days. */
  expiringSoonUsd: number;
  nextExpiry: Date | null;
  /** The most that can go toward a book at checkout right now. */
  redeemableUsd: number;
}

/**
 * The account's credits now. Shared within one page's render (React cache): the header's balance
 * (app/layout.tsx) and the page's own look (home, cart, order, account and credits pages) are one
 * set of lookups. Outside a render (actions, routes, the worker) each call reads afresh.
 */
export const getCredits = cache(async function getCredits(userId: string): Promise<CreditSummary> {
  if (!creditsEnabled()) return { enabled: false, balanceUsd: 0, lots: [], expiringSoonUsd: 0, nextExpiry: null, redeemableUsd: 0 };
  await ensureSignupCredits(userId);
  const now = new Date();
  await settleExpired(userId, now);
  const lots = await db.creditLot.findMany({ where: { userId, OR: [{ remainingUsd: { not: 0 } }], expiresAt: { gt: now } }, orderBy: { expiresAt: "asc" } });
  const balanceUsd = round(lots.reduce((s, l) => s + l.remainingUsd, 0));
  const soon = new Date(now.getTime() + 30 * 86400_000);
  const positive = lots.filter((l) => l.remainingUsd > 0);
  return {
    enabled: true,
    balanceUsd,
    lots: positive.map((l) => ({ id: l.id, kind: l.kind, remainingUsd: l.remainingUsd, amountUsd: l.amountUsd, expiresAt: l.expiresAt, createdAt: l.createdAt })),
    expiringSoonUsd: round(positive.filter((l) => l.expiresAt <= soon).reduce((s, l) => s + l.remainingUsd, 0)),
    nextExpiry: positive[0]?.expiresAt ?? null,
    redeemableUsd: Math.max(0, Math.floor((balanceUsd - getConfig().CREDIT_REDEEM_KEEP_USD) * 100) / 100),
  };
});

/** Takes an amount from the balance, soonest-expiring credits first; anything left over becomes a deficit. */
async function debit(t: Tx, userId: string, amountUsd: number, now = new Date()) {
  let left = round(amountUsd);
  const lots = await t.creditLot.findMany({ where: { userId, kind: { not: "deficit" }, remainingUsd: { gt: 0 }, expiresAt: { gt: now } }, orderBy: { expiresAt: "asc" } });
  for (const lot of lots) {
    if (left <= 0) break;
    const take = Math.min(left, lot.remainingUsd);
    await t.creditLot.update({ where: { id: lot.id }, data: { remainingUsd: round(lot.remainingUsd - take) } });
    left = round(left - take);
  }
  if (left > 0) {
    const deficit = await t.creditLot.findFirst({ where: { userId, kind: "deficit" } });
    if (deficit) await t.creditLot.update({ where: { id: deficit.id }, data: { remainingUsd: round(deficit.remainingUsd - left) } });
    else await t.creditLot.create({ data: { userId, kind: "deficit", amountUsd: 0, remainingUsd: -left, expiresAt: DEFICIT_EXPIRY, note: "Usage past the balance" } });
  }
}

/** Charges the actual cost of API calls (a finished or failed job, or an inline call). */
export async function chargeUsage(userId: string, costUsd: number, opts: { bookId?: string | null; jobId?: string; note: string }, tx?: Tx) {
  if (!(costUsd > 0)) return;
  // Every cost goes in the spend log, credits on or off (daily caps, the site budget, alerts).
  try {
    await logSpend(userId, costUsd, opts.note, tx);
  } catch (err) {
    log.error("Could not log spend", { userId, costUsd, err: String(err) });
  }
  if (!creditsEnabled()) return;
  // A brand-new account's welcome credits are in place before its first charge.
  if (!tx) await ensureSignupCredits(userId);
  const run = async (t: Tx) => {
    await debit(t, userId, costUsd);
    await t.creditEntry.create({ data: { userId, kind: "usage", amountUsd: -round(costUsd), bookId: opts.bookId ?? undefined, jobId: opts.jobId, note: opts.note } });
  };
  try {
    if (tx) await run(tx);
    else await db.$transaction(run);
  } catch (err) {
    // Never lose the work because of bookkeeping; the cost is still on the job row.
    log.error("Could not charge credits", { userId, costUsd, err: String(err) });
  }
}

/**
 * Null when the user can start work estimated at `estimateUsd`, else a friendly
 * message. Admins are never blocked.
 */
export async function creditProblem(userId: string, estimateUsd: number): Promise<string | null> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, email: true, approval: true } });
  if (!user || isAdminEmail(user.email)) return null;
  if (!isApproved(user)) {
    return user.approval === "rejected" ? "This account can't make new books. If you think that's a mistake, please contact us." : "Your account is waiting for approval. We'll email you as soon as it's ready.";
  }
  // The site's daily budget for accounts that haven't paid (applies with credits on or off).
  const budget = await freeBudgetProblem(user, estimateUsd);
  if (budget) return budget;
  if (!creditsEnabled()) return null;
  const [{ balanceUsd }, held] = await Promise.all([getCredits(userId), heldUsd(userId)]);
  const need = Math.max(estimateUsd, 0.01);
  // Work already under way has its credits set aside, so it can't all start on the same balance.
  if (balanceUsd - held >= need) return null;
  const more = paymentsGiveCredits(user.email) ? " Add credits on the Credits page to continue." : "";
  if (held > 0 && balanceUsd >= need) {
    return `About $${held.toFixed(2)} of your credits is set aside for work that's still being made. Please wait for it to finish, then try again.${more}`;
  }
  return balanceUsd <= 0
    ? `You're out of credits.${more || " Thanks for trying StoryStar!"}`
    : `This needs about $${need.toFixed(2)} of credits and you have $${balanceUsd.toFixed(2)}.${more}`;
}

/** Takes credits applied at checkout once the order is paid (idempotent per order). */
export async function redeemForOrder(userId: string, orderId: string, cents: number, tx: Tx) {
  if (cents <= 0) return;
  if (await tx.creditEntry.findFirst({ where: { orderId, kind: "redeem" } })) return;
  await debit(tx, userId, cents / 100);
  await tx.creditEntry.create({ data: { userId, kind: "redeem", amountUsd: -cents / 100, orderId, note: "Used toward a printed book" } });
}

/** A paid book order: add the credit that comes with every book in it (`books` counts every copy), once per order. */
export async function rewardForOrder(userId: string, orderId: string, tx: Tx, books = 1) {
  const amount = Math.round(getConfig().CREDIT_PER_BOOK_USD * Math.max(1, Math.floor(books)) * 100) / 100;
  if (!creditsEnabled() || amount <= 0) return;
  // A test-card order isn't a real purchase, so it earns nothing (admins testing the shop excepted).
  const buyer = await tx.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!buyer || !paymentsGiveCredits(buyer.email)) return;
  await grantCredits(userId, amount, "order", { sourceKey: `order:${orderId}`, orderId, note: books > 1 ? `Thanks for ordering ${Math.floor(books)} books` : "Thanks for ordering a book" }, tx);
}

/** Shown in the credit history when a chargeback on a book order takes its credits back. */
export const CHARGEBACK_REWARD_NOTE = "Order charged back: book credits removed";

/**
 * Takes back what's left of an order's own credits (the ones the book came with). Call it once
 * per refund or chargeback, inside the transaction that marks the order: the lot is emptied.
 */
export async function takeBackOrderReward(userId: string, orderId: string, note: string, tx: Tx) {
  // The book credits, and the ones given back when a chargeback on the order was won.
  const lots = await tx.creditLot.findMany({ where: { sourceKey: { in: [`order:${orderId}`, `order-restored:${orderId}`] }, remainingUsd: { gt: 0 } } });
  for (const lot of lots) {
    await tx.creditLot.update({ where: { id: lot.id }, data: { remainingUsd: 0 } });
    await tx.creditEntry.create({ data: { userId, kind: "refund", amountUsd: -lot.remainingUsd, orderId, note } });
  }
}

/**
 * A chargeback on a book order closed in our favor: the book's own credits it took back come
 * back (once), as a new batch that pays off any deficit first.
 */
export async function restoreOrderReward(userId: string, orderId: string, tx: Tx) {
  const taken = await tx.creditEntry.findMany({ where: { userId, orderId, kind: "refund", note: CHARGEBACK_REWARD_NOTE }, select: { amountUsd: true } });
  const amount = -taken.reduce((s, e) => s + e.amountUsd, 0);
  if (amount > 0) await grantCredits(userId, amount, "order", { sourceKey: `order-restored:${orderId}`, orderId, note: "Payment dispute closed: book credits returned" }, tx);
}

/** A refunded order: give back credits used on it, and take back the unspent part of its reward. */
export async function reverseOrderCredits(userId: string, orderId: string) {
  if (!creditsEnabled()) return;
  await db.$transaction(async (tx) => {
    await takeBackOrderReward(userId, orderId, "Order refunded: book credits removed", tx);
    const used = await tx.creditEntry.findFirst({ where: { orderId, kind: "redeem" } });
    if (used) await grantCredits(userId, -used.amountUsd, "refund", { sourceKey: `refund:${orderId}`, orderId, note: "Order refunded: credits returned" }, tx);
  });
}

export async function creditHistory(userId: string, take = 60) {
  return db.creditEntry.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take });
}

/** Credits used by one book so far. */
export async function bookCreditUse(userId: string, bookId: string) {
  const r = await db.creditEntry.aggregate({ where: { userId, bookId, kind: "usage" }, _sum: { amountUsd: true } });
  return round(-(r._sum.amountUsd ?? 0));
}
