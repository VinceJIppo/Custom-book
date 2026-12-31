/**
 * What the order page says about paying. With Stripe, everyone sees the same line whether its key is
 * live or a test key; only admins are told when Stripe is in test mode (the same live-key check as
 * lib/payments/realMoney.ts). The offline mock checkout says what it is.
 */
import { getConfig } from "../config";
import { isAdminEmail } from "../admin";
import { paymentProviderChoice } from "../providers/registry";
import { isLiveStripeKey } from "../providers/stripe/keys";
import { livePrinter } from "./realMoney";

export const STRIPE_PAYMENT_LINE = "Payment: secure checkout by Stripe.";
export const MOCK_PAYMENT_LINE = "Payment: test checkout (no card needed).";
export const STRIPE_TEST_MODE_NOTE = "Stripe is in test mode, so only test cards work and nothing is charged.";

/** The printer doesn't know a test card was used. */
export const STRIPE_TEST_LIVE_PRINTER_NOTE = "Stripe is in test mode, so no card is charged. The printer is live: a book ordered here is really printed, and Lulu bills you for it.";

export function paymentNote(email: string): { line: string; adminNote: string | null } {
  if (paymentProviderChoice() !== "stripe") return { line: MOCK_PAYMENT_LINE, adminNote: null };
  const testKey = !isLiveStripeKey(getConfig().STRIPE_SECRET_KEY);
  return { line: STRIPE_PAYMENT_LINE, adminNote: testKey && isAdminEmail(email) ? (livePrinter() ? STRIPE_TEST_LIVE_PRINTER_NOTE : STRIPE_TEST_MODE_NOTE) : null };
}
