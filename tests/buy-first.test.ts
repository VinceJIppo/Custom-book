import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { createChild, deleteChildEverything, NOT_DELETED, WAITING_BOOK } from "@/lib/children/service";
import { createAndStartBook, retryBook } from "@/lib/books/service";
import { approveSheetOption, startCharacterSheet } from "@/lib/characters/service";
import { repairStuckBooks } from "@/lib/jobs/aiJobs";
import { approveStory } from "@/lib/books/pictures";
import { rewriteWholeStory } from "@/lib/books/review";
import { requestNewArt, requestNewCover, restoreVersion, updatePageText } from "@/lib/books/pages";
import { deleteBook } from "@/lib/books/deleteBook";
import { updateTitleAndCover } from "@/lib/books/cover";
import { buildBookView } from "@/lib/books/view";
import { ALLOWANCE_USED, freeAllowanceLeft, spendProblem } from "@/lib/spending";
import { BUY_FIRST, changesLeft, DISPUTED, isBookPaid, needsBuying, plannedPages, switchIncluded, UNPAID } from "@/lib/books/paid";
import { newerDrawings, switchToCurrentDrawing } from "@/lib/books/currentDrawing";
import { arrivalLine } from "@/lib/orders/delivery";
import { giveMoreTime, lookOverPass } from "@/lib/orders/lookOver";
import { approveAccount, blockAccount, unblockAccount } from "@/lib/accounts/approval";
import { createSupportRequest, updateSupportRequest } from "@/lib/support/service";
import { HOUSE_STYLE } from "@/lib/schemas/theme";
import { drainQueue } from "@/lib/jobs/runner";
import { getStorage } from "@/lib/storage";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { getImageProvider, getPaymentProvider, getStoryProvider, resetProviders } from "@/lib/providers/registry";
import { PrintRouter } from "@/lib/providers/print/router";
import { MockPrintProvider } from "@/lib/providers/print/mock";
import { MockPaymentProvider } from "@/lib/providers/payment/mock";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { approveForPrint, closeDispute, fulfillCheckout, handlePaymentEvent, printApproval, refundOrder, resendOrder, shippingQuotes, startCheckout, submitOrder } from "@/lib/orders/service";
import { BOOK_FOR_LABEL, orderLabel } from "@/lib/orders/status";
import { addToCart, getCart, startCartCheckout } from "@/lib/orders/cart";
import { exportJobGaveUp } from "@/lib/jobs/handlers/export";
import { enqueue } from "@/lib/jobs/queue";
import { makeUser, resetDb } from "./helpers";

// Whole books are made here, which takes longer than usual when the machine is busy.
vi.setConfig({ testTimeout: 60_000 });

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
  let emails: MockEmailProvider;
  const mail = (to: string) => emails.sent.filter((m) => m.to === to).map((m) => m.subject);
  const quiet = () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  };
  /** Bought, written and approved, with only the first pictures drawn. */
  const halfDrawn = async () => {
    const b = await bought();
    await drainQueue();
    expect((await approveStory(userId, b.bookId)).ok).toBe(true);
    await drainQueue({ maxJobs: 5 });
    expect((await bookOf(b.bookId)).status).toBe("generating");
    expect(await db.page.count({ where: { bookId: b.bookId, kind: "story", imageKey: { not: null } } })).toBeGreaterThan(0);
    return b;
  };
  const complete = async (bookId: string) => {
    expect((await bookOf(bookId))).toMatchObject({ status: "ready", coverImageKey: expect.any(String) });
    expect(await db.page.count({ where: { bookId, kind: "story", imageKey: null } })).toBe(0);
  };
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
    resetProviders({ printRouter: new PrintRouter([printer]), payment: new MockPaymentProvider(), email: (emails = new MockEmailProvider()) });
    (globalThis as { __mockOutbox?: unknown[] }).__mockOutbox!.length = 0;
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

  it("gives a book still to be made days instead of arrival dates, and prices the pages it will have", async () => {
    const bookId = await choose();
    const q = await shippingQuotes(userId, { bookId, exportId: "", address });
    if (!q.ok) throw new Error(q.message);
    expect(q.quotes.length).toBeGreaterThan(0);
    for (const x of q.quotes) {
      expect([x.arrivalMin, x.arrivalMax]).toEqual([undefined, undefined]);
      expect(arrivalLine(x)).toMatch(/^Arrives \d+( to \d+)? business days? after it goes to the printer$/);
    }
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

  it("a bought book that needs more than a whole day's limit still gets its pictures, on a day with nothing else", async () => {
    const { bookId } = await bought();
    await drainQueue();
    // 12 pages and the cover at $0.30 each: more than this limit allows in a day.
    const dear = { IMAGE_PROVIDER: "openai", DAILY_COST_CAP_USD: "2" };
    const tomorrow = { ok: false, message: "Your story is saved. That's all the pictures we can paint for one family in a day, so please approve it again tomorrow." };
    try {
      setEnv(dear);
      const spent = await db.spendLog.create({ data: { userId, costUsd: 0.5, kind: "book.pages", payer: true, admin: false } });
      expect(await approveStory(userId, bookId)).toEqual(tomorrow);
      await db.spendLog.update({ where: { id: spent.id }, data: { createdAt: new Date(Date.now() - 2 * 86400_000) } });
      // A limit of nothing still stops everything.
      setEnv({ DAILY_COST_CAP_USD: "0" });
      expect(await approveStory(userId, bookId)).toEqual(tomorrow);
      setEnv(dear);
      expect((await approveStory(userId, bookId)).ok).toBe(true);
      // All of it is set aside, not just the day's limit.
      expect((await bookOf(bookId)).estimatedCostUsd).toBeGreaterThan(13 * 0.3);
    } finally {
      setEnv({ IMAGE_PROVIDER: undefined, DAILY_COST_CAP_USD: undefined });
    }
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
    expect(await approveForPrint(userId, bookId, "")).toMatchObject({ ok: false, message: expect.stringMatching(/Look through it once more/) });
    const exp = await printFiles(bookId);
    // Someone else can't.
    expect((await approveForPrint((await makeUser("other@example.com")).id, bookId, exp.id)).ok).toBe(false);
    const both = await Promise.all([approveForPrint(userId, bookId, exp.id), approveForPrint(userId, bookId, exp.id)]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect((await approveForPrint(userId, bookId, exp.id)).ok).toBe(false);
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
    const old = await printFiles(bookId);
    const page = await db.page.findFirstOrThrow({ where: { bookId, kind: "story" } });
    await db.page.update({ where: { id: page.id }, data: { text: `${page.text} The end was near.`, version: { increment: 1 } } });
    expect((await approveForPrint(userId, bookId, old.id)).ok).toBe(false);
    // New files are there now, but the page they are looking at is about the old ones.
    const now = await printFiles(bookId);
    expect(await approveForPrint(userId, bookId, old.id)).toMatchObject({ ok: false, message: expect.stringMatching(/changed since you opened this page/) });
    expect(await submits()).toBe(0);
    expect((await orderOf(orderId)).printApprovedAt).toBeNull();
    expect((await approveForPrint(userId, bookId, now.id)).ok).toBe(true);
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
    expect(await deleteChildEverything(userId, childId)).toMatchObject({ ok: false, reason: "order", message: WAITING_BOOK });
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

  describe("waiting for the parent", () => {
    const HOUR = 3600_000;
    /** Runs the worker's look so many hours after now, as if nobody had come back since. */
    const pass = (hours: number) => lookOverPass({ now: new Date(Date.now() + hours * HOUR) });
    const hoursLeft = async (orderId: string) => Math.round((((await orderOf(orderId)).approveBy?.getTime() ?? NaN) - Date.now()) / HOUR);

    it("a finished book has 72 hours: a reminder a day before, then it is printed as it is, once", async () => {
      const { bookId, orderId } = await finished();
      expect(await hoursLeft(orderId)).toBe(72);
      expect(mail(PARENT).at(-1)).toMatch(/^Ready to read/);
      expect(emails.sent.at(-1)!.text).toContain("You have 72 hours, then we print it as it is.");
      const exp = await printFiles(bookId);
      const told = mail(PARENT).length;
      await pass(47);
      expect(mail(PARENT)).toHaveLength(told);
      await Promise.all([pass(48.1), pass(48.1)]);
      await pass(60);
      expect(mail(PARENT).slice(told)).toEqual([expect.stringMatching(/^24 hours left to check your book: /)]);
      expect(await hoursLeft(orderId)).toBe(72);
      expect(await submits()).toBe(0);
      await Promise.all([pass(72.2), pass(72.2)]);
      await pass(73);
      expect(await submits()).toBe(1);
      // Two workers at once (a deploy): the one that comes second has nothing to report.
      expect(mail(ADMIN)).toEqual([]);
      expect(mail(PARENT).slice(told + 1)).toEqual([expect.stringMatching(/^Off to the printer: /)]);
      const order = await orderOf(orderId);
      expect(order).toMatchObject({ exportId: exp.id, items: [{ exportId: exp.id }] });
      expect((order.statusHistory as Array<{ message?: string }>).at(-1)?.message).toBe("Sent to print after 72 hours");
      expect(await approveForPrint(userId, bookId, exp.id)).toMatchObject({ ok: false });
      await drainQueue();
      expect((await orderOf(orderId)).providerOrderId).toBeTruthy();
      expect(emails.sent.map((m) => m.text).join(" ")).not.toMatch(/[\u2013\u2014]/);
    });

    it("approving it in time ends the wait", async () => {
      const { bookId } = await finished();
      expect((await approveForPrint(userId, bookId, (await printFiles(bookId)).id)).ok).toBe(true);
      const told = mail(PARENT).length;
      await pass(50);
      await pass(80);
      expect(mail(PARENT)).toHaveLength(told);
      expect(await submits()).toBe(1);
    });

    it("changes don't start the time again, and a picture still being painted when it is up is waited for", async () => {
      const { bookId, orderId } = await finished();
      const { approveBy } = await orderOf(orderId);
      await pass(48.1);
      const page = await db.page.findFirstOrThrow({ where: { bookId, kind: "story" } });
      expect(await requestNewArt(userId, page.id, "redraw")).toEqual({ ok: true });
      expect(await requestNewCover(userId, bookId)).toEqual({ ok: true });
      await printFiles(bookId);
      await pass(73);
      expect(await submits()).toBe(0);
      await drainQueue();
      expect((await orderOf(orderId)).approveBy).toEqual(approveBy);
      // Printed as the book is now, from files made of it now.
      const now = await printFiles(bookId);
      await pass(73);
      expect(await orderOf(orderId)).toMatchObject({ exportId: now.id });
      expect(await submits()).toBe(1);
    });

    it("nothing is printed without a reminder a day before: not after the worker was away, nor while email is down", async () => {
      quiet();
      const { bookId, orderId } = await finished();
      await printFiles(bookId);
      const down = vi.spyOn(emails, "send").mockRejectedValue(new Error("down"));
      await pass(100);
      await pass(101);
      expect(await submits()).toBe(0);
      expect(await orderOf(orderId)).toMatchObject({ approvalRemindedAt: null });
      expect(await hoursLeft(orderId)).toBe(72);
      down.mockRestore();
      await pass(102);
      expect(mail(PARENT).at(-1)).toMatch(/^24 hours left/);
      expect(await hoursLeft(orderId)).toBe(126);
      await pass(125);
      expect(await submits()).toBe(0);
      await pass(126.1);
      expect(await submits()).toBe(1);
    });

    it("a book that can't be printed when its time is up is told to the admin, and goes once it can", async () => {
      quiet();
      const { bookId } = await finished();
      const exp = await printFiles(bookId);
      await db.bookExport.update({ where: { id: exp.id }, data: { preflightOk: false } });
      await pass(49);
      await pass(73);
      await pass(74);
      expect(await submits()).toBe(0);
      expect(mail(ADMIN)).toEqual([expect.stringMatching(/A book needs a look before print/)]);
      expect(mail(PARENT).at(-1)).toMatch(/^24 hours left/);
      await db.bookExport.update({ where: { id: exp.id }, data: { preflightOk: true } });
      await pass(75);
      expect(await submits()).toBe(1);
    });

    it("print files are made when there are none for the book as it is", async () => {
      const { bookId } = await finished();
      await pass(49);
      await pass(73);
      expect(await db.generationJob.count({ where: { bookId, type: "book.export" } })).toBe(1);
      expect(await submits()).toBe(0);
      expect(mail(ADMIN)).toEqual([]);
    });

    it("a disputed or refunded book isn't sent, and winning the dispute gives the full time again", async () => {
      quiet();
      const { bookId, orderId } = await finished();
      await printFiles(bookId);
      await pass(49);
      await handlePaymentEvent({ type: "payment.reversed", paymentRef: (await orderOf(orderId)).paymentRef!, reason: "disputed" });
      await pass(73);
      expect(await submits()).toBe(0);
      await db.order.update({ where: { id: orderId }, data: { approveBy: new Date(Date.now() - HOUR) } });
      expect((await closeDispute(orderId, true, "test")).ok).toBe(true);
      expect(await orderOf(orderId)).toMatchObject({ approvalRemindedAt: null });
      expect(await hoursLeft(orderId)).toBe(72);
      await pass(49);
      await refundOrder(orderId);
      await pass(100);
      expect(await submits()).toBe(0);
    });

    it("a finished book bought again starts with the full time, and its email says so", async () => {
      const { bookId, orderId } = await finished();
      await refundOrder(orderId);
      const again = await checkout(bookId);
      await pay(again.checkoutSessionId!);
      expect(await hoursLeft(again.id)).toBe(72);
      expect(emails.sent.at(-1)!.text).toContain("You have 72 hours, then we print it as it is.");
    });

    it.each([
      ["unblocked", unblockAccount],
      ["approved", approveAccount],
    ])("a blocked account's book waits, and has its full time again once it is %s", async (_how, letIn) => {
      quiet();
      const { bookId, orderId } = await finished();
      await printFiles(bookId);
      await pass(49);
      expect((await blockAccount({ email: ADMIN }, userId)).ok).toBe(true);
      await pass(80);
      expect(await submits()).toBe(0);
      expect((await letIn({ email: ADMIN }, userId)).ok).toBe(true);
      expect(await orderOf(orderId)).toMatchObject({ approveBy: null, approvalRemindedAt: null });
      await pass(81);
      expect(await submits()).toBe(0);
      expect(await hoursLeft(orderId)).toBe(81 + 72);
    });

    it.each([
      ["before the reminder", 0],
      ["after the reminder", 48.1],
    ])("a change that failed %s is told to the parent and the admin, who have a day before it is printed", async (_when, first) => {
      quiet();
      const { bookId, orderId } = await finished();
      await printFiles(bookId);
      if (first) {
        await pass(first);
        expect(emails.sent.at(-1)!.text).not.toContain("didn't work");
        // The reminder went out at that hour, so the change fails after it.
        await db.order.update({ where: { id: orderId }, data: { approvalRemindedAt: new Date(Date.now() - HOUR) } });
      }
      const image = getImageProvider();
      const broken = vi.spyOn(image, "generateIllustration").mockRejectedValue(Object.assign(new Error("down"), { permanent: true }));
      const page = await db.page.findFirstOrThrow({ where: { bookId, kind: "story" } });
      expect(await requestNewArt(userId, page.id, "redraw")).toEqual({ ok: true });
      await drainQueue();
      broken.mockRestore();
      expect(await bookOf(bookId)).toMatchObject({ status: "ready", pictureChanges: 0 });
      expect((await db.page.findUniqueOrThrow({ where: { id: page.id } })).imageKey).toBe(page.imageKey);
      await printFiles(bookId);

      const at = first ? 72.1 : 48.1;
      await pass(at);
      expect(await submits()).toBe(0);
      const said = emails.sent.filter((m) => m.to === PARENT && m.subject.startsWith("24 hours left")).at(-1)!.text;
      expect(said).toContain("didn't work, so the earlier ones are still there");
      expect(mail(ADMIN)).toEqual([expect.stringMatching(/A book needs a look before print/)]);
      await pass(at + 23);
      expect(await submits()).toBe(0);
      await pass(at + 24.1);
      expect(await submits()).toBe(1);
      expect(mail(PARENT).at(-1)).toMatch(/^Off to the printer/);
    });

    it("a finished switch or redraw that partly failed says so in its email", async () => {
      quiet();
      const { bookId } = await finished();
      const page = await db.page.findFirstOrThrow({ where: { bookId, kind: "story" } });
      expect(await requestNewArt(userId, page.id, "redraw")).toEqual({ ok: true });
      expect(await requestNewCover(userId, bookId)).toEqual({ ok: true });
      vi.spyOn(getImageProvider(), "generateIllustration").mockRejectedValueOnce(Object.assign(new Error("down"), { permanent: true }));
      const told = mail(PARENT).length;
      await drainQueue();
      expect(await bookOf(bookId)).toMatchObject({ status: "ready" });
      const said = emails.sent.filter((m) => m.to === PARENT).slice(told).map((m) => m.text);
      expect(said).toEqual([expect.stringMatching(/didn't work, so the earlier ones are still there.* You have 72 hours, then we print the book as it is\./)]);
    });

    it("a parent's open message about the book holds it back, and answering it gives them a day", async () => {
      quiet();
      const { bookId, orderId } = await finished();
      await printFiles(bookId);
      await pass(49);
      const wrote = await createSupportRequest({ user: { id: userId, email: PARENT, approved: true }, category: "changes", message: "Her hair is still the wrong color on page 5.", bookId });
      expect(wrote.ok).toBe(true);
      const message = await db.supportRequest.findFirstOrThrow();
      expect(message.bookId).toBe(bookId);
      await db.order.update({ where: { id: orderId }, data: { approvalRemindedAt: new Date(Date.now() - HOUR) } });
      const reminders = () => mail(PARENT).filter((s) => s.startsWith("24 hours left")).length;
      expect(reminders()).toBe(1);
      await pass(73);
      await pass(90);
      expect(await submits()).toBe(0);
      expect(mail(ADMIN).filter((s) => /needs a look before print/.test(s))).toHaveLength(1);
      expect(reminders()).toBe(1);
      expect(await updateSupportRequest(message.id, { status: "resolved" })).toBeTruthy();
      await pass(100);
      expect(await submits()).toBe(0);
      expect(reminders()).toBe(2);
      await pass(123);
      expect(await submits()).toBe(0);
      await pass(124.1);
      expect(await submits()).toBe(1);
    });

    it.each([
      ["signed in, with no book named", { signedIn: true, category: "safety" }],
      ["signed out, about where it is sent", { signedIn: false, category: "where" }],
    ])("a message that names no book holds it back too: %s", async (_how, from) => {
      quiet();
      const { bookId } = await finished();
      await printFiles(bookId);
      await pass(49);
      await db.supportRequest.create({ data: { reference: "SS-CCCC", ...(from.signedIn ? { userId } : {}), email: PARENT, category: from.category, priority: "P1", message: "x" } });
      await pass(73);
      expect(await submits()).toBe(0);
      expect(mail(ADMIN)).toEqual([expect.stringMatching(/A book needs a look before print/)]);
    });

    it("a note saved on an answered message doesn't start another day", async () => {
      const m = await db.supportRequest.create({ data: { reference: "SS-DDDD", email: PARENT, category: "changes", priority: "P3", message: "x" } });
      const { resolvedAt } = await updateSupportRequest(m.id, { status: "resolved" });
      expect(resolvedAt).toBeTruthy();
      await new Promise((r) => setTimeout(r, 5));
      expect(await updateSupportRequest(m.id, { status: "resolved", adminNote: "Sent a kind reply" })).toMatchObject({ resolvedAt, adminNote: "Sent a kind reply" });
      expect(await updateSupportRequest(m.id, { status: "waiting_on_parent" })).toMatchObject({ resolvedAt: null });
    });

    it("more time given while the worker is at it wins", async () => {
      quiet();
      const { bookId, orderId } = await finished();
      const exp = await printFiles(bookId);
      await pass(49);
      const { approveBy, approvalRemindedAt } = await orderOf(orderId);
      expect(await giveMoreTime(orderId)).toBe(true);
      expect(await approveForPrint(userId, bookId, exp.id, { only: { approveBy, approvalRemindedAt } })).toMatchObject({ ok: false });
      expect(await submits()).toBe(0);
      expect((await orderOf(orderId)).printApprovedAt).toBeNull();
    });

    it("a page waiting to be redrawn when the account is blocked doesn't hold the book for good", async () => {
      quiet();
      const { bookId, orderId } = await finished();
      const page = await db.page.findFirstOrThrow({ where: { bookId, kind: "story" } });
      expect(await requestNewArt(userId, page.id, "redraw")).toEqual({ ok: true });
      expect((await blockAccount({ email: ADMIN }, userId)).ok).toBe(true);
      expect(await db.page.findUniqueOrThrow({ where: { id: page.id } })).toMatchObject({ imageStatus: "ready", imageKey: page.imageKey });
      expect((await unblockAccount({ email: ADMIN }, userId)).ok).toBe(true);
      await pass(1);
      expect(await hoursLeft(orderId)).toBe(73);
      await pass(49.1);
      expect(emails.sent.filter((m) => m.to === PARENT).at(-1)!.text).toContain("didn't work, so the earlier ones are still there");
    });

    it("a book tried again isn't finished before the last of its pictures", async () => {
      quiet();
      const { bookId } = await finished();
      const pages = await db.page.findMany({ where: { bookId, kind: "story" }, take: 2 });
      const broken = vi.spyOn(getImageProvider(), "generateIllustration").mockRejectedValue(Object.assign(new Error("down"), { permanent: true }));
      for (const p of pages) expect(await requestNewArt(userId, p.id, "redraw")).toEqual({ ok: true });
      await drainQueue();
      broken.mockRestore();
      await pass(49);
      expect(await retryBook(userId, bookId)).toMatchObject({ ok: true, retried: 2 });
      await drainQueue({ maxJobs: 1 });
      expect((await bookOf(bookId)).status).toBe("generating");
      await pass(80);
      expect(await submits()).toBe(0);
      await drainQueue();
      expect((await bookOf(bookId)).status).toBe("ready");
      await complete(bookId);
    });

    it("a message about another book, or one from someone else, holds nothing back", async () => {
      quiet();
      const { bookId } = await finished();
      await printFiles(bookId);
      await pass(49);
      const other = await db.book.create({ data: { userId, childId, themeId, status: "ready", trimSize: "square-8.5", options: {}, childSnapshot: {}, themeSnapshot: {}, style: HOUSE_STYLE } });
      await db.supportRequest.createMany({
        data: [
          { reference: "SS-AAAA", userId, email: PARENT, category: "changes", priority: "P3", message: "x", bookId: other.id },
          { reference: "SS-BBBB", email: "someone@example.com", category: "changes", priority: "P3", message: "x" },
        ],
      });
      await pass(73);
      expect(await submits()).toBe(1);
    });

    it("an admin can give a book its full time again, with a new reminder, until it is on its way", async () => {
      const { bookId, orderId } = await finished();
      await printFiles(bookId);
      await pass(49);
      expect(await giveMoreTime(orderId, new Date(Date.now() + 60 * HOUR))).toBe(true);
      expect(await hoursLeft(orderId)).toBe(132);
      await pass(100);
      expect(await submits()).toBe(0);
      await pass(108.1);
      expect(mail(PARENT).filter((s) => s.startsWith("24 hours left"))).toHaveLength(2);
      await pass(132.1);
      expect(await submits()).toBe(1);
      expect(await giveMoreTime(orderId)).toBe(false);
    });

    it("a story waiting to be read is reminded of after 1, 3 and 7 days, and is never approved for them", async () => {
      quiet();
      const { bookId, orderId } = await bought();
      await drainQueue();
      const told = mail(PARENT).length;
      const reminders = () => mail(PARENT).slice(told);
      await pass(0);
      await pass(23);
      expect(reminders()).toEqual([]);
      const down = vi.spyOn(emails, "send").mockRejectedValue(new Error("down"));
      await pass(24.1);
      down.mockRestore();
      await Promise.all([pass(24.2), pass(24.2)]);
      await pass(40);
      expect(reminders()).toEqual([expect.stringMatching(/^Your story is waiting: /)]);
      // The worker was away for the second one: the third is sent alone.
      await pass(24 * 8);
      await pass(24 * 9);
      await pass(24 * 30);
      expect(reminders()).toHaveLength(2);
      expect((await bookOf(bookId)).status).toBe("story_review");
      expect(await orderOf(orderId)).toMatchObject({ wordsReminders: 3, approveBy: null });
      expect(await submits()).toBe(0);
    });
  });

  describe("the switch to a newer drawing that comes with a book", () => {
    /** The star drawn again: approved, as approveSheetOption leaves it. */
    const drawAgain = async (look: string) => {
      const key = `users/${userId}/children/${childId}/sheets/${look}.png`;
      await getStorage().put(key, await sharp({ create: { width: 48, height: 48, channels: 3, background: { r: 200, g: 180, b: 160 } } }).png().toBuffer(), "image/png");
      return db.characterSheet.create({ data: { childId, style: HOUSE_STYLE, status: "approved", imageKeys: [key], selectedIndex: 0, approvedAt: new Date(Date.now() + 60_000 * look.length), bibleStatus: "ready" } });
    };

    it("redraws everything they are in without using the picture changes, once for each book", async () => {
      const { bookId } = await finished();
      await drawAgain("curls");
      const [offer] = await newerDrawings(userId, bookId);
      expect(offer.changes).toBeGreaterThan(10);
      expect(switchIncluded(PARENT, await bookOf(bookId))).toBe(true);
      expect((await switchToCurrentDrawing(userId, bookId, childId)).ok).toBe(true);
      await drainQueue();
      expect(await bookOf(bookId)).toMatchObject({ status: "ready", switchUsed: true, pictureChanges: 0 });
      expect(await changesLeft(PARENT, bookId, "picture")).toBe(10);
      // The next one is like any other change, and takes more than there are.
      await drawAgain("glasses");
      expect(await switchToCurrentDrawing(userId, bookId, childId)).toEqual({ ok: false, message: expect.stringMatching(/^That needs \d+ picture changes and this book has 10 left\.$/) });
      expect((await bookOf(bookId)).status).toBe("ready");
    });

    it("pictures of it that fail for good can be drawn again without using up the parent's own", async () => {
      quiet();
      const { bookId } = await finished();
      await drawAgain("curls");
      const image = getImageProvider();
      const real = image.generateIllustration.bind(image);
      let failing = 2;
      vi.spyOn(image, "generateIllustration").mockImplementation(async (req) => {
        if (failing-- > 0) throw Object.assign(new Error("down"), { permanent: true });
        return real(req);
      });
      expect((await switchToCurrentDrawing(userId, bookId, childId)).ok).toBe(true);
      await drainQueue();
      expect(await db.generationJob.count({ where: { bookId, status: "failed" } })).toBe(2);
      expect(await changesLeft(PARENT, bookId, "picture")).toBe(12);
      expect(await retryBook(userId, bookId)).toMatchObject({ ok: true, retried: 2 });
      await drainQueue();
      expect(await changesLeft(PARENT, bookId, "picture")).toBe(10);
      expect((await bookOf(bookId)).switchUsed).toBe(true);
    });

    it("one stopped by a block carries on once the account is let back in, still without using any", async () => {
      quiet();
      const { bookId } = await finished();
      await drawAgain("curls");
      expect((await switchToCurrentDrawing(userId, bookId, childId)).ok).toBe(true);
      await drainQueue({ maxJobs: 1 });
      await blockAccount({ email: ADMIN }, userId);
      await drainQueue();
      const failed = await db.generationJob.count({ where: { bookId, status: "failed" } });
      expect(failed).toBeGreaterThan(10);
      expect((await bookOf(bookId)).pictureChanges).toBe(-failed);
      await unblockAccount({ email: ADMIN }, userId);
      expect(await retryBook(userId, bookId)).toMatchObject({ ok: true, retried: failed });
      await drainQueue();
      expect(await bookOf(bookId)).toMatchObject({ status: "ready", pictureChanges: 0 });
      expect(await changesLeft(PARENT, bookId, "picture")).toBe(10);
    });
  });

  describe("when it doesn't go as it should", () => {
    it("writing that fails for good tells the parent and the admin, and Try again carries on", async () => {
      quiet();
      const { bookId, orderId } = await bought();
      const story = getStoryProvider();
      const broken = vi.spyOn(story, "generateOutline").mockRejectedValue(Object.assign(new Error("down"), { permanent: true }));
      await drainQueue();
      expect((await bookOf(bookId)).status).toBe("failed");
      expect(mail(PARENT)).toEqual([expect.stringMatching(/^Order confirmed/), expect.stringMatching(/^Your book needs another try/)]);
      expect(mail(ADMIN)).toEqual([expect.stringMatching(/A paid book stopped/)]);
      const order = await db.order.findUniqueOrThrow({ where: { id: orderId }, include: { book: { select: { status: true } } } });
      expect(orderLabel(order)).toBe("Book needs another try");
      broken.mockRestore();
      expect(await retryBook(userId, bookId)).toMatchObject({ ok: true, retried: 1 });
      await drainQueue();
      expect((await bookOf(bookId)).status).toBe("story_review");
    });

    it("the order goes by the book's own name once it's written, and by the new one when it's renamed, until it is printed", async () => {
      const { bookId, orderId } = await bought();
      const chosen = (await orderOf(orderId)).bookTitle;
      await drainQueue();
      const written = (await bookOf(bookId)).title!;
      expect(written).not.toBe(chosen);
      expect(await orderOf(orderId)).toMatchObject({ bookTitle: written, items: [{ bookTitle: written }] });
      const cover = { coverLine: "", backBlurb: "Oliver follows a little star all the way home." };
      expect(await updateTitleAndCover(userId, bookId, { title: "Oliver Finds a Star", ...cover })).toMatchObject({ ok: true });
      expect(await orderOf(orderId)).toMatchObject({ bookTitle: "Oliver Finds a Star", items: [{ bookTitle: "Oliver Finds a Star" }] });
      // What was printed keeps its name.
      await db.order.update({ where: { id: orderId }, data: { status: "shipped", printApprovedAt: new Date() } });
      expect(await updateTitleAndCover(userId, bookId, { title: "Another Name", ...cover })).toMatchObject({ ok: true });
      expect((await orderOf(orderId)).bookTitle).toBe("Oliver Finds a Star");
    });

    it("an order paid through an earlier payment provider is refunded without asking today's", async () => {
      const { bookId, orderId } = await bought();
      const today = new MockPaymentProvider();
      Object.defineProperty(today, "name", { value: "stripe" });
      const asked = vi.spyOn(today, "refund").mockRejectedValue(new Error("No such payment_intent"));
      resetProviders({ printRouter: new PrintRouter([printer]), payment: today, email: emails });
      expect(await refundOrder(orderId)).toEqual({ ok: true, refundId: "mock" });
      expect(asked).not.toHaveBeenCalled();
      const order = await orderOf(orderId);
      expect(order.status).toBe("refunded");
      expect((order.statusHistory as Array<{ message?: string }>).at(-1)?.message).toBe("Refunded (no card refund: paid through mock)");
      expect(await isBookPaid(bookId)).toBe(false);
      expect((await refundOrder(orderId)).ok).toBe(false);
    });

    it("a book whose job was lost is said to have stopped, and can be tried again", async () => {
      quiet();
      const { bookId } = await bought();
      await db.generationJob.deleteMany({ where: { bookId } });
      expect(await repairStuckBooks(new Date(Date.now() + 2 * 3600_000))).toBe(1);
      expect(mail(PARENT).at(-1)).toMatch(/^Your book needs another try/);
      expect(await retryBook(userId, bookId)).toMatchObject({ ok: true, retried: 1 });
      await drainQueue();
      expect((await bookOf(bookId)).status).toBe("story_review");
    });

    it("refunded while it is painted: it stops unfinished with no email, and buying it again finishes it", async () => {
      const { bookId, orderId } = await halfDrawn();
      expect((await refundOrder(orderId)).ok).toBe(true);
      await drainQueue();
      const stopped = await bookOf(bookId);
      expect(stopped.status).toBe("failed");
      expect(await needsBuying(stopped, PARENT)).toBe(true);
      expect(mail(PARENT)).toEqual([expect.stringMatching(/^Order confirmed/), expect.stringMatching(/^Your story is ready/)]);
      expect(mail(ADMIN)).toEqual([]);
      expect(await retryBook(userId, bookId)).toEqual({ ok: false, message: BUY_FIRST });

      const again = await checkout(bookId);
      await pay(again.checkoutSessionId!);
      expect(emails.sent.at(-1)!.text).toMatch(/we're carrying on with/);
      await drainQueue();
      await complete(bookId);
      expect(mail(PARENT).at(-1)).toMatch(/^Ready to read/);
    });

    it("refunded while it is written, then bought again: it is written", async () => {
      const { bookId, orderId } = await bought();
      await refundOrder(orderId);
      await drainQueue();
      const again = await checkout(bookId);
      await pay(again.checkoutSessionId!);
      await drainQueue();
      expect((await bookOf(bookId)).status).toBe("story_review");
    });

    it("bought again when the story waits to be read: the email says so", async () => {
      const { bookId, orderId } = await bought();
      await drainQueue();
      await refundOrder(orderId);
      const again = await checkout(bookId);
      await pay(again.checkoutSessionId!);
      expect(emails.sent.at(-1)!.text).toMatch(/is ready for you to read/);
      expect((await bookOf(bookId)).status).toBe("story_review");
    });

    it("a dispute stops the painting, and winning it carries on", async () => {
      quiet();
      const { bookId, orderId } = await halfDrawn();
      await handlePaymentEvent({ type: "payment.reversed", paymentRef: (await orderOf(orderId)).paymentRef!, reason: "disputed" });
      await drainQueue();
      expect((await bookOf(bookId)).status).toBe("failed");
      expect((await closeDispute(orderId, true, "test")).ok).toBe(true);
      await drainQueue();
      await complete(bookId);
    });

    it("a finished book refunded before it is printed can be bought again, changed and approved", async () => {
      const { bookId, orderId } = await finished();
      await refundOrder(orderId);
      const book = await bookOf(bookId);
      expect(await needsBuying(book, PARENT)).toBe(true);
      const page = await db.page.findFirstOrThrow({ where: { bookId, kind: "story" } });
      expect(await requestNewArt(userId, page.id, "redraw")).toEqual({ ok: false, message: BUY_FIRST });
      const again = await checkout(bookId);
      await pay(again.checkoutSessionId!);
      expect(emails.sent.at(-1)!.text).toMatch(/is finished/);
      // Nothing prints until it's approved, so a wrong picture can be changed first.
      expect(await submits()).toBe(0);
      expect(await requestNewArt(userId, page.id, "redraw")).toEqual({ ok: true });
      await drainQueue();
      const exp = await printFiles(bookId);
      expect(await approveForPrint(userId, bookId, exp.id)).toMatchObject({ ok: true, orderId: again.id });
      expect(await submits()).toBe(1);
    });

    it("a picture change that fails for good is given back, and counts again when tried again", async () => {
      quiet();
      const { bookId } = await finished();
      const page = await db.page.findFirstOrThrow({ where: { bookId, kind: "story" } });
      const image = getImageProvider();
      const down = vi.spyOn(image, "generateIllustration").mockRejectedValue(Object.assign(new Error("down"), { permanent: true }));
      for (let i = 0; i < 3; i++) {
        expect(await requestNewArt(userId, page.id, "redraw")).toEqual({ ok: true });
        expect(await changesLeft(PARENT, bookId, "picture")).toBe(9);
        await drainQueue();
        expect(await changesLeft(PARENT, bookId, "picture")).toBe(10);
      }
      down.mockRestore();
      // "Try again" draws the last one after all, once, and it counts.
      expect(await retryBook(userId, bookId)).toMatchObject({ ok: true, retried: 1 });
      await drainQueue();
      expect(await changesLeft(PARENT, bookId, "picture")).toBe(9);
    });

    it("a picture change that finishes after a new cover, or is tried again, leaves the book finished", async () => {
      quiet();
      const { bookId } = await finished();
      const page = await db.page.findFirstOrThrow({ where: { bookId, kind: "story" } });
      // Both asked for at once, and the cover is done first.
      expect(await requestNewArt(userId, page.id, "edit", "make him smile")).toEqual({ ok: true });
      expect(await requestNewCover(userId, bookId)).toEqual({ ok: true });
      await db.generationJob.updateMany({ where: { bookId, type: "page.edit", status: "queued" }, data: { runAfter: new Date(Date.now() + 3600_000) } });
      await drainQueue();
      expect((await bookOf(bookId)).status).toBe("generating");
      await db.generationJob.updateMany({ where: { bookId, type: "page.edit" }, data: { runAfter: new Date(0) } });
      await drainQueue();
      expect((await bookOf(bookId)).status).toBe("ready");

      // The other way round: the page is done first, and the book still waits for its new cover.
      expect(await requestNewArt(userId, page.id, "edit", "make him wave")).toEqual({ ok: true });
      expect(await requestNewCover(userId, bookId)).toEqual({ ok: true });
      const { coverImageKey } = await bookOf(bookId);
      const told = mail(PARENT).length;
      await db.generationJob.updateMany({ where: { bookId, type: "book.cover", status: "queued" }, data: { runAfter: new Date(Date.now() + 3600_000) } });
      await drainQueue();
      expect(await db.page.count({ where: { bookId, imageStatus: "pending" } })).toBe(0);
      expect(await bookOf(bookId)).toMatchObject({ status: "generating", coverImageKey });
      expect(mail(PARENT)).toHaveLength(told);
      await db.generationJob.updateMany({ where: { bookId, type: "book.cover" }, data: { runAfter: new Date(0) } });
      await drainQueue();
      expect((await bookOf(bookId)).status).toBe("ready");
      expect((await bookOf(bookId)).coverImageKey).not.toBe(coverImageKey);

      // One that failed on every try, tried again.
      const down = vi.spyOn(getImageProvider(), "editIllustration").mockRejectedValue(Object.assign(new Error("down"), { permanent: true }));
      expect(await requestNewArt(userId, page.id, "edit", "make him laugh")).toEqual({ ok: true });
      await drainQueue();
      down.mockRestore();
      expect(await retryBook(userId, bookId)).toMatchObject({ ok: true, retried: 1 });
      await drainQueue();
      expect((await bookOf(bookId)).status).toBe("ready");

      // An overnight batch that failed long ago, whose pictures were drawn another way.
      const batch = await enqueue("book.batch", {}, { userId, bookId });
      await db.generationJob.update({ where: { id: batch.id }, data: { status: "failed" } });
      expect(await retryBook(userId, bookId)).toMatchObject({ ok: true, retried: 1 });
      await drainQueue();
      expect((await bookOf(bookId)).status).toBe("ready");
      expect(emails.sent.some((m) => /needs another try/.test(m.subject))).toBe(false);
    });

    it("a finished book left as being made is finished by the hourly check, not said to have stopped", async () => {
      quiet();
      const { bookId } = await finished();
      await db.book.update({ where: { id: bookId }, data: { status: "generating" } });
      expect(await repairStuckBooks(new Date(Date.now() + 2 * 3600_000))).toBe(0);
      expect((await bookOf(bookId)).status).toBe("ready");
      expect(emails.sent.some((m) => /needs another try/.test(m.subject))).toBe(false);
    });

    it("a book whose pictures all failed is never said to be ready: the parent and every admin hear it, each time", async () => {
      quiet();
      setEnv({ ADMIN_EMAILS: `${ADMIN},second@storystar.test` });
      const { bookId, orderId } = await bought();
      await drainQueue();
      expect((await approveStory(userId, bookId)).ok).toBe(true);
      const down = vi.spyOn(getImageProvider(), "generateIllustration").mockRejectedValue(Object.assign(new Error("down"), { permanent: true }));
      await drainQueue();
      expect(mail(PARENT).at(-1)).toMatch(/^Your book needs another try/);
      expect(mail(PARENT).some((s) => /^Ready to read/.test(s))).toBe(false);
      const alerts = () => emails.sent.filter((m) => /A paid book stopped/.test(m.subject));
      expect(alerts().map((m) => m.to)).toEqual([ADMIN, "second@storystar.test"]);
      // The email service sends one message for each key.
      expect(new Set(alerts().map((m) => m.idempotencyKey)).size).toBe(2);
      const label = async () => orderLabel(await db.order.findUniqueOrThrow({ where: { id: orderId }, include: { book: BOOK_FOR_LABEL } }));
      expect(await label()).toBe("Book needs another try");
      // It stops again later the same day: they are told again.
      await db.rateEvent.updateMany({ where: { kind: "book.stopped" }, data: { createdAt: new Date(Date.now() - 2 * 3600_000) } });
      expect((await retryBook(userId, bookId)).ok).toBe(true);
      await drainQueue();
      expect(alerts()).toHaveLength(4);
      down.mockRestore();
      expect((await retryBook(userId, bookId)).ok).toBe(true);
      await drainQueue();
      await complete(bookId);
      expect(await label()).toBe("Ready to approve");
      expect(mail(PARENT).at(-1)).toMatch(/^Ready to read/);
    });

    it("print files that failed twice are tried again an hour later, and the admin is told once", async () => {
      quiet();
      const { bookId, orderId } = await finished();
      const giveUp = async () => {
        const job = await db.generationJob.findFirstOrThrow({ where: { bookId, type: "book.export", status: "queued" } });
        await db.generationJob.update({ where: { id: job.id }, data: { status: "failed" } });
        await exportJobGaveUp(job, "R2 503");
      };
      expect(await printApproval(userId, bookId)).toMatchObject({ orderId, files: { state: "making" } });
      await giveUp();
      expect(mail(ADMIN)).toEqual([]);
      expect(await printApproval(userId, bookId)).toMatchObject({ files: { state: "making" } });
      await giveUp();
      expect(mail(ADMIN)).toEqual([expect.stringMatching(/Print files failed: order/)]);
      const stopped = await printApproval(userId, bookId);
      expect(stopped).toMatchObject({ files: { state: "failed", brokeOff: true, message: expect.stringMatching(/we've been told/) } });
      expect(JSON.stringify(stopped)).not.toContain("R2");
      await db.bookExport.updateMany({ where: { bookId }, data: { createdAt: new Date(Date.now() - 2 * 3600_000) } });
      expect(await printApproval(userId, bookId)).toMatchObject({ files: { state: "making" } });
    });

    it("bringing back words from before the painting keeps the picture, and a redraw still counts", async () => {
      const { bookId } = await bought();
      await drainQueue();
      const page = await db.page.findFirstOrThrow({ where: { bookId, kind: "story" } });
      expect((await updatePageText(userId, page.id, "Oliver found a very small star.")).ok).toBe(true);
      expect((await approveStory(userId, bookId)).ok).toBe(true);
      await drainQueue();
      const painted = await db.page.findUniqueOrThrow({ where: { id: page.id } });
      const old = await db.pageVersion.findFirstOrThrow({ where: { pageId: page.id }, orderBy: { version: "asc" } });
      expect(old.imageKey).toBeNull();
      expect(await restoreVersion(userId, page.id, old.id)).toEqual({ ok: true });
      expect(await db.page.findUniqueOrThrow({ where: { id: page.id } })).toMatchObject({ text: page.text, imageKey: painted.imageKey, workingImageKey: painted.workingImageKey, layout: painted.layout, textZone: painted.textZone, imageStatus: painted.imageStatus });
      expect(await requestNewArt(userId, page.id, "redraw")).toEqual({ ok: true });
      expect(await changesLeft(PARENT, bookId, "picture")).toBe(9);
    });

    it("refunded in the middle of the writing: no email says the story is ready", async () => {
      const { bookId, orderId } = await bought();
      const story = getStoryProvider();
      const write = story.writeManuscript.bind(story);
      vi.spyOn(story, "writeManuscript").mockImplementationOnce(async (...a) => {
        await refundOrder(orderId);
        return write(...a);
      });
      await drainQueue();
      expect((await bookOf(bookId)).status).toBe("story_review");
      expect(mail(PARENT).some((s) => /^Your story is ready/.test(s))).toBe(false);
    });

    it("a finished book that isn't bought can't be printed from the cart, nor one waiting to be approved", async () => {
      const { bookId, orderId } = await finished();
      const exp = await printFiles(bookId);
      expect(await addToCart(userId, bookId)).toMatchObject({ ok: false, message: expect.stringMatching(/waits for you to approve it/) });
      await refundOrder(orderId);
      expect(await addToCart(userId, bookId)).toMatchObject({ ok: false, message: expect.stringMatching(/hasn't been bought yet/) });
      // One put there before.
      await db.cartItem.create({ data: { userId, bookId } });
      const cart = await getCart(userId, { prepare: true });
      expect(cart).toMatchObject({ ready: false, lines: [{ print: { state: "failed", message: expect.stringMatching(/hasn't been bought yet/) } }] });
      expect((await startCartCheckout(userId, { key: cart.key, address, shippingLevel: "MAIL" })).ok).toBe(false);
      expect(await startCheckout(userId, { bookId, exportId: exp.id, address, shippingLevel: "MAIL" })).toMatchObject({ ok: false, message: expect.stringMatching(/hasn't been bought yet/) });
      expect(await submits()).toBe(0);
    });

    it("a book whose payment is disputed isn't sold again until that is settled", async () => {
      quiet();
      const { bookId, orderId } = await finished();
      await handlePaymentEvent({ type: "payment.reversed", paymentRef: (await orderOf(orderId)).paymentRef!, reason: "disputed" });
      expect(await startCheckout(userId, { bookId, exportId: "", address, shippingLevel: "MAIL" })).toEqual({ ok: false, message: DISPUTED });
      expect(await addToCart(userId, bookId)).toEqual({ ok: false, message: DISPUTED });
      const page = await db.page.findFirstOrThrow({ where: { bookId, kind: "story" } });
      expect(await requestNewArt(userId, page.id, "redraw")).toEqual({ ok: false, message: DISPUTED });
      expect((await closeDispute(orderId, false, "test")).ok).toBe(true);
      expect((await startCheckout(userId, { bookId, exportId: "", address, shippingLevel: "MAIL" })).ok).toBe(true);
    });

    it("a child isn't deleted while a bank payment is clearing, or when the payment service can't be asked", async () => {
      quiet();
      const bookId = await choose();
      const order = await checkout(bookId);
      const s = payments().session(order.checkoutSessionId!)!;
      s.status = "complete";
      expect(await deleteChildEverything(userId, childId)).toEqual({ ok: false, reason: "payment", message: NOT_DELETED.payment });
      s.status = "open";
      const ask = vi.spyOn(payments(), "getCheckout").mockRejectedValueOnce(new Error("Stripe is down"));
      expect(await deleteChildEverything(userId, childId)).toEqual({ ok: false, reason: "service", message: NOT_DELETED.service });
      ask.mockRestore();
      expect(await db.order.count({ where: { id: order.id, status: "awaiting_payment" } })).toBe(1);
      expect((await deleteChildEverything(userId, childId)).ok).toBe(true);
      expect(payments().session(order.checkoutSessionId!)!.status).toBe("expired");
    });

    it("two tabs never open two payments, and one paid in between is noticed", async () => {
      quiet();
      const bookId = await choose();
      const input = { bookId, exportId: "", address, shippingLevel: "MAIL" };
      const both = await Promise.all([startCheckout(userId, input), startCheckout(userId, input)]);
      expect(both.some((b) => b.ok)).toBe(true);
      expect(await db.order.count({ where: { bookId, status: "awaiting_payment" } })).toBe(1);
      const open = await db.order.findFirstOrThrow({ where: { bookId, status: "awaiting_payment" } });
      // Its payment lands while the printer works out the price for the next one.
      const quote = printer.quote.bind(printer);
      vi.spyOn(printer, "quote").mockImplementationOnce(async (...a) => {
        await pay(open.checkoutSessionId!);
        return quote(...a);
      });
      expect(await startCheckout(userId, input)).toMatchObject({ ok: false, message: expect.stringMatching(/bought already/) });
      expect(await db.order.count({ where: { bookId, status: { in: ["paid", "awaiting_payment"] } } })).toBe(1);
    });

    it("a payment that lands as the child is deleted keeps the book, and one for a deleted book is flagged", async () => {
      quiet();
      const bookId = await choose();
      const order = await checkout(bookId);
      // Paid at the bank, and the site hasn't heard yet.
      payments().pay(order.checkoutSessionId!);
      expect(await deleteChildEverything(userId, childId)).toMatchObject({ ok: false, reason: "order", message: WAITING_BOOK });
      expect((await orderOf(order.id)).status).toBe("paid");
      expect(await db.book.count({ where: { id: bookId } })).toBe(1);

      const other = await choose();
      const late = await checkout(other);
      await db.book.delete({ where: { id: other } });
      await pay(late.checkoutSessionId!);
      expect(await orderOf(late.id)).toMatchObject({ status: "failed", statusReason: expect.stringMatching(/nothing to print. We'll refund you in full/) });
      expect(mail(ADMIN).at(-1)).toMatch(/is failed/);
      expect(emails.sent.filter((m) => m.to === ADMIN).at(-1)!.text).toContain("Please refund it on All orders");
      expect(emails.sent.filter((m) => m.to === PARENT).at(-1)!.text).toMatch(/nothing to print. We'll refund you in full/);
      expect((await refundOrder(late.id)).ok).toBe(true);
    });
  });

  it("a finished drawing can always be chosen, however little of the free drawings is left", async () => {
    await db.spendLog.create({ data: { userId, costUsd: 1.99, kind: "character.sheet", payer: false } });
    const sheet = await db.characterSheet.create({ data: { childId, style: HOUSE_STYLE, status: "draft", imageKeys: ["a.png"] } });
    expect((await approveSheetOption(userId, sheet.id, 0)).ok).toBe(true);
    // Not for a blocked account.
    const next = await db.characterSheet.create({ data: { childId, style: HOUSE_STYLE, status: "draft", imageKeys: ["b.png"] } });
    await db.user.update({ where: { id: userId }, data: { approval: "rejected" } });
    expect((await approveSheetOption(userId, next.id, 0)).ok).toBe(false);
  });

  it("books made before they were bought first don't use up the free drawings", async () => {
    await db.spendLog.createMany({ data: [{ userId, costUsd: 3, kind: "book.outline", payer: false }, { userId, costUsd: 3, kind: "page.illustrate", payer: false }, { userId, costUsd: 0.5, kind: "character.sheet", payer: false }] });
    expect(await freeAllowanceLeft(await db.user.findUniqueOrThrow({ where: { id: userId } }))).toBeCloseTo(1.5);
  });

  it("a drawing starts only with room for all that is set aside for it, whatever a book's pages cost", async () => {
    await db.childPhoto.create({ data: { childId, storageKey: "photos/a.jpg", width: 800, height: 800 } });
    const spent = await db.spendLog.create({ data: { userId, costUsd: 1.9, kind: "character.sheet", payer: false } });
    try {
      // $0.10 left: more than one drawing costs, less than the $0.12 set aside while it is made.
      setEnv({ IMAGE_PROVIDER: "gemini" });
      expect(await startCharacterSheet(userId, childId, { style: HOUSE_STYLE })).toEqual({ ok: false, message: ALLOWANCE_USED });
      await db.spendLog.update({ where: { id: spent.id }, data: { costUsd: 1.87 } });
      expect((await startCharacterSheet(userId, childId, { style: HOUSE_STYLE })).ok).toBe(true);
    } finally {
      setEnv({ IMAGE_PROVIDER: undefined });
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
