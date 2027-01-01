/** A book's cover and first two pages, painted before it is bought (lib/books/preview.ts), and what becomes of them once it is. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { emailKeyHash } from "@/lib/accounts/emailKey";
import { blockAccount } from "@/lib/accounts/approval";
import { deleteBook } from "@/lib/books/deleteBook";
import { canRetry, whatFits, previewOf, previewOffer, previewsLeft, previewsForAll, PREVIEWS_USED, previewView, retryPreview, startPreview } from "@/lib/books/preview";
import { drawnFrom, readOpening } from "@/lib/books/opening";
import { titleBeforeWriting, UNPAID } from "@/lib/books/paid";
import { updatePageText } from "@/lib/books/pages";
import { approveStory } from "@/lib/books/pictures";
import { getBookProgress } from "@/lib/books/progress";
import { rewriteWholeStory } from "@/lib/books/review";
import { createAndStartBook } from "@/lib/books/service";
import { bookThumbs } from "@/lib/books/thumbs";
import { createChild, createGrownUp } from "@/lib/children/service";
import { handlers } from "@/lib/jobs/handlers";
import { drainQueue, reclaimAbandonedJobs } from "@/lib/jobs/runner";
import { fulfillCheckout, refundOrder, startCheckout } from "@/lib/orders/service";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import { referenceImages, type IllustrationRequest } from "@/lib/providers/image/types";
import { MockPaymentProvider } from "@/lib/providers/payment/mock";
import { MockPrintProvider } from "@/lib/providers/print/mock";
import { PrintRouter } from "@/lib/providers/print/router";
import { getPaymentProvider, resetProviders } from "@/lib/providers/registry";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import type { StoryContext } from "@/lib/providers/story/types";
import { PermanentProviderError } from "@/lib/providers/types";
import type { Outline } from "@/lib/schemas/story";
import { HOUSE_STYLE } from "@/lib/schemas/theme";
import { freeAllowanceLeft } from "@/lib/spending";
import { heldUsd, jobEstimate } from "@/lib/spending/hold";
import { getStorage } from "@/lib/storage";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { watchStamp } from "@/lib/watch/stamps";
import { newerDrawingText } from "@/components/NewerDrawing";
import { seenText } from "@/components/StoryReview";
import { previewSteps, UnpaidBook } from "@/components/UnpaidBook";
import { makeUser, resetDb } from "./helpers";

// Whole books are made here, which takes longer than usual when the machine is busy.
vi.setConfig({ testTimeout: 60_000 });

const address = { name: "Grandma Rose", street1: "12 Elm Street", city: "Springfield", stateCode: "IL", postcode: "62704", countryCode: "US", phone: "217-555-0100" };
const PARENT = "parent@example.com";
const ADMIN = "boss@storystar.test";
const STOPPED = "Your first pages need another try: Oliver and the Lost Comet";
const KEYS = { PAY_FIRST: "true", STORY_REVIEW: "true", FREE_PREVIEW: "on", ADMIN_EMAILS: ADMIN };

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

/** Keeps what it was asked to paint, and fails what a test says fails. */
class Painter extends MockImageProvider {
  asked: IllustrationRequest[] = [];
  fails: (req: IllustrationRequest) => boolean = () => false;
  override async generateIllustration(req: IllustrationRequest) {
    this.asked.push(req);
    if (this.fails(req)) throw new PermanentProviderError("no picture");
    return super.generateIllustration(req);
  }
}

/** Never writes the same words twice, and pays no attention to an opening: only the site's own lock keeps it. */
class Wanderer extends MockStoryProvider {
  openings = 0;
  fails = false;
  contexts: StoryContext[] = [];
  override async writeOpening(ctx: StoryContext) {
    this.openings++;
    if (this.fails) throw new PermanentProviderError("no words");
    const res = await super.writeOpening(ctx);
    return { ...res, value: { ...res.value, title: "Oliver and the Lost Comet", pages: res.value.pages.map((p) => ({ ...p, text: `Seen before buying, page ${p.pageNumber}.` })) } };
  }
  override async generateOutline(ctx: StoryContext) {
    this.contexts.push(ctx);
    const res = await super.generateOutline(ctx);
    return { ...res, value: { ...res.value, title: "Something Else Entirely" } };
  }
  override async generatePages(outline: Outline, ctx: StoryContext) {
    const res = await super.generatePages(outline, ctx);
    return { ...res, value: { ...res.value, pages: res.value.pages.map((p) => ({ ...p, text: `Written after buying, page ${p.pageNumber}.` })) } };
  }
}

describe("a book's first pages, before it is bought", () => {
  let userId: string;
  let childId: string;
  let themeId: string;
  let emails: MockEmailProvider;
  let painter: Painter;
  let writer: Wanderer;
  const quiet = () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  };
  const bookOf = (id: string) => db.book.findUniqueOrThrow({ where: { id }, include: { pages: { where: { kind: "story" }, orderBy: { index: "asc" } }, preview: true } });
  const jobs = (bookId: string, type: string) => db.generationJob.findMany({ where: { bookId, type }, orderBy: { createdAt: "asc" } });
  const used = async () => (await db.user.findUniqueOrThrow({ where: { id: userId } })).previewsUsed;
  const subjects = () => emails.sent.filter((m) => m.to === PARENT).map((m) => m.subject);
  const choose = async () => {
    const res = await createAndStartBook(userId, { childId, themeId, options: { length: 12, readingLevel: "4-6", style: HOUSE_STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false } });
    if (!res.ok) throw new Error(res.message);
    expect(res.unpaid).toBe(true);
    return res.bookId;
  };
  /** A book whose first pages are painted. */
  const seen = async () => {
    const bookId = await choose();
    expect(await startPreview(userId, bookId)).toEqual({ ok: true });
    await drainQueue();
    expect((await previewOf(bookId))?.state).toBe("ready");
    return bookId;
  };
  const checkout = async (bookId: string) => {
    const r = await startCheckout(userId, { bookId, exportId: "", address, shippingLevel: "MAIL" });
    if (!r.ok) throw new Error(r.message);
    return db.order.findUniqueOrThrow({ where: { id: r.orderId }, include: { items: true } });
  };
  const buy = async (bookId: string) => {
    const order = await checkout(bookId);
    (getPaymentProvider() as MockPaymentProvider).pay(order.checkoutSessionId!);
    await fulfillCheckout(order.checkoutSessionId!);
    return order;
  };
  /** Which pictures the painter was asked for since `from`: "cover", "page 3", "set". */
  const paintedSince = (from: number) => painter.asked.slice(from).map((r) => (r.kind === "set" ? "set" : /cover/i.test(r.label) ? "cover" : r.label.toLowerCase().replace(/^page (\d+).*/, "page $1")));

  beforeEach(async () => {
    setEnv(KEYS);
    resetProviders({
      printRouter: new PrintRouter([new MockPrintProvider(60)]),
      payment: new MockPaymentProvider(),
      email: (emails = new MockEmailProvider()),
      image: (painter = new Painter()),
      story: (writer = new Wanderer()),
    });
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
    setEnv({ PAY_FIRST: "false", STORY_REVIEW: "false", FREE_PREVIEW: "off", ADMIN_EMAILS: undefined, FREE_PREVIEWS_PER_ACCOUNT: undefined, FREE_DAILY_BUDGET_USD: undefined, SET_PICTURE: "false" });
    resetProviders();
  });

  describe("making them", () => {
    it("writes the opening once and paints three pictures, and leaves the book itself as it was", async () => {
      const bookId = await choose();
      expect(await startPreview(userId, bookId)).toEqual({ ok: true });
      expect((await previewOf(bookId))?.state).toBe("making");
      expect(await previewView(await bookOf(bookId), (await previewOf(bookId))!)).toBeNull();
      // Asked for again before anything is made: nothing more starts, and nothing more is used up.
      expect(await startPreview(userId, bookId)).toEqual({ ok: true });
      expect(await jobs(bookId, "preview.words")).toHaveLength(1);
      await drainQueue();
      expect(writer.openings).toBe(1);
      expect(paintedSince(0).sort()).toEqual(["cover", "page 1", "page 2"]);
      const book = await bookOf(bookId);
      expect(book).toMatchObject({ status: UNPAID, title: null, outline: null, coverImageKey: null });
      expect(book.pages).toHaveLength(0);
      expect(book.preview).toMatchObject({ title: "Oliver and the Lost Comet", coverKey: expect.any(String), page1Key: expect.any(String), page2Key: expect.any(String), readyAt: expect.any(Date), drawnFrom: drawnFrom(book) });
      for (const key of [book.preview!.coverKey!, book.preview!.page1Key!, book.preview!.page2Key!]) expect(await getStorage().exists(key)).toBe(true);
      expect(await used()).toBe(1);
      expect(subjects()).toEqual(["Your first pages are ready: Oliver and the Lost Comet"]);
      expect(titleBeforeWriting(book)).toBe("Oliver and the Lost Comet");
      expect(Object.keys(await bookThumbs([book]))).toEqual([bookId]);
    });

    it("shows the cover and both pages as they will be printed", async () => {
      const bookId = await seen();
      const view = (await previewView(await bookOf(bookId), (await previewOf(bookId))!))!;
      expect(view).toMatchObject({ title: "Oliver and the Lost Comet", cover: { imageUrl: expect.any(String), imageStatus: "ready", fit: "below-title" } });
      const story = view.pages.filter((p) => p.kind === "story");
      expect(story.map((p) => [p.storyNumber, p.text, p.imageStatus])).toEqual([
        [1, "Seen before buying, page 1.", "ready"],
        [2, "Seen before buying, page 2.", "ready"],
      ]);
    });

    it("costs what was set aside for it, apart from the free drawings", async () => {
      const bookId = await choose();
      const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
      const before = (await freeAllowanceLeft(user))!;
      await startPreview(userId, bookId);
      expect(await heldUsd(userId)).toBeCloseTo(jobEstimate("preview.words"), 6);
      expect(await heldUsd(userId, { previews: false })).toBe(0);
      expect(await freeAllowanceLeft(user)).toBe(before);
      await db.spendLog.create({ data: { userId, kind: "preview.picture", costUsd: 1.5 } });
      expect(await freeAllowanceLeft(user)).toBe(before);
      await db.spendLog.create({ data: { userId, kind: "character.sheet", costUsd: 0.5 } });
      expect(await freeAllowanceLeft(user)).toBeCloseTo(before - 0.5, 6);
    });

    it("tells the page when something changed, and only its owner", async () => {
      const bookId = await choose();
      expect(await watchStamp(userId, { kind: "preview", id: bookId })).toBeNull();
      await startPreview(userId, bookId);
      const first = await watchStamp(userId, { kind: "preview", id: bookId });
      expect(first?.busy).toBe(true);
      await drainQueue({ maxJobs: 1 });
      const written = await watchStamp(userId, { kind: "preview", id: bookId });
      expect(written).toMatchObject({ busy: true });
      expect(written!.stamp).not.toBe(first!.stamp);
      await drainQueue();
      expect(await watchStamp(userId, { kind: "preview", id: bookId })).toMatchObject({ busy: false });
      expect(await watchStamp((await makeUser("someone@example.com")).id, { kind: "preview", id: bookId })).toBeNull();
    });

    it("a picture that fails is painted again on its own, twice a day at most, and uses nothing up", async () => {
      quiet();
      const bookId = await choose();
      painter.fails = (r) => /page 2/i.test(r.label);
      await startPreview(userId, bookId);
      await drainQueue();
      const broken = (await previewOf(bookId))!;
      expect(broken).toMatchObject({ state: "failed", painted: ["cover", "page1"] });
      expect(subjects()).toEqual([STOPPED]);
      expect(emails.lastTo(PARENT)!.text).toContain(`/books/${bookId}`);
      const view = (await previewView(await bookOf(bookId), broken))!;
      expect(view.pages.filter((p) => p.kind === "story").map((p) => p.imageStatus)).toEqual(["ready", "failed"]);
      expect(previewSteps(broken).map((s) => s.state)).toEqual(["done", "done", "done", "failed"]);
      const from = painter.asked.length;
      expect(await retryPreview(userId, bookId)).toEqual({ ok: true });
      await drainQueue();
      expect(await retryPreview(userId, bookId)).toEqual({ ok: true });
      await drainQueue();
      expect(paintedSince(from)).toEqual(["page 2", "page 2"]);
      expect(await retryPreview(userId, bookId)).toMatchObject({ ok: false, message: expect.stringContaining("tomorrow") });
      await db.rateEvent.deleteMany({ where: { kind: "preview.retry" } });
      painter.fails = () => false;
      expect(await retryPreview(userId, bookId)).toEqual({ ok: true });
      await drainQueue();
      expect((await previewOf(bookId))?.state).toBe("ready");
      expect(writer.openings).toBe(1);
      expect(await used()).toBe(1);
      // Each try that stopped said so once.
      expect(subjects()).toEqual([STOPPED, STOPPED, STOPPED, "Your first pages are ready: Oliver and the Lost Comet"]);
      // Nothing left to try.
      expect(await retryPreview(userId, bookId)).toEqual({ ok: true });
      expect((await previewOf(bookId))?.state).toBe("ready");
    });

    it("two that fail send one email, whichever of the three finishes last", async () => {
      quiet();
      for (const missing of [/cover|page 1/i, /page 1|page 2/i]) {
        await db.user.update({ where: { id: userId }, data: { previewsUsed: 0 } });
        const from = subjects().length;
        const bookId = await choose();
        painter.fails = (r) => missing.test(r.label);
        await startPreview(userId, bookId);
        await drainQueue();
        expect((await previewOf(bookId))?.state).toBe("failed");
        expect(subjects().slice(from)).toEqual([STOPPED]);
      }
    });

    it("bought meanwhile, a picture that fails is no news: the book paints it", async () => {
      quiet();
      const bookId = await choose();
      painter.fails = (r) => /page 2/i.test(r.label);
      await startPreview(userId, bookId);
      await drainQueue({ maxJobs: 1 });
      await buy(bookId);
      await drainQueue();
      expect(subjects().filter((s) => /first pages/i.test(s))).toEqual([]);
    });

    it("a last picture saved just before the worker stopped still says they are ready", async () => {
      const bookId = await seen();
      const [last] = (await jobs(bookId, "preview.picture")).slice(-1);
      await db.bookPreview.update({ where: { bookId }, data: { readyAt: null } });
      (globalThis as { __mockOutbox?: unknown[] }).__mockOutbox!.length = 0;
      await db.generationJob.update({ where: { id: last.id }, data: { status: "queued", finishedAt: null } });
      const from = painter.asked.length;
      await drainQueue();
      expect(painter.asked).toHaveLength(from);
      expect((await bookOf(bookId)).preview?.readyAt).toBeInstanceOf(Date);
      expect(subjects()).toEqual(["Your first pages are ready: Oliver and the Lost Comet"]);
    });

    it("a copy of the site that doesn't know these jobs yet fails them, and the next one takes them back", async () => {
      quiet();
      const bookId = await choose();
      await startPreview(userId, bookId);
      const [job] = await jobs(bookId, "preview.words");
      const known = handlers["preview.words"];
      delete (handlers as Record<string, unknown>)["preview.words"];
      try {
        await drainQueue();
        expect((await jobs(bookId, "preview.words"))[0].status).toBe("failed");
        await reclaimAbandonedJobs();
        expect((await jobs(bookId, "preview.words"))[0].status).toBe("failed");
      } finally {
        handlers["preview.words"] = known;
      }
      expect(await used()).toBe(0);
      // Not for a book bought meanwhile: its story is written without them.
      await db.book.update({ where: { id: bookId }, data: { status: "generating" } });
      await reclaimAbandonedJobs();
      expect((await jobs(bookId, "preview.words"))[0].status).toBe("failed");
      await db.book.update({ where: { id: bookId }, data: { status: UNPAID } });
      await reclaimAbandonedJobs();
      expect((await jobs(bookId, "preview.words"))[0]).toMatchObject({ id: job.id, status: "queued", attempts: 0, error: null });
      await drainQueue();
      expect((await previewOf(bookId))?.state).toBe("ready");
    });

    it("one stopped by a block, or lost to an older copy of the site, is still theirs once that is over", async () => {
      quiet();
      const bookId = await choose();
      await startPreview(userId, bookId);
      expect(await previewOffer(userId)).toEqual({ ok: false, why: PREVIEWS_USED });
      expect((await blockAccount({ email: ADMIN }, userId)).ok).toBe(true);
      expect((await jobs(bookId, "preview.words"))[0].status).toBe("failed");
      await db.user.update({ where: { id: userId }, data: { approval: "approved" } });
      expect(await retryPreview(userId, bookId)).toEqual({ ok: true });
      await drainQueue();
      expect((await previewOf(bookId))?.state).toBe("ready");
      expect(await used()).toBe(1);
    });

    it("words that fail are written again, and until then the free one is still theirs", async () => {
      quiet();
      writer.fails = true;
      const bookId = await choose();
      await startPreview(userId, bookId);
      await drainQueue();
      expect(await used()).toBe(0);
      expect(subjects()).toHaveLength(1);
      expect(subjects()[0]).toMatch(/^Your first pages need another try: /);
      const broken = (await previewOf(bookId))!;
      expect(broken).toMatchObject({ state: "failed", opening: null, painted: [] });
      expect(previewSteps(broken).map((s) => s.state)).toEqual(["failed", "waiting", "waiting", "waiting"]);
      expect(painter.asked).toHaveLength(0);
      writer.fails = false;
      expect(await retryPreview(userId, bookId)).toEqual({ ok: true });
      // Nor for another book while these are being written.
      expect(await previewOffer(userId)).toEqual({ ok: false, why: PREVIEWS_USED });
      await drainQueue();
      expect((await previewOf(bookId))?.state).toBe("ready");
      expect(await used()).toBe(1);
    });

    it("words that failed can't be written again once the free one went to another book", async () => {
      quiet();
      writer.fails = true;
      const broken = await choose();
      await startPreview(userId, broken);
      await drainQueue();
      writer.fails = false;
      await seen();
      expect(await canRetry(userId, (await previewOf(broken))!)).toBe(false);
      expect(await retryPreview(userId, broken)).toEqual({ ok: false, message: PREVIEWS_USED });
      expect(await used()).toBe(1);
      expect(await jobs(broken, "preview.words")).toHaveLength(1);
      // Deleting it now gives nothing back.
      expect((await deleteBook(userId, broken)).ok).toBe(true);
      expect(await used()).toBe(1);
    });

    it("a book deleted while its first pages are painted leaves no files behind", async () => {
      const bookId = await choose();
      await startPreview(userId, bookId);
      await drainQueue({ maxJobs: 2 });
      const { preview } = await bookOf(bookId);
      const [job] = await db.generationJob.findMany({ where: { bookId, type: "preview.picture", status: "queued" } });
      const { previewPictureHandler } = await import("@/lib/jobs/handlers/preview");
      const paint = MockImageProvider.prototype.generateIllustration;
      let kept: string[] = [];
      const put = vi.spyOn(getStorage(), "put");
      vi.spyOn(MockImageProvider.prototype, "generateIllustration").mockImplementation(async function (this: MockImageProvider, req) {
        const res = await paint.call(this, req);
        expect((await deleteBook(userId, bookId)).ok).toBe(true);
        return res;
      });
      expect((await previewPictureHandler(job)).result).toEqual({ gone: true });
      kept = put.mock.calls.map((c) => String(c[0]));
      expect(kept.length).toBeGreaterThan(0);
      for (const key of [...kept, preview!.coverKey, preview!.page1Key].filter((k): k is string => !!k)) expect(await getStorage().exists(key)).toBe(false);
      expect(await db.bookPreview.count()).toBe(0);
      // Deleting the book doesn't give the free one back.
      expect(await used()).toBe(1);
    });
  });

  describe("who gets them", () => {
    it("one for free, and one more for each book bought and kept", async () => {
      const first = await seen();
      const second = await choose();
      expect(await previewOffer(userId)).toEqual({ ok: false, why: PREVIEWS_USED });
      expect(await startPreview(userId, second)).toEqual({ ok: false, message: PREVIEWS_USED });
      expect(await jobs(second, "preview.words")).toHaveLength(0);
      const order = await buy(first);
      expect(await previewOffer(userId)).toEqual({ ok: true });
      quiet();
      expect((await refundOrder(order.id)).ok).toBe(true);
      expect(await previewOffer(userId)).toEqual({ ok: false, why: PREVIEWS_USED });
    });

    it("an inbox that had an account before carries on from what that one used", async () => {
      const old = await makeUser("p.arent+old@example.com");
      await db.user.update({ where: { id: old.id }, data: { previewsUsed: 1 } });
      const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
      expect(await previewsLeft(user)).toBe(1);
      await db.signupEvent.create({ data: { emailKeyHash: emailKeyHash(PARENT), userId: old.id, decision: "auto" } });
      expect(await previewsLeft(user)).toBe(0);
      // What that one bought counts as well.
      await buy(await choose());
      expect(await previewsLeft(user)).toBe(1);
      await db.order.updateMany({ data: { userId: old.id } });
      expect(await previewsLeft(user)).toBe(1);
    });

    it("an account of the same inbox that asks at the same moment gets none of its own", async () => {
      const bookId = await choose();
      const old = await makeUser("p.arent+old@example.com");
      await db.signupEvent.create({ data: { emailKeyHash: emailKeyHash(PARENT), userId: old.id, decision: "auto" } });
      // The other one is counted between this one's first look and its save.
      const lock = await import("@/lib/spending/lock");
      const real = lock.withSiteLock;
      vi.spyOn(lock, "withSiteLock").mockImplementationOnce((async (...args: Parameters<typeof real>) => {
        await db.user.update({ where: { id: old.id }, data: { previewsUsed: 1 } });
        return real(...args);
      }) as typeof real);
      expect(await startPreview(userId, bookId)).toEqual({ ok: false, message: PREVIEWS_USED });
      expect(await db.bookPreview.count()).toBe(0);
      expect(await used()).toBe(0);
    });

    it("two books asked for at the same moment get one between them", async () => {
      const [a, b] = [await choose(), await choose()];
      const res = await Promise.all([startPreview(userId, a), startPreview(userId, b)]);
      expect(res.filter((r) => r.ok)).toHaveLength(1);
      expect(await db.bookPreview.count()).toBe(1);
      await drainQueue();
      expect(await used()).toBe(1);
    });

    it("a book deleted before its first pages are written uses nothing up, and one deleted while they are written does", async () => {
      const early = await choose();
      await startPreview(userId, early);
      expect((await deleteBook(userId, early)).ok).toBe(true);
      await drainQueue();
      expect(writer.openings).toBe(0);
      expect(await previewOffer(userId)).toEqual({ ok: true });
      const late = await choose();
      await startPreview(userId, late);
      const write = writer.writeOpening.bind(writer);
      vi.spyOn(writer, "writeOpening").mockImplementation(async (ctx) => {
        const res = await write(ctx);
        expect((await deleteBook(userId, late)).ok).toBe(true);
        return res;
      });
      await drainQueue();
      expect(await db.bookPreview.count()).toBe(0);
      expect(await previewOffer(userId)).toEqual({ ok: false, why: PREVIEWS_USED });
      expect(await used()).toBe(1);
    });

    it("not when the day's budget for free work is spent, and that uses nothing up", async () => {
      setEnv({ FREE_DAILY_BUDGET_USD: "0.01" });
      const bookId = await choose();
      vi.stubEnv("ANTHROPIC_API_KEY", "");
      await db.spendLog.create({ data: { userId: (await makeUser("another@example.com")).id, kind: "character.sheet", costUsd: 5 } });
      const res = await startPreview(userId, bookId);
      expect(res).toMatchObject({ ok: false, message: expect.stringContaining("tomorrow") });
      expect(await db.bookPreview.count()).toBe(0);
      expect(await used()).toBe(0);
      vi.unstubAllEnvs();
      // Buying it still works.
      await buy(bookId);
      expect((await bookOf(bookId)).status).toBe("generating");
    });

    it("not for admins, blocked accounts, or while they are switched off or only for testers", async () => {
      const bookId = await choose();
      setEnv({ FREE_PREVIEW: "off" });
      expect(await previewOffer(userId)).toEqual({ ok: false, why: null });
      setEnv({ FREE_PREVIEW: "testers" });
      expect(await previewOffer(userId)).toEqual({ ok: false, why: null });
      expect((await startPreview(userId, bookId)).ok).toBe(false);
      await db.user.update({ where: { id: userId }, data: { testerAt: new Date() } });
      expect(await previewOffer(userId)).toEqual({ ok: true });
      setEnv({ FREE_PREVIEW: "on", FREE_PREVIEWS_PER_ACCOUNT: "0" });
      // Nobody is told they used up what was never offered.
      expect(await previewOffer(userId)).toEqual({ ok: false, why: null });
      setEnv({ FREE_PREVIEWS_PER_ACCOUNT: undefined });
      expect(await previewOffer((await makeUser(ADMIN)).id)).toEqual({ ok: false, why: null });
      setEnv({ PAY_FIRST: "false" });
      expect(await previewOffer(userId)).toEqual({ ok: false, why: null });
      setEnv({ PAY_FIRST: "true" });
      expect((await blockAccount({ email: ADMIN }, userId)).ok).toBe(true);
      expect(await previewOffer(userId)).toMatchObject({ ok: false, why: expect.any(String) });
      expect(await db.bookPreview.count()).toBe(0);
    });

    it("the home page promises them only when everyone could use them", () => {
      expect(previewsForAll()).toBe(true);
      setEnv({ FREE_PREVIEW: "testers" });
      expect(previewsForAll()).toBe(false);
      setEnv({ FREE_PREVIEW: "on", FREE_PREVIEWS_PER_ACCOUNT: "0" });
      expect(previewsForAll()).toBe(false);
    });

    it("not without the drawing the book was made with, nor for someone else's book or a bought one", async () => {
      const bookId = await choose();
      const sheet = await db.characterSheet.create({ data: { childId, style: HOUSE_STYLE, status: "ready", imageKeys: [] } });
      await db.book.update({ where: { id: bookId }, data: { characterSheetId: sheet.id } });
      expect(await startPreview(userId, bookId)).toMatchObject({ ok: false, message: expect.stringContaining("drawing") });
      // Nor can it be bought: every page would show a stranger.
      expect(await startCheckout(userId, { bookId, exportId: "", address, shippingLevel: "MAIL" })).toMatchObject({ ok: false, message: expect.stringContaining("has been deleted") });
      expect((await startPreview((await makeUser("someone@example.com")).id, bookId)).ok).toBe(false);
      await db.book.update({ where: { id: bookId }, data: { characterSheetId: null } });
      await buy(bookId);
      expect(await startPreview(userId, bookId)).toMatchObject({ ok: false, message: expect.stringContaining("bought already") });
      expect(await used()).toBe(0);
    });
  });

  describe("after it is bought", () => {
    it("the story is written around them, whatever the writer returns, and their pictures go into the book", async () => {
      const bookId = await seen();
      const { preview } = await bookOf(bookId);
      const order = await buy(bookId);
      // The name on the order, its email and the payment page.
      expect(order).toMatchObject({ bookTitle: "Oliver and the Lost Comet" });
      expect(order.items[0].bookTitle).toBe("Oliver and the Lost Comet");
      await drainQueue();
      const written = await bookOf(bookId);
      expect(written).toMatchObject({ status: "story_review", title: "Oliver and the Lost Comet", coverImageKey: null });
      expect(writer.contexts.at(-1)!.opening?.title).toBe("Oliver and the Lost Comet");
      expect(written.pages.slice(0, 3).map((p) => p.text)).toEqual(["Seen before buying, page 1.", "Seen before buying, page 2.", "Written after buying, page 3."]);
      expect(written.pages.every((p) => !p.imageKey)).toBe(true);
      const from = painter.asked.length;
      expect((await approveStory(userId, bookId)).ok).toBe(true);
      await drainQueue();
      const made = await bookOf(bookId);
      expect(made.status).toBe("ready");
      expect(made).toMatchObject({ coverImageKey: preview!.coverKey, title: "Oliver and the Lost Comet" });
      expect(made.pages.slice(0, 2).map((p) => [p.imageKey, p.workingImageKey, p.imageStatus])).toEqual([
        [preview!.page1Key, preview!.page1WorkingKey, "ready"],
        [preview!.page2Key, preview!.page2WorkingKey, "ready"],
      ]);
      expect(made.pages.every((p) => !!p.imageKey)).toBe(true);
      const opening = readOpening(preview!.opening)!;
      expect(made.pages[0]).toMatchObject({ layout: opening.pages[0].layout, textZone: opening.pages[0].textZone });
      expect(made.pages[0].scene).toMatchObject({ action: opening.pages[0].scene.action });
      expect((made.outline as { coverFit?: string; coverScene?: { action: string } }).coverFit).toBe("below-title");
      expect((made.outline as { coverScene?: { action: string } }).coverScene?.action).toBe(opening.coverScene.action);
      // Only the other pages were painted.
      expect(paintedSince(from).filter((p) => p !== "set").sort()).toEqual(Array.from({ length: 10 }, (_, i) => `page ${i + 3}`).sort());
      expect((await getBookProgress(bookId, 12)).steps.find((s) => s.id === "cover")?.state).toBe("done");
    });

    it("a story whose words are approved as they are keeps them, its title and its first pictures, whatever the writer returns", async () => {
      const rosie = await createChild(userId, { firstName: "Rosie", age: 0, newborn: true, babyLook: { hairAmount: "fuzz", hairColor: "brown", eyeColor: "brown", skinTone: "fair" }, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
      const mom = await createGrownUp(userId, { firstName: "Jess", nickname: "Mama", relationship: "Mom", pronouns: "she" });
      const dad = await createGrownUp(userId, { firstName: "Sam", nickname: "Daddy", relationship: "Dad", pronouns: "he" });
      if (!rosie.ok || !mom.ok || !dad.ok) throw new Error("setup");
      const hat = (await listThemesForUser(userId)).find((t) => t.slug === "littlest-hat")!;
      const res = await createAndStartBook(userId, {
        childId: rosie.id,
        themeId: hat.id,
        options: { length: 16, readingLevel: "2-4", style: HOUSE_STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false, starterId: "littlest-hat", dreams: ["A vet"], cast: [{ profileId: mom.id }, { profileId: dad.id }] },
      });
      if (!res.ok) throw new Error(res.message);
      expect(await startPreview(userId, res.bookId)).toEqual({ ok: true });
      await drainQueue();
      const { preview } = await bookOf(res.bookId);
      const seenWords = readOpening(preview!.opening)!.pages.map((p) => p.text);
      expect(preview!.title).toBe("Rosie and the Littlest Hat");
      expect(seenWords[0]).toMatch(/^Before you came home, Daddy put up a long row of hooks/);
      expect(seenWords[1]).toMatch(/Mama pulled a little green hat down over your ears\./);
      const from = painter.asked.length;
      await buy(res.bookId);
      await drainQueue();
      expect((await approveStory(userId, res.bookId)).ok).toBe(true);
      await drainQueue();
      const made = await bookOf(res.bookId);
      expect(made).toMatchObject({ status: "ready", title: "Rosie and the Littlest Hat", coverImageKey: preview!.coverKey });
      expect(made.pages.slice(0, 2).map((p) => [p.text, p.imageKey])).toEqual([
        [seenWords[0], preview!.page1Key],
        [seenWords[1], preview!.page2Key],
      ]);
      expect(paintedSince(from).filter((p) => ["cover", "page 1", "page 2"].includes(p))).toEqual([]);
    });

    it("the same when the words aren't read first", async () => {
      setEnv({ STORY_REVIEW: "false" });
      const bookId = await seen();
      const { preview } = await bookOf(bookId);
      const from = painter.asked.length;
      await buy(bookId);
      await drainQueue();
      const made = await bookOf(bookId);
      expect(made).toMatchObject({ status: "ready", coverImageKey: preview!.coverKey });
      expect(made.pages.slice(0, 2).map((p) => p.imageKey)).toEqual([preview!.page1Key, preview!.page2Key]);
      expect(made.pages.slice(0, 2).map((p) => p.text)).toEqual(["Seen before buying, page 1.", "Seen before buying, page 2."]);
      expect(paintedSince(from).filter((p) => p !== "set")).not.toContain("cover");
      expect(paintedSince(from).filter((p) => p !== "set")).toHaveLength(10);
    });

    it("a page whose words were changed is painted again, and the rest kept", async () => {
      const bookId = await seen();
      await buy(bookId);
      await drainQueue();
      const { pages, preview } = await bookOf(bookId);
      const words = () => bookOf(bookId).then((b) => whatFits(b, b.preview!, b.pages.map((p) => ({ pageNumber: p.storyNumber!, text: p.text }))));
      expect([...(await words())!.pages.keys()]).toEqual([1, 2]);
      expect((await updatePageText(userId, pages[0].id, "Oliver looked up at the sky.")).ok).toBe(true);
      expect([...(await words())!.pages.keys()]).toEqual([2]);
      const from = painter.asked.length;
      await approveStory(userId, bookId);
      await drainQueue();
      const made = await bookOf(bookId);
      expect(made.status).toBe("ready");
      expect(made.pages[0]).toMatchObject({ text: "Oliver looked up at the sky.", imageKey: expect.any(String) });
      expect(made.pages[0].imageKey).not.toBe(preview!.page1Key);
      expect(made.pages[1].imageKey).toBe(preview!.page2Key);
      expect(made.coverImageKey).toBe(preview!.coverKey);
      expect(paintedSince(from)).toContain("page 1");
      expect(paintedSince(from)).not.toContain("page 2");
    });

    it("another drawing of someone in it paints them all again", async () => {
      const bookId = await seen();
      const { preview } = await bookOf(bookId);
      await buy(bookId);
      await drainQueue();
      const sheet = await db.characterSheet.create({ data: { childId, style: HOUSE_STYLE, status: "approved", bibleStatus: "ready", imageKeys: [preview!.coverKey!], selectedIndex: 0 } });
      await db.book.update({ where: { id: bookId }, data: { characterSheetId: sheet.id } });
      const from = painter.asked.length;
      await approveStory(userId, bookId);
      await drainQueue();
      const made = await bookOf(bookId);
      expect(made.status).toBe("ready");
      expect(made.coverImageKey).not.toBe(preview!.coverKey);
      expect(made.pages.map((p) => p.imageKey)).not.toContain(preview!.page1Key);
      expect(paintedSince(from)).toEqual(expect.arrayContaining(["cover", "page 1", "page 2"]));
    });

    it("a new version of the whole story starts afresh", async () => {
      const bookId = await seen();
      await buy(bookId);
      await drainQueue();
      expect((await rewriteWholeStory(userId, bookId, "Set it at the beach")).ok).toBe(true);
      expect(await db.bookPreview.count()).toBe(0);
      await drainQueue();
      const again = await bookOf(bookId);
      expect(again).toMatchObject({ status: "story_review", title: "Something Else Entirely" });
      expect(again.pages[0].text).toBe("Written after buying, page 1.");
      expect(await used()).toBe(1);
    });

    it("bought while they are being written, it waits for them without using up a try", async () => {
      const bookId = await choose();
      await startPreview(userId, bookId);
      const later = new Date(Date.now() + 3600_000);
      await db.generationJob.updateMany({ where: { bookId, type: "preview.words" }, data: { runAfter: later } });
      const order = await buy(bookId);
      expect(order.bookTitle).not.toBe("Oliver and the Lost Comet");
      await drainQueue({ maxJobs: 1 });
      const [waiting] = await jobs(bookId, "book.outline");
      expect(waiting).toMatchObject({ status: "queued", attempts: 0, error: expect.any(String) });
      expect(writer.contexts).toHaveLength(0);
      // Waiting isn't a snag.
      expect(JSON.stringify((await getBookProgress(bookId, 12)).steps)).not.toContain("snag");
      // Both go on: the words first, and the story around them.
      await db.generationJob.updateMany({ where: { bookId, type: "preview.words" }, data: { runAfter: new Date(0) } });
      await drainQueue({ maxJobs: 1 });
      await db.generationJob.updateMany({ where: { bookId, status: "queued" }, data: { runAfter: new Date(0) } });
      await drainQueue();
      const book = await bookOf(bookId);
      expect(book).toMatchObject({ status: "story_review", title: "Oliver and the Lost Comet" });
      expect(book.pages[0].text).toBe("Seen before buying, page 1.");
      expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).bookTitle).toBe("Oliver and the Lost Comet");
      // Bought already: no email about buying it.
      expect(subjects().filter((s) => /first pages/i.test(s))).toEqual([]);
    });

    it("approved while a picture is still being painted, the plans wait for it", async () => {
      const bookId = await choose();
      await startPreview(userId, bookId);
      await drainQueue({ maxJobs: 1 });
      const slow = (await jobs(bookId, "preview.picture")).find((j) => (j.payload as { which: string }).which === "page2")!;
      await db.generationJob.update({ where: { id: slow.id }, data: { runAfter: new Date(Date.now() + 3600_000) } });
      await drainQueue();
      await buy(bookId);
      await drainQueue();
      await approveStory(userId, bookId);
      await drainQueue({ maxJobs: 1 });
      expect((await jobs(bookId, "book.artdirect"))[0]).toMatchObject({ status: "queued", attempts: 0 });
      await db.generationJob.updateMany({ where: { bookId, status: "queued" }, data: { runAfter: new Date(0) } });
      await drainQueue();
      const made = await bookOf(bookId);
      expect(made.status).toBe("ready");
      expect(made.pages[1].imageKey).toBe(made.preview!.page2Key);
    });

    it("bought after some of them failed, the missing ones are painted with the book", async () => {
      quiet();
      const bookId = await choose();
      painter.fails = (r) => /cover|page 2/i.test(r.label);
      await startPreview(userId, bookId);
      await drainQueue();
      expect((await previewOf(bookId))?.state).toBe("failed");
      painter.fails = () => false;
      await buy(bookId);
      await drainQueue();
      const from = painter.asked.length;
      await approveStory(userId, bookId);
      await drainQueue();
      const made = await bookOf(bookId);
      expect(made).toMatchObject({ status: "ready", coverImageKey: expect.any(String) });
      expect(made.pages[0].imageKey).toBe(made.preview!.page1Key);
      expect(paintedSince(from)).toEqual(expect.arrayContaining(["cover", "page 2"]));
      expect(paintedSince(from)).not.toContain("page 1");
    });

    it("bought after nothing could be written, it is made as any other book", async () => {
      quiet();
      writer.fails = true;
      const bookId = await choose();
      await startPreview(userId, bookId);
      await drainQueue();
      await buy(bookId);
      await drainQueue();
      const book = await bookOf(bookId);
      expect(book).toMatchObject({ status: "story_review", title: "Something Else Entirely" });
      expect(book.pages[0].text).toBe("Written after buying, page 1.");
    });

    it("the set picture is painted to match a page that is painted already in its place", async () => {
      setEnv({ SET_PICTURE: "true" });
      const bookId = await seen();
      await buy(bookId);
      await drainQueue();
      const from = painter.asked.length;
      await approveStory(userId, bookId);
      await drainQueue();
      const plate = painter.asked.slice(from).find((r) => r.kind === "set")!;
      const made = await bookOf(bookId);
      const at = (made.outline as { set: { platePlace: string } }).set.platePlace;
      expect(made.pages.slice(0, 2).map((p) => (p.scene as { place?: string }).place)).toContain(at);
      expect(plate.set?.painted?.data.length).toBeGreaterThan(0);
      expect(plate.set?.sketch).toBeUndefined();
      expect(referenceImages(plate)).toHaveLength(1);
      expect(buildIllustrationPrompt(plate)).toContain("a finished page of this very book");
      // Every other page is still told to match the set picture, never the painted page.
      expect(painter.asked.slice(from).filter((r) => r.kind !== "set").every((r) => !r.set?.painted && !!r.set?.plate)).toBe(true);
    });
  });

  describe("the place they happen in", () => {
    it("a prop that blocks the way still gets its layout sketch, on its own", async () => {
      setEnv({ SET_PICTURE: "true" });
      const bookId = await seen();
      await buy(bookId);
      await drainQueue();
      await approveStory(userId, bookId);
      while (!(await jobs(bookId, "book.set")).length) await drainQueue({ maxJobs: 1 });
      const outline = (await bookOf(bookId)).outline as { set: { places: Array<{ id: string; spots?: unknown }>; platePlace: string; props: unknown[] } };
      const place = outline.set.places.find((p) => p.id === outline.set.platePlace)!;
      place.spots = [{ id: "left", at: "on the trail left of the rock" }, { id: "right", at: "on the trail right of the rock" }];
      outline.set.props = [{ name: "round rock", look: "a smooth round boulder that fills the narrowest bend from the steep bank behind, leaving only a strip of smooth dirt on the near side", place: place.id, fromPage: 1 }];
      await db.book.update({ where: { id: bookId }, data: { outline: outline as object } });
      await drainQueue({ maxJobs: 1 });
      const plate = painter.asked.find((r) => r.kind === "set")!;
      expect(plate.set?.sketch).toBeTruthy();
      expect(plate.set?.painted).toBeUndefined();
      expect(referenceImages(plate)).toHaveLength(1);
    });
  });

  describe("what the screens say", () => {
    it("names what is painted already", () => {
      expect(seenText({ cover: true, pages: [1, 2] })).toBe("The cover and pages 1 and 2 are painted already, and go into your book as they are. If you change the words on one of those pages, we paint that page again to match.");
      expect(seenText({ cover: true, pages: [2] })).toBe("The cover and page 2 are painted already, and go into your book as they are. If you change the words on that page, we paint that page again to match.");
      expect(seenText({ cover: true, pages: [] })).toBe("The cover is painted already, and goes into your book as it is.");
      expect(seenText({ cover: false, pages: [1] })).toBe("Page 1 is painted already, and goes into your book as it is. If you change the words on that page, we paint that page again to match.");
    });

    it("says why its first pages didn't start, once", () => {
      const show = (offer: Parameters<typeof UnpaidBook>[0]["offer"], notNow = true) => renderToStaticMarkup(createElement(UnpaidBook, { bookId: "b1", childId: "c1", title: "Oliver and the Space Story", star: "Oliver", preview: null, view: null, offer, notNow, emails: true }));
      expect(show({ ok: true })).toContain("so you can ask for them again here or buy the book.");
      expect(show({ ok: false, why: null })).toContain("so you can still buy the book.");
      // Refused for a reason: the reason, and nothing about asking again.
      const why = show({ ok: false, why: PREVIEWS_USED });
      expect(why).toContain("used your free first pages");
      expect(why).not.toContain("preview-not-now");
      expect(show({ ok: false, why: null }, false)).not.toContain("preview-not-now");
    });

    it("offers another try only when there is one", () => {
      const preview = { state: "failed", opening: null, painted: [], row: {} } as unknown as Parameters<typeof UnpaidBook>[0]["preview"];
      const show = (retry: boolean) => renderToStaticMarkup(createElement(UnpaidBook, { bookId: "b1", childId: "c1", title: "Oliver and the Space Story", star: "Oliver", preview, view: null, offer: null, retry, notNow: false, emails: true }));
      expect(show(true)).toContain("trying again is free.");
      expect(show(true)).toContain("preview-again");
      expect(show(false)).toContain("used your free first pages");
      expect(show(false)).not.toMatch(/trying again|preview-again/);
      expect(show(false)).toContain("buy-book");
    });

    it("a switch to a newer drawing says those pictures are painted again", () => {
      const card = { name: "Oliver", finished: false, ready: true, pages: [], cover: true, retired: undefined };
      expect(newerDrawingText({ ...card, seen: true })).toContain("The cover and first pages are painted again to match, at no extra cost.");
      expect(newerDrawingText(card)).toContain("Nothing is painted yet, so nothing is lost.");
    });
  });
});
