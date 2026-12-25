import { getPaymentProvider } from "../providers/registry";

/** An unfinished checkout: an order's, or a credit pack's. `provider` is the payment service it was made with. */
export interface OpenCheckout {
  id: string;
  provider: string;
  kind: "order" | "pack";
  /** The bank has already refused its payment (the order says payment_failed). */
  failed?: boolean;
}

/**
 * Closes unfinished checkouts so nothing can be paid for something that is about to be deleted.
 * - "paid": one went through; it's recorded (as a paid order or credits) and the caller stops.
 * - "processing": a bank payment is still clearing (complete but not yet paid); the caller stops.
 * Checkouts made with a payment service no longer in use can't be paid through us, so they're left to be deleted.
 * Throws when the payment service can't be reached.
 */
export async function closeCheckouts(sessions: OpenCheckout[]): Promise<"closed" | "paid" | "processing"> {
  const payment = getPaymentProvider();
  let paid = false;
  let processing = false;
  for (const s of sessions) {
    if (s.provider !== payment.name) continue;
    let state = await payment.getCheckout(s.id);
    if (state.status === "open" && !state.paid) {
      await payment.expireCheckout(s.id);
      state = await payment.getCheckout(s.id);
    }
    if (state.paid) {
      paid = true;
      if (s.kind === "order") await (await import("./service")).fulfillCheckout(s.id);
      else await (await import("../credits/purchase")).fulfillCreditPurchase(s.id);
    } else if (state.status !== "expired" && !s.failed) {
      // Filled in, and the bank hasn't answered. After a refusal it looks the same but can't be paid any more.
      processing = true;
    }
  }
  return paid ? "paid" : processing ? "processing" : "closed";
}
