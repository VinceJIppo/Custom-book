/**
 * Stripe Checkout adapter (hosted payment page). Checked against Stripe's docs
 * on 2026-11-21 (API version 2026-11-18, stripe-node 23.2.0):
 * - checkout.sessions.create with mode "payment", inline price_data, success_url
 *   containing {CHECKOUT_SESSION_ID}, client_reference_id and metadata.
 * - Fulfil on checkout.session.completed and checkout.session.async_payment_succeeded,
 *   only when payment_status is "paid"; the same session may arrive more than once.
 * - Webhooks are verified with webhooks.constructEvent(raw body, Stripe-Signature, whsec_...).
 */
import Stripe from "stripe";
import { WebhookSignatureError } from "../print/types";
import { isLiveStripeKey } from "./keys";
import type { CheckoutRequest, CheckoutSession, CheckoutState, PaymentEvent, PaymentProvider } from "../payment/types";
import { ProviderSetupError } from "../types";

export interface StripeOptions {
  secretKey: string;
  webhookSecret?: string;
  /** Live keys are refused unless this is true. */
  allowLive: boolean;
  client?: Stripe;
}

/** Stripe's answer for a session id it doesn't know (for example one made with other keys). */
const isMissing = (err: unknown) => (err as { code?: string } | null)?.code === "resource_missing";

export class StripePaymentProvider implements PaymentProvider {
  readonly name = "stripe";
  private readonly stripe: Stripe;

  constructor(private readonly opts: StripeOptions) {
    this.stripe = opts.client ?? new Stripe(opts.secretKey);
  }

  async createCheckout(req: CheckoutRequest): Promise<CheckoutSession> {
    // A live key charges real cards: only with live orders switched on. Only taking money is
    // refused, so pages that merely set up payments (orders, credits, account) keep working.
    if (isLiveStripeKey(this.opts.secretKey) && !this.opts.allowLive) {
      throw new ProviderSetupError("STRIPE_SECRET_KEY is a live key (sk_live_ or rk_live_), which charges real cards, but ALLOW_LIVE_ORDERS is not true. Set ALLOW_LIVE_ORDERS=true when you're ready to sell, or use a test key (sk_test_ or rk_test_).");
    }
    const session = await this.stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: req.currency,
            unit_amount: req.amountCents,
            product_data: { name: req.productName, description: req.description },
          },
        },
      ],
      success_url: req.successUrl,
      cancel_url: req.cancelUrl,
      client_reference_id: req.orderId,
      metadata: { orderId: req.orderId },
      payment_intent_data: { metadata: { orderId: req.orderId } },
      customer_email: req.customerEmail,
      // The printer's price can change, so a checkout is only good for an hour.
      expires_at: Math.floor(Date.now() / 1000) + 60 * 60,
    },
    // A network retry for the same order never creates a second checkout.
    { idempotencyKey: `checkout-${req.orderId}` },
    );
    if (!session.url) throw new Error("Stripe did not return a checkout page URL.");
    return { id: session.id, url: session.url };
  }

  async getCheckout(sessionId: string): Promise<CheckoutState> {
    let s: Stripe.Checkout.Session;
    try {
      s = await this.stripe.checkout.sessions.retrieve(sessionId);
    } catch (err) {
      // A session these keys can't see can't be paid through them either.
      if (isMissing(err)) return { id: sessionId, status: "expired", paid: false };
      throw err;
    }
    const pi = s.payment_intent;
    return {
      id: s.id,
      status: s.status === "complete" ? "complete" : s.status === "expired" ? "expired" : "open",
      paid: s.payment_status === "paid" || s.payment_status === "no_payment_required",
      paymentRef: typeof pi === "string" ? pi : pi?.id,
      amountCents: s.amount_total ?? undefined,
      orderId: s.client_reference_id ?? s.metadata?.orderId ?? undefined,
      // Stripe's own answer to "was this real money?" (live keys), never guessed from the id.
      live: s.livemode === true,
    };
  }

  async parseWebhook(rawBody: string, headers: Record<string, string>): Promise<PaymentEvent | null> {
    if (!this.opts.webhookSecret) throw new WebhookSignatureError("STRIPE_WEBHOOK_SECRET is not set, so Stripe webhooks can't be verified.");
    let event: Stripe.Event;
    try {
      event = this.stripe.webhooks.constructEvent(rawBody, headers["stripe-signature"] ?? "", this.opts.webhookSecret);
    } catch {
      throw new WebhookSignatureError();
    }
    const obj = event.data.object as { id?: string; object?: string; refunded?: boolean; status?: string; payment_intent?: string | { id?: string } | null };
    // A full refund made in the Stripe dashboard, or a chargeback: the payment no longer counts.
    // (A partial refund is a goodwill gesture: the order and its credits stand.)
    const intent = typeof obj.payment_intent === "string" ? obj.payment_intent : obj.payment_intent?.id;
    if (event.type === "charge.refunded") return intent && obj.refunded ? { type: "payment.reversed", paymentRef: intent, reason: "refunded" } : null;
    if (event.type === "charge.dispute.created" && intent) return { type: "payment.reversed", paymentRef: intent, reason: "disputed" };
    // A dispute closed. Won, an inquiry that never became a chargeback (warning_closed) and one
    // the card network stopped (prevented) all leave the money with us; lost returns it to the card.
    if (event.type === "charge.dispute.closed" && intent) {
      if (obj.status === "lost") return { type: "payment.dispute_closed", paymentRef: intent, won: false };
      return ["won", "warning_closed", "prevented"].includes(obj.status ?? "") ? { type: "payment.dispute_closed", paymentRef: intent, won: true } : null;
    }
    if (obj.object !== "checkout.session" || !obj.id) return null;
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        return { type: "checkout.completed", sessionId: obj.id };
      case "checkout.session.expired":
        return { type: "checkout.expired", sessionId: obj.id };
      case "checkout.session.async_payment_failed":
        return { type: "checkout.payment_failed", sessionId: obj.id };
      default:
        return null;
    }
  }

  async expireCheckout(sessionId: string) {
    try {
      await this.stripe.checkout.sessions.expire(sessionId);
    } catch (err) {
      // Stripe refuses to expire a session that is already complete or expired (or one these
      // keys can't see); that's fine. Anything else (it's still open) is a real failure.
      if ((await this.getCheckout(sessionId)).status === "open") throw err;
    }
  }

  async refund(paymentRef: string) {
    // A repeated click or retry never refunds twice.
    const r = await this.stripe.refunds.create({ payment_intent: paymentRef }, { idempotencyKey: `refund-${paymentRef}` });
    return { id: r.id };
  }
}
