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
 * The paid orders and packs that count as real money for paying status (a Prisma filter to
 * spread into a count). On the live site only payments the provider marked
 * live, so test-card payments made before the switch to real money never count. Elsewhere every
 * payment counts, so paying customers can be tried locally with a test card (the same exception
 * paymentsGiveCredits makes).
 */
export function countedPayments(): { live?: true } {
  return getConfig().NODE_ENV === "production" ? { live: true } : {};
}
