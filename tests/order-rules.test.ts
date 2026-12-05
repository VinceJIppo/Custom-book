import { describe, expect, it, vi } from "vitest";
import Stripe from "stripe";
import { customerLines, priceQuote } from "@/lib/orders/pricing";
import { parseAddress } from "@/lib/orders/address";
import { printerStatus, printerStillWorking, shouldApply, statusBeforeDispute } from "@/lib/orders/status";
import { StripePaymentProvider } from "@/lib/providers/stripe/payment";
import { isLiveStripeKey } from "@/lib/providers/stripe/keys";
import { WebhookSignatureError, type PrintQuote } from "@/lib/providers/print/types";
import { ProviderSetupError } from "@/lib/providers/types";

const printer: PrintQuote = { currency: "USD", shippingLevel: "MAIL", printCost: 17.28, shippingCost: 5.39, fulfillmentCost: 0.81, fees: 0.5, tax: 1.78, total: 23.98 };

describe("customer price", () => {
  it("is the printer's total when there is no margin and fees aren't covered", () => {
    const q = priceQuote(printer, { marginPercent: 0, marginFlatUsd: 0, coverCardFees: false });
    expect(q.totalCents).toBe(2398);
    expect(q.margin).toBe(0);
  });
  it("adds the margin on everything but shipping, then grosses up so the card fee doesn't eat it", () => {
    const q = priceQuote(printer, { marginPercent: 10, marginFlatUsd: 1, coverCardFees: true });
    expect(q.margin).toBe(2.86); // 10% of (23.98 - 5.39 shipping) + $1
    // After Stripe takes 2.9% + 30c, at least cost + margin is left.
    const net = q.totalCents - Math.round(q.totalCents * 0.029) - 30;
    expect(net).toBeGreaterThanOrEqual(2398 + 286);
    expect(net - (2398 + 286)).toBeLessThanOrEqual(1);
    expect(q.cardFees).toBeCloseTo((q.totalCents - 2684) / 100, 2);
  });
  it("passes shipping through at cost: a pricier shipping option adds exactly its own cost before the card fee", () => {
    const cfg = { marginPercent: 20, marginFlatUsd: 0, coverCardFees: false, creditChargeUsd: 5 };
    const mail = priceQuote(printer, cfg);
    const express = priceQuote({ ...printer, shippingLevel: "EXPRESS", shippingCost: 25.39, total: 43.98 }, cfg);
    expect(express.margin).toBe(mail.margin);
    expect(express.totalCents - mail.totalCents).toBe(2000);
  });
  it("charges 20% on the book plus $5 for the account credit, covered by the card fee allowance", () => {
    const q = priceQuote(printer, { marginPercent: 20, marginFlatUsd: 0, coverCardFees: true, creditChargeUsd: 5 });
    expect(q.margin).toBe(3.72); // 20% of 18.59
    expect(q.creditCharge).toBe(5);
    const net = q.totalCents - Math.round(q.totalCents * 0.029) - 30;
    expect(net).toBeGreaterThanOrEqual(2398 + 372 + 500);
  });
});

describe("customer price lines", () => {
  const q = priceQuote(printer, { marginPercent: 20, marginFlatUsd: 0, coverCardFees: true, creditChargeUsd: 5 });
  it("roll printing, fulfillment, fees, card fee allowance and margin into one book line that never names the margin", () => {
    const lines = customerLines(q, "Theo and the Moon");
    expect(lines.map((l) => l.label)).toEqual(["Book: Theo and the Moon", "Shipping", "Account credit"]);
    expect(lines.find((l) => l.key === "shipping")!.cents).toBe(539);
    expect(lines.find((l) => l.key === "credit")!.cents).toBe(500);
    // Book = printing + fulfillment + fees + margin + card fee allowance, so the lines add up to the total exactly.
    expect(lines.find((l) => l.key === "book")!.cents).toBe(1728 + 81 + 50 + 372 + Math.round(q.cardFees * 100));
    expect(lines.reduce((s, l) => s + l.cents, 0)).toBe(q.totalCents);
    expect(JSON.stringify(lines)).not.toMatch(/margin|fee/i);
  });
  it("leave out the credit line for older orders that had no credit charge", () => {
    const old = { ...q, creditCharge: undefined };
    expect(customerLines(old, "Old book").map((l) => l.key)).toEqual(["book", "shipping"]);
    expect(customerLines(old, "Old book").reduce((s, l) => s + l.cents, 0)).toBe(q.totalCents);
  });
});

describe("shipping address checks", () => {
  const ok = { name: "Grandma Rose", street1: "12 Elm Street", city: "Springfield", stateCode: "il", postcode: "62704", countryCode: "us", phone: "217-555-0100" };
  it("accepts a good US address and normalizes codes", () => {
    const r = parseAddress(ok);
    expect(r.ok && r.address).toMatchObject({ stateCode: "IL", countryCode: "US" });
    expect(r.ok && r.address.street2).toBeFalsy();
  });
  it("explains each problem in plain English, with the printer's length limits", () => {
    const r = parseAddress({ ...ok, name: "A", street1: "1234 Extraordinarily Long Avenue Name", stateCode: "", postcode: "6270", phone: "12" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.name).toMatch(/full name/);
    expect(r.errors.street1).toMatch(/30 characters/);
    expect(r.errors.stateCode).toMatch(/state or province/);
    expect(r.errors.postcode).toMatch(/5-digit ZIP/);
    expect(r.errors.phone).toMatch(/phone number/);
  });
  it("needs a state only where the printer does", () => {
    expect(parseAddress({ ...ok, countryCode: "GB", stateCode: "", postcode: "SW1A 1AA" }).ok).toBe(true);
    expect(parseAddress({ ...ok, countryCode: "CA", stateCode: "", postcode: "M5V 2T6" }).ok).toBe(false);
  });
});

describe("printer status updates", () => {
  it("only move forward, except rejections and cancellations", () => {
    expect(shouldApply("paid", "created")).toBe(true);
    expect(shouldApply("created", "in_production")).toBe(true);
    expect(shouldApply("shipped", "in_production")).toBe(false); // a late webhook
    expect(shouldApply("shipped", "shipped")).toBe(false);
    expect(shouldApply("in_production", "rejected")).toBe(true);
    expect(shouldApply("rejected", "created")).toBe(true); // sent again
    expect(shouldApply("refunded", "cancelled")).toBe(false);
    expect(shouldApply("awaiting_payment", "created")).toBe(false);
    // A charged-back order stays disputed, so it never counts as paid again.
    for (const next of ["created", "in_production", "shipped", "delivered", "rejected", "cancelled"] as const) expect(shouldApply("disputed", next), next).toBe(false);
  });

  it("remember the printer's own status beside a disputed order's, and where a won dispute goes back to", () => {
    const at = "2026-11-30T00:00:00.000Z";
    const before = [
      { at, status: "paid", message: "Payment received" },
      { at, status: "created", message: "With the printer" },
    ];
    expect(printerStatus(before)).toBe("created");
    const disputed = [...before, { at, status: "disputed", message: "Payment disputed with the bank" }];
    expect(printerStatus(disputed)).toBe("created");
    expect(printerStillWorking(disputed)).toBe(true);
    const later = [...disputed, { at, status: "disputed", message: "Shipped", printer: "shipped" as const }, { at, status: "disputed", message: "Printing", printer: "in_production" as const }];
    // A late update is kept as the printer's latest word, but a won dispute never moves the order backwards.
    expect(printerStatus(later)).toBe("in_production");
    expect(statusBeforeDispute(later)).toEqual({ before: "created", restored: "shipped" });
    const delivered = [...later, { at, status: "disputed", message: "Delivered", printer: "delivered" as const }];
    expect(printerStillWorking(delivered)).toBe(false);
    expect(statusBeforeDispute(delivered)).toEqual({ before: "created", restored: "delivered" });
    // Disputed before the printer had it: nothing to check, and it goes back to paid.
    const unsent = [{ at, status: "paid", message: "Payment received" }, { at, status: "disputed", message: "Payment disputed with the bank" }];
    expect(printerStatus(unsent)).toBeNull();
    expect(printerStillWorking(unsent)).toBe(false);
    expect(statusBeforeDispute(unsent)).toEqual({ before: "paid", restored: "paid" });
    // Sent again after a rejection: the old job's status no longer counts.
    expect(printerStatus([{ at, status: "rejected" }, { at, status: "paid", message: "Sent again with new print files" }])).toBeNull();
  });
});

describe("Stripe adapter (no network)", () => {
  const real = new Stripe("sk_test_dummy");
  function fakeClient() {
    const create = vi.fn(async () => ({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" }));
    const retrieve = vi.fn(async () => ({ id: "cs_test_1", status: "complete", payment_status: "paid", payment_intent: "pi_1", amount_total: 2999, client_reference_id: "order_1", metadata: {} }));
    const refunds = vi.fn(async () => ({ id: "re_1" }));
    const client = { checkout: { sessions: { create, retrieve } }, refunds: { create: refunds }, webhooks: real.webhooks } as unknown as Stripe;
    return { client, create, retrieve, refunds };
  }

  const req = { orderId: "order_1", amountCents: 2999, currency: "usd", productName: "Book", description: "32 pages", successUrl: "http://x/ok", cancelUrl: "http://x/no" };
  const refusesCheckout = async (secretKey: string, allowLive: boolean) => {
    const { client, create } = fakeClient();
    const err = await new StripePaymentProvider({ secretKey, allowLive, client }).createCheckout(req).then(() => null, (e) => e);
    return { err, called: create.mock.calls.length > 0 };
  };

  it("refuses to take money with live keys unless live orders are allowed, restricted keys included", async () => {
    for (const key of ["sk_live_x", "rk_live_x"]) {
      const off = await refusesCheckout(key, false);
      expect(off.err, key).toBeInstanceOf(ProviderSetupError);
      expect(off.err.message).toMatch(/live key \(sk_live_ or rk_live_\).*ALLOW_LIVE_ORDERS/);
      expect(off.called, key).toBe(false);
      expect((await refusesCheckout(key, true)).err, key).toBeNull();
    }
    expect((await refusesCheckout("rk_test_x", false)).err).toBeNull();
  });

  it("only refuses taking money: setting up payments with live keys never throws, so pages keep working", () => {
    expect(() => new StripePaymentProvider({ secretKey: "sk_live_x", allowLive: false, client: fakeClient().client })).not.toThrow();
    expect(() => new StripePaymentProvider({ secretKey: "rk_live_x", allowLive: false, client: fakeClient().client })).not.toThrow();
  });

  it("the live-key guard and the real-money check agree on which keys are live", async () => {
    for (const key of ["sk_live_x", "rk_live_x", "sk_test_x", "rk_test_x"]) {
      const refused = (await refusesCheckout(key, false)).err !== null;
      expect(refused, key).toBe(isLiveStripeKey(key));
    }
    expect(isLiveStripeKey("sk_live_x") && isLiveStripeKey("rk_live_x")).toBe(true);
    expect(isLiveStripeKey(undefined) || isLiveStripeKey("") || isLiveStripeKey("pk_live_x")).toBe(false);
  });

  it("reports a live-mode session as live, and a test-mode one as not", async () => {
    const { client, retrieve } = fakeClient();
    const p = new StripePaymentProvider({ secretKey: "sk_live_x", allowLive: true, client });
    retrieve.mockResolvedValueOnce({ id: "cs_live_1", status: "complete", payment_status: "paid", payment_intent: "pi_1", amount_total: 2999, client_reference_id: "order_1", metadata: {}, livemode: true } as never);
    expect((await p.getCheckout("cs_live_1")).live).toBe(true);
    retrieve.mockResolvedValueOnce({ id: "cs_test_1", status: "complete", payment_status: "paid", payment_intent: "pi_1", amount_total: 2999, client_reference_id: "order_1", metadata: {}, livemode: false } as never);
    expect((await p.getCheckout("cs_test_1")).live).toBe(false);
  });

  it("creates a one-hour hosted checkout for the exact amount, tagged with the order", async () => {
    const { client, create } = fakeClient();
    const p = new StripePaymentProvider({ secretKey: "sk_test_x", allowLive: false, client });
    const s = await p.createCheckout({ orderId: "order_1", amountCents: 2999, currency: "usd", productName: "Oliver (Hardcover)", description: "32 pages", successUrl: "http://localhost:3000/orders/order_1?session_id={CHECKOUT_SESSION_ID}", cancelUrl: "http://localhost:3000/books/b/order" });
    expect(s).toEqual({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
    const params = (create.mock.calls[0] as unknown[])[0] as Stripe.Checkout.SessionCreateParams;
    expect(params).toMatchObject({
      mode: "payment",
      client_reference_id: "order_1",
      metadata: { orderId: "order_1" },
      line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: 2999, product_data: { name: "Oliver (Hardcover)" } } }],
      success_url: "http://localhost:3000/orders/order_1?session_id={CHECKOUT_SESSION_ID}",
    });
    expect(params.expires_at! - Date.now() / 1000).toBeGreaterThan(3500);
  });

  it("reports a session as paid only when Stripe says so, and refunds by payment intent", async () => {
    const { client, refunds } = fakeClient();
    const p = new StripePaymentProvider({ secretKey: "sk_test_x", allowLive: false, client });
    expect(await p.getCheckout("cs_test_1")).toEqual({ id: "cs_test_1", status: "complete", paid: true, paymentRef: "pi_1", amountCents: 2999, orderId: "order_1", live: false });
    expect(await p.refund("pi_1")).toEqual({ id: "re_1" });
    expect(refunds).toHaveBeenCalledWith({ payment_intent: "pi_1" }, { idempotencyKey: "refund-pi_1" });
  });

  it("verifies webhook signatures on the raw body and maps checkout events", async () => {
    const { client } = fakeClient();
    const p = new StripePaymentProvider({ secretKey: "sk_test_x", allowLive: false, webhookSecret: "whsec_test", client });
    const event = (type: string) => JSON.stringify({ id: "evt_1", object: "event", type, data: { object: { id: "cs_test_1", object: "checkout.session" } } });
    const sign = (payload: string) => real.webhooks.generateTestHeaderString({ payload, secret: "whsec_test" });
    for (const [type, mapped] of [
      ["checkout.session.completed", "checkout.completed"],
      ["checkout.session.async_payment_succeeded", "checkout.completed"],
      ["checkout.session.async_payment_failed", "checkout.payment_failed"],
      ["checkout.session.expired", "checkout.expired"],
    ]) {
      const body = event(type);
      expect(await p.parseWebhook(body, { "stripe-signature": sign(body) })).toEqual({ type: mapped, sessionId: "cs_test_1" });
    }
    const body = event("checkout.session.completed");
    await expect(p.parseWebhook(body, { "stripe-signature": sign(event("checkout.session.expired")) })).rejects.toBeInstanceOf(WebhookSignatureError);
    const noSecret = new StripePaymentProvider({ secretKey: "sk_test_x", allowLive: false, client });
    await expect(noSecret.parseWebhook(body, { "stripe-signature": sign(body) })).rejects.toBeInstanceOf(WebhookSignatureError);
    const other = event("customer.created").replace("checkout.session", "customer");
    expect(await p.parseWebhook(other, { "stripe-signature": sign(other) })).toBeNull();
    // Full refunds and chargebacks reverse the payment; a partial refund doesn't.
    const charge = (type: string, extra: object) => JSON.stringify({ id: "evt_2", object: "event", type, data: { object: { id: "ch_1", object: "charge", payment_intent: "pi_1", ...extra } } });
    const full = charge("charge.refunded", { refunded: true });
    expect(await p.parseWebhook(full, { "stripe-signature": sign(full) })).toEqual({ type: "payment.reversed", paymentRef: "pi_1", reason: "refunded" });
    const partial = charge("charge.refunded", { refunded: false });
    expect(await p.parseWebhook(partial, { "stripe-signature": sign(partial) })).toBeNull();
    const dispute = JSON.stringify({ id: "evt_3", object: "event", type: "charge.dispute.created", data: { object: { id: "dp_1", object: "dispute", payment_intent: "pi_1" } } });
    expect(await p.parseWebhook(dispute, { "stripe-signature": sign(dispute) })).toEqual({ type: "payment.reversed", paymentRef: "pi_1", reason: "disputed" });
    // A dispute closing: won, an inquiry closed without a chargeback, or one the card network
    // stopped leave the money with us; lost returns it to the card; any other status is ignored.
    const closed = (status: string) => JSON.stringify({ id: "evt_4", object: "event", type: "charge.dispute.closed", data: { object: { id: "dp_1", object: "dispute", payment_intent: "pi_1", status } } });
    for (const [status, won] of [
      ["won", true],
      ["warning_closed", true],
      ["prevented", true],
      ["lost", false],
    ] as const) {
      const body = closed(status);
      expect(await p.parseWebhook(body, { "stripe-signature": sign(body) }), status).toEqual({ type: "payment.dispute_closed", paymentRef: "pi_1", won });
    }
    const odd = closed("needs_response");
    expect(await p.parseWebhook(odd, { "stripe-signature": sign(odd) })).toBeNull();
  });
});
