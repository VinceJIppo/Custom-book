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
 * The payments that count as real money, for paying status (isPayer) and the admin customer
 * list. On the live site only payments the provider marked live count (never an old
 * test-card order), and never an order or pack that was refunded or charged back.
 *
 * An order paid fully with credits counts only while the account also has a card payment (a book
 * or a pack) that still stands. Otherwise a pack or card book later charged back would leave
 * behind the books its credits paid for, still counting: the bank returns the money, and the
 * account would keep its paying status for free. `orders` counts printed books only.
 */
export async function paidCounts(userId: string, client: Prisma.TransactionClient = db) {
  const paidOrder = { userId, paidAt: { not: null }, status: { notIn: REVERSED_STATUSES }, ...countedPayments() };
  const [cardOrders, creditOrders, packs] = await Promise.all([
    client.order.count({ where: { ...paidOrder, paymentProvider: { not: "credits" } } }),
    client.order.count({ where: { ...paidOrder, paymentProvider: "credits" } }),
    client.creditPurchase.count({ where: { userId, status: "paid", ...countedPayments() } }),
  ]);
  return tally(cardOrders, creditOrders, packs);
}

export type PaidCounts = { payer: boolean; orders: number };

/** Paying status and printed books from the counts (the rules are explained at paidCounts). */
function tally(cardOrders: number, creditOrders: number, packs: number): PaidCounts {
  const payer = cardOrders + packs > 0;
  return { payer, orders: cardOrders + (payer ? creditOrders : 0) };
}

/**
 * paidCounts for many accounts at once (the admin customer list): two grouped queries whatever the
 * number of accounts, with the same answer paidCounts gives for each. Every id asked for is in the map.
 */
export async function paidCountsFor(userIds: string[], client: Prisma.TransactionClient = db): Promise<Map<string, PaidCounts>> {
  const ids = [...new Set(userIds)];
  const counted = new Map(ids.map((id) => [id, { card: 0, credit: 0, packs: 0 }]));
  if (ids.length) {
    const [orders, packs] = await Promise.all([
      client.order.groupBy({ by: ["userId", "paymentProvider"], where: { userId: { in: ids }, paidAt: { not: null }, status: { notIn: REVERSED_STATUSES }, ...countedPayments() }, _count: { _all: true } }),
      client.creditPurchase.groupBy({ by: ["userId"], where: { userId: { in: ids }, status: "paid", ...countedPayments() }, _count: { _all: true } }),
    ]);
    for (const o of orders) {
      const c = counted.get(o.userId);
      if (!c) continue;
      if (o.paymentProvider === "credits") c.credit += o._count._all;
      else c.card += o._count._all;
    }
    for (const p of packs) {
      const c = counted.get(p.userId);
      if (c) c.packs += p._count._all;
    }
  }
  return new Map([...counted].map(([id, c]) => [id, tally(c.card, c.credit, c.packs)]));
}

/** Forgets one account's cached answer (after a refund or chargeback changes it). */
export function forgetPayer(userId: string) {
  cache.delete(userId);
}

/** For tests. */
export function resetPayerCache() {
  cache.clear();
}
