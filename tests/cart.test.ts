import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { createChild, deleteChildEverything } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { buildBookView } from "@/lib/books/view";
import { drainQueue } from "@/lib/jobs/runner";
import { getStorage } from "@/lib/storage";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { getPaymentProvider, getPrintRouter, resetProviders } from "@/lib/providers/registry";
import { PrintRouter } from "@/lib/providers/print/router";
import { MockPrintProvider } from "@/lib/providers/print/mock";
import { MockPaymentProvider } from "@/lib/providers/payment/mock";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import type { CreateOrderInput, PrintQuote } from "@/lib/providers/print/types";
import { fulfillCheckout, pricingConfig, resendOrder, shippingQuotes, startCheckout } from "@/lib/orders/service";
import { addToCart, cartCount, cartQuotes, getCart, removeFromCart, setCartQuantity, startCartCheckout, stepCartQuantity } from "@/lib/orders/cart";
import { restoreOrderReward, takeBackOrderReward, grantCredits } from "@/lib/credits";
import { customerLines, priceQuote } from "@/lib/orders/pricing";
import { MAX_COPIES, MAX_ORDER_BOOKS, orderTitle } from "@/lib/orders/items";
import { resetConfigCache } from "@/lib/config";
import { makeUser, resetDb } from "./helpers";

const address = { name: "Grandma Rose", street1: "12 Elm Street", city: "Springfield", stateCode: "IL", postcode: "62704", countryCode: "US", phone: "217-555-0100" };

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

describe("pricing several books, and an admin's order at cost", () => {
  const printer: PrintQuote = { currency: "USD", shippingLevel: "GROUND", printCost: 30, shippingCost: 8, fulfillmentCost: 1, fees: 0, tax: 0, total: 39, itemCosts: [10, 20] };
  const cfg = { marginPercent: 20, marginFlatUsd: 1, coverCardFees: true, creditChargeUsd: 5 };

  it("takes the flat margin and the account credit once per book, never on shipping", () => {
    const one = priceQuote(printer, cfg, {}, 1);
    const three = priceQuote(printer, cfg, {}, 3);
    expect(one.margin).toBe(7.2); // 20% of 31 + 1
    expect(three.margin).toBe(9.2); // 20% of 31 + 3
    expect(three.creditCharge).toBe(15);
    expect(three.copies).toBe(3);
  });

  it("charges an admin what the printer charges plus the card fee: no margin, no credit", () => {
    const q = priceQuote(printer, { ...cfg, atCost: true }, {}, 3);
    expect(q).toMatchObject({ margin: 0, creditCharge: 0, atCost: true });
    // Only the card fee on top of the printer's total.
    expect(q.totalCents).toBe(Math.ceil((3900 + 30) / (1 - 0.029)));
    expect(q.cardFees).toBeGreaterThan(0);
  });

  it("splits the books' part by what the printer charges for each, adding up to the total exactly", () => {
    const q = priceQuote(printer, cfg, {}, 3);
    const lines = customerLines(q, [
      { title: "Moon Book", quantity: 1 },
      { title: "Sea Book", quantity: 2 },
    ]);
    expect(lines.map((l) => l.label)).toEqual(["Book: Moon Book", "Book: Sea Book (2 copies)", "Shipping (all books together)", "Account credit"]);
    expect(lines.reduce((s, l) => s + l.cents, 0)).toBe(q.totalCents);
    // Sea Book costs the printer twice as much (two copies), so it carries about twice the share.
    expect(Math.abs(lines[1].cents - 2 * lines[0].cents)).toBeLessThanOrEqual(2);
    expect(lines[2].cents).toBe(800);
    expect(lines[3].cents).toBe(1500);
    // One book reads as before.
    expect(customerLines(priceQuote({ ...printer, itemCosts: undefined }, cfg), "Moon Book").map((l) => l.label)).toEqual(["Book: Moon Book", "Shipping", "Account credit"]);
  });

  it("names an order without a comma", () => {
    expect(orderTitle(["Moon Book"])).toBe("Moon Book");
    expect(orderTitle(["Moon Book", "Sea Book"])).toBe("Moon Book and Sea Book");
    expect(orderTitle(["Moon Book", "Sea Book", "Star Book"])).toBe("Moon Book and 2 more books");
  });

  it("prices admins at cost and everyone else with the margin", () => {
    setEnv({ ADMIN_EMAILS: "boss@storystar.test" });
    try {
      expect(pricingConfig("boss@storystar.test")).toMatchObject({ marginPercent: 0, marginFlatUsd: 0, creditChargeUsd: 0, atCost: true });
      expect(pricingConfig("parent@example.com").atCost).toBeUndefined();
      expect(pricingConfig("parent@example.com").marginPercent).toBeGreaterThan(0);
    } finally {
      setEnv({ ADMIN_EMAILS: undefined });
    }
  });
});

describe("the cart: several books in one order, one print job and one parcel", () => {
  let userId: string;
  let childId: string;
  const books: Array<{ id: string; exportId: string; title: string }> = [];

  /** A finished book with ready print files for it as it is now. */
  async function readyBook(themeId: string, pages: number) {
    const res = await createAndStartBook(userId, { childId, themeId, options: { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false } });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();
    const book = await db.book.findUniqueOrThrow({ where: { id: res.bookId }, include: { pages: true } });
    const view = await buildBookView(book);
    const exp = await db.bookExport.create({
      data: { bookId: book.id, userId, productId: "hardcover-square-8.5", provider: "mock", sku: "0850X0850.FC.PRE.CW.080CW444.GXX", status: "ready", pageCount: pages, preflightOk: true, contentKey: view.contentKey },
    });
    const interiorKey = `users/${userId}/children/${childId}/books/${book.id}/exports/${exp.id}-interior.pdf`;
    const coverKey = `users/${userId}/children/${childId}/books/${book.id}/exports/${exp.id}-cover.pdf`;
    await getStorage().put(interiorKey, Buffer.from(`%PDF-interior-${book.id}`), "application/pdf");
    await getStorage().put(coverKey, Buffer.from(`%PDF-cover-${book.id}`), "application/pdf");
    await db.bookExport.update({ where: { id: exp.id }, data: { interiorKey, coverKey } });
    return { id: book.id, exportId: exp.id, title: book.title ?? "Your book" };
  }

  beforeEach(async () => {
    resetProviders({ printRouter: new PrintRouter([new MockPrintProvider(60)]), payment: new MockPaymentProvider(), email: new MockEmailProvider() });
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
    const themeId = (await listThemesForUser(userId)).find((t) => t.slug === "space-explorer")!.id;
    const child = await createChild(userId, { firstName: "Oliver", age: 5, pronouns: "he", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    childId = child.id;
    books.length = 0;
    books.push(await readyBook(themeId, 24), await readyBook(themeId, 32));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetProviders();
  });

  it("adds finished books, changes copies, and keeps one row per book", async () => {
    expect(await addToCart(userId, books[0].id)).toMatchObject({ ok: true, already: false });
    expect(await addToCart(userId, books[0].id)).toMatchObject({ ok: true, already: true });
    expect(await addToCart(userId, books[1].id)).toMatchObject({ ok: true, already: false });
    expect(await setCartQuantity(userId, books[1].id, 3)).toMatchObject({ ok: true, quantity: 3 });
    expect(await setCartQuantity(userId, books[1].id, 99)).toMatchObject({ ok: true, quantity: MAX_COPIES });
    expect(await setCartQuantity(userId, books[1].id, 0)).toMatchObject({ ok: true, quantity: 1 });
    await setCartQuantity(userId, books[1].id, 2);
    expect(await cartCount(userId)).toBe(3);
    const cart = await getCart(userId, { prepare: true });
    expect(cart.ready).toBe(true);
    expect(cart.lines.map((l) => [l.bookId, l.quantity, l.print.state])).toEqual([
      [books[0].id, 1, "ready"],
      [books[1].id, 2, "ready"],
    ]);
    await removeFromCart(userId, books[0].id);
    expect(await cartCount(userId)).toBe(2);
    // Someone else's book, or one still being made, can't go in.
    const stranger = await makeUser("someone@else.test");
    expect((await addToCart(stranger.id, books[0].id)).ok).toBe(false);
    await db.book.update({ where: { id: books[0].id }, data: { status: "generating" } });
    const notYet = await addToCart(userId, books[0].id);
    expect(notYet.ok).toBe(false);
    if (!notYet.ok) expect(notYet.message).toMatch(/isn't finished yet/);
  });

  it("holds up to the most books one order can take", async () => {
    await addToCart(userId, books[0].id);
    // As if the cart already held the most books an order can take.
    vi.spyOn(db.cartItem, "count").mockResolvedValueOnce(MAX_ORDER_BOOKS);
    const r = await addToCart(userId, books[1].id);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(new RegExp(`up to ${MAX_ORDER_BOOKS}`));
    // A book already there is never refused.
    expect((await addToCart(userId, books[0].id)).ok).toBe(true);
  });

  it("prices the whole cart as one parcel: one shipping charge, cheaper than two orders", async () => {
    await addToCart(userId, books[0].id);
    await addToCart(userId, books[1].id);
    const cart = await getCart(userId);
    const together = await cartQuotes(userId, { key: cart.key, address });
    if (!together.ok) throw new Error(together.message);
    const ground = together.quotes.find((q) => q.shippingLevel === "GROUND")!;
    expect(ground.copies).toBe(2);
    expect(ground.printer.itemCosts).toHaveLength(2);
    expect(together.books.map((b) => b.title)).toEqual([books[0].title, books[1].title]);
    const apart = await Promise.all(books.map((b) => shippingQuotes(userId, { bookId: b.id, exportId: b.exportId, address })));
    const apartShipping = apart.reduce((s, r) => s + (r.ok ? r.quotes.find((q) => q.shippingLevel === "GROUND")!.printer.shippingCost : 0), 0);
    expect(ground.printer.shippingCost).toBeLessThan(apartShipping);
    const lines = customerLines(ground, together.books);
    expect(lines.filter((l) => l.key.startsWith("book")).map((l) => l.label)).toEqual([`Book: ${books[0].title}`, `Book: ${books[1].title}`]);
    expect(lines.reduce((s, l) => s + l.cents, 0)).toBe(ground.totalCents);

    // Prices belong to the cart they were asked for.
    await setCartQuantity(userId, books[1].id, 2);
    const stale = await cartQuotes(userId, { key: cart.key, address });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.message).toMatch(/cart changed/);
  });

  it("checks out the cart as one order, sends one print job with every book, then empties the cart", async () => {
    await addToCart(userId, books[0].id);
    await addToCart(userId, books[1].id);
    await setCartQuantity(userId, books[1].id, 2);
    const cart = await getCart(userId);
    const start = await startCartCheckout(userId, { key: cart.key, address, shippingLevel: "GROUND", giftNote: "For the cousins" });
    if (!start.ok) throw new Error(start.message);
    expect(start.url).toMatch(/^\/checkout\/mock\/mock_cs_/);
    const order = await db.order.findUniqueOrThrow({ where: { id: start.orderId }, include: { items: { orderBy: { position: "asc" } } } });
    expect(order).toMatchObject({ fromCart: true, bookId: books[0].id, bookTitle: orderTitle([books[0].title, books[1].title]), status: "awaiting_payment" });
    expect(order.items.map((i) => [i.bookId, i.exportId, i.quantity, i.pageCount])).toEqual([
      [books[0].id, books[0].exportId, 1, 24],
      [books[1].id, books[1].exportId, 2, 32],
    ]);
    // The cart stays until the order is paid.
    expect(await cartCount(userId)).toBe(3);

    const sent: CreateOrderInput[] = [];
    const printer = getPrintRouter().provider("mock");
    const create = printer.createOrder.bind(printer);
    vi.spyOn(printer, "createOrder").mockImplementation(async (input) => {
      sent.push(input);
      return create(input);
    });
    (getPaymentProvider() as MockPaymentProvider).pay(order.checkoutSessionId!);
    await fulfillCheckout(order.checkoutSessionId!);
    expect(await cartCount(userId)).toBe(0);
    await drainQueue();

    // One print job, one address, every book with its own files and copies.
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ externalId: order.id, shippingLevel: "GROUND", address: { name: "Grandma Rose" } });
    expect(sent[0].items.map((i) => [i.title, i.quantity, i.pageCount, i.externalId])).toEqual([
      [books[0].title, 1, 24, order.items[0].id],
      [books[1].title, 2, 32, order.items[1].id],
    ]);
    const after = await db.order.findUniqueOrThrow({ where: { id: order.id }, include: { items: { orderBy: { position: "asc" } } } });
    expect(after.status).toBe("created");
    for (const [i, item] of after.items.entries()) {
      expect(item.interiorPdfKey).toContain(`/books/${books[i].id}/orders/${order.id}-1-interior.pdf`);
      expect((await getStorage().get(item.interiorPdfKey!))?.data.toString()).toBe(`%PDF-interior-${books[i].id}`);
    }
  });

  it("gives the account credit for every book, and none on an admin's order at cost", async () => {
    setEnv({ CREDITS_ENABLED: "true", CREDIT_PER_BOOK_USD: "5", ADMIN_EMAILS: "boss@storystar.test" });
    try {
      await addToCart(userId, books[0].id);
      await addToCart(userId, books[1].id);
      await setCartQuantity(userId, books[1].id, 2);
      const start = await startCartCheckout(userId, { key: (await getCart(userId)).key, address, shippingLevel: "MAIL" });
      if (!start.ok) throw new Error(start.message);
      const order = await db.order.findUniqueOrThrow({ where: { id: start.orderId } });
      expect((order.quote as { creditCharge: number }).creditCharge).toBe(15);
      (getPaymentProvider() as MockPaymentProvider).pay(order.checkoutSessionId!);
      await fulfillCheckout(order.checkoutSessionId!);
      const reward = await db.creditLot.findUniqueOrThrow({ where: { sourceKey: `order:${order.id}` } });
      expect(reward.amountUsd).toBe(15);

      // The admin's own books: at cost, so no margin, no credit charge and no credit.
      const boss = await db.user.update({ where: { id: userId }, data: { email: "boss@storystar.test" } });
      await addToCart(boss.id, books[0].id);
      const own = await startCartCheckout(boss.id, { key: (await getCart(boss.id)).key, address, shippingLevel: "MAIL" });
      if (!own.ok) throw new Error(own.message);
      const ownOrder = await db.order.findUniqueOrThrow({ where: { id: own.orderId } });
      expect(ownOrder.quote).toMatchObject({ margin: 0, creditCharge: 0, atCost: true });
      (getPaymentProvider() as MockPaymentProvider).pay(ownOrder.checkoutSessionId!);
      await fulfillCheckout(ownOrder.checkoutSessionId!);
      expect(await db.creditLot.findUnique({ where: { sourceKey: `order:${ownOrder.id}` } })).toBeNull();
    } finally {
      setEnv({ CREDITS_ENABLED: undefined, CREDIT_PER_BOOK_USD: undefined, ADMIN_EMAILS: undefined });
    }
  });

  it("won't check out while a book is still being made ready, or a book twice", async () => {
    await addToCart(userId, books[0].id);
    await db.page.updateMany({ where: { bookId: books[0].id, kind: "story", storyNumber: 1 }, data: { text: "A brand new first line." } });
    const cart = await getCart(userId);
    expect(cart.ready).toBe(false);
    const r = await startCartCheckout(userId, { key: cart.key, address, shippingLevel: "MAIL" });
    expect(r.ok).toBe(false);
    const twice = await startCheckout(userId, {
      lines: [
        { bookId: books[1].id, exportId: books[1].exportId, quantity: 1 },
        { bookId: books[1].id, exportId: books[1].exportId, quantity: 1 },
      ],
      address,
      shippingLevel: "MAIL",
    });
    expect(twice.ok).toBe(false);
    const tooMany = await startCheckout(userId, { lines: [{ bookId: books[1].id, exportId: books[1].exportId, quantity: MAX_COPIES + 1 }], address, shippingLevel: "MAIL" });
    expect(tooMany.ok).toBe(false);
  });

  it("sends a rejected cart order again with new files for every book", async () => {
    await addToCart(userId, books[0].id);
    await addToCart(userId, books[1].id);
    const start = await startCartCheckout(userId, { key: (await getCart(userId)).key, address: { ...address, name: "Reject Test" }, shippingLevel: "MAIL" });
    if (!start.ok) throw new Error(start.message);
    const order = await db.order.findUniqueOrThrow({ where: { id: start.orderId } });
    (getPaymentProvider() as MockPaymentProvider).pay(order.checkoutSessionId!);
    await fulfillCheckout(order.checkoutSessionId!);
    await drainQueue();
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("rejected");
    const r = await resendOrder(userId, order.id);
    expect(r.ok).toBe(true);
    await drainQueue();
    const items = await db.orderItem.findMany({ where: { orderId: order.id }, orderBy: { position: "asc" } });
    expect(items.map((i) => i.interiorPdfKey?.endsWith(`${order.id}-2-interior.pdf`))).toEqual([true, true]);
  });

  it("deleting a child drops an unpaid cart order with any of their books, and their books leave the cart", async () => {
    await addToCart(userId, books[0].id);
    await addToCart(userId, books[1].id);
    const start = await startCartCheckout(userId, { key: (await getCart(userId)).key, address, shippingLevel: "MAIL" });
    if (!start.ok) throw new Error(start.message);
    await deleteChildEverything(userId, childId);
    expect(await db.order.findUnique({ where: { id: start.orderId } })).toBeNull();
    expect(await cartCount(userId)).toBe(0);
  });

  it("counts every tap of the copy buttons, from 1 to the most", async () => {
    await addToCart(userId, books[0].id);
    await Promise.all([stepCartQuantity(userId, books[0].id, 1), stepCartQuantity(userId, books[0].id, 1), stepCartQuantity(userId, books[0].id, 1)]);
    expect(await cartCount(userId)).toBe(4);
    for (let i = 0; i < 20; i++) await stepCartQuantity(userId, books[0].id, 1);
    expect(await cartCount(userId)).toBe(MAX_COPIES);
    for (let i = 0; i < 20; i++) await stepCartQuantity(userId, books[0].id, -1);
    expect(await cartCount(userId)).toBe(1);
    expect((await stepCartQuantity(userId, books[0].id, 5)).ok).toBe(false);
    expect((await stepCartQuantity(userId, books[1].id, 1)).ok).toBe(false);
  });

  it("closes the payment page of a cart order before deleting it with a child's books", async () => {
    await addToCart(userId, books[0].id);
    const start = await startCartCheckout(userId, { key: (await getCart(userId)).key, address, shippingLevel: "MAIL" });
    if (!start.ok) throw new Error(start.message);
    const session = (await db.order.findUniqueOrThrow({ where: { id: start.orderId } })).checkoutSessionId!;
    await deleteChildEverything(userId, childId);
    expect((await getPaymentProvider().getCheckout(session)).status).toBe("expired");
  });

  it("sends the other books' order to a person, never leaves it stuck, when the first book's child is deleted after payment", async () => {
    const other = await createChild(userId, { firstName: "Maya", age: 6, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!other.ok) throw new Error("child");
    // The second book moves to the other child, so deleting the first child leaves it.
    await db.book.update({ where: { id: books[1].id }, data: { childId: other.id } });
    await addToCart(userId, books[0].id);
    await addToCart(userId, books[1].id);
    const start = await startCartCheckout(userId, { key: (await getCart(userId)).key, address, shippingLevel: "MAIL" });
    if (!start.ok) throw new Error(start.message);
    const order = await db.order.findUniqueOrThrow({ where: { id: start.orderId } });
    (getPaymentProvider() as MockPaymentProvider).pay(order.checkoutSessionId!);
    await fulfillCheckout(order.checkoutSessionId!);
    await deleteChildEverything(userId, childId);
    await drainQueue();
    const after = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.status).toBe("failed");
    expect(after.statusReason).toMatch(/was deleted/);
  });

  it("gives each sending its own id at the printer, so a retry never picks up the rejected one", async () => {
    await addToCart(userId, books[0].id);
    const start = await startCartCheckout(userId, { key: (await getCart(userId)).key, address: { ...address, name: "Reject Test" }, shippingLevel: "MAIL" });
    if (!start.ok) throw new Error(start.message);
    const order = await db.order.findUniqueOrThrow({ where: { id: start.orderId } });
    const ids: string[] = [];
    const printer = getPrintRouter().provider("mock");
    const create = printer.createOrder.bind(printer);
    vi.spyOn(printer, "createOrder").mockImplementation(async (input) => {
      ids.push(input.externalId);
      return create(input);
    });
    (getPaymentProvider() as MockPaymentProvider).pay(order.checkoutSessionId!);
    await fulfillCheckout(order.checkoutSessionId!);
    await drainQueue();
    expect((await resendOrder(userId, order.id)).ok).toBe(true);
    await drainQueue();
    expect(ids).toEqual([order.id, `${order.id}-2`]);
  });

  it("a refund after a won chargeback takes back the book credits given back too", async () => {
    setEnv({ CREDITS_ENABLED: "true" });
    try {
      const orderId = "order-for-credits";
      await db.$transaction(async (tx) => {
        await grantCredits(userId, 10, "order", { sourceKey: `order:${orderId}`, orderId }, tx);
        await takeBackOrderReward(userId, orderId, "Order charged back: book credits removed", tx);
        await restoreOrderReward(userId, orderId, tx);
      });
      expect((await db.creditLot.findUniqueOrThrow({ where: { sourceKey: `order-restored:${orderId}` } })).remainingUsd).toBe(10);
      await db.$transaction((tx) => takeBackOrderReward(userId, orderId, "Refunded", tx));
      const lots = await db.creditLot.findMany({ where: { sourceKey: { in: [`order:${orderId}`, `order-restored:${orderId}`] } } });
      expect(lots.map((l) => l.remainingUsd)).toEqual([0, 0]);
    } finally {
      setEnv({ CREDITS_ENABLED: undefined });
    }
  });
});
