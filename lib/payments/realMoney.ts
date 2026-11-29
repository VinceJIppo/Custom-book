/**
 * Whether checkout takes real money. Until it does (Stripe in test mode, or the offline mock),
 * anyone can "pay" with a test card, so payments must not turn into credits or count as a
 * paying customer, except for admins testing the shop and outside production.
 */
import { getConfig } from "../config";
import { isAdminEmail } from "../admin";
import { paymentProviderChoice } from "../providers/registry";

/** Stripe with a live key, and live orders switched on. */
export function paymentsAreReal(): boolean {
  const c = getConfig();
  return paymentProviderChoice() === "stripe" && c.ALLOW_LIVE_ORDERS && /^(sk|rk)_live_/.test(c.STRIPE_SECRET_KEY ?? "");
}

/** Whether a payment made now by this person may add credits (packs, or the reward for a printed book). */
export function paymentsGiveCredits(email: string): boolean {
  return paymentsAreReal() || isAdminEmail(email) || getConfig().NODE_ENV !== "production";
}
