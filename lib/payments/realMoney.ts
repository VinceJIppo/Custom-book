/**
 * Whether checkout takes real money. Until it does (Stripe in test mode, or the offline mock),
 * anyone can "pay" with a test card, so payments must not turn into credits or count as a
 * paying customer, except for admins testing the shop and outside production.
 */
import { getConfig } from "../config";
import { isAdminEmail } from "../admin";
import { paymentProviderChoice } from "../providers/registry";
import { isLiveStripeKey } from "../providers/stripe/keys";

/** Stripe with a live key, and live orders switched on. */
export function paymentsAreReal(): boolean {
  const c = getConfig();
  return paymentProviderChoice() === "stripe" && c.ALLOW_LIVE_ORDERS && isLiveStripeKey(c.STRIPE_SECRET_KEY);
}

/** Whether a payment made now by this person may add credits (packs, or the reward for a printed book). */
export function paymentsGiveCredits(email: string): boolean {
  return paymentsAreReal() || isAdminEmail(email) || getConfig().NODE_ENV !== "production";
}

/**
 * Whether a printed book ordered now can move this site's accounts up a level. That needs a
 * payment that counts (see countedPayments): on the live site only once checkout takes real
 * money. Elsewhere every payment counts, so the level copy is shown there too.
 *
 * It's one answer for the whole site, so the level copy is worded for the usual case, a book
 * paid at least partly by card. A book paid fully with credits counts only while the account has
 * a card payment that still stands, a book or a pack (see paidCounts). Checkout keeps
 * CREDIT_REDEEM_KEEP_USD in the account (by default the same as the welcome credits), so for an
 * account that never paid only a large goodwill grant from an admin could pay for such a book:
 * accepted, not worded for.
 */
export function ordersRaiseLevels(): boolean {
  return paymentsAreReal() || getConfig().NODE_ENV !== "production";
}

/**
 * The paid orders and packs that count as real money for paying status and account levels (a
 * Prisma filter to spread into a count). On the live site only payments the provider marked
 * live, so test-card payments made before the switch to real money never count. Elsewhere every
 * payment counts, so paying customers can be tried locally with a test card (the same exception
 * paymentsGiveCredits makes).
 */
export function countedPayments(): { live?: true } {
  return getConfig().NODE_ENV === "production" ? { live: true } : {};
}
