/**
 * Payments for print orders. The app only ever talks to this interface; the
 * Stripe adapter lives in lib/providers/stripe and a mock checkout works offline.
 */
export interface CheckoutRequest {
  orderId: string;
  /** What the customer pays, in the smallest currency unit (cents). */
  amountCents: number;
  /** Lowercase ISO currency, e.g. "usd". */
  currency: string;
  productName: string;
  description: string;
  customerEmail?: string;
  /** May contain {CHECKOUT_SESSION_ID}, which the provider fills in. */
  successUrl: string;
  cancelUrl: string;
}

export interface CheckoutSession {
  id: string;
  /** Where to send the customer to pay. */
  url: string;
}

export interface CheckoutState {
  id: string;
  status: "open" | "complete" | "expired";
  /** True once the money is in (not for delayed methods still processing). */
  paid: boolean;
  /** Payment id used for refunds. */
  paymentRef?: string;
  amountCents?: number;
  orderId?: string;
  /** True only when the provider took real money (Stripe live mode). The offline checkout leaves it unset, and unset means not live. */
  live?: boolean;
}

export type PaymentEvent =
  | { type: "checkout.completed" | "checkout.expired" | "checkout.payment_failed"; sessionId: string }
  /** Money taken back after the fact: a refund (any amount) or a chargeback opened by the bank. */
  | { type: "payment.reversed"; paymentRef: string; reason: "refunded" | "disputed" }
  /** A chargeback closed: won (the payment stands after all) or lost (the bank returned the money to the card). */
  | { type: "payment.dispute_closed"; paymentRef: string; won: boolean };

export interface PaymentProvider {
  readonly name: string;
  createCheckout(req: CheckoutRequest): Promise<CheckoutSession>;
  getCheckout(sessionId: string): Promise<CheckoutState>;
  /** Verifies the signature on the raw body; returns null for events we don't use. */
  parseWebhook(rawBody: string, headers: Record<string, string>): Promise<PaymentEvent | null>;
  refund(paymentRef: string): Promise<{ id: string }>;
  /** Closes an unpaid checkout so it can no longer be paid. Does nothing to one that's already paid or closed; check getCheckout after. */
  expireCheckout(sessionId: string): Promise<void>;
}
