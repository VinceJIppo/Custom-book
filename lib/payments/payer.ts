/**
 * Whether an account has paid real money: a printed book or a credit pack. Free accounts are
 * the ones a script can make for nothing, so the site's free budget, the stricter retry limit
 * and "one at a time" rules apply to them only. Test-card payments never count on the live site.
 */
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { countedPayments, paymentsAreReal } from "./realMoney";
import { REVERSED_STATUSES } from "../orders/status";

const cache = new Map<string, { payer: boolean; at: number }>();
const CACHE_MS = 60_000;

export async function isPayer(userId: string | null | undefined, client: Prisma.TransactionClient = db): Promise<boolean> {
  if (!userId) return false;
  // Until checkout takes real money, nobody on the live site has really paid.
  if (getConfig().NODE_ENV === "production" && !paymentsAreReal()) return false;
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.payer;
  const payer = (await paidCounts(userId, client)).payer;
  cache.set(userId, { payer, at: Date.now() });
  return payer;
}

/**
 * The payments that count as real money, for paying status (isPayer) and account levels
 * (getAllowance). On the live site only payments the provider marked live count (never an old
 * test-card order), and never an order or pack that was refunded or charged back.
 *
 * An order paid fully with credits counts only while the account also has a card payment (a book
 * or a pack) that still stands. Otherwise a pack or card book later charged back would leave
 * behind the books its credits paid for, still counting: the bank returns the money, and the
 * account would keep its paying status and level for free. Packs never raise a level.
 */
export async function paidCounts(userId: string, client: Prisma.TransactionClient = db) {
  const paidOrder = { userId, paidAt: { not: null }, status: { notIn: REVERSED_STATUSES }, ...countedPayments() };
  const [cardOrders, creditOrders, packs] = await Promise.all([
    client.order.count({ where: { ...paidOrder, paymentProvider: { not: "credits" } } }),
    client.order.count({ where: { ...paidOrder, paymentProvider: "credits" } }),
    client.creditPurchase.count({ where: { userId, status: "paid", ...countedPayments() } }),
  ]);
  const payer = cardOrders + packs > 0;
  return { payer, orders: cardOrders + (payer ? creditOrders : 0) };
}

/** Forgets one account's cached answer (after a refund or chargeback changes it). */
export function forgetPayer(userId: string) {
  cache.delete(userId);
}

/** For tests. */
export function resetPayerCache() {
  cache.clear();
}
