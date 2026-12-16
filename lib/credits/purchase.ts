/**
 * Buying credit packs through the same payment provider as printed books
 * (Stripe Checkout, or the offline mock). Credits are added once, when the
 * payment is confirmed by the webhook or the return page.
 */
import { db } from "../db";
import { getConfig } from "../config";
import { log, errorMessage } from "../log";
import { getPaymentProvider } from "../providers/registry";
import type { PaymentEvent } from "../providers/payment/types";
import { creditPacks, grantCredits } from "./index";
import { paymentsGiveCredits } from "../payments/realMoney";
import { forgetPayer } from "../payments/payer";
import { ProviderAuthError } from "../providers/types";
import { alertSetupProblem } from "../adminMail";
import { isAdminEmail } from "../admin";

/** Shown to customers while checkout takes test payments only (they never see test-mode wording). */
export const PACKS_NOT_OPEN = "Credit packs aren't on sale yet.";

/** Pack statuses that a confirmed payment may still move to "paid". */
const PAYABLE = ["awaiting_payment", "expired"];

export type PurchaseResult = { ok: true; url: string } | { ok: false; message: string };

export async function startCreditPurchase(userId: string, amountUsd: number): Promise<PurchaseResult> {
  if (!getConfig().CREDITS_ENABLED) return { ok: false, message: "Credits aren't turned on." };
  if (!creditPacks().includes(amountUsd)) return { ok: false, message: "Choose one of the credit packs." };
  const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
  // A test card would otherwise buy unlimited free credits.
  if (!paymentsGiveCredits(user.email)) return { ok: false, message: PACKS_NOT_OPEN };
  const payment = getPaymentProvider();
  const priceCents = Math.round(amountUsd * 100);
  const purchase = await db.creditPurchase.create({ data: { userId, amountUsd, priceCents, paymentProvider: payment.name } });
  try {
    const appUrl = getConfig().APP_URL.replace(/\/$/, "");
    const session = await payment.createCheckout({
      orderId: `credits_${purchase.id}`,
      amountCents: priceCents,
      currency: "usd",
      productName: `StoryStar credits ($${amountUsd})`,
      description: `$${amountUsd} of credits for making picture books (they last ${getConfig().CREDIT_EXPIRY_MONTHS} months)`,
      customerEmail: user.email.endsWith(".local") ? undefined : user.email,
      successUrl: `${appUrl}/credits?session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${appUrl}/credits?cancelled=1`,
    });
    await db.creditPurchase.update({ where: { id: purchase.id }, data: { checkoutSessionId: session.id } });
    return { ok: true, url: session.url };
  } catch (err) {
    log.error("Could not start a credit purchase", { err: errorMessage(err) });
    await db.creditPurchase.updateMany({ where: { id: purchase.id }, data: { status: "expired" } });
    if (err instanceof ProviderAuthError) {
      // The site's own payment settings (see lib/adminMail.ts alertSetupProblem).
      await alertSetupProblem(errorMessage(err)).catch(() => undefined);
      return { ok: false, message: isAdminEmail(user.email) ? `Admin only: ${errorMessage(err)}` : "We can't take payments right now. We've been told and are fixing it. Please try again later." };
    }
    return { ok: false, message: "The payment page couldn't open. Please try again in a moment." };
  }
}

/** Confirms a credit purchase (safe to call many times): adds the credits once. */
export async function fulfillCreditPurchase(sessionId: string) {
  const purchase = await db.creditPurchase.findUnique({ where: { checkoutSessionId: sessionId } });
  // Only a pack still waiting (or expired before the payment cleared) can become paid: a
  // refunded or charged-back pack never counts as paid again, even if the return page is opened.
  if (!purchase || !PAYABLE.includes(purchase.status)) return purchase;
  const state = await getPaymentProvider().getCheckout(sessionId);
  if (state.status === "expired" && !state.paid) {
    await db.creditPurchase.updateMany({ where: { id: purchase.id, status: "awaiting_payment" }, data: { status: "expired" } });
    return db.creditPurchase.findUnique({ where: { id: purchase.id } });
  }
  if (!state.paid) return purchase;
  const buyer = await db.user.findUnique({ where: { id: purchase.userId }, select: { email: true } });
  await db.$transaction(async (tx) => {
    // `live` records whether real money was taken (only those packs count as paid on the live site).
    const r = await tx.creditPurchase.updateMany({ where: { id: purchase.id, status: { in: PAYABLE } }, data: { status: "paid", paidAt: new Date(), paymentRef: state.paymentRef, live: state.live === true } });
    // Test payments never become credits (a purchase started before that rule, or by a script).
    if (r.count === 1 && buyer && paymentsGiveCredits(buyer.email)) {
      await grantCredits(purchase.userId, purchase.amountUsd, "purchase", { sourceKey: `purchase:${purchase.id}`, note: `Bought $${purchase.amountUsd} of credits` }, tx);
    }
  });
  forgetPayer(purchase.userId);
  return db.creditPurchase.findUnique({ where: { id: purchase.id } });
}

/**
 * A credit pack refunded or charged back: what's left of its credits is removed (once, however
 * many times the event arrives), and the account stops counting as a paying customer.
 */
export async function reverseCreditPurchase(purchaseId: string, reason: "refunded" | "disputed") {
  const done = await db.$transaction(async (tx) => {
    const r = await tx.creditPurchase.updateMany({ where: { id: purchaseId, status: "paid" }, data: { status: reason } });
    if (r.count !== 1) return null;
    const purchase = await tx.creditPurchase.findUniqueOrThrow({ where: { id: purchaseId } });
    const lot = await tx.creditLot.findUnique({ where: { sourceKey: `purchase:${purchaseId}` } });
    if (lot && lot.remainingUsd > 0) {
      await tx.creditLot.update({ where: { id: lot.id }, data: { remainingUsd: 0 } });
      await tx.creditEntry.create({ data: { userId: purchase.userId, kind: "refund", amountUsd: -lot.remainingUsd, note: reason === "disputed" ? "Credit pack charged back: credits removed" : "Credit pack refunded: credits removed" } });
    }
    return purchase;
  });
  if (!done) return null;
  forgetPayer(done.userId);
  if (reason === "disputed") log.error("Chargeback opened on a credit pack: check it in the payment dashboard, and block the account if it's abuse", { purchaseId, userId: done.userId });
  return done;
}

/**
 * A chargeback on a credit pack closed. Won: the pack counts as paid again (and the account as a
 * paying customer). The credits removed when it was disputed aren't added back by themselves
 * (the amount left then isn't recorded against the pack): an admin can add them on /admin/users.
 * Lost: the pack simply stays disputed, which already counts for nothing.
 */
export async function closeCreditPurchaseDispute(purchaseId: string, won: boolean) {
  if (!won) return db.creditPurchase.findUnique({ where: { id: purchaseId } });
  const r = await db.creditPurchase.updateMany({ where: { id: purchaseId, status: "disputed" }, data: { status: "paid" } });
  const purchase = await db.creditPurchase.findUnique({ where: { id: purchaseId } });
  if (r.count === 1 && purchase) {
    forgetPayer(purchase.userId);
    log.warn("Chargeback won on a credit pack: it counts as paid again. Its credits removed at the chargeback weren't added back; add them on /admin/users if that's right", { purchaseId, userId: purchase.userId });
  }
  return purchase;
}

export async function handleCreditPurchaseEvent(event: PaymentEvent) {
  if (event.type === "payment.reversed" || event.type === "payment.dispute_closed") return null;
  if (event.type === "checkout.completed") return fulfillCreditPurchase(event.sessionId);
  if (event.type === "checkout.expired") await db.creditPurchase.updateMany({ where: { checkoutSessionId: event.sessionId, status: "awaiting_payment" }, data: { status: "expired" } });
  return null;
}
