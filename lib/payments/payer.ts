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
  // On the live site only payments the provider marked live count (never an old test-card
  // order), and never an order that was refunded or charged back.
  const [orders, packs] = await Promise.all([
    client.order.count({ where: { userId, paidAt: { not: null }, status: { notIn: REVERSED_STATUSES }, ...countedPayments() } }),
    client.creditPurchase.count({ where: { userId, status: "paid", ...countedPayments() } }),
  ]);
  const payer = orders + packs > 0;
  cache.set(userId, { payer, at: Date.now() });
  return payer;
}

/** Forgets one account's cached answer (after a refund or chargeback changes it). */
export function forgetPayer(userId: string) {
  cache.delete(userId);
}

/** For tests. */
export function resetPayerCache() {
  cache.clear();
}
