import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { createChild, deleteChildEverything } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { buildBookView } from "@/lib/books/view";
import { createWorkerLoop, drainQueue, handBackJobs } from "@/lib/jobs/runner";
import { getStorage } from "@/lib/storage";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { getEmailProvider, getPaymentProvider, getPrintRouter, resetProviders } from "@/lib/providers/registry";
import { PrintRouter } from "@/lib/providers/print/router";
import { MockPrintProvider, MOCK_WEBHOOK_SECRET } from "@/lib/providers/print/mock";
import { MockPaymentProvider, MOCK_PAYMENT_WEBHOOK_SECRET } from "@/lib/providers/payment/mock";
import { WebhookSignatureError } from "@/lib/providers/print/types";
import { ProviderAuthError } from "@/lib/providers/types";
import {
  applyPrintState,
  closeDispute,
  fulfillCheckout,
  handlePaymentEvent,
  handlePaymentWebhook,
  handlePrintWebhook,
  orderableExports,
  refreshOrderStatus,
  refundOrder,
  resendOrder,
  scheduleOrderChecks,
  shippingQuotes,
  startCheckout,
  submitOrder,
} from "@/lib/orders/service";
import { printerStatus } from "@/lib/orders/status";
import { deletionBlockers } from "@/lib/accounts/deleteAccount";
import { resetConfigCache } from "@/lib/config";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { makeUser, resetDb } from "./helpers";

const address = { name: "Grandma Rose", street1: "12 Elm Street", city: "Springfield", stateCode: "IL", postcode: "62704", countryCode: "US", phone: "217-555-0100" };
const sign = (body: string, secret: string) => crypto.createHmac("sha256", secret).update(body).digest("hex");

describe("print orders (mock printer and mock checkout)", () => {
  let userId: string;
  let bookId: string;
  let childId: string;
  let exportId: string;

  beforeEach(async () => {
    resetProviders({ printRouter: new PrintRouter([new MockPrintProvider(60)]), payment: new MockPaymentProvider(), email: new MockEmailProvider() });
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
    const themeId = (await listThemesForUser(userId)).find((t) => t.slug === "space-explorer")!.id;
    const child = await createChild(userId, { firstName: "Oliver", age: 5, pronouns: "he", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    childId = child.id;
    const res = await createAndStartBook(userId, { childId, themeId, options: { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false } });
    if (!res.ok) throw new Error(res.message);
    bookId = res.bookId;
    await drainQueue();
    // Ready, preflight-passed print files for the book as it is now (rendering itself is covered in pdf-export.test.ts).
    const book = await db.book.findUniqueOrThrow({ where: { id: bookId }, include: { pages: true } });
    const view = await buildBookView(book);
    const storage = getStorage();
    const exp = await db.bookExport.create({
      data: { bookId, userId, productId: "hardcover-square-8.5", provider: "mock", sku: "0850X0850.FC.PRE.CW.080CW444.GXX", status: "ready", pageCount: 24, preflightOk: true, contentKey: view.contentKey },
    });
    const interiorKey = `users/${userId}/children/${childId}/books/${bookId}/exports/${exp.id}-interior.pdf`;
    const coverKey = `users/${userId}/children/${childId}/books/${bookId}/exports/${exp.id}-cover.pdf`;
    await storage.put(interiorKey, Buffer.from("%PDF-interior"), "application/pdf");
    await storage.put(coverKey, Buffer.from("%PDF-cover"), "application/pdf");
    await db.bookExport.update({ where: { id: exp.id }, data: { interiorKey, coverKey } });
    exportId = exp.id;
  });
  afterEach(() => {
    vi.useRealTimers();
    resetProviders();
  });

  async function paidOrder(addr = address) {
    const start = await startCheckout(userId, { bookId, exportId, address: addr, shippingLevel: "GROUND", giftNote: "Happy birthday!" });
    if (!start.ok) throw new Error(start.message);
    const order = await db.order.findUniqueOrThrow({ where: { id: start.orderId } });
    (getPaymentProvider() as MockPaymentProvider).pay(order.checkoutSessionId!);
    return { start, order };
  }

  it("quotes one total per shipping speed, cheapest first", async () => {
    const r = await shippingQuotes(userId, { bookId, exportId, address });
    if (!r.ok) throw new Error(r.message);
    expect(r.quotes.map((q) => q.shippingLevel)).toEqual(["MAIL", "GROUND", "EXPEDITED", "EXPRESS"]);
    expect(r.quotes[0].totalCents).toBeLessThan(r.quotes[3].totalCents);
    // The card fee is covered by default, so the customer pays a bit more than the printer charges.
    expect(r.quotes[0].totalCents).toBeGreaterThan(Math.round(r.quotes[0].printer.total * 100));
    const bad = await shippingQuotes(userId, { bookId, exportId, address: { ...address, postcode: "" } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors?.postcode).toMatch(/ZIP/);
  });

  it("shows customers a plain message, not setup details, when the printer refuses the site's keys", async () => {
    const printer = getPrintRouter().provider("mock");
    vi.spyOn(printer, "shippingOptions").mockRejectedValue(new ProviderAuthError("Lulu sign-in failed (HTTP 401) at https://api.sandbox.lulu.com. Check LULU_CLIENT_KEY and LULU_CLIENT_SECRET."));
    const r = await shippingQuotes(userId, { bookId, exportId, address });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toMatch(/can't reach the printer right now/);
      expect(r.message).not.toMatch(/LULU|HTTP|sandbox/);
    }
  });

  it("only orders files that passed preflight and match the book as it is now", async () => {
    expect((await orderableExports(userId, bookId)).exports).toHaveLength(1);
    await db.page.updateMany({ where: { bookId, kind: "story", storyNumber: 1 }, data: { text: "A brand new first line." } });
    expect((await orderableExports(userId, bookId)).exports).toHaveLength(0);
    const r = await startCheckout(userId, { bookId, exportId, address, shippingLevel: "MAIL" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/out of date/);
  });

  it("checkout -> paid exactly once -> print job created, with a frozen copy of the PDFs", async () => {
    const start = await startCheckout(userId, { bookId, exportId, address, shippingLevel: "GROUND", giftNote: "Happy birthday!" });
    if (!start.ok) throw new Error(start.message);
    expect(start.url).toMatch(/^\/checkout\/mock\/mock_cs_/);
    let order = await db.order.findUniqueOrThrow({ where: { id: start.orderId } });
    expect(order).toMatchObject({ status: "awaiting_payment", shippingLevel: "GROUND", giftNote: "Happy birthday!", pageCount: 24, provider: "mock" });
    // The book is the order's one item; its files are copied for the printer once it's paid.
    const [item] = await db.orderItem.findMany({ where: { orderId: order.id } });
    expect(item).toMatchObject({ bookId, exportId, quantity: 1, pageCount: 24, interiorPdfKey: null });
    const storage = getStorage();

    // Not paid yet: nothing happens.
    expect((await fulfillCheckout(order.checkoutSessionId!))?.status).toBe("awaiting_payment");
    (getPaymentProvider() as MockPaymentProvider).pay(order.checkoutSessionId!);
    // The return page and the webhook race; only one print job may be queued.
    await Promise.all([fulfillCheckout(order.checkoutSessionId!), fulfillCheckout(order.checkoutSessionId!), fulfillCheckout(order.checkoutSessionId!)]);
    expect(await db.generationJob.count({ where: { type: "order.submit" } })).toBe(1);
    order = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(order.status).toBe("paid");
    expect(order.paymentRef).toMatch(/^mock_pi_/);

    await drainQueue();
    order = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(order.status).toBe("created");
    expect(order.providerOrderId).toMatch(/^mock-o-/);
    // The exact files the printer got are kept with the order.
    const sent = await db.orderItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(sent.interiorPdfKey).toContain(`/orders/${order.id}-1-interior.pdf`);
    expect((await storage.get(sent.interiorPdfKey!))?.data.toString()).toBe("%PDF-interior");
    expect((await storage.get(sent.coverPdfKey!))?.data.toString()).toBe("%PDF-cover");
    expect(order.providerStatus).toBe("PRODUCTION_DELAYED");
    expect((order.statusHistory as Array<{ status: string }>).map((h) => h.status)).toEqual(["awaiting_payment", "paid", "created"]);
    // The parent gets an order confirmation.
    const mail = (getPaymentProvider() && (await import("@/lib/providers/registry")).getEmailProvider()) as MockEmailProvider;
    expect(mail.lastTo("test@example.com")?.subject).toMatch(/^Order confirmed: /);
  });

  it("sends a paid order to the printer once, even when the worker stops while the printer's answer is on its way", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const printer = getPrintRouter().provider("mock");
    const create = printer.createOrder.bind(printer);
    // A printer that has the job, whose first answer never arrives, and that knows each job by the id it was sent with.
    const has = new Map<string, Awaited<ReturnType<typeof create>>>();
    let cutOff: (err: Error) => void = () => {};
    const sent = vi.spyOn(printer, "createOrder").mockImplementation(async (input) => {
      const state = await create(input);
      has.set(input.externalId, state);
      return sent.mock.calls.length === 1 ? new Promise<never>((_, reject) => (cutOff = reject)) : state;
    });
    const lookedFor = vi.spyOn(printer, "findOrderByExternalId").mockImplementation(async (id) => has.get(id) ?? null);
    const { order } = await paidOrder();
    await fulfillCheckout(order.checkoutSessionId!);
    let stopping = false;
    const loop = createWorkerLoop({ workerId: "w-old", concurrency: 1, leaseSeconds: 60, stopping: () => stopping, idleMs: 5, idleMaxMs: 20 });
    const running = loop.run();
    await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    // A deploy: out of time, so the job goes back in the queue, and the old worker is gone.
    stopping = true;
    expect(await handBackJobs("w-old", 0)).toBe(1);
    cutOff(new Error("The process ended"));
    await running;
    await drainQueue();
    expect(lookedFor).toHaveBeenCalledWith(order.id);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "created", providerOrderId: has.get(order.id)!.providerOrderId });
    expect(await db.generationJob.findFirstOrThrow({ where: { type: "order.submit" } })).toMatchObject({ status: "succeeded", attempts: 2 });
  });

  it("status moves forward by polling and webhooks, with tracking", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { order } = await paidOrder();
    await fulfillCheckout(order.checkoutSessionId!);
    await drainQueue();
    let o = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(o.status).toBe("created");

    // Polling fallback: the worker queues checks for open orders not checked recently.
    vi.setSystemTime(Date.now() + 90_000);
    process.env.ORDER_POLL_MINUTES = "1";
    resetConfigCache();
    try {
      expect(await scheduleOrderChecks()).toBe(1);
      expect(await scheduleOrderChecks()).toBe(0); // already queued
      await drainQueue();
    } finally {
      delete process.env.ORDER_POLL_MINUTES;
      resetConfigCache();
    }
    o = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(o.status).toBe("in_production");

    // Webhook (signed) two steps later: shipped with tracking.
    vi.setSystemTime(Date.now() + 60_000);
    const body = JSON.stringify({ providerOrderId: o.providerOrderId });
    await handlePrintWebhook("mock", body, { "x-mock-signature": sign(body, MOCK_WEBHOOK_SECRET) });
    o = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(o).toMatchObject({ status: "shipped", carrier: "Test Carrier" });
    const { getEmailProvider } = await import("@/lib/providers/registry");
    const shippedMail = (getEmailProvider() as MockEmailProvider).lastTo("test@example.com");
    expect(shippedMail?.subject).toMatch(/^On its way: /);
    expect(shippedMail?.text).toContain(o.trackingUrl!);
    expect(o.trackingUrl).toMatch(/^https:\/\/example.com\/track\//);

    // A bad signature changes nothing.
    await expect(handlePrintWebhook("mock", body, { "x-mock-signature": "nope" })).rejects.toBeInstanceOf(WebhookSignatureError);
    await expect(handlePrintWebhook("nonexistent", body, {})).rejects.toBeInstanceOf(WebhookSignatureError);
  });

  it("payment webhooks: completed pays the order, expired cleans it up, bad signatures are refused", async () => {
    const a = await startCheckout(userId, { bookId, exportId, address, shippingLevel: "MAIL" });
    const b = await startCheckout(userId, { bookId, exportId, address, shippingLevel: "MAIL" });
    if (!a.ok || !b.ok) throw new Error("checkout");
    const oa = await db.order.findUniqueOrThrow({ where: { id: a.orderId } });
    const ob = await db.order.findUniqueOrThrow({ where: { id: b.orderId } });
    (getPaymentProvider() as MockPaymentProvider).pay(oa.checkoutSessionId!);
    const paidBody = JSON.stringify({ type: "checkout.completed", sessionId: oa.checkoutSessionId });
    await handlePaymentWebhook(paidBody, { "x-mock-signature": sign(paidBody, MOCK_PAYMENT_WEBHOOK_SECRET) });
    expect((await db.order.findUniqueOrThrow({ where: { id: oa.id } })).status).toBe("paid");

    const expiredBody = JSON.stringify({ type: "checkout.expired", sessionId: ob.checkoutSessionId });
    await expect(handlePaymentWebhook(expiredBody, { "x-mock-signature": "bad" })).rejects.toBeInstanceOf(WebhookSignatureError);
    expect((await db.order.findUniqueOrThrow({ where: { id: ob.id } })).status).toBe("awaiting_payment");
    await handlePaymentWebhook(expiredBody, { "x-mock-signature": sign(expiredBody, MOCK_PAYMENT_WEBHOOK_SECRET) });
    expect((await db.order.findUniqueOrThrow({ where: { id: ob.id } })).status).toBe("expired");
    // Nothing was copied for an order never paid.
    expect(await db.orderItem.count({ where: { orderId: ob.id, interiorPdfKey: { not: null } } })).toBe(0);
  });

  it("records whether each payment was live (only the provider's own answer makes it live)", async () => {
    const offline = await paidOrder();
    await fulfillCheckout(offline.order.checkoutSessionId!);
    expect((await db.order.findUniqueOrThrow({ where: { id: offline.order.id } })).live).toBe(false);
    // A provider that reports real money (Stripe in live mode).
    class LiveCheckout extends MockPaymentProvider {
      async getCheckout(sessionId: string) {
        return { ...(await super.getCheckout(sessionId)), live: true };
      }
    }
    resetProviders({ printRouter: new PrintRouter([new MockPrintProvider(60)]), payment: new LiveCheckout(), email: new MockEmailProvider() });
    const live = await paidOrder();
    await fulfillCheckout(live.order.checkoutSessionId!);
    expect(await db.order.findUniqueOrThrow({ where: { id: live.order.id } })).toMatchObject({ status: "paid", live: true });
  });

  it("the offline checkout refuses webhooks when it runs on the live site", async () => {
    const closed = new MockPaymentProvider({ acceptWebhooks: false });
    for (const event of [
      { type: "payment.reversed", paymentRef: "credits_someorder", reason: "refunded" },
      { type: "checkout.completed", sessionId: "mock_cs_someone" },
    ]) {
      const body = JSON.stringify(event);
      const headers = { "x-mock-signature": sign(body, MOCK_PAYMENT_WEBHOOK_SECRET) };
      await expect(closed.parseWebhook(body, headers)).rejects.toBeInstanceOf(WebhookSignatureError);
      // The same message is taken everywhere else (tests and local runs use it).
      expect(await new MockPaymentProvider().parseWebhook(body, headers)).toEqual(event);
    }
  });

  it("a chargeback marks the order disputed: it stays that way, keeps the printer's tracking, and one not yet sent is never printed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const dispute = async (paymentRef: string) => {
      const body = JSON.stringify({ type: "payment.reversed", paymentRef, reason: "disputed" });
      await handlePaymentWebhook(body, { "x-mock-signature": sign(body, MOCK_PAYMENT_WEBHOOK_SECRET) });
    };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      // Already with the printer.
      const { order } = await paidOrder();
      await fulfillCheckout(order.checkoutSessionId!);
      await drainQueue();
      let o = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(o.status).toBe("created");
      await dispute(o.paymentRef!);
      o = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(o.status).toBe("disputed");
      expect((o.statusHistory as Array<{ status: string; message?: string }>).at(-1)).toMatchObject({ status: "disputed", message: "Payment disputed with the bank" });
      // Later printer updates save the tracking but never move it back to a paid status.
      vi.setSystemTime(Date.now() + 5 * 60_000);
      const body = JSON.stringify({ providerOrderId: o.providerOrderId });
      await handlePrintWebhook("mock", body, { "x-mock-signature": sign(body, MOCK_WEBHOOK_SECRET) });
      o = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(o.status).toBe("disputed");
      expect(o.trackingUrl).toMatch(/^https:\/\/example.com\/track\//);
      // The bank handles a disputed payment: it can't be refunded or sent again from here.
      expect((await refundOrder(o.id)).ok).toBe(false);
      expect((await resendOrder(userId, o.id)).ok).toBe(false);

      // Disputed before the print job was sent: it's never sent.
      const second = await paidOrder();
      await fulfillCheckout(second.order.checkoutSessionId!);
      await dispute((await db.order.findUniqueOrThrow({ where: { id: second.order.id } })).paymentRef!);
      await drainQueue();
      const s = await db.order.findUniqueOrThrow({ where: { id: second.order.id } });
      expect(s).toMatchObject({ status: "disputed", providerOrderId: null });
      expect(quiet).toHaveBeenCalled();
    } finally {
      quiet.mockRestore();
    }
  });

  it("a printer update read before a chargeback never undoes it; the disputed order is checked until the printer is done, then a won dispute picks up where the printer got to", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    process.env.ORDER_POLL_MINUTES = "1";
    resetConfigCache();
    try {
      const { order } = await paidOrder();
      await fulfillCheckout(order.checkoutSessionId!);
      await drainQueue();
      const stale = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(stale.status).toBe("created");
      // A status check has read the order and is waiting for the printer when the chargeback lands.
      vi.setSystemTime(Date.now() + 90_000);
      const state = await getPrintRouter().provider("mock").getOrderStatus(stale.providerOrderId!);
      expect(state.status).toBe("in_production");
      await handlePaymentEvent({ type: "payment.reversed", paymentRef: stale.paymentRef!, reason: "disputed" });
      let o = await applyPrintState(stale, state, "status check");
      expect(o).toMatchObject({ status: "disputed", providerStatus: "IN_PRODUCTION" });
      expect(printerStatus(o.statusHistory)).toBe("in_production");
      // The book is still being made, and its emails and tracking are the evidence for the bank.
      expect((await deletionBlockers(userId)).map((b) => b.status)).toEqual(["disputed"]);

      // The worker keeps asking the printer, and saves the tracking once it ships...
      vi.setSystemTime(Date.now() + 65_000);
      expect(await scheduleOrderChecks()).toBe(1);
      await drainQueue();
      o = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(o.status).toBe("disputed");
      expect(o.trackingUrl).toMatch(/^https:\/\/example.com\/track\//);
      expect(printerStatus(o.statusHistory)).toBe("shipped");
      // ...and stops once the printer is done with it.
      vi.setSystemTime(Date.now() + 65_000);
      expect(await scheduleOrderChecks()).toBe(1);
      await drainQueue();
      expect(printerStatus((await db.order.findUniqueOrThrow({ where: { id: order.id } })).statusHistory)).toBe("delivered");
      vi.setSystemTime(Date.now() + 65_000);
      expect(await scheduleOrderChecks()).toBe(0);

      // Won (the message is signed like any payment webhook): the order shows what the printer did meanwhile.
      const body = JSON.stringify({ type: "payment.dispute_closed", paymentRef: stale.paymentRef, won: true });
      await handlePaymentWebhook(body, { "x-mock-signature": sign(body, MOCK_PAYMENT_WEBHOOK_SECRET) });
      o = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(o.status).toBe("delivered");
      expect((o.statusHistory as Array<{ message?: string; detail?: string }>).at(-1)).toMatchObject({ message: "Payment dispute closed: the payment stands", detail: "payment provider" });
      expect((getEmailProvider() as MockEmailProvider).lastTo("test@example.com")?.subject).toMatch(/delivered/i);
      expect(await deletionBlockers(userId)).toEqual([]);
    } finally {
      delete process.env.ORDER_POLL_MINUTES;
      resetConfigCache();
      quiet.mockRestore();
    }
  });

  it("a dispute closed before the book was printed: won sends it to the printer, lost refunds it", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const dispute = async (orderId: string) => {
        const paid = await db.order.findUniqueOrThrow({ where: { id: orderId } });
        await handlePaymentEvent({ type: "payment.reversed", paymentRef: paid.paymentRef!, reason: "disputed" });
        await drainQueue(); // the print job is skipped
        expect(await db.order.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({ status: "disputed", providerOrderId: null });
      };
      const won = await paidOrder();
      await fulfillCheckout(won.order.checkoutSessionId!);
      await dispute(won.order.id);
      // Closed by an admin, since the payment provider's message never came.
      expect(await closeDispute(won.order.id, true, "admin")).toEqual({ ok: true, status: "paid" });
      expect((await closeDispute(won.order.id, true, "admin")).ok).toBe(false);
      await drainQueue();
      expect((await db.order.findUniqueOrThrow({ where: { id: won.order.id } })).status).toBe("created");

      const lost = await paidOrder();
      await fulfillCheckout(lost.order.checkoutSessionId!);
      await dispute(lost.order.id);
      expect(await closeDispute(lost.order.id, false, "admin")).toEqual({ ok: true, status: "refunded" });
      await drainQueue();
      expect(await db.order.findUniqueOrThrow({ where: { id: lost.order.id } })).toMatchObject({ status: "refunded", providerOrderId: null });
      expect((await refundOrder(lost.order.id)).ok).toBe(false);
    } finally {
      quiet.mockRestore();
    }
  });

  it("a chargeback that lands while the print files are being prepared stops the print job", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const storage = getStorage();
    const signedUrl = storage.signedUrl.bind(storage);
    try {
      const { order } = await paidOrder();
      await fulfillCheckout(order.checkoutSessionId!);
      const paid = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      vi.spyOn(storage, "signedUrl").mockImplementationOnce(async (...args: Parameters<typeof storage.signedUrl>) => {
        await handlePaymentEvent({ type: "payment.reversed", paymentRef: paid.paymentRef!, reason: "disputed" });
        return signedUrl(...args);
      });
      expect(await submitOrder(order.id, 1)).toEqual({ skipped: true });
      expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "disputed", providerOrderId: null });
    } finally {
      vi.restoreAllMocks();
      quiet.mockRestore();
    }
  });

  it("rejected by the printer -> fix path: send again with new files, no new charge", async () => {
    const { order } = await paidOrder({ ...address, name: "Reject Test" });
    await fulfillCheckout(order.checkoutSessionId!);
    await drainQueue();
    let o = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(o.status).toBe("rejected");
    expect(o.statusReason).toMatch(/Make new print files/);

    const firstCopy = (await db.orderItem.findFirstOrThrow({ where: { orderId: o.id } })).interiorPdfKey!;
    expect(firstCopy).toContain(`-1-interior.pdf`);
    const r = await resendOrder(userId, o.id);
    expect(r.ok).toBe(true);
    o = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(o).toMatchObject({ status: "paid", providerOrderId: null });
    // The earlier copies go; new ones are made when it's sent again.
    expect(await getStorage().exists(firstCopy)).toBe(false);
    expect((await db.orderItem.findFirstOrThrow({ where: { orderId: o.id } })).interiorPdfKey).toBeNull();
    expect(await db.generationJob.count({ where: { type: "order.submit", status: "queued" } })).toBe(1);
    expect(o.paidAt).not.toBeNull();
    // Someone else can't resend it.
    const stranger = await makeUser("someone@else.test");
    expect((await resendOrder(stranger.id, o.id)).ok).toBe(false);
    await drainQueue();
    expect((await db.orderItem.findFirstOrThrow({ where: { orderId: o.id } })).interiorPdfKey).toContain(`-2-interior.pdf`);
  });

  it("an order the printer never got can be refunded", async () => {
    const { order } = await paidOrder();
    await fulfillCheckout(order.checkoutSessionId!);
    await db.order.update({ where: { id: order.id }, data: { status: "failed", statusReason: "Printer down" } });
    const r = await refundOrder(order.id);
    expect(r.ok).toBe(true);
    const o = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(o.status).toBe("refunded");
    expect(await db.generationJob.count({ where: { type: "order.submit", status: "queued" } })).toBe(0);
    expect((await refundOrder(order.id)).ok).toBe(false);
  });

  it("deleting the child keeps paid orders as records but removes the book link and the PDFs", async () => {
    const { order } = await paidOrder();
    await fulfillCheckout(order.checkoutSessionId!);
    await drainQueue();
    const unpaid = await startCheckout(userId, { bookId, exportId, address, shippingLevel: "MAIL" });
    if (!unpaid.ok) throw new Error(unpaid.message);
    const before = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    const sentCopy = (await db.orderItem.findFirstOrThrow({ where: { orderId: order.id } })).interiorPdfKey!;
    expect(await getStorage().exists(sentCopy)).toBe(true);
    const res = await deleteChildEverything(userId, childId);
    expect(res.ok).toBe(true);
    const after = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after).toMatchObject({ bookId: null, status: "created", bookTitle: before.bookTitle });
    expect(await db.orderItem.findFirstOrThrow({ where: { orderId: order.id } })).toMatchObject({ bookId: null, bookTitle: before.bookTitle });
    expect(await getStorage().exists(sentCopy)).toBe(false);
    expect(await db.order.findUnique({ where: { id: unpaid.orderId } })).toBeNull();
    expect((await refreshOrderStatus(order.id))?.status).toBe("created");
  });

  it("never trusts a price or speed from the browser", async () => {
    const r = await startCheckout(userId, { bookId, exportId, address, shippingLevel: "TELEPORT" });
    expect(r.ok).toBe(false);
    const ok = await startCheckout(userId, { bookId, exportId, address, shippingLevel: "EXPRESS", ...({ totalCents: 1 } as object) });
    if (!ok.ok) throw new Error(ok.message);
    const q = await shippingQuotes(userId, { bookId, exportId, address });
    if (!q.ok) throw new Error(q.message);
    const o = await db.order.findUniqueOrThrow({ where: { id: ok.orderId } });
    expect(o.totalCents).toBe(q.quotes.find((x) => x.shippingLevel === "EXPRESS")!.totalCents);
  });
});
