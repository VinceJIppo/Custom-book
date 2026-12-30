/**
 * Whether checkout takes real money. Until it does (Stripe in test mode, or the offline mock),
 * anyone can "pay" with a test card, so payments must not buy a book or count as a
 * paying customer, except for admins testing the shop and outside production.
 */
import type { Prisma } from "@prisma/client";
import { getConfig } from "../config";
import { isAdminEmail } from "../admin";
import { COUPON_PAYMENT, type CouponTerms } from "../coupons/rules";
import { paymentProviderChoice, printProviderChoice } from "../providers/registry";
import { isLiveStripeKey } from "../providers/stripe/keys";

/** Stripe with a live key, and live orders switched on. */
export function paymentsAreReal(): boolean {
  const c = getConfig();
  return paymentProviderChoice() === "stripe" && c.ALLOW_LIVE_ORDERS && isLiveStripeKey(c.STRIPE_SECRET_KEY);
}

/** Whether a payment made now by this person really buys something (a book to be made). */
export function paymentsCount(email: string): boolean {
  return paymentsAreReal() || isAdminEmail(email) || getConfig().NODE_ENV !== "production";
}

/**
 * Whether an order of this many copies could go through now. Until checkout takes real money a test card
 * must never pay for a book on the live site, so only an admin buys, or someone whose coupon may cover it all.
 */
export function orderingOpen(email: string, coupon: CouponTerms | null, copies = 1): boolean {
  // A test order costs nothing and never goes to the printer.
  if (coupon?.kind === "test") return true;
  return paymentsCount(email) || (!!coupon && printsForReal() && (coupon.kind === "amount" || (coupon.kind === "book" && coupon.shipping && copies === 1)));
}

/**
 * Whether what the printer is sent gets printed. On the live site that takes Lulu itself, never its
 * sandbox or the offline printer: an order that a coupon pays for would otherwise never arrive.
 */
export const printsForReal = (): boolean => getConfig().NODE_ENV !== "production" || livePrinter();

/** Lulu itself, with live orders switched on: what it is sent is printed and billed, however the order was paid. */
export function livePrinter(): boolean {
  const c = getConfig();
  return printProviderChoice() === "lulu" && c.ALLOW_LIVE_ORDERS && !c.LULU_API_BASE.includes("sandbox");
}

/**
 * The paid orders that count as bought (a Prisma filter to spread into a query). On the live site
 * only payments the provider marked live, so test-card payments made before the switch to real money
 * never count, and orders paid with a coupon, which only an admin gives out. Elsewhere every
 * payment counts, so paying customers can be tried locally with a test card (the same exception
 * paymentsCount makes).
 */
export function countedPayments(): Prisma.OrderWhereInput {
  return getConfig().NODE_ENV === "production" ? { AND: [{ OR: [{ live: true }, { paymentProvider: COUPON_PAYMENT }] }] } : {};
}
