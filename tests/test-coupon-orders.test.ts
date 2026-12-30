/**
 * Test orders, placed with a test coupon (lib/coupons), and cancelling an order (cancelOrder): what never
 * gets to the printer, and what is stopped there.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AdminOrders from "@/app/admin/orders/page";
import { cancelOrderAction } from "@/app/admin/orders/actions";
import CouponPage from "@/app/coupon/[code]/page";
import BuyPage from "@/app/books/[id]/order/page";
import OrderPage from "@/app/orders/[id]/page";
import { createAndStartBook } from "@/lib/books/service";
import { bookDeletion } from "@/lib/books/deleteBook";
import { printedOnTheWay } from "@/lib/books/gift";
import { isBookPaid } from "@/lib/books/paid";
import { createChild } from "@/lib/children/service";
import { resetConfigCache } from "@/lib/config";
import { createCoupon, listCoupons, saveCoupon } from "@/lib/coupons/service";
import { db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { cardCents, chargeCents } from "@/lib/orders/pricing";
import { approveForPrint, cancelOrder, fulfillCheckout, refreshOrderStatus, refundOrder, resendOrder, shippingQuotes, startCheckout, submitGaveUp, submitOrder } from "@/lib/orders/service";
import { deleteTestOrder } from "@/lib/orders/testOrders";
import { paidCounts, resetPayerCache } from "@/lib/payments/payer";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { MockPaymentProvider } from "@/lib/providers/payment/mock";
import { MockPrintProvider } from "@/lib/providers/print/mock";
import { PracticePrinter } from "@/lib/providers/print/practice";
import { PrintRouter } from "@/lib/providers/print/router";
import { getPrintRouter, resetProviders } from "@/lib/providers/registry";
import { buildBookView } from "@/lib/books/view";
import { HOUSE_STYLE } from "@/lib/schemas/theme";
import { getStorage } from "@/lib/storage";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { makeUser, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as { id: string; email: string } | null }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<typeof import("@/lib/auth")>()), getCurrentUser: async () => session.user, getOptionalUser: async () => session.user }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", async (original) => ({ ...(await original<typeof import("next/navigation")>()), useRouter: () => ({ refresh: vi.fn() }) }));

const ADMIN = "boss@storystar.test";
const address = { name: "Grandma Rose", street1: "12 Elm Street", city: "Springfield", stateCode: "IL", postcode: "62704", countryCode: "US", phone: "217-555-0100" };
type Who = { id: string; email: string };
let rose: Who;
let admin: Who;
let childId: string;
let themeId: string;
let emails: MockEmailProvider;
/** Stands for Lulu: the site's own printer. */
let printer: MockPrintProvider;

const env = (vars: Record<string, string>) => {
  for (const [k, v] of Object.entries(vars)) vi.stubEnv(k, v);
  resetConfigCache();
  resetPayerCache();
};
const give = async (more: Record<string, unknown> = {}) => {
  const r = await createCoupon({ email: ADMIN }, { note: "Aunt Rose", kind: "test", shipping: false, uses: "2", days: "90", ...more });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  expect((await saveCoupon(rose.id, r.coupon.code)).ok).toBe(true);
  return r.coupon;
};
const choose = async () => {
  const res = await createAndStartBook(rose.id, { childId, themeId, options: { length: 12, readingLevel: "4-6", style: HOUSE_STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false } });
  if (!res.ok) throw new Error(res.message);
  return res.bookId;
};
const orderOf = (id: string) => db.order.findUniqueOrThrow({ where: { id }, include: { couponUse: true } });
const buy = async (level = "MAIL") => {
  const bookId = await choose();
  const r = await startCheckout(rose.id, { bookId, exportId: "", address, shippingLevel: level });
  if (!r.ok) throw new Error(r.message);
  return { bookId, order: await orderOf(r.orderId) };
};
/** The book is finished and its print files are made: what is left is approving it. */
const finish = async (bookId: string) => {
  await db.book.update({ where: { id: bookId }, data: { status: "ready", title: "The Moon Garden" } });
  await db.page.create({ data: { bookId, index: 0, kind: "story", layout: "fullBleed", text: "Hello.", imageStatus: "ready", scene: {} } });
  const book = await db.book.findUniqueOrThrow({ where: { id: bookId }, include: { pages: true } });
  const dir = `users/${rose.id}/children/${childId}/books/${bookId}/exports`;
  for (const f of ["i", "c"]) await getStorage().put(`${dir}/${f}.pdf`, Buffer.from("%PDF"), "application/pdf");
  const { id } = await db.bookExport.create({ data: { bookId, userId: rose.id, productId: "hardcover-square-8.5", provider: "mock", sku: "x", status: "ready", pageCount: 24, preflightOk: true, contentKey: (await buildBookView(book)).contentKey, interiorKey: `${dir}/i.pdf`, coverKey: `${dir}/c.pdf` } });
  return id;
};
const approve = async (bookId: string) => {
  const r = await approveForPrint(rose.id, bookId, await finish(bookId));
  if (!r.ok) throw new Error(r.message);
  return r.orderId;
};
const orderPage = async (id: string) => renderToStaticMarkup(await OrderPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }));
const adminList = async (sp = {}) => renderToStaticMarkup(await AdminOrders({ searchParams: Promise.resolve(sp) }));
const messages = (o: { statusHistory: unknown }) => (o.statusHistory as Array<{ message?: string }>).map((h) => h.message);

beforeEach(async () => {
  env({ PAY_FIRST: "true", STORY_REVIEW: "true", ADMIN_EMAILS: ADMIN });
  emails = new MockEmailProvider();
  printer = new MockPrintProvider(3600);
  resetProviders({ printRouter: new PrintRouter([printer], new PracticePrinter(3600)), payment: new MockPaymentProvider(), email: emails });
  await resetDb();
  await db.coupon.deleteMany();
  await syncBuiltInThemes(true);
  rose = await makeUser("rose@example.com");
  admin = await makeUser(ADMIN);
  session.user = rose;
  themeId = (await listThemesForUser(rose.id)).find((t) => t.slug === "space-explorer")!.id;
  const child = await createChild(rose.id, { firstName: "Oliver", age: 5, pronouns: "he", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
  if (!child.ok) throw new Error("child");
  childId = child.id;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetConfigCache();
  resetPayerCache();
  resetProviders();
});

describe("a test order", () => {
  it("goes through every step to the end, and the printer never hears of it", async () => {
    const asked = [vi.spyOn(printer, "createOrder"), vi.spyOn(printer, "findOrderByExternalId"), vi.spyOn(printer, "getOrderStatus"), vi.spyOn(printer, "cancelOrder")];
    await give();
    const { bookId, order } = await buy("EXPRESS");
    expect(order).toMatchObject({ provider: "test", status: "paid", prepaid: true, paymentProvider: "coupon", couponCents: order.totalCents });
    expect(cardCents(order)).toBe(0);
    // The book is written and drawn like any other.
    expect(await isBookPaid(bookId)).toBe(true);
    expect(await db.generationJob.count({ where: { bookId, type: "book.outline" } })).toBe(1);
    await approve(bookId);
    await submitOrder(order.id, 1);
    // A retry, and a retry after a crash, stay with the practice printer too.
    await submitOrder(order.id, 2);
    const sent = await orderOf(order.id);
    expect(sent).toMatchObject({ status: "created", provider: "test", providerOrderId: expect.stringMatching(/^mock-o-/) });

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * 3600_000 + 1000 });
    await refreshOrderStatus(order.id);
    expect(await orderOf(order.id)).toMatchObject({ status: "shipped", trackingUrl: null, trackingNumber: expect.stringMatching(/^TEST/) });
    vi.setSystemTime(Date.now() + 3600_000);
    await refreshOrderStatus(order.id);
    expect((await orderOf(order.id)).status).toBe("delivered");
    // There is no copy to keep the book for.
    expect(await bookDeletion(rose.id, bookId)).toMatchObject({ blockers: [], justShipped: false });
    for (const a of asked) expect(a).not.toHaveBeenCalled();
    // Every email about it says what it is.
    const about = emails.sent.filter((e) => e.to === rose.email);
    expect(about.map((e) => e.subject)).toEqual([expect.stringMatching(/^Test order: Order confirmed/), expect.stringMatching(/^Test order: On its way/), expect.stringMatching(/^Test order: Delivered/)]);
    for (const e of about) expect(e.text).toContain("This is a test order, so nothing is printed or sent.");
  });

  it("sent again after a problem, it still never leaves", async () => {
    await give();
    const { bookId, order } = await buy();
    await approve(bookId);
    await db.order.update({ where: { id: order.id }, data: { status: "failed" } });
    const create = vi.spyOn(printer, "createOrder");
    expect((await resendOrder(rose.id, order.id)).ok).toBe(true);
    await submitOrder(order.id, 1);
    expect(await orderOf(order.id)).toMatchObject({ provider: "test", status: "created" });
    expect(create).not.toHaveBeenCalled();
  });

  it("covers every way of sending, and works before the live site takes money or prints", async () => {
    await give();
    const bookId = await choose();
    const live = { NODE_ENV: "production", APP_URL: "https://storystar.test", AUTH_SECRET: "x".repeat(40), STORAGE_PROVIDER: "local", PRINT_PROVIDER: "lulu", LULU_CLIENT_KEY: "k", LULU_CLIENT_SECRET: "s", LULU_API_BASE: "https://api.sandbox.lulu.com", ALLOW_LIVE_ORDERS: "false", STRIPE_SECRET_KEY: "sk_test_x", PAYMENT_PROVIDER: "stripe" };
    env(live);
    const q = await shippingQuotes(rose.id, { bookId, exportId: "", address });
    if (!q.ok) throw new Error(q.message);
    expect(q.quotes.length).toBeGreaterThan(1);
    expect(q.quotes.every((x) => chargeCents(x) === 0)).toBe(true);
    const r = await startCheckout(rose.id, { bookId, exportId: "", address, shippingLevel: "EXPRESS" });
    if (!r.ok) throw new Error(r.message);
    expect(await orderOf(r.orderId)).toMatchObject({ provider: "test", status: "paid" });
    expect(await isBookPaid(bookId)).toBe(true);
  });

  it("the same person can place as many as the coupon is for", async () => {
    const c = await give();
    await buy();
    expect((await saveCoupon(rose.id, c.code)).ok).toBe(true);
    const second = await buy();
    expect(await saveCoupon(rose.id, c.code)).toEqual({ ok: false, message: "This coupon has already been used." });
    // Deleting one makes room again.
    expect((await deleteTestOrder(second.order.id)).ok).toBe(true);
    expect((await listCoupons())[0]).toMatchObject({ state: "on" });
    expect((await saveCoupon(rose.id, c.code)).ok).toBe(true);
  });

  it("only a test coupon makes one, and one that is real can't be deleted", async () => {
    await give({ kind: "book", shipping: true, uses: "1" });
    const { order } = await buy();
    expect(order.provider).toBe("mock");
    expect(await deleteTestOrder(order.id)).toMatchObject({ ok: false, message: expect.stringContaining("Cancel it instead") });
    expect(await orderPage(order.id)).not.toContain("test order");
  });

  it("its pages say what it is, and it isn't counted as money", async () => {
    const c = await give();
    const link = renderToStaticMarkup(await CouponPage({ params: Promise.resolve({ code: c.code }) }));
    expect(link).toContain("Make a test book");
    expect(link).toContain("Nothing is printed or sent.");
    // Saving it, or signing in from its link, is what makes them a tester: said before either.
    expect(link).toContain("It also makes you one of our testers");
    expect(link).toContain("It works for 2 test orders and has no cash value.");
    const bookId = await choose();
    expect(renderToStaticMarkup(await BuyPage({ params: Promise.resolve({ id: bookId }), searchParams: Promise.resolve({}) }))).toMatch(/Coupon: Test order\.<\/span> It pays for everything, and nothing is printed or sent\. You&#x27;re one of our testers: tap Send feedback on any page/);
    const { order } = await buy();
    expect(await orderPage(order.id)).toContain("This is a test order, so nothing is printed or sent.");
    session.user = admin;
    const list = await adminList();
    expect(list).toContain("Test order");
    expect(list).toContain("Test printer");
    expect(list).toContain("$0.00 paid · $0.00 margin");
    expect(await orderPage(order.id)).toContain("Coupon (a test, nothing to pay)");
    // Nothing was printed for them, and no parcel is on its way.
    expect((await paidCounts(rose.id)).orders).toBe(0);
    await approve(order.bookId!);
    expect(await printedOnTheWay(rose.id, order.bookId!)).toBe(false);
  });
});

describe("cancelling an order", () => {
  const cancelled = async (id: string) => {
    const o = await orderOf(id);
    expect(o.status).toBe("refunded");
    expect(messages(o)).toContain("Cancelled before it was printed");
    expect(await db.generationJob.count({ where: { type: "order.submit", status: "queued" } })).toBe(0);
    return o;
  };

  it("one that waits for its book is closed, gives the coupon back and is never printed", async () => {
    const c = await give({ kind: "book", shipping: true, uses: "1" });
    const { bookId, order } = await buy();
    const create = vi.spyOn(printer, "createOrder");
    session.user = admin;
    expect(await adminList()).toContain('data-testid="cancel-order"');
    expect(await orderPage(order.id)).toContain("It hasn&#x27;t gone to the printer yet.");
    const fd = new FormData();
    fd.set("orderId", order.id);
    fd.set("back", "/admin/orders");
    const ref = order.id.slice(-8).toUpperCase();
    await expect(cancelOrderAction(fd)).rejects.toMatchObject({ digest: expect.stringContaining(`/admin/orders?cancelled=${ref}`) });
    await cancelled(order.id);
    const list = await adminList({ cancelled: ref });
    expect(list).toContain(`Order ${ref} is cancelled.`);
    expect(list).toMatch(/data-testid="order-status">Cancelled</);
    expect(list).not.toContain('data-testid="cancel-order"');
    // It is found by the label it carries.
    expect(await adminList({ status: "cancelled" })).toContain(ref);
    expect(await adminList({ status: "refunded" })).not.toContain(ref);
    // Finishing and approving the book afterwards does nothing.
    expect(await approveForPrint(rose.id, bookId, await finish(bookId))).toMatchObject({ ok: false });
    expect(await submitOrder(order.id, 1)).toEqual({ skipped: true });
    expect(create).not.toHaveBeenCalled();
    session.user = rose;
    expect(await orderPage(order.id)).toContain("This order was cancelled, so nothing is printed or sent.");
    expect((await saveCoupon(rose.id, c.code)).ok).toBe(true);
  });

  it("only an admin can", async () => {
    await give({ kind: "book", shipping: true, uses: "1" });
    const { order } = await buy();
    const fd = new FormData();
    fd.set("orderId", order.id);
    await expect(cancelOrderAction(fd)).rejects.toMatchObject({ digest: expect.stringContaining("/orders") });
    expect((await orderOf(order.id)).status).toBe("paid");
    expect(await orderPage(order.id)).not.toContain("cancel-order");
  });

  it("one the printer has is stopped there first, until it starts printing", async () => {
    await give({ kind: "book", shipping: true, uses: "1" });
    const { bookId, order } = await buy();
    await approve(bookId);
    await submitOrder(order.id, 1);
    const job = (await orderOf(order.id)).providerOrderId!;
    const stop = vi.spyOn(printer, "cancelOrder");
    // The printer can't be asked: nothing changes.
    stop.mockRejectedValueOnce(new Error("HTTP 502"));
    expect(await cancelOrder(order.id)).toEqual({ ok: false, message: expect.stringMatching(/^The order wasn't cancelled\. .*502/) });
    // Too late.
    stop.mockResolvedValueOnce({ providerOrderId: job, status: "created", providerStatus: "PRODUCTION_READY" });
    expect(await cancelOrder(order.id)).toEqual({ ok: false, message: expect.stringContaining("already working on it (PRODUCTION_READY)") });
    expect((await orderOf(order.id)).status).toBe("created");
    expect((await cancelOrder(order.id)).ok).toBe(true);
    expect(stop).toHaveBeenLastCalledWith(job);
    await cancelled(order.id);
    // Neither the printer's own message nor a check brings it back.
    await refreshOrderStatus(order.id);
    expect((await orderOf(order.id)).status).toBe("refunded");

    await db.order.update({ where: { id: order.id }, data: { status: "in_production" } });
    expect(await cancelOrder(order.id)).toEqual({ ok: false, message: 'This order can\'t be cancelled any more: it is "Printing".' });
  });

  it("finds a print job whose number was never written down", async () => {
    await give({ kind: "book", shipping: true, uses: "1" });
    const { bookId, order } = await buy();
    await approve(bookId);
    const lost = await printer.getOrderStatus(`mock-o-${Date.now()}-lost`);
    const find = vi.spyOn(printer, "findOrderByExternalId").mockRejectedValueOnce(new Error("HTTP 502")).mockResolvedValue(lost);
    const stop = vi.spyOn(printer, "cancelOrder");
    expect(await cancelOrder(order.id)).toMatchObject({ ok: false, message: expect.stringContaining("couldn't ask the printer") });
    expect((await orderOf(order.id)).status).toBe("paid");
    expect((await cancelOrder(order.id)).ok).toBe(true);
    expect(find).toHaveBeenLastCalledWith(order.id);
    expect(stop).toHaveBeenCalledWith(lost.providerOrderId);
    await cancelled(order.id);
  });

  it("waits while the worker is sending it, and one closed during that is stopped at the printer", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await give({ kind: "book", shipping: true, uses: "1" });
    const { bookId, order } = await buy();
    await approve(bookId);
    await db.generationJob.updateMany({ where: { type: "order.submit" }, data: { status: "running" } });
    expect(await cancelOrder(order.id)).toMatchObject({ ok: false, message: expect.stringContaining("Try again in a minute") });
    await db.generationJob.deleteMany({ where: { type: "order.submit" } });

    // Cancelled while the printer's answer is on its way.
    const create = printer.createOrder.bind(printer);
    vi.spyOn(printer, "createOrder").mockImplementationOnce(async (input) => {
      const made = await create(input);
      expect((await cancelOrder(order.id)).ok).toBe(true);
      return made;
    });
    const stop = vi.spyOn(printer, "cancelOrder");
    expect(await submitOrder(order.id, 1)).toMatchObject({ cancelled: true });
    expect(stop).toHaveBeenCalledTimes(1);
    expect((await cancelled(order.id)).providerStatus).toBe("CANCELED");
  });

  it("one sent just before it was closed is stopped at the printer too", async () => {
    await give({ kind: "book", shipping: true, uses: "1" });
    const { bookId, order } = await buy();
    await approve(bookId);
    // The worker finishes sending it between the look at the printer and the order being closed.
    vi.spyOn(printer, "findOrderByExternalId").mockImplementationOnce(async () => {
      await submitOrder(order.id, 1);
      return null;
    });
    const stop = vi.spyOn(printer, "cancelOrder");
    expect((await cancelOrder(order.id)).ok).toBe(true);
    expect(stop).toHaveBeenCalledWith((await orderOf(order.id)).providerOrderId);
    expect((await orderOf(order.id)).status).toBe("refunded");
  });

  it("gives a card payment back", async () => {
    const pay = new MockPaymentProvider();
    resetProviders({ printRouter: new PrintRouter([printer]), payment: pay, email: emails });
    const { order } = await buy();
    pay.pay(order.checkoutSessionId!);
    await fulfillCheckout(order.checkoutSessionId!);
    const refund = vi.spyOn(pay, "refund");
    expect((await cancelOrder(order.id)).ok).toBe(true);
    expect(refund).toHaveBeenCalledTimes(1);
    expect(messages(await orderOf(order.id)).at(-1)).toMatch(/^Cancelled before it was printed\. Refunded \(/);
  });

  it("one stopped at the printer whose money didn't go back waits for an admin, and the parent can't send it again", async () => {
    const pay = new MockPaymentProvider();
    resetProviders({ printRouter: new PrintRouter([printer]), payment: pay, email: emails });
    const { bookId, order } = await buy();
    pay.pay(order.checkoutSessionId!);
    await fulfillCheckout(order.checkoutSessionId!);
    await approve(bookId);
    await submitOrder(order.id, 1);
    const before = emails.sent.length;
    vi.spyOn(pay, "refund").mockRejectedValueOnce(new Error("HTTP 500"));
    expect(await cancelOrder(order.id)).toEqual({ ok: false, message: expect.stringMatching(/^It won't be printed, but the money hasn't gone back yet\./) });
    expect((await orderOf(order.id)).status).toBe("cancelled");
    // They aren't told to fix anything, and it doesn't print after all.
    expect(emails.sent.slice(before)).toEqual([]);
    const page = await orderPage(order.id);
    expect(page).toContain("This order was cancelled, so nothing is printed or sent. We&#x27;re sending your money back.");
    expect(page).not.toContain('data-testid="resend"');
    expect(await resendOrder(rose.id, order.id)).toEqual({ ok: false, message: "This order was cancelled, so it can't be sent again." });
    expect((await bookDeletion(rose.id, bookId)).blockers).toEqual([]);
    session.user = admin;
    expect(await adminList({ status: "cancelled" })).toContain("1 need attention");
    expect((await refundOrder(order.id)).ok).toBe(true);
    expect((await orderOf(order.id)).status).toBe("refunded");
    // Unless an admin sends it again: then it is an ordinary order.
    await db.order.update({ where: { id: order.id }, data: { status: "cancelled" } });
    expect((await resendOrder(admin.id, order.id, { admin: true })).ok).toBe(true);
    await submitOrder(order.id, 1);
    await db.order.update({ where: { id: order.id }, data: { status: "rejected" } });
    expect((await resendOrder(rose.id, order.id)).ok).toBe(true);
  });

  it("one closed after a try whose answer was lost is stopped by the next try, or an admin hears of it", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await give({ kind: "book", shipping: true, uses: "1" });
    const { bookId, order } = await buy();
    await approve(bookId);
    // The first try timed out after the printer had made the job; it is queued to run again.
    await db.generationJob.updateMany({ where: { type: "order.submit" }, data: { attempts: 1 } });
    const lost = await printer.getOrderStatus(`mock-o-${Date.now()}-late`);
    vi.spyOn(printer, "findOrderByExternalId").mockResolvedValue(lost);
    expect((await refundOrder(order.id)).ok).toBe(true);
    expect(await db.generationJob.count({ where: { type: "order.submit", status: "queued" } })).toBe(1);
    const stop = vi.spyOn(printer, "cancelOrder").mockRejectedValueOnce(new Error("HTTP 502"));
    await expect(submitOrder(order.id, 2)).rejects.toThrow("502");
    const before = emails.sent.length;
    await submitGaveUp(order.id, "HTTP 502");
    const told = emails.sent.slice(before);
    expect(told.map((e) => e.to)).toEqual([ADMIN]);
    expect(told[0].subject).toContain("is cancelled but may still be printed");
    // The try after that stops it, and then there is nothing left to do or to ask.
    expect(await submitOrder(order.id, 3)).toEqual({ providerOrderId: lost.providerOrderId, cancelled: true });
    expect(stop).toHaveBeenLastCalledWith(lost.providerOrderId);
    expect(await orderOf(order.id)).toMatchObject({ status: "refunded", providerOrderId: lost.providerOrderId });
    expect(await submitOrder(order.id, 4)).toEqual({ skipped: true });
    const ask = vi.spyOn(printer, "getOrderStatus");
    await refreshOrderStatus(order.id);
    expect(ask).not.toHaveBeenCalled();
    session.user = admin;
    expect(await adminList()).not.toContain("Check now");
  });

  it("one refunded while the printer was being asked about it is stopped there", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await give({ kind: "book", shipping: true, uses: "1" });
    const { bookId, order } = await buy();
    await approve(bookId);
    const lost = await printer.getOrderStatus(`mock-o-${Date.now()}-found`);
    vi.spyOn(printer, "findOrderByExternalId").mockImplementationOnce(async () => {
      await db.order.update({ where: { id: order.id }, data: { status: "refunded" } });
      return lost;
    });
    const stop = vi.spyOn(printer, "cancelOrder");
    expect(await submitOrder(order.id, 2)).toEqual({ providerOrderId: lost.providerOrderId, cancelled: true });
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("one the parent sent again while its refund was under way is stopped at the printer, and its history keeps both", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const pay = new MockPaymentProvider();
    resetProviders({ printRouter: new PrintRouter([printer]), payment: pay, email: emails });
    const { bookId, order } = await buy();
    pay.pay(order.checkoutSessionId!);
    await fulfillCheckout(order.checkoutSessionId!);
    await approve(bookId);
    await submitOrder(order.id, 1);
    const first = (await orderOf(order.id)).providerOrderId!;
    await db.order.update({ where: { id: order.id }, data: { status: "rejected" } });
    const stop = vi.spyOn(printer, "cancelOrder");
    const refund = pay.refund.bind(pay);
    vi.spyOn(pay, "refund").mockImplementationOnce(async (ref) => {
      expect((await resendOrder(rose.id, order.id)).ok).toBe(true);
      await submitOrder(order.id, 1);
      return refund(ref);
    });
    expect((await refundOrder(order.id)).ok).toBe(true);
    const now = await orderOf(order.id);
    expect(now.status).toBe("refunded");
    expect(now.providerOrderId).not.toBe(first);
    expect(stop.mock.calls).toEqual([[now.providerOrderId]]);
    expect(messages(now).some((m) => m?.startsWith("Sent again"))).toBe(true);
  });

  it("an unpaid one, or one that is gone, has nothing to cancel", async () => {
    const { order } = await buy();
    expect(await cancelOrder(order.id)).toMatchObject({ ok: false, message: expect.stringContaining("Waiting for payment") });
    expect(await cancelOrder("nope")).toEqual({ ok: false, message: "Order not found." });
    expect(getPrintRouter().provider("test").name).toBe("test");
    expect(await enqueue("order.status", { orderId: order.id }, { userId: rose.id })).toBeTruthy();
  });
});
