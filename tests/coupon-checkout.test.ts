/**
 * Coupons at checkout (lib/orders/service.ts with lib/coupons): what comes off the price, an order with
 * nothing left to pay, one use for one order, getting it back, and the live site before it takes real money.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { createChild } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { isBookPaid } from "@/lib/books/paid";
import { buildBookView } from "@/lib/books/view";
import { createCoupon, listCoupons, saveCoupon, savedCoupon, setCouponOff } from "@/lib/coupons/service";
import { addToCart, getCart, startCartCheckout, stepCartQuantity } from "@/lib/orders/cart";
import { cardCents, chargeCents, customerLines, type CustomerQuote } from "@/lib/orders/pricing";
import { fulfillCheckout, NOT_OPEN, notOpen, refundOrder, shippingQuotes, startCheckout } from "@/lib/orders/service";
import { deleteTestOrder } from "@/lib/orders/testOrders";
import { isPayer, resetPayerCache } from "@/lib/payments/payer";
import { HOUSE_STYLE } from "@/lib/schemas/theme";
import { getStorage } from "@/lib/storage";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { getPaymentProvider, resetProviders } from "@/lib/providers/registry";
import { PrintRouter } from "@/lib/providers/print/router";
import { MockPrintProvider } from "@/lib/providers/print/mock";
import { MockPaymentProvider } from "@/lib/providers/payment/mock";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import AdminCoupons from "@/app/admin/coupons/page";
import AdminOrders from "@/app/admin/orders/page";
import CartPage from "@/app/cart/page";
import OrderPage from "@/app/orders/[id]/page";
import BuyPage from "@/app/books/[id]/order/page";
import { makeUser, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as { id: string; email: string } | null }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<typeof import("@/lib/auth")>()), getCurrentUser: async () => session.user, getOptionalUser: async () => session.user }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", async (original) => ({ ...(await original<typeof import("next/navigation")>()), useRouter: () => ({ refresh: vi.fn() }) }));

const ADMIN = "boss@storystar.test";
const address = { name: "Grandma Rose", street1: "12 Elm Street", city: "Springfield", stateCode: "IL", postcode: "62704", countryCode: "US", phone: "217-555-0100" };
/** The live site with Lulu itself printing, and Stripe still on test keys. */
const LIVE_PRINTER = { NODE_ENV: "production", APP_URL: "https://storystar.test", AUTH_SECRET: "x".repeat(40), STORAGE_PROVIDER: "local", PRINT_PROVIDER: "lulu", LULU_CLIENT_KEY: "k", LULU_CLIENT_SECRET: "s", LULU_API_BASE: "https://api.lulu.com", ALLOW_LIVE_ORDERS: "true", STRIPE_SECRET_KEY: "sk_test_x", PAYMENT_PROVIDER: "stripe" };

let rose: { id: string; email: string };
let june: { id: string; email: string };
let admin: { id: string; email: string };
let childId: string;
let themeId: string;
let emails: MockEmailProvider;
const env = (vars: Record<string, string>) => {
  for (const [k, v] of Object.entries(vars)) vi.stubEnv(k, v);
  resetConfigCache();
  resetPayerCache();
};
const payments = () => getPaymentProvider() as MockPaymentProvider;
const orderOf = (id: string) => db.order.findUniqueOrThrow({ where: { id }, include: { items: true, couponUse: true } });
const make = async (more: Record<string, unknown> = {}) => {
  const r = await createCoupon({ email: ADMIN }, { note: "Aunt Rose", kind: "book", shipping: true, uses: "1", days: "90", ...more });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.coupon;
};
const give = async (more: Record<string, unknown> = {}, who = rose) => {
  const c = await make(more);
  expect((await saveCoupon(who.id, c.code)).ok).toBe(true);
  return c;
};
const choose = async (who = rose) => {
  const child = who.id === rose.id ? { ok: true as const, id: childId } : await createChild(who.id, { firstName: "June", age: 4, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
  if (!child.ok) throw new Error("child");
  const res = await createAndStartBook(who.id, { childId: child.id, themeId, options: { length: 12, readingLevel: "4-6", style: HOUSE_STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false } });
  if (!res.ok) throw new Error(res.message);
  return res.bookId;
};
const buy = (bookId: string, more: Record<string, unknown> = {}, who = rose) => startCheckout(who.id, { bookId, exportId: "", address, shippingLevel: "MAIL", ...more });
const bought = async (bookId: string, more = {}, who = rose) => {
  const r = await buy(bookId, more, who);
  if (!r.ok) throw new Error(r.message);
  return { ...r, order: await orderOf(r.orderId) };
};
/** A finished book with print files, ready to order copies of. */
const finished = async (title: string) => {
  const bookId = await choose();
  await db.book.update({ where: { id: bookId }, data: { status: "ready", title } });
  await db.page.create({ data: { bookId, index: 0, kind: "story", layout: "fullBleed", text: "Hello.", imageStatus: "ready", scene: {} } });
  const book = await db.book.findUniqueOrThrow({ where: { id: bookId }, include: { pages: true } });
  const dir = `users/${rose.id}/children/${childId}/books/${bookId}/exports`;
  await db.bookExport.create({ data: { bookId, userId: rose.id, productId: "hardcover-square-8.5", provider: "mock", sku: "x", status: "ready", pageCount: 24, preflightOk: true, contentKey: (await buildBookView(book)).contentKey, interiorKey: `${dir}/i.pdf`, coverKey: `${dir}/c.pdf` } });
  for (const f of ["i", "c"]) await getStorage().put(`${dir}/${f}.pdf`, Buffer.from("%PDF"), "application/pdf");
  return bookId;
};

beforeEach(async () => {
  env({ PAY_FIRST: "true", STORY_REVIEW: "true", ADMIN_EMAILS: ADMIN });
  emails = new MockEmailProvider();
  resetProviders({ printRouter: new PrintRouter([new MockPrintProvider(60)]), payment: new MockPaymentProvider(), email: emails });
  await resetDb();
  await db.coupon.deleteMany();
  await syncBuiltInThemes(true);
  rose = await makeUser("rose@example.com");
  june = await makeUser("june@example.com");
  admin = await makeUser(ADMIN);
  session.user = rose;
  themeId = (await listThemesForUser(rose.id)).find((t) => t.slug === "space-explorer")!.id;
  const child = await createChild(rose.id, { firstName: "Oliver", age: 5, pronouns: "he", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
  if (!child.ok) throw new Error("child");
  childId = child.id;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetConfigCache();
  resetPayerCache();
  resetProviders();
});

describe("a coupon for one whole book", () => {
  it("leaves nothing to pay: no checkout, the book starts at once, and the coupon is used", async () => {
    const c = await give();
    const bookId = await choose();
    const q = await shippingQuotes(rose.id, { bookId, exportId: "", address });
    if (!q.ok) throw new Error(q.message);
    expect(q.quotes.map(chargeCents)[0]).toBe(0);
    // A faster way costs only the difference.
    expect(q.quotes.slice(1).every((x) => chargeCents(x) > 0 && chargeCents(x) < x.totalCents)).toBe(true);
    for (const x of q.quotes) expect(customerLines(x, q.books).reduce((s, l) => s + l.cents, 0)).toBe(chargeCents(x));

    const opened = vi.spyOn(MockPaymentProvider.prototype, "createCheckout");
    const { url, order } = await bought(bookId, { couponCode: c.code });
    expect(opened).not.toHaveBeenCalled();
    expect(url).toBe(`/orders/${order.id}`);
    expect(order).toMatchObject({ status: "paid", prepaid: true, paymentProvider: "coupon", checkoutSessionId: null, live: false, couponUse: { cents: order.totalCents, usedAt: expect.any(Date) } });
    expect(order.totalCents).toBeGreaterThan(0);
    expect(cardCents(order)).toBe(0);
    expect(await isBookPaid(bookId)).toBe(true);
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("generating");
    expect(await db.generationJob.count({ where: { bookId, type: "book.outline" } })).toBe(1);
    expect(await savedCoupon(rose.id)).toBeNull();
    // The email never says a payment came in.
    expect(emails.sent.at(-1)!.text).toMatch(/Your coupon covers this order and we've started writing/);
    expect(emails.sent.at(-1)!.text).not.toMatch(/payment|\$/);
    // It works once.
    expect(await saveCoupon(rose.id, c.code)).toEqual({ ok: false, message: "You have already used this coupon." });
    const next = await bought(await choose());
    expect(next.order).toMatchObject({ status: "awaiting_payment", couponCents: 0, couponUse: null });
  });

  it("without shipping, or sent faster, takes the rest by card", async () => {
    await give({ shipping: false });
    const bookId = await choose();
    const { order } = await bought(bookId);
    const quote = order.quote as unknown as CustomerQuote;
    expect(cardCents(order)).toBe(Math.round(quote.printer.shippingCost * 100));
    expect(payments().session(order.checkoutSessionId!)!.amountCents).toBe(cardCents(order));
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("unpaid");
    const errors = vi.spyOn(console, "error");
    payments().pay(order.checkoutSessionId!);
    await fulfillCheckout(order.checkoutSessionId!);
    expect(errors).not.toHaveBeenCalled();
    expect(await orderOf(order.id)).toMatchObject({ status: "paid", couponUse: { usedAt: expect.any(Date) } });
    expect(emails.sent.at(-1)!.text).toContain(`$${(cardCents(order) / 100).toFixed(2)}`);

    // One that covers shipping still leaves the difference when it is sent faster.
    await give({}, june);
    const fast = await bought(await choose(june), { shippingLevel: "EXPRESS" }, june);
    expect(cardCents(fast.order)).toBeGreaterThan(0);
    expect(cardCents(fast.order)).toBeLessThan(Math.round((fast.order.quote as unknown as CustomerQuote).printer.shippingCost * 100));
  });

  it("in a cart covers one copy, and the rest is paid", async () => {
    const [a, b] = [await finished("The Moon Garden"), await finished("The Night Train")];
    // Printed copies of books that are bought already.
    for (const bookId of [a, b]) await db.order.create({ data: { userId: rose.id, bookId, provider: "mock", bookTitle: "T", status: "delivered", paidAt: new Date(), prepaid: true, printApprovedAt: new Date() } });
    for (const id of [a, b]) await addToCart(rose.id, id);
    await stepCartQuantity(rose.id, b, 1);
    const cart = await getCart(rose.id);
    const full = await shippingQuotes(rose.id, { lines: cart.lines.map((l) => ({ bookId: l.bookId, exportId: (l.print as { exportId: string }).exportId, quantity: l.quantity })), address });
    if (!full.ok) throw new Error(full.message);
    const c = await give();
    const r = await startCartCheckout(rose.id, { key: cart.key, address, shippingLevel: "MAIL", couponCode: c.code });
    if (!r.ok) throw new Error(r.message);
    const order = await orderOf(r.orderId);
    expect(order.totalCents).toBe(full.quotes[0].totalCents);
    // Three copies cost about the same: two are left.
    const books = order.totalCents - Math.round(full.quotes[0].printer.shippingCost * 100);
    expect(Math.abs(cardCents(order) - (books * 2) / 3)).toBeLessThan(5);
    expect(await db.cartItem.count({ where: { userId: rose.id } })).toBe(2);
    payments().pay(order.checkoutSessionId!);
    await fulfillCheckout(order.checkoutSessionId!);
    expect(await db.cartItem.count({ where: { userId: rose.id } })).toBe(0);
  });
});

describe("one use for one order", () => {
  it("two orders at once, or two tabs, never use it twice", async () => {
    const c = await give({ kind: "amount", amount: "5" });
    const [a, b] = [await choose(), await choose()];
    const both = await Promise.all([buy(a), buy(b)]);
    expect(both.filter((r) => r.ok).length).toBeGreaterThan(0);
    // The later one takes the earlier one's place, and its payment page is closed.
    const first = await bought(a);
    const second = await bought(b);
    expect((await orderOf(first.order.id)).status).toBe("expired");
    expect((await payments().getCheckout(first.order.checkoutSessionId!)).status).toBe("expired");
    expect(await db.order.count({ where: { userId: rose.id, status: "awaiting_payment" } })).toBe(1);
    // Paid in the other tab meanwhile: said plainly, and nothing new is opened.
    payments().pay(second.order.checkoutSessionId!);
    expect(await buy(a)).toEqual({ ok: false, message: expect.stringContaining("An order with this coupon has just been paid") });
    expect((await listCoupons()).find((x) => x.id === c.id)!.uses).toHaveLength(1);
  });

  it("never charges more than the page said when the coupon stopped working", async () => {
    const c = await give();
    const bookId = await choose();
    await setCouponOff({ email: ADMIN }, c.id, true);
    expect(await buy(bookId, { couponCode: c.code })).toMatchObject({ ok: false, couponChanged: true, message: expect.stringContaining("Get new prices") });
    expect(await db.order.count()).toBe(0);
    // Nor uses one the page didn't show.
    await setCouponOff({ email: ADMIN }, c.id, false);
    expect(await buy(bookId, { couponCode: "" })).toMatchObject({ ok: false, couponChanged: true });
    expect((await buy(bookId, { couponCode: c.code })).ok).toBe(true);
  });

  it("the last use goes to one of two people", async () => {
    const c = await give();
    expect((await saveCoupon(june.id, c.code)).ok).toBe(true);
    const [mine, theirs] = [await choose(), await choose(june)];
    const got = await Promise.all([buy(mine, { couponCode: c.code }), buy(theirs, { couponCode: c.code }, june)]);
    expect(got.filter((r) => r.ok)).toHaveLength(1);
    expect(got.find((r) => !r.ok)).toMatchObject({ couponChanged: true });
    expect(await db.couponUse.count()).toBe(1);
    expect(await db.order.count({ where: { status: "paid" } })).toBe(1);
  });

  it("gives the coupon back when the order is refunded, and asks no card for it", async () => {
    const c = await give();
    const { order } = await bought(await choose());
    const refund = vi.spyOn(MockPaymentProvider.prototype, "refund");
    expect((await deleteTestOrder(order.id))).toMatchObject({ ok: false, message: expect.stringContaining("paid with a coupon") });
    expect((await refundOrder(order.id)).ok).toBe(true);
    expect(refund).not.toHaveBeenCalled();
    expect(await isBookPaid(order.bookId!)).toBe(false);
    expect((await saveCoupon(rose.id, c.code)).ok).toBe(true);
    // The same book, bought again with it.
    expect((await bought(order.bookId!)).order.status).toBe("paid");
  });

  it("a checkout that can't open leaves the coupon as it was", async () => {
    await give({ kind: "amount", amount: "5" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(MockPaymentProvider.prototype, "createCheckout").mockRejectedValueOnce(new Error("down"));
    expect((await buy(await choose())).ok).toBe(false);
    expect(await db.couponUse.count()).toBe(0);
    expect((await savedCoupon(rose.id))!.ok).toBe(true);
  });
});

describe("the live site before checkout takes real money", () => {
  it("takes an order only when a coupon covers all of it", async () => {
    const bookId = await choose();
    env(LIVE_PRINTER);
    expect(await shippingQuotes(rose.id, { bookId, exportId: "", address })).toEqual({ ok: false, message: NOT_OPEN });
    expect(await buy(bookId)).toEqual({ ok: false, message: NOT_OPEN });

    const closed = { ok: false, message: expect.stringMatching(/^Ordering isn't open yet.* So is your coupon/) };
    const part = await give({ kind: "amount", amount: "5" });
    expect(await shippingQuotes(rose.id, { bookId, exportId: "", address })).toEqual(closed);
    expect(await buy(bookId)).toEqual(closed);

    const whole = await give();
    const q = await shippingQuotes(rose.id, { bookId, exportId: "", address });
    if (!q.ok) throw new Error(q.message);
    // Only the way that costs nothing is offered, and nothing else is accepted.
    expect(q.quotes.map(chargeCents)).toEqual([0]);
    expect(await buy(bookId, { shippingLevel: "EXPRESS" })).toEqual(closed);
    const { order } = await bought(bookId, { couponCode: whole.code });
    expect(order.status).toBe("paid");
    // The book is made, and its account isn't held to the free drawings.
    expect(await isBookPaid(bookId)).toBe(true);
    expect(await isPayer(rose.id)).toBe(true);
    expect(await db.couponUse.count({ where: { couponId: part.id } })).toBe(0);
  });

  it("never sends one to a printer that prints nothing, and tells the admin", async () => {
    const bookId = await choose();
    await give();
    for (const testing of [{ LULU_API_BASE: "https://api.sandbox.lulu.com" }, { ALLOW_LIVE_ORDERS: "false" }, { PRINT_PROVIDER: "mock" }]) {
      env({ ...LIVE_PRINTER, ...testing });
      expect(await shippingQuotes(rose.id, { bookId, exportId: "", address }), JSON.stringify(testing)).toEqual({ ok: false, message: notOpen({}) });
      expect(await buy(bookId)).toEqual({ ok: false, message: notOpen({}) });
    }
    session.user = admin;
    expect(renderToStaticMarkup(await AdminCoupons({ searchParams: Promise.resolve({}) }))).toContain("the printer is in test mode");
    env(LIVE_PRINTER);
    expect(renderToStaticMarkup(await AdminCoupons({ searchParams: Promise.resolve({}) }))).toContain("only works when it covers the whole order");
    env({ NODE_ENV: "test" });
    expect(renderToStaticMarkup(await AdminCoupons({ searchParams: Promise.resolve({}) }))).not.toContain("coupons-not-yet");
  });
});

describe("what the pages say", () => {
  it("the cart says why two copies can't be ordered when one can", async () => {
    env(LIVE_PRINTER);
    const bookId = await finished("The Moon Garden");
    await db.order.create({ data: { userId: rose.id, bookId, provider: "mock", bookTitle: "T", status: "delivered", paidAt: new Date(), prepaid: true, printApprovedAt: new Date(), live: true } });
    await addToCart(rose.id, bookId);
    await give();
    const cart = async () => renderToStaticMarkup(await CartPage({ searchParams: Promise.resolve({}) }));
    expect(await cart()).toContain('data-testid="get-prices"');
    await stepCartQuantity(rose.id, bookId, 1);
    expect(await cart()).toContain("Leave just one copy in your cart to order it today.");
    expect(await cart()).not.toContain('data-testid="get-prices"');
  });

  const buyPage = async (id: string) => renderToStaticMarkup(await BuyPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }));
  it("the buy page shows the saved coupon, a place for a code, or that ordering isn't open", async () => {
    const bookId = await choose();
    expect(await buyPage(bookId)).toContain("Have a coupon?");
    const c = await give();
    const saved = await buyPage(bookId);
    expect(saved).toContain("Coupon: One free book with shipping.");
    expect(saved).toContain(`name="couponCode" value="${c.code}"`);
    await setCouponOff({ email: ADMIN }, c.id, true);
    const off = await buyPage(bookId);
    expect(off).toContain("This coupon has been turned off.");
    expect(off).toContain('name="couponCode" value=""');
    env(LIVE_PRINTER);
    const closed = await buyPage(bookId);
    expect(closed).toContain('data-testid="not-open"');
    expect(closed).not.toContain('data-testid="get-prices"');
    // Nobody types an address in for a coupon that can't pay for all of it.
    for (const more of [{ shipping: false }, { kind: "percent", percent: "50" }]) {
      await give(more);
      const page = await buyPage(bookId);
      expect(page).toContain("it comes off the price then");
      expect(page).not.toContain('data-testid="get-prices"');
    }
    await give();
    expect(await buyPage(bookId)).toContain('data-testid="get-prices"');
  });

  it("the order and the admin's list show what was paid and what the coupon took off", async () => {
    await give();
    const { order } = await bought(await choose());
    const page = renderToStaticMarkup(await OrderPage({ params: Promise.resolve({ id: order.id }), searchParams: Promise.resolve({}) }));
    expect(page).toMatch(/data-testid="order-total"[^>]*>\$0\.00</);
    expect(page).toContain("Coupon: One free book with shipping");
    expect(page).toContain(`-$${(order.totalCents / 100).toFixed(2)}`);
    session.user = admin;
    const list = renderToStaticMarkup(await AdminOrders({ searchParams: Promise.resolve({}) }));
    expect(list).toContain("$0.00 paid");
    expect(list).toContain("off with a coupon (Aunt Rose)");
  });
});
