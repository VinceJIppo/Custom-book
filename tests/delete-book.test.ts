import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteBookAction } from "@/app/actions";
import SendInOneLink from "@/app/orders/[id]/gift/page";
import Home from "@/app/page";
import { askBusy } from "@/components/AutoRefresh";
import { DeleteBookSection } from "@/components/DeleteBookSection";
import { bookDeletion, deleteBook, sweepDeletedBook } from "@/lib/books/deleteBook";
import { openGift, saveGift } from "@/lib/books/gift";
import { linksOf, openPile, savePile } from "@/lib/books/pile";
import { createAndStartBook } from "@/lib/books/service";
import { createChild } from "@/lib/children/service";
import { resetConfigCache } from "@/lib/config";
import { chargeUsage } from "@/lib/credits";
import { dailyUsage } from "@/lib/cost/usage";
import { db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/queue";
import { drainQueue } from "@/lib/jobs/runner";
import { getOrder } from "@/lib/orders/service";
import { ORDER_STATUSES } from "@/lib/orders/status";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockPaymentProvider } from "@/lib/providers/payment/mock";
import { getPaymentProvider, resetProviders } from "@/lib/providers/registry";
import { getStorage, keys } from "@/lib/storage";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { finishedBook, order, orderOf, type Who } from "./gift-helpers";
import { makeUser, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as unknown, meanwhile: null as null | (() => Promise<unknown>) }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<typeof import("@/lib/auth")>()), getOptionalUser: async () => session.user, getCurrentUser: async () => session.user }));
vi.mock("next/cache", async (original) => ({ ...(await original<typeof import("next/cache")>()), revalidatePath: () => {} }));
vi.mock("next/navigation", async (original) => ({ ...(await original<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => {} }) }));
// `meanwhile` runs once the book's checkouts are closed and before the delete itself: something another tab did just then.
vi.mock("@/lib/orders/closeCheckouts", async (original) => {
  const real = await original<typeof import("@/lib/orders/closeCheckouts")>();
  return {
    closeCheckouts: async (open: Parameters<typeof real.closeCheckouts>[0]) => {
      const r = await real.closeCheckouts(open);
      await session.meanwhile?.();
      return r;
    },
  };
});

let user: Who;
type Made = Awaited<ReturnType<typeof finishedBook>>;
let book: Made;
beforeEach(async () => {
  resetProviders({ payment: new MockPaymentProvider() });
  await resetDb();
  await syncBuiltInThemes(true);
  session.user = user = await makeUser("parent@example.com");
  session.meanwhile = null;
  book = await finishedBook(user);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetConfigCache();
  resetProviders();
});

const prefix = (b: Made = book) => keys.bookPrefix(b.userId, b.childId, b.id);
async function stored(b: Made = book, name = "pages/a-v1.png") {
  await getStorage().put(prefix(b) + name, Buffer.from("x"), "image/png");
  return prefix(b) + name;
}
const there = async (id = book.id) => (await db.book.count({ where: { id } })) === 1;
const printFiles = (b: Made = book) => db.bookExport.create({ data: { bookId: b.id, userId: b.userId, productId: "hardcover-square-8.5", provider: "mock", sku: "x", status: "ready", pageCount: 24, preflightOk: true, contentKey: "x" } });

/** An order that was started and not paid, with its payment page open. */
async function checkout(books: Made[], status = "awaiting_payment") {
  const o = await orderOf(user, books, status);
  const s = await getPaymentProvider().createCheckout({ orderId: o.id, amountCents: 9000, currency: "usd", productName: "x", description: "x", successUrl: "https://example.test/ok", cancelUrl: "https://example.test/no" });
  await db.order.update({ where: { id: o.id }, data: { paidAt: null, paymentProvider: "mock", checkoutSessionId: s.id } });
  return { id: o.id, session: s.id };
}

/** A book made from start to finish, by the offline providers. */
async function wholeBook() {
  const themeId = (await listThemesForUser(user.id)).find((t) => t.slug === "space-explorer")!.id;
  const child = await createChild(user.id, { firstName: "Oliver", age: 5, pronouns: "he", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
  if (!child.ok) throw new Error("child");
  const res = await createAndStartBook(user.id, { childId: child.id, themeId, options: { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false } });
  if (!res.ok) throw new Error(res.message);
  await drainQueue();
  return db.book.findUniqueOrThrow({ where: { id: res.bookId }, include: { pages: true } });
}

describe("deleting a book", () => {
  it("erases the book made from start to finish and leaves the child, their character and the other books", async () => {
    vi.stubEnv("CREDITS_ENABLED", "true");
    resetConfigCache();
    const made = await wholeBook();
    const page = await db.page.findFirstOrThrow({ where: { bookId: made.id, imageKey: { not: null } } });
    expect(await getStorage().exists(page.imageKey!)).toBe(true);
    // The offline providers cost nothing: what a real picture would have.
    await chargeUsage(user.id, 0.25, { bookId: made.id, note: "page.illustrate" });
    const before = await dailyUsage(user.id);
    expect(before).toEqual({ books: 1, costUsd: 0.25 });
    const credits = () => db.creditEntry.findMany({ where: { userId: user.id }, orderBy: { id: "asc" } });
    const spent = await credits();
    expect(spent.filter((e) => e.bookId === made.id)).toHaveLength(1);
    const other = await stored();

    const r = await deleteBook(user.id, made.id);
    expect(r).toMatchObject({ ok: true });
    expect(r.ok && r.files).toBeGreaterThan(5);
    expect(await there(made.id)).toBe(false);
    expect(await getStorage().exists(page.imageKey!)).toBe(false);
    for (const left of [db.page.count({ where: { bookId: made.id } }), db.generationJob.count({ where: { bookId: made.id } })]) expect(await left).toBe(0);
    // Everyone and everything else is as it was, today's limits and the credit history too.
    expect(await db.childProfile.count({ where: { id: made.childId } })).toBe(1);
    expect(await there()).toBe(true);
    expect(await getStorage().exists(other)).toBe(true);
    expect(await dailyUsage(user.id)).toEqual(before);
    expect(await credits()).toEqual(spent);
  }, 60_000);

  it("only for its own parent", async () => {
    const key = await stored();
    const other = await makeUser("other@example.com");
    expect(await deleteBook(other.id, book.id)).toMatchObject({ ok: false, reason: "not_found" });
    expect(await there()).toBe(true);
    expect(await getStorage().exists(key)).toBe(true);
    // Its orders are its own parent's too.
    await order(user, book.id, "in_production");
    expect(await bookDeletion(user.id, book.id)).toMatchObject({ blockers: [{ waitsFor: "shipping" }], ordered: true });
    expect(await bookDeletion(other.id, book.id)).toEqual({ blockers: [], justShipped: false, ordered: false });
  });

  it("works in every state, and stops the work and the overnight pictures", async () => {
    class SpyImages extends MockImageProvider {
      cancelled: string[] = [];
      async cancelIllustrationBatch(name: string) {
        this.cancelled.push(name);
      }
    }
    const images = new SpyImages();
    resetProviders({ image: images, payment: new MockPaymentProvider() });
    for (const status of ["draft", "story_review", "generating", "failed"]) {
      const b = await finishedBook(user, { status });
      await enqueue("page.illustrate", {}, { userId: user.id, bookId: b.id, pageId: b.pages[1].id });
      if (status === "generating") await enqueue("book.batch.poll", { names: ["batches/one"], keys: [], startedAt: new Date().toISOString() }, { userId: user.id, bookId: b.id, runAfter: new Date(Date.now() + 3600_000) });
      expect(await deleteBook(user.id, b.id), status).toMatchObject({ ok: true });
      expect(await there(b.id)).toBe(false);
      expect(await db.generationJob.count({ where: { bookId: b.id } })).toBe(0);
    }
    expect(images.cancelled).toEqual(["batches/one"]);
  });

  it("charges a picture that was being drawn when the book went, and keeps nothing of it", async () => {
    const b = await wholeBook();
    const images = new MockImageProvider();
    const draw = images.generateIllustration.bind(images);
    images.generateIllustration = async (req) => {
      const drawn = await draw(req);
      expect(await deleteBook(user.id, b.id)).toMatchObject({ ok: true });
      return { ...drawn, usage: { provider: "fake", costUsd: 0.05, imageCalls: 1 } };
    };
    resetProviders({ image: images, payment: new MockPaymentProvider() });
    await enqueue("book.cover", {}, { userId: user.id, bookId: b.id });
    await drainQueue();
    expect(await there(b.id)).toBe(false);
    expect((await dailyUsage(user.id)).costUsd).toBeCloseTo(0.05, 6);
    expect(await getStorage().deletePrefix(prefix(b))).toBe(0);
  }, 60_000);

  it("stops overnight pictures that were being sent off when the book went", async () => {
    const cancelled: string[] = [];
    class Batches extends MockImageProvider {
      async submitIllustrationBatch() {
        expect(await deleteBook(user.id, b.id)).toMatchObject({ ok: true });
        return ["batches/late"];
      }
      async cancelIllustrationBatch(name: string) {
        cancelled.push(name);
      }
    }
    const b = await wholeBook();
    await db.book.update({ where: { id: b.id }, data: { coverImageKey: null } });
    resetProviders({ image: new Batches(), payment: new MockPaymentProvider() });
    await enqueue("book.batch", {}, { userId: user.id, bookId: b.id });
    await drainQueue();
    expect(await there(b.id)).toBe(false);
    expect(cancelled).toEqual(["batches/late"]);
  }, 60_000);

  it("charges finished overnight pictures once, also when collecting them had failed and was about to be tried again", async () => {
    class Finished extends MockImageProvider {
      cancelled = 0;
      async getIllustrationBatch() {
        return { state: "succeeded" as const, results: [{ key: "cover", usage: { provider: "fake", costUsd: 0.4, imageCalls: 8 } }] };
      }
      async cancelIllustrationBatch() {
        this.cancelled++;
      }
    }
    const images = new Finished();
    resetProviders({ image: images, payment: new MockPaymentProvider() });
    const spent = async () => (await db.spendLog.aggregate({ where: { userId: user.id }, _sum: { costUsd: true } }))._sum.costUsd ?? 0;
    // The cost is already on a check that failed after its batches were charged.
    for (const [costUsd, charged] of [[0, 0.4], [0.4, 0]]) {
      const b = await finishedBook(user, { status: "generating" });
      const poll = await enqueue("book.batch.poll", { names: ["batches/done"], keys: [], startedAt: new Date().toISOString() }, { userId: user.id, bookId: b.id, runAfter: new Date(Date.now() + 3600_000) });
      await db.generationJob.update({ where: { id: poll.id }, data: { costUsd } });
      const before = await spent();
      expect(await deleteBook(user.id, b.id)).toMatchObject({ ok: true });
      expect((await spent()) - before).toBeCloseTo(charged, 6);
    }
    expect(images.cancelled).toBe(2);
  });

  it("not while a paid order still needs the book, by itself or among others", async () => {
    const blocked: string[] = [];
    for (const status of ORDER_STATUSES) {
      const [alone, among, neighbour] = [await finishedBook(user), await finishedBook(user), await finishedBook(user)];
      await order(user, alone.id, status);
      await orderOf(user, [neighbour, among], status);
      const [a, b] = [await deleteBook(user.id, alone.id), await deleteBook(user.id, among.id)];
      expect(a.ok, status).toBe(b.ok);
      if (!a.ok) {
        expect(a.reason).toBe("open_order");
        expect(await there(alone.id)).toBe(true);
        blocked.push(status);
      }
      // The other book of the same order is held or freed the same way.
      expect((await deleteBook(user.id, neighbour.id)).ok, status).toBe(a.ok);
    }
    expect(blocked).toEqual(["paid", "created", "in_production", "rejected", "cancelled", "failed", "disputed"]);
  }, 30_000);

  it("a disputed order holds the book only until the printer is done with it", async () => {
    const at = new Date().toISOString();
    const o = await order(user, book.id, "disputed", { statusHistory: [{ at, status: "paid" }, { at, status: "in_production" }, { at, status: "disputed" }] });
    expect(await bookDeletion(user.id, book.id)).toMatchObject({ blockers: [{ orderId: o.id, label: "Payment disputed", waitsFor: "shipping" }], justShipped: false });
    // Not sent to the printer yet, or sent back by it: nothing moves until the bank is done.
    for (const e of [[], [{ at, status: "rejected" }]]) {
      await db.order.update({ where: { id: o.id }, data: { statusHistory: [{ at, status: "paid" }, ...e, { at, status: "disputed" }] } });
      expect(await bookDeletion(user.id, book.id)).toMatchObject({ blockers: [{ orderId: o.id, waitsFor: "bank" }] });
    }
    await db.order.update({ where: { id: o.id }, data: { statusHistory: [{ at, status: "paid" }, { at, status: "disputed" }, { at, status: "disputed", printer: "shipped" }] } });
    expect(await bookDeletion(user.id, book.id)).toEqual({ blockers: [], justShipped: true, ordered: true });
    expect(await deleteBook(user.id, book.id)).toMatchObject({ ok: true });
  });

  it("keeps the record of a paid order: its title, without a link to the book or its print files", async () => {
    const files = { interiorPdfKey: await stored(book, "orders/o-1-interior.pdf"), coverPdfKey: await stored(book, "orders/o-1-cover.pdf") };
    const old = await order(user, book.id, "delivered", files);
    const neighbour = await finishedBook(user, { title: "Riley and the Puddle" });
    const many = await orderOf(user, [book, neighbour], "shipped");
    await db.orderItem.updateMany({ where: { orderId: many.id }, data: { interiorPdfKey: "i", coverPdfKey: "c" } });
    expect(await deleteBook(user.id, book.id)).toMatchObject({ ok: true, files: 2 });
    expect(await getOrder(user.id, old.id)).toMatchObject({ bookId: null, bookTitle: "Teddy and the Otter Moon", status: "delivered", totalCents: 4000, interiorPdfKey: null, coverPdfKey: null });
    expect((await getOrder(user.id, many.id))!.items).toMatchObject([
      { bookId: null, bookTitle: "Teddy and the Otter Moon", interiorPdfKey: null, coverPdfKey: null },
      { bookId: neighbour.id, interiorPdfKey: "i", coverPdfKey: "c" },
    ]);
  });

  it("takes it out of the cart and drops checkouts that weren't paid for, after closing their payment pages", async () => {
    const neighbour = await finishedBook(user);
    for (const b of [book, neighbour]) await db.cartItem.create({ data: { userId: user.id, bookId: b.id } });
    const open = await checkout([book, neighbour]);
    const failed = await checkout([book], "payment_failed");
    const elsewhere = await checkout([neighbour]);
    expect(await deleteBook(user.id, book.id)).toMatchObject({ ok: true });
    expect((await db.cartItem.findMany()).map((i) => i.bookId)).toEqual([neighbour.id]);
    expect((await db.order.findMany()).map((o) => o.id)).toEqual([elsewhere.id]);
    const payment = getPaymentProvider() as MockPaymentProvider;
    for (const o of [open, failed]) expect(payment.pay(o.session)).toBeNull();
    expect(payment.pay(elsewhere.session)).not.toBeNull();
  });

  it("keeps the book when its checkout turns out to be paid, or is still with the bank, or can't be closed", async () => {
    const key = await stored();
    const { id, session: s } = await checkout([book]);
    const payment = getPaymentProvider() as MockPaymentProvider;
    const look = vi.spyOn(payment, "getCheckout");
    look.mockResolvedValue({ status: "complete", paid: false } as never);
    expect(await deleteBook(user.id, book.id)).toMatchObject({ ok: false, reason: "payment_processing" });
    // Refused by the bank: it looks the same at the payment service, but can't be paid any more.
    const refused = await finishedBook(user);
    await checkout([refused], "payment_failed");
    expect(await deleteBook(user.id, refused.id)).toMatchObject({ ok: true });
    look.mockRejectedValue(new Error("down"));
    expect(await deleteBook(user.id, book.id)).toMatchObject({ ok: false, reason: "payment_service" });
    look.mockRestore();
    expect((await db.order.findUniqueOrThrow({ where: { id } })).status).toBe("awaiting_payment");
    payment.pay(s);
    expect(await deleteBook(user.id, book.id)).toMatchObject({ ok: false, reason: "payment_went_through" });
    expect((await db.order.findUniqueOrThrow({ where: { id } })).status).toBe("paid");
    expect(await deleteBook(user.id, book.id)).toMatchObject({ ok: false, reason: "open_order" });
    expect(await there()).toBe(true);
    expect(await getStorage().exists(key)).toBe(true);
  });

  it("undoes the delete when the book is ordered at that very moment, alone or with others", async () => {
    const key = await stored();
    const exp = await printFiles();
    const neighbour = await finishedBook(user);
    const other = await printFiles(neighbour);
    await db.cartItem.create({ data: { userId: user.id, bookId: book.id } });
    // Overnight pictures being made for it go on, too.
    const poll = await enqueue("book.batch.poll", { names: ["batches/one"], keys: [], startedAt: new Date().toISOString() }, { userId: user.id, bookId: book.id, runAfter: new Date(Date.now() + 3600_000) });
    for (const books of [[book], [neighbour, book]])
      for (const status of ["awaiting_payment", "paid"]) {
        // As startCheckout writes it: the first book's print files on the order, and each book's on its own line.
        session.meanwhile = async () => {
          const o = await checkout(books, status);
          await db.order.update({ where: { id: o.id }, data: { bookId: books[0].id, exportId: books[0] === book ? exp.id : other.id } });
          await db.orderItem.updateMany({ where: { orderId: o.id, bookId: book.id }, data: { exportId: exp.id } });
        };
        expect(await deleteBook(user.id, book.id), status).toMatchObject({ ok: false, reason: "retry" });
        expect(await there()).toBe(true);
        expect(await db.cartItem.count()).toBe(1);
        expect(await getStorage().exists(key)).toBe(true);
        expect(await db.generationJob.findMany({ select: { id: true, status: true } })).toEqual([{ id: poll.id, status: "queued" }]);
        // The order is there to be paid, book and all.
        const o = await db.order.findFirstOrThrow({ include: { items: true } });
        expect(o.items.map((l) => l.bookId)).toEqual(books.map((b) => b.id));
        await db.order.deleteMany();
      }
    session.meanwhile = null;
    expect(await deleteBook(user.id, book.id)).toMatchObject({ ok: true });
  });

  it("says so when it was deleted in another tab in the meantime", async () => {
    session.meanwhile = () => db.book.delete({ where: { id: book.id } });
    expect(await deleteBook(user.id, book.id)).toMatchObject({ ok: false, reason: "not_found" });
    expect(await deleteBook(user.id, book.id)).toMatchObject({ ok: false, reason: "not_found" });
  });

  it("stops its gift link, and takes its present and the name on it out of links to several books", async () => {
    vi.stubEnv("ADMIN_EMAILS", "parent@example.com");
    resetConfigCache();
    const neighbour = await finishedBook(user, { title: "Riley and the Puddle" }, "Riley");
    const o = await orderOf(user, [book, neighbour], "delivered");
    const say = { from: "Grandma", message: "", printed: false };
    const own = await saveGift(user, book.id, { to: "Teddy", ...say });
    if (!own.ok) throw new Error(own.message);
    const both = await savePile(user.id, o.id, { ...say, presents: [{ bookId: book.id, to: "Teddy" }, { bookId: neighbour.id, to: "Riley" }] });
    const one = await savePile(user.id, o.id, { ...say, presents: [{ bookId: book.id, to: "Teddy" }] });
    if (!both.ok || !one.ok) throw new Error("pile");
    expect(await openGift(own.key)).not.toBeNull();
    expect(await deleteBook(user.id, book.id)).toMatchObject({ ok: true });
    expect(await openGift(own.key)).toBeNull();
    expect(await openPile(one.key)).toBeNull();
    expect((await openPile(both.key))!.presents.map((p) => p.to)).toEqual(["Riley"]);
    const links = await linksOf(await db.order.findUniqueOrThrow({ where: { id: o.id } }));
    expect(links).toHaveLength(1);
    expect(JSON.stringify(links)).not.toContain("Teddy");
  });

  it("finishes later what storage couldn't do then, and removes what running work wrote afterwards", async () => {
    const key = await stored();
    vi.spyOn(getStorage(), "deletePrefix").mockRejectedValueOnce(new Error("storage is down"));
    expect(await deleteBook(user.id, book.id)).toEqual({ ok: true, files: 0 });
    expect(await there()).toBe(false);
    expect(await getStorage().exists(key)).toBe(true);
    const late = await stored(book, "pages/late-v1.png");
    const job = await db.generationJob.findFirstOrThrow({ where: { type: "book.sweep" } });
    // Not right away: work already running first gets the time to finish.
    expect(job.runAfter.getTime()).toBeGreaterThan(Date.now() + 25 * 60_000);
    await db.generationJob.update({ where: { id: job.id }, data: { runAfter: new Date() } });
    await drainQueue();
    expect(await db.generationJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "succeeded", result: { files: 2 } });
    for (const k of [key, late]) expect(await getStorage().exists(k)).toBe(false);
    // It never touches a book that is there.
    const neighbour = await finishedBook(user);
    const kept = await stored(neighbour);
    expect(await sweepDeletedBook(user.id, { childId: neighbour.childId, bookId: neighbour.id })).toEqual({ skipped: true });
    expect(await getStorage().exists(kept)).toBe(true);
  });
});

describe("the page around it", () => {
  const press = async (id: string) => {
    const fd = new FormData();
    fd.set("bookId", id);
    return deleteBookAction(null, fd).then(
      (state) => state.error,
      (e: { digest?: string }) => decodeURIComponent(e.digest?.split(";")[2] ?? ""),
    );
  };
  const section = async (id = book.id, making = false, credits = false) => renderToStaticMarkup(DeleteBookSection({ bookId: id, title: "Teddy and the Otter Moon", making, credits, deletion: await bookDeletion(user.id, id) }));

  it("goes back to the bookshelf, which says it is deleted, or says why beside the button", async () => {
    await order(user, book.id, "in_production");
    expect(await press(book.id)).toBe("This book is in a print order that isn't finished yet, so it can't be deleted yet.");
    await db.order.deleteMany();
    vi.spyOn(db, "$transaction").mockRejectedValueOnce(new Error("the database is away"));
    expect(await press(book.id)).toBe("Something went wrong, so this book wasn't deleted. Please try again.");
    expect(await there()).toBe(true);
    expect(await press(book.id)).toBe("/?deleted=book");
    // Again, from a page left open: never a promise that something was deleted.
    expect(await press(book.id)).toBe("/?deleted=missing");
    const home = async (deleted?: string) => renderToStaticMarkup(await Home({ searchParams: Promise.resolve({ deleted }) }));
    expect(await home("book")).toContain("Your book has been deleted.");
    expect(await home("missing")).toContain("It may have been deleted already.");
    expect(await home("missing")).not.toContain("has been deleted");
    expect(await home("1")).toContain("That profile and everything about it has been deleted.");
    expect(await home()).not.toContain("has been deleted");
  });

  it("says what goes and what stays, closed at first", async () => {
    const plain = await section();
    expect(plain).toContain("Delete this book</summary>");
    expect(plain).not.toMatch(/<details[^>]* open/);
    expect(plain).toContain('data-testid="delete-book"');
    for (const extra of ["still being made", "past orders", "Credits already used", "shipped recently"]) expect(plain).not.toContain(extra);
    await order(user, book.id, "refunded");
    const more = await section(book.id, true, true);
    for (const extra of ["still being made", "past orders", "Credits already used"]) expect(more).toContain(extra);
  });

  it("asks to keep a book whose printed copy shipped in the last 45 days, arrived or not", async () => {
    const shipped = (days: number) => [{ at: new Date(Date.now() - days * 86_400_000).toISOString(), status: "shipped" }];
    const o = await order(user, book.id, "shipped", { statusHistory: shipped(44) });
    expect(await section()).toContain('data-testid="delete-book-shipped"');
    expect(await section()).toContain('data-testid="delete-book"');
    await db.order.update({ where: { id: o.id }, data: { status: "delivered", statusHistory: [...shipped(44), { at: new Date().toISOString(), status: "delivered" }] } });
    expect(await section()).toContain('data-testid="delete-book-shipped"');
    for (const status of ["shipped", "delivered"]) {
      await db.order.update({ where: { id: o.id }, data: { status, statusHistory: shipped(46) } });
      expect(await section()).not.toContain("delete-book-shipped");
    }
  });

  it("names the orders that hold it up instead of a button, and what they wait for", async () => {
    const o = await order(user, book.id, "in_production");
    const printing = await section();
    expect(printing).not.toContain('data-testid="delete-book"');
    expect(printing).toContain(`href="/orders/${o.id}"`);
    expect(printing).toContain("(Printing): you can delete the book once this order has shipped.");
    for (const not of ["to the printer again", "settled with your bank"]) expect(printing).not.toContain(not);
    await db.order.update({ where: { id: o.id }, data: { status: "rejected" } });
    const other = await order(user, book.id, "cancelled");
    await order(user, book.id, "disputed");
    const all = await section();
    expect(all).toContain("some print orders still need");
    // Each order says what it waits for itself, with its own way to a refund.
    expect(all).toContain("(Needs a fix): open it to send it to the printer again, or");
    for (const { id } of [o, other]) expect(all).toContain(`topic=billing&amp;order=${id}#help`);
    expect(all).toContain("(Payment disputed): this has to be settled with your bank first.");
    expect(all).not.toContain("has shipped");
  });

  it("can't be pressed before the page can ask first", async () => {
    // As sent by the server, before any of the page's code runs.
    expect(await section()).toMatch(/<button[^>]* disabled=""[^>]*data-testid="delete-book"/);
  });

  it("tells a page still open elsewhere that it is gone, and an order's gift page that nothing is left", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));
    expect(await askBusy("book", book.id, new AbortController().signal)).toEqual({ busy: false, stamp: "gone" });
    vi.unstubAllGlobals();
    const o = await orderOf(user, [book, await finishedBook(user)], "delivered");
    const page = async () => renderToStaticMarkup(await SendInOneLink({ params: Promise.resolve({ id: o.id }), searchParams: Promise.resolve({}) }));
    expect(await page()).not.toContain("pile-none");
    for (const b of await db.book.findMany()) expect(await deleteBook(user.id, b.id)).toMatchObject({ ok: true });
    expect(await page()).toContain("have been deleted, so there is nothing left to send");
  });
});
