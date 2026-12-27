/**
 * Whether an account has paid real money: a printed book. Free accounts are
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

export type PaidCounts = { payer: boolean; orders: number };
const NOT_PAID: PaidCounts = { payer: false, orders: 0 };

/**
 * The printed books an account really paid for, and whether that makes it a paying customer. On the
 * live site only payments the provider marked live count (never an old test-card order), and never an
 * order that was refunded or charged back.
 */
export async function paidCounts(userId: string, client: Prisma.TransactionClient = db): Promise<PaidCounts> {
  return (await paidCountsFor([userId], client)).get(userId) ?? NOT_PAID;
}

/** paidCounts for many accounts at once (the admin customer list): one grouped query. Every id asked for is in the map. */
export async function paidCountsFor(userIds: string[], client: Prisma.TransactionClient = db): Promise<Map<string, PaidCounts>> {
  const ids = [...new Set(userIds)];
  const counted = new Map<string, PaidCounts>(ids.map((id) => [id, NOT_PAID]));
  if (!ids.length) return counted;
  // Orders once paid with account credits took no money.
  const orders = await client.order.groupBy({ by: ["userId"], where: { userId: { in: ids }, paidAt: { not: null }, status: { notIn: REVERSED_STATUSES }, paymentProvider: { not: "credits" }, ...countedPayments() }, _count: { _all: true } });
  for (const o of orders) counted.set(o.userId, { payer: true, orders: o._count._all });
  return counted;
}

/** Forgets one account's cached answer (after a refund or chargeback changes it). */
export function forgetPayer(userId: string) {
  cache.delete(userId);
}

/** For tests. */
export function resetPayerCache() {
  cache.clear();
}
