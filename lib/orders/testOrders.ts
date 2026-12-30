/**
 * Test orders: placed with a test coupon (nothing is printed: lib/providers/print/practice.ts), or with a
 * test card (the offline test checkout, or Stripe in test mode), so no real money was taken. An admin can delete one (deleteTestOrder) to clear what it leaves behind
 * once the site takes real orders: its print job lives at the printer's sandbox, so the worker's
 * status checks for it keep failing.
 *
 * What a test card is: the order isn't `live` (Stripe's own answer, recorded when it was paid) AND its
 * payment says so by itself: the offline checkout ("mock"), or a Stripe checkout made with test
 * keys (cs_test_). Stripe's payment ids (pi_) look the same in test and live mode, so they prove
 * nothing; an order paid fully with credits is refused, as credits can be bought with real money.
 */
import type { Order } from "@prisma/client";
import { COUPON_PAYMENT } from "../coupons/rules";
import { db } from "../db";
import { log } from "../log";
import { getStorage } from "../storage";
import { WITH_ITEMS } from "./items";
import type { Result } from "./service";
import { isTestOrder } from "./status";

type PaymentFields = Pick<Order, "provider" | "live" | "paymentProvider" | "checkoutSessionId" | "paymentRef">;

/** Stripe names a checkout made with test keys cs_test_ and one made with live keys cs_live_. */
const STRIPE_TEST_CHECKOUT = /^cs_test_/;
const STRIPE_LIVE_CHECKOUT = /^cs_live_/;
/** Ids only Stripe hands out (checkouts, payment intents, charges, payments): never on an offline test order. */
const STRIPE_ID = /^(cs|pi|ch|py)_/;

/** The order's printer jobs: sending it (order.submit) and its status checks (order.status). */
const ORDER_JOBS = ["order.submit", "order.status"];
/** Ids per delete, well under every database's limit on one query's values. */
const CHUNK = 500;

/** Thrown inside deleteTestOrder's transaction to undo it when one of the order's jobs started meanwhile. */
class OrderBusy extends Error {}

export const TEST_ORDER_MISSING = "Order not found. It may have been deleted already.";
export const TEST_ORDER_BUSY = "This order is being sent to the printer or checked right now. Try again in a minute.";

/** Why this order's payment isn't clearly a test (so it can't be deleted), or null when it is. */
export function testPaymentProblem(order: PaymentFields): string | null {
  if (isTestOrder(order) && !order.live) return null;
  if (order.live) return "This order took real money (a live payment), so it can't be deleted. Refund it instead if it won't be printed.";
  if (order.checkoutSessionId && STRIPE_LIVE_CHECKOUT.test(order.checkoutSessionId)) return "This order was placed through Stripe with live keys, so it can't be deleted.";
  if (order.paymentProvider === "mock") {
    if ([order.checkoutSessionId, order.paymentRef].some((id) => id && STRIPE_ID.test(id))) return "This order has a Stripe payment id, so it isn't clearly a test and can't be deleted.";
    return null;
  }
  if (order.paymentProvider === "stripe") {
    return order.checkoutSessionId && STRIPE_TEST_CHECKOUT.test(order.checkoutSessionId) ? null : "Only orders paid with a Stripe test card (a cs_test_ checkout) can be deleted. This one's checkout isn't one.";
  }
  if (order.paymentProvider === "credits") return "This order was paid with account credits, which can come from real money, so it can't be deleted.";
  if (order.paymentProvider === COUPON_PAYMENT) return "This order was paid with a coupon and its book may really be printed, so it can't be deleted. Cancel it instead if it shouldn't be printed.";
  return "Only test orders (the offline test checkout or a Stripe test card) can be deleted.";
}

/** The kind of test payment (for the admin's "Test payment" label and Delete control), or null for a real one. */
export function testPaymentOf(order: PaymentFields): "coupon" | "mock" | "stripe-test" | null {
  if (testPaymentProblem(order)) return null;
  if (isTestOrder(order)) return "coupon";
  return order.paymentProvider === "mock" ? "mock" : "stripe-test";
}

/**
 * Admin: deletes a test order (see testPaymentProblem), its books list (OrderItem rows) and its
 * printer jobs (GenerationJob rows whose payload.orderId is this order), so the worker stops asking
 * the printer about it. Contact messages about it stay, without the link. Never touches the book, its print files
 * or anything at the printer or the payment service: a print job there is left as it is.
 * Refused while one of its jobs is running (it would finish against a missing order), also when the
 * worker starts one in the moment between the first look and the delete.
 */
export async function deleteTestOrder(orderId: string): Promise<Result<{ items: number; jobs: number; contacts: number }>> {
  const order = await db.order.findUnique({ where: { id: orderId }, include: WITH_ITEMS });
  if (!order) return { ok: false, message: TEST_ORDER_MISSING };
  const problem = testPaymentProblem(order);
  if (problem) return { ok: false, message: problem };
  // Every job is queued under the order's account; the order is named only in the payload.
  const jobs = (await db.generationJob.findMany({ where: { userId: order.userId, type: { in: ORDER_JOBS } }, select: { id: true, status: true, payload: true } })).filter(
    (j) => (j.payload as { orderId?: unknown } | null)?.orderId === order.id,
  );
  if (jobs.some((j) => j.status === "running")) return { ok: false, message: TEST_ORDER_BUSY };

  const done = await db
    .$transaction(async (tx) => {
      // Checked again as it is now: a payment can't have turned live since, but nothing is assumed.
      const now = await tx.order.findUnique({ where: { id: order.id }, select: { provider: true, live: true, paymentProvider: true, checkoutSessionId: true, paymentRef: true } });
      if (!now) return TEST_ORDER_MISSING;
      const again = testPaymentProblem(now);
      if (again) return again;
      let removed = 0;
      const ids = jobs.map((j) => j.id);
      for (let i = 0; i < ids.length; i += CHUNK) removed += (await tx.generationJob.deleteMany({ where: { id: { in: ids.slice(i, i + CHUNK) }, status: { not: "running" } } })).count;
      // A queued job the worker claimed since the look above isn't deleted (it is running now): it could
      // send the order to the printer, so nothing here happens and the admin is asked to try again. Looked
      // at after the deletes, so a claim can't slip in between (the deleted rows are locked until the end).
      let running = 0;
      for (let i = 0; i < ids.length; i += CHUNK) running += await tx.generationJob.count({ where: { id: { in: ids.slice(i, i + CHUNK) }, status: "running" } });
      if (running) throw new OrderBusy();
      const items = await tx.orderItem.deleteMany({ where: { orderId: order.id } });
      const contacts = await tx.supportRequest.updateMany({ where: { orderId: order.id }, data: { orderId: null } });
      await tx.order.delete({ where: { id: order.id } });
      return { items: items.count, jobs: removed, contacts: contacts.count };
    })
    .catch((err: unknown) => {
      if (err instanceof OrderBusy) return TEST_ORDER_BUSY;
      throw err;
    });
  if (typeof done === "string") return { ok: false, message: done };

  // The order's own copies of the print files, made when it was sent (never the book's print files).
  const storage = getStorage();
  const own = `/orders/${order.id}-`;
  for (const k of [order.interiorPdfKey, order.coverPdfKey, ...order.items.flatMap((i) => [i.interiorPdfKey, i.coverPdfKey])]) {
    if (k && k.includes(own)) await storage.delete(k).catch(() => undefined);
  }
  log.info("Test order deleted", { orderId: order.id, ...done });
  return { ok: true, ...done };
}
