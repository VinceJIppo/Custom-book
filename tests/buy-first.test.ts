import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { createChild, deleteChildEverything, WAITING_BOOK } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { approveStory } from "@/lib/books/pictures";
import { rewriteWholeStory } from "@/lib/books/review";
import { requestNewArt } from "@/lib/books/pages";
import { deleteBook } from "@/lib/books/deleteBook";
import { buildBookView } from "@/lib/books/view";
import { ALLOWANCE_USED, freeAllowanceLeft, spendProblem } from "@/lib/spending";
import { BUY_FIRST, changesLeft, isBookPaid, plannedPages, UNPAID } from "@/lib/books/paid";
import { HOUSE_STYLE } from "@/lib/schemas/theme";
import { drainQueue } from "@/lib/jobs/runner";
import { getStorage } from "@/lib/storage";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { getPaymentProvider, resetProviders } from "@/lib/providers/registry";
import { PrintRouter } from "@/lib/providers/print/router";
import { MockPrintProvider } from "@/lib/providers/print/mock";
import { MockPaymentProvider } from "@/lib/providers/payment/mock";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { approveForPrint, closeDispute, fulfillCheckout, handlePaymentEvent, refundOrder, resendOrder, shippingQuotes, startCheckout, submitOrder } from "@/lib/orders/service";
import { orderLabel } from "@/lib/orders/status";
import { makeUser, resetDb } from "./helpers";

const address = { name: "Grandma Rose", street1: "12 Elm Street", city: "Springfield", stateCode: "IL", postcode: "62704", countryCode: "US", phone: "217-555-0100" };
const PARENT = "parent@example.com";
const ADMIN = "boss@storystar.test";
const KEYS = { PAY_FIRST: "true", STORY_REVIEW: "true", ADMIN_EMAILS: ADMIN };

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

describe("buying a book before it is written", () => {
  let userId: string;
  let childId: string;
  let themeId: string;
  let printer: MockPrintProvider;
  const payments = () => getPaymentProvider() as MockPaymentProvider;
  const bookOf = (id: string) => db.book.findUniqueOrThrow({ where: { id } });
  const orderOf = (id: string) => db.order.findUniqueOrThrow({ where: { id }, include: { items: true } });
  const submits = () => db.generationJob.count({ where: { type: "order.submit" } });
  const options = (length = 12) => ({ length, readingLevel: "4-6", style: HOUSE_STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false });

  const choose = async () => {
    const res = await createAndStartBook(userId, { childId, themeId, options: options() });
    if (!res.ok) throw new Error(res.message);
    expect(res.unpaid).toBe(true);
    return res.bookId;
  };
  const checkout = async (bookId: string) => {
    const r = await startCheckout(userId, { bookId, exportId: "", address, shippingLevel: "MAIL" });
    if (!r.ok) throw new Error(r.message);
    return orderOf(r.orderId);
  };
  const pay = async (sessionId: string) => {
    payments().pay(sessionId);
    return fulfillCheckout(sessionId);
  };
  const bought = async () => {
    const bookId = await choose();
    const order = await checkout(bookId);
    await pay(order.checkoutSessionId!);
    return { bookId, orderId: order.id };
  };
  /** Bought, written, approved and drawn. */
  const finished = async () => {
    const b = await bought();
    await drainQueue();
    expect((await approveStory(userId, b.bookId)).ok).toBe(true);
    await drainQueue();
    expect((await bookOf(b.bookId)).status).toBe("ready");
    return b;
  };
  /** Ready print files for the book as it is now. */
  const printFiles = async (bookId: string) => {
    const book = await db.book.findUniqueOrThrow({ where: { id: bookId }, include: { pages: true } });
    const view = await buildBookView(book);
    const dir = `users/${userId}/children/${childId}/books/${bookId}/exports`;
    const exp = await db.bookExport.create({
      data: { bookId, userId, productId: "hardcover-square-8.5", provider: "mock", sku: "0850X0850.FC.PRE.CW.080CW444.GXX", status: "ready", pageCount: 24, preflightOk: true, contentKey: view.contentKey, interiorKey: `${dir}/i.pdf`, coverKey: `${dir}/c.pdf` },
    });
    await getStorage().put(`${dir}/i.pdf`, Buffer.from("%PDF-interior"), "application/pdf");
    await getStorage().put(`${dir}/c.pdf`, Buffer.from("%PDF-cover"), "application/pdf");
    return exp;
  };

  beforeEach(async () => {
    setEnv(KEYS);
    printer = new MockPrintProvider(60);
    resetProviders({ printRouter: new PrintRouter([printer]), payment: new MockPaymentProvider(), email: new MockEmailProvider() });
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser(PARENT)).id;
    themeId = (await listThemesForUser(userId)).find((t) => t.slug === "space-explorer")!.id;
    const child = await createChild(userId, { firstName: "Oliver", age: 5, pronouns: "he", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    childId = child.id;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    setEnv({ PAY_FIRST: "false", STORY_REVIEW: "false", ADMIN_EMAILS: undefined });
    resetProviders();
  });

  it("choosing a story saves it and starts nothing; paying starts the writing, once", async () => {
    const bookId = await choose();
    expect((await bookOf(bookId)).status).toBe(UNPAID);
    expect(await db.generationJob.count({ where: { bookId } })).toBe(0);
    const order = await checkout(bookId);
    expect(order).toMatchObject({ prepaid: true, exportId: null, estimatedArrival: null });
    expect(order.items).toHaveLength(1);
    expect(order.items[0].quantity).toBe(1);
    await Promise.all([pay(order.checkoutSessionId!), pay(order.checkoutSessionId!)]);
    await fulfillCheckout(order.checkoutSessionId!);
    expect(await db.generationJob.count({ where: { bookId, type: "book.outline" } })).toBe(1);
    expect((await bookOf(bookId)).status).toBe("generating");
    // Nothing goes to the printer.
    expect(await submits()).toBe(0);
    expect(orderLabel(await orderOf(order.id))).toBe("Paid, book being made");
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("story_review");
  });

  it("promises no arrival dates for a book still to be made, and prices the pages it will have", async () => {
    const bookId = await choose();
    const q = await shippingQuotes(userId, { bookId, exportId: "", address });
    if (!q.ok) throw new Error(q.message);
    expect(q.quotes.length).toBeGreaterThan(0);
    for (const x of q.quotes) expect([x.arrivalMin, x.arrivalMax]).toEqual([undefined, undefined]);
    const order = await checkout(bookId);
    await pay(order.checkoutSessionId!);
    await drainQueue();
    await approveStory(userId, bookId);
    await drainQueue();
    const view = await buildBookView(await db.book.findUniqueOrThrow({ where: { id: bookId }, include: { pages: true } }));
    const { product } = await new PrintRouter([printer]).choose(order.productId);
    expect(order.pageCount).toBe(plannedPages(12, product.pageRules));
    expect(view.pages.length).toBe(order.pageCount);
    // Longer stories too, in the style every parent gets.
    await db.user.update({ where: { id: userId }, data: { email: ADMIN } });
    for (const length of [16, 24]) {
      const res = await createAndStartBook(userId, { childId, themeId, options: options(length) });
      if (!res.ok) throw new Error(res.message);
      await drainQueue();
      const made = await buildBookView(await db.book.findUniqueOrThrow({ where: { id: res.bookId }, include: { pages: true } }));
      expect(made.pages.filter((p) => p.kind === "story"), `${length}`).toHaveLength(length);
      expect(made.pages.length, `${length}`).toBe(plannedPages(length, product.pageRules));
    }
  });

  it("a second checkout closes the first, so a book can't be paid for twice", async () => {
    const bookId = await choose();
    const first = await checkout(bookId);
    const second = await checkout(bookId);
    expect((await orderOf(first.id)).status).toBe("expired");
    expect(payments().pay(first.checkoutSessionId!)).toBeNull();
    await pay(second.checkoutSessionId!);
    expect(await startCheckout(userId, { bookId, exportId: "", address, shippingLevel: "MAIL" })).toEqual({ ok: false, message: "This book has been bought already. You'll find it on your Orders page." });
  });

  it("a book that isn't bought can't be written, drawn or rewritten, whoever asks", async () => {
    const { bookId, orderId } = await bought();
    await drainQueue();
    // The money went back: the work stops.
    expect((await refundOrder(orderId)).ok).toBe(true);
    expect(await isBookPaid(bookId)).toBe(false);
    expect(await approveStory(userId, bookId)).toEqual({ ok: false, message: BUY_FIRST });
    expect(await rewriteWholeStory(userId, bookId, "set it at the beach")).toMatchObject({ ok: false, message: BUY_FIRST });
    expect((await bookOf(bookId)).status).toBe("story_review");
    // Bought again, it carries on where it was.
    const again = await checkout(bookId);
    await pay(again.checkoutSessionId!);
    expect((await bookOf(bookId)).status).toBe("story_review");
    expect((await approveStory(userId, bookId)).ok).toBe(true);
  });

  it("a refund while the story is being written stops it before any more is spent", async () => {
    const { bookId, orderId } = await bought();
    await refundOrder(orderId);
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("failed");
    expect(await db.page.count({ where: { bookId } })).toBe(0);
  });

  it("goes to the printer only once the parent approves the finished book, once, with the book as it is", async () => {
    const { bookId, orderId } = await finished();
    // Nothing sends it early.
    expect(await submitOrder(orderId, 1)).toEqual({ skipped: true });
    expect((await resendOrder(userId, orderId)).ok).toBe(false);
    expect(await approveForPrint(userId, bookId)).toMatchObject({ ok: false, message: expect.stringMatching(/isn't ready for the printer yet/) });
    const exp = await printFiles(bookId);
    // Someone else can't.
    expect((await approveForPrint((await makeUser("other@example.com")).id, bookId)).ok).toBe(false);
    const both = await Promise.all([approveForPrint(userId, bookId), approveForPrint(userId, bookId)]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect((await approveForPrint(userId, bookId)).ok).toBe(false);
    expect(await submits()).toBe(1);
    const order = await orderOf(orderId);
    expect(order).toMatchObject({ exportId: exp.id, pageCount: 24 });
    expect(order.printApprovedAt).not.toBeNull();
    expect(order.items[0]).toMatchObject({ exportId: exp.id, bookTitle: (await bookOf(bookId)).title });
    await drainQueue();
    expect((await orderOf(orderId)).providerOrderId).toBeTruthy();
  });

  it("a book changed after its files were made has to be ready again before it can be approved", async () => {
    const { bookId, orderId } = await finished();
    await printFiles(bookId);
    const page = await db.page.findFirstOrThrow({ where: { bookId, kind: "story" } });
    await db.page.update({ where: { id: page.id }, data: { text: `${page.text} The end was near.`, version: { increment: 1 } } });
    expect((await approveForPrint(userId, bookId)).ok).toBe(false);
    expect(await submits()).toBe(0);
    expect((await orderOf(orderId)).printApprovedAt).toBeNull();
  });

  it("a won dispute never sends a book that isn't approved yet", async () => {
    const { orderId } = await finished();
    const paid = await orderOf(orderId);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await handlePaymentEvent({ type: "payment.reversed", paymentRef: paid.paymentRef!, reason: "disputed" });
    expect((await orderOf(orderId)).status).toBe("disputed");
    expect((await closeDispute(orderId, true, "test")).ok).toBe(true);
    expect((await orderOf(orderId)).status).toBe("paid");
    expect(await submits()).toBe(0);
  });

  it("a paid book still being made can't be deleted, alone or with its child", async () => {
    const { bookId } = await finished();
    expect(await deleteBook(userId, bookId)).toMatchObject({ ok: false, reason: "open_order" });
    expect(await deleteChildEverything(userId, childId)).toEqual({ ok: false, message: WAITING_BOOK });
    expect(await db.book.count({ where: { id: bookId } })).toBe(1);
  });

  it("a book chosen and never bought can be deleted", async () => {
    const bookId = await choose();
    await checkout(bookId);
    expect(await deleteBook(userId, bookId)).toMatchObject({ ok: true });
  });

  it("comes with a set number of picture changes and rewrites, counted as they start", async () => {
    setEnv({ PICTURE_CHANGES_PER_BOOK: "2", STORY_REWRITES_PER_BOOK: "1" });
    try {
      const { bookId } = await bought();
      await drainQueue();
      expect(await changesLeft(PARENT, bookId, "rewrite")).toBe(1);
      expect((await rewriteWholeStory(userId, bookId, "let Grandpa save the day")).ok).toBe(true);
      await drainQueue();
      expect(await rewriteWholeStory(userId, bookId, "now at the beach")).toMatchObject({ ok: false, message: expect.stringMatching(/used all 1 rewrites/) });
      expect((await approveStory(userId, bookId)).ok).toBe(true);
      await drainQueue();
      const pages = await db.page.findMany({ where: { bookId, kind: "story" }, orderBy: { index: "asc" } });
      expect(await requestNewArt(userId, pages[0].id, "redraw")).toEqual({ ok: true });
      expect(await requestNewArt(userId, pages[1].id, "redraw")).toEqual({ ok: true });
      expect(await requestNewArt(userId, pages[2].id, "redraw")).toMatchObject({ ok: false, message: expect.stringMatching(/used all 2 picture changes/) });
      expect(await changesLeft(ADMIN, bookId, "picture")).toBeNull();
    } finally {
      setEnv({ PICTURE_CHANGES_PER_BOOK: undefined, STORY_REWRITES_PER_BOOK: undefined });
    }
  });

  it("drawing is free up to the account's allowance, then waits for a book to be bought", async () => {
    const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
    expect(await freeAllowanceLeft(user)).toBe(2);
    await db.spendLog.create({ data: { userId, costUsd: 1.95, kind: "test", payer: false } });
    expect(await spendProblem(userId, 0.12)).toBe(ALLOWANCE_USED);
    // A story can still be chosen and bought.
    const { bookId } = await bought();
    expect(await freeAllowanceLeft(user)).toBeNull();
    expect(await spendProblem(userId, 0.12)).toBeNull();
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("story_review");
  });

  it("an admin makes books without buying first", async () => {
    await db.user.update({ where: { id: userId }, data: { email: ADMIN } });
    const res = await createAndStartBook(userId, { childId, themeId, options: options() });
    expect(res).toMatchObject({ ok: true });
    await drainQueue();
    expect(res.ok && (await bookOf(res.bookId)).status).toBe("story_review");
  });

  it("the live site sells nothing for a test card", async () => {
    const bookId = await choose();
    const prod = { NODE_ENV: "production", APP_URL: "https://storystar.test", STORAGE_SIGNING_SECRET: "s".repeat(32), STORAGE_ENCRYPTION_KEY: "k".repeat(32) };
    const before = Object.fromEntries(Object.keys(prod).map((k) => [k, process.env[k]]));
    setEnv(prod);
    try {
      expect(await startCheckout(userId, { bookId, exportId: "", address, shippingLevel: "MAIL" })).toMatchObject({ ok: false, message: expect.stringMatching(/^Ordering isn't open yet/) });
      expect(await db.order.count()).toBe(0);
      // An order paid by test card before the switch doesn't count as bought either.
      await db.order.create({ data: { userId, bookId, provider: "mock", bookTitle: "T", status: "paid", paidAt: new Date(), live: false, prepaid: true } });
      expect(await isBookPaid(bookId)).toBe(false);
    } finally {
      setEnv(before);
    }
  });
});
