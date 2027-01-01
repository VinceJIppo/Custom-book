import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { createChild } from "@/lib/children/service";
import { createAndStartBook, retryBook } from "@/lib/books/service";
import { approveStory } from "@/lib/books/pictures";
import { requestNewArt, requestNewCover } from "@/lib/books/pages";
import { getBookProgress } from "@/lib/books/progress";
import { drainQueue } from "@/lib/jobs/runner";
import { maybeFinalizeBook } from "@/lib/jobs/handlers/finalize";
import { pagesToFix } from "@/lib/jobs/handlers/bookCheck";
import { heldUsd, jobCeilingUsd, jobEstimate } from "@/lib/spending/hold";
import { recordCost } from "@/lib/spending";
import { resetProviders } from "@/lib/providers/registry";
import { resetConfigCache } from "@/lib/config";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import { MockVisionProvider } from "@/lib/providers/vision/mock";
import { buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import type { IllustrationRequest } from "@/lib/providers/image/types";
import type { BookBreak, BookCheckInput, PageCheckInput, VisionProvider } from "@/lib/providers/vision/types";
import { PermanentProviderError, type ImageData } from "@/lib/providers/types";
import { makeUser, resetDb } from "./helpers";

const childInput = { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: { colors: ["green"], animals: [], foods: [], activities: ["biking"] }, friends: [] };
const options = { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false };
const ENV = ["BOOK_CHECK", "CONSISTENCY_QA", "STORY_REVIEW", "PAY_FIRST", "FREE_DAILY_BUDGET_USD", "SET_PICTURE"];
/** The test run's own values (vitest.config.ts), put back after each test. */
const BEFORE = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

function setEnv(vars: Record<string, string>) {
  Object.assign(process.env, vars);
  resetConfigCache();
}

let shade = 0;
const png = async (w: number, h: number): Promise<ImageData> => {
  shade = (shade + 37) % 200;
  return { data: await sharp({ create: { width: w, height: h, channels: 3, background: { r: 40 + shade, g: 120, b: 90 } } }).png().toBuffer(), mimeType: "image/png", width: w, height: h };
};

/** The offline image service, but drawing real (PNG) pictures, so the checks run. */
class PngImages extends MockImageProvider {
  reqs: IllustrationRequest[] = [];
  failFor = new Set<string>();
  override async generateIllustration(req: IllustrationRequest) {
    this.reqs.push(req);
    if (this.failFor.has(req.label)) throw new PermanentProviderError("The image service declined this picture.");
    return { value: await png(160, Math.max(40, Math.round(160 / req.aspect))), usage: { provider: "mock", costUsd: 0.05 } };
  }
}

/** A checker that passes every page unless told otherwise, and answers the whole-book check from a script. */
function fakeVision() {
  const state = {
    failText: "",
    /** The page check for these words can't run at all (an outage). */
    errorText: "",
    breaks: [] as BookBreak[],
    bookError: null as Error | null,
    pageInputs: [] as PageCheckInput[],
    bookInputs: [] as BookCheckInput[],
  };
  const v: VisionProvider = {
    name: "fake",
    model: "claude-sonnet-5-5",
    async checkPhoto() {
      return { value: { faces: 1, ok: true, problems: [] }, usage: { provider: "fake", costUsd: 0.01 } };
    },
    async checkPage(input) {
      state.pageInputs.push(input);
      if (state.errorText && input.pageText === state.errorText) throw new Error("The checker is unavailable.");
      const ok = !state.failText || input.pageText !== state.failText;
      return { value: { likeness: null, story: { score: ok ? 1 : 0.3, missing: ok ? [] : ["Dad should walk, with no bike"] }, plan: [], ok }, usage: { provider: "fake", costUsd: 0.01 } };
    },
    async checkBook(input) {
      state.bookInputs.push(input);
      if (state.bookError) throw state.bookError;
      return { value: { breaks: state.breaks, planGaps: ["the color of Teddy's water bottle"] }, usage: { provider: "fake", costUsd: 0.12 } };
    },
  };
  return { v, state };
}

const brk = (page: number, over: Partial<BookBreak> = {}): BookBreak => ({
  page,
  subject: "Teddy",
  kind: "where",
  seen: "right of the round rock",
  expected: "left of the round rock",
  basis: "plan",
  fix: `On page ${page} put Teddy on the trail left of the round rock, facing right.`,
  sure: 0.9,
  ...over,
});

describe("pagesToFix: which pages a whole-book check redraws and which it flags", () => {
  it("keeps only sure breaks: 0.7 when the plan says what is right, 0.8 for drift", () => {
    const out = pagesToFix([brk(1, { sure: 0.69 }), brk(2, { sure: 0.7 }), brk(3, { basis: "drift", sure: 0.79, subject: "Dad" }), brk(4, { basis: "drift", sure: 0.8, subject: "Mama" }), brk(40)], 12, "redraw");
    expect([...out.redraw, ...out.flag].map((p) => p.page).sort()).toEqual([2, 4]);
  });

  it("redraws at most max(2, ceil(n/4)) pages, worst kind first, and flags the rest", () => {
    const breaks = [
      brk(2, { subject: "Mama", kind: "wears" }),
      brk(3, { subject: "Dad", kind: "moves" }),
      brk(4, { subject: "Oliver", kind: "where", sure: 0.75 }),
      brk(5, { subject: "Rex", kind: "where", sure: 0.95 }),
      brk(6, { subject: "the sky", kind: "sky" }),
    ];
    const out = pagesToFix(breaks, 12, "redraw");
    expect(out.redraw.map((p) => p.page)).toEqual([5, 4, 3]);
    expect(out.flag.map((p) => p.page)).toEqual([2, 6]);
    expect(pagesToFix(breaks, 4, "redraw").redraw).toHaveLength(2);
    expect(pagesToFix(breaks, 12, "flag").redraw).toEqual([]);
    expect(pagesToFix(breaks, 12, "flag").flag).toHaveLength(5);
    // A page to keep takes no redraw from the others.
    const [first, second] = pagesToFix(breaks, 4, "redraw").redraw.map((r) => r.page);
    const kept = pagesToFix(breaks, 4, "redraw", new Set([first]));
    expect(kept.redraw).toHaveLength(2);
    expect(kept.redraw.map((r) => r.page)).toContain(second);
    expect(kept.redraw.map((r) => r.page)).not.toContain(first);
    expect(kept.flag.map((f) => f.page)).toContain(first);
    expect(out.flag[0].notes).toEqual(["Continuity: Mama: right of the round rock; should be: left of the round rock"]);
  });

  it("a break that runs through more pages than the redraws left is flagged on every page and never redrawn", () => {
    const helmet = Array.from({ length: 10 }, (_, i) => brk(4 + i, { subject: "Teddy's helmet", kind: "wears", seen: "an orange helmet", expected: "a green helmet", fix: "Make the helmet green." }));
    const out = pagesToFix([...helmet, brk(2, { subject: " teddy's HELMET ", kind: "wears" }), brk(14, { subject: "Dad", kind: "moves" })], 16, "redraw");
    expect(out.redraw.map((p) => p.page)).toEqual([14]);
    expect(out.flag.map((p) => p.page).sort((a, b) => a - b)).toEqual([2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(out.redraw[0].fix).not.toMatch(/helmet/);
  });

  it("a page's fix is its fixes, without repeats, at most 500 characters", () => {
    const long = "Put Teddy on the trail left of the round rock, facing right, with Dad just left of him. ".repeat(8);
    const out = pagesToFix([brk(3, { fix: "Move Teddy left." }), brk(3, { subject: "Dad", fix: "Move Teddy left." }), brk(5, { fix: long })], 12, "redraw");
    expect(out.redraw.find((p) => p.page === 3)!.fix).toBe("Move Teddy left.");
    expect(out.redraw.find((p) => p.page === 5)!.fix.length).toBeLessThanOrEqual(500);
  });
});

describe("the whole-book check", () => {
  let userId: string;
  let childId: string;
  let themeId: string;
  let images: PngImages;
  let vision: ReturnType<typeof fakeVision>;
  beforeEach(async () => {
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
    themeId = (await listThemesForUser(userId)).find((t) => t.slug === "red-rock-loop")!.id;
    const child = await createChild(userId, childInput);
    if (!child.ok) throw new Error("child");
    childId = child.id;
    images = new PngImages();
    vision = fakeVision();
    resetProviders({ image: images, vision: vision.v, upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider() });
    setEnv({ BOOK_CHECK: "redraw" });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    for (const k of ENV) {
      if (BEFORE[k] === undefined) delete process.env[k];
      else process.env[k] = BEFORE[k];
    }
    resetConfigCache();
    resetProviders();
  });

  async function newBook() {
    const res = await createAndStartBook(userId, { childId, themeId, options });
    if (!res.ok) throw new Error(res.message);
    return res.bookId;
  }
  async function runUntil(done: () => Promise<boolean>) {
    for (let i = 0; i < 80 && !(await done()); i++) await drainQueue({ maxJobs: 1 });
  }
  const bookOf = (id: string) => db.book.findUniqueOrThrow({ where: { id } });
  const story = (id: string) => db.page.findMany({ where: { bookId: id, kind: "story" }, orderBy: { index: "asc" } });
  const checkJobs = (id: string) => db.generationJob.findMany({ where: { bookId: id, type: "book.check" } });
  const checkQueued = (id: string) => async () => (await checkJobs(id)).length > 0;
  const checkDone = (id: string) => async () => (await checkJobs(id)).some((j) => j.status !== "queued" && j.status !== "running");
  const outline = async (id: string) => (await bookOf(id)).outline as { bookCheckKey?: string; bookCheck?: Record<string, unknown> | null };

  it("queues exactly one check when finalizes race, and the book waits for it", async () => {
    const bookId = await newBook();
    await runUntil(checkQueued(bookId));
    const [job] = await checkJobs(bookId);
    expect(job).toMatchObject({ status: "queued", maxAttempts: 2, id: `chk_${(await outline(bookId)).bookCheckKey}` });
    expect(await Promise.all([maybeFinalizeBook(bookId), maybeFinalizeBook(bookId), maybeFinalizeBook(bookId)])).toEqual([false, false, false]);
    expect(await checkJobs(bookId)).toHaveLength(1);
    expect((await bookOf(bookId)).status).toBe("generating");
    // The progress panel says what is happening, and the check's own price is held while it runs.
    const progress = await getBookProgress(bookId, 12);
    expect(progress.steps[2]).toMatchObject({ state: "working", detail: "Looking at all the pictures together so each page follows the one before" });
    expect(progress.percent).toBeLessThan(100);
    expect(await heldUsd(userId)).toBeCloseTo(jobEstimate("book.check"), 6);
  });

  it("with no breaks the book is ready and the check is saved", async () => {
    const bookId = await newBook();
    await drainQueue();
    const book = await bookOf(bookId);
    expect(book.status).toBe("ready");
    const o = book.outline as { bookCheckKey: string; bookCheck: Record<string, unknown> };
    expect(o.bookCheck).toMatchObject({ key: o.bookCheckKey, mode: "redraw", breaks: [], planGaps: ["the color of Teddy's water bottle"], redrawn: [], flagged: [] });
    expect(vision.state.bookInputs).toHaveLength(1);
    const input = vision.state.bookInputs[0];
    expect(input.pages.map((p) => p.page)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    // Small JPEGs, each with its words, place, spot order and plan.
    expect(input.pages[0]).toMatchObject({ place: "the main place", spotOrder: "In the main place, from left to right: on the left side of the main place; on the right side of the main place." });
    expect(input.pages[0].image.mimeType).toBe("image/jpeg");
    expect(input.pages[0].plan[0]).toBe("Teddy: on the left side of the main place, facing right.");
    expect(input.childName).toBe("Teddy");
    const progress = await getBookProgress(bookId, 12);
    expect(progress.percent).toBe(100);
    expect((await checkJobs(bookId))[0].costUsd).toBeCloseTo(0.12, 6);
  });

  it("redraw mode: a few pages get one continuity redraw; a fix that passes is kept, one that fails keeps the old picture", async () => {
    vision.state.breaks = [brk(3), brk(5, { subject: "Dad", kind: "moves", seen: "rides a bike", expected: "walks, no bike", basis: "drift", sure: 0.85, fix: "Take Dad's bike away: he walks beside Teddy." })];
    const bookId = await newBook();
    await runUntil(checkDone(bookId));
    let pages = await story(bookId);
    const before = { p3: pages[2].imageKey, p5: pages[4].imageKey };
    // The notes are on the pages before the redraws start.
    expect(pages[2]).toMatchObject({ imageStatus: "pending" });
    expect(pages[2].qaIssues).toContain("Continuity: Teddy: right of the round rock; should be: left of the round rock");
    expect(pages[4].qaIssues).toContain("Continuity: Dad: rides a bike; should be: walks, no bike");
    const fixes = await db.generationJob.findMany({ where: { bookId, type: "page.illustrate", status: "queued" } });
    expect(fixes.map((j) => (j.payload as { fix?: string }).fix).sort()).toEqual(["On page 3 put Teddy on the trail left of the round rock, facing right.", "Take Dad's bike away: he walks beside Teddy."]);
    expect((await bookOf(bookId)).status).toBe("generating");
    expect((await outline(bookId)).bookCheck).toMatchObject({ redrawn: [3, 5], flagged: [] });
    expect((await getBookProgress(bookId, 12)).steps[2].detail).toBe("Redrawing a few pictures so they match the pages around them");

    // Page 5's redraw fails its own check; page 3's passes.
    vision.state.failText = pages[4].text;
    const drawn = images.reqs.length;
    await drainQueue();
    const redraws = images.reqs.slice(drawn);
    expect(redraws.map((r) => r.label).sort()).toEqual(["Page 3", "Page 5"]);
    const p3 = redraws.find((r) => r.label === "Page 3")!;
    expect(p3.fix).toBe("On page 3 put Teddy on the trail left of the round rock, facing right.");
    expect(p3.note).toBeUndefined();
    const prompt = buildIllustrationPrompt(p3);
    expect(prompt).toContain("Correction for this redraw (a look at the whole book found that this page did not fit the pages around it; the correction agrees with this page's plan): On page 3 put Teddy");
    expect(prompt).not.toContain("Parent's note");
    // The fix is not the parent's note, so the picture's own check still holds it to the plan.
    expect(vision.state.pageInputs.at(-1)!.parentNote).toBeUndefined();

    pages = await story(bookId);
    expect(pages[2].imageStatus).toBe("ready");
    expect(pages[2].imageKey).not.toBe(before.p3);
    expect(pages[4]).toMatchObject({ imageStatus: "flagged", imageKey: before.p5 });
    expect(pages[4].qaIssues).toContain("Continuity: Dad: rides a bike; should be: walks, no bike");
    const notes = (await db.pageVersion.findMany({ where: { pageId: pages[2].id } })).map((v) => v.note);
    expect(notes).toContain("Continuity fix: On page 3 put Teddy on the trail left of the round rock, facing right.");
    // The book is ready, and no second check ever runs for the same plans.
    expect((await bookOf(bookId)).status).toBe("ready");
    expect(await checkJobs(bookId)).toHaveLength(1);
    expect(vision.state.bookInputs).toHaveLength(1);
  });

  it("a page painted before the book was bought is flagged, never painted over", async () => {
    vision.state.breaks = [brk(2), brk(3)];
    const bookId = await newBook();
    await runUntil(checkQueued(bookId));
    const before = (await story(bookId))[1].imageKey!;
    await db.bookPreview.create({ data: { bookId, page2Key: before } });
    await runUntil(checkDone(bookId));
    expect((await outline(bookId)).bookCheck).toMatchObject({ redrawn: [3], flagged: [2] });
    await drainQueue();
    const page = (await story(bookId))[1];
    expect(page).toMatchObject({ imageKey: before, imageStatus: "flagged" });
    expect(page.qaIssues).toContain("Continuity: Teddy: right of the round rock; should be: left of the round rock");
    expect((await bookOf(bookId)).status).toBe("ready");
  });

  it("a continuity redraw whose own check can't run keeps the old picture, flagged: an unchecked redraw never replaces a page", async () => {
    vision.state.breaks = [brk(4)];
    const bookId = await newBook();
    await runUntil(checkDone(bookId));
    let pages = await story(bookId);
    const before = pages[3].imageKey;
    expect(pages[3].imageStatus).toBe("pending");
    vision.state.errorText = pages[3].text;
    const drawn = images.reqs.length;
    await drainQueue();
    // It was drawn (and is charged), but its check failed, so the old picture stays.
    expect(images.reqs.slice(drawn).map((r) => r.label)).toEqual(["Page 4"]);
    pages = await story(bookId);
    expect(pages[3]).toMatchObject({ imageStatus: "flagged", imageKey: before });
    expect(pages[3].qaIssues).toContain("Continuity: Teddy: right of the round rock; should be: left of the round rock");
    expect((await bookOf(bookId)).status).toBe("ready");
  });

  it("Try again on a check that gave up finishes the book again: it never waits for ever, and nothing is paid twice", async () => {
    vision.state.bookError = new PermanentProviderError("The checker declined.");
    const bookId = await newBook();
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    const [failed] = await checkJobs(bookId);
    expect(failed.status).toBe("failed");
    // The failed job shows "Try again" on the finished book; pressing it queues the check again.
    vision.state.bookError = null;
    expect((await retryBook(userId, bookId)).ok).toBe(true);
    expect((await bookOf(bookId)).status).toBe("generating");
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    expect((await checkJobs(bookId)).map((j) => j.status)).toEqual(["succeeded"]);
    // The give-up was recorded, so the check isn't paid for again.
    expect(vision.state.bookInputs).toHaveLength(1);
    expect((await outline(bookId)).bookCheck).toMatchObject({ failed: true });
  });

  it("Try again after the drawings the pages copy gave up finishes the book again instead of leaving it generating", async () => {
    setEnv({ SET_PICTURE: "true" });
    images.failFor.add("Set picture");
    const bookId = await newBook();
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    expect((await bookOf(bookId)).outline).toMatchObject({ setPlate: { failed: true } });
    // As it is left when every try of that job has failed.
    await db.generationJob.updateMany({ where: { bookId, type: "book.set" }, data: { status: "failed" } });
    images.failFor.clear();
    const drawn = images.reqs.length;
    expect((await retryBook(userId, bookId)).ok).toBe(true);
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    expect(await db.generationJob.count({ where: { bookId, status: { in: ["failed", "queued", "running"] } } })).toBe(0);
    // The pages were drawn without it: nothing more is drawn now.
    expect(images.reqs.length).toBe(drawn);
  });

  it("flag mode: the breaks are noted on their pages, nothing is redrawn, and the book is ready", async () => {
    setEnv({ BOOK_CHECK: "flag" });
    vision.state.breaks = [brk(3)];
    const bookId = await newBook();
    await drainQueue();
    const pages = await story(bookId);
    expect(pages[2]).toMatchObject({ imageStatus: "flagged" });
    expect(pages[2].qaIssues).toEqual(["Continuity: Teddy: right of the round rock; should be: left of the round rock"]);
    expect(await db.generationJob.count({ where: { bookId, type: "page.illustrate" } })).toBe(12);
    expect((await bookOf(bookId)).status).toBe("ready");
    expect((await outline(bookId)).bookCheck).toMatchObject({ mode: "flag", redrawn: [], flagged: [3] });
    // A flagged page counts as finished in the progress panel.
    expect((await getBookProgress(bookId, 12)).illustrations.done).toBe(12);
  });

  it("a failed check still lets the book finish the same day", async () => {
    vision.state.bookError = new PermanentProviderError("The checker declined.");
    const bookId = await newBook();
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    expect((await outline(bookId)).bookCheck).toMatchObject({ failed: true, reason: "The checker declined." });
  });

  it("a book refunded while it is checked: the check gives up at once and the book finishes", async () => {
    const bookId = await newBook();
    await runUntil(checkQueued(bookId));
    setEnv({ PAY_FIRST: "true" });
    await recordCost(userId, 50, { note: "test" });
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    expect((await outline(bookId)).bookCheck).toMatchObject({ failed: true, reason: expect.stringMatching(/hasn't been bought/) });
    expect(vision.state.bookInputs).toHaveLength(0);
  });

  it("the free budget used up: the check is skipped at once (nothing paid), never left until tomorrow", async () => {
    const bookId = await newBook();
    await runUntil(checkQueued(bookId));
    setEnv({ FREE_DAILY_BUDGET_USD: "1" });
    await db.spendLog.create({ data: { userId: null, costUsd: 5, kind: "test", payer: false } });
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    const [job] = await checkJobs(bookId);
    // Recorded as skipped (not failed), so the finished book never shows "Something didn't finish".
    expect(job).toMatchObject({ status: "cancelled", error: "Skipped: today's free budget is used up.", costUsd: 0 });
    expect(await db.generationJob.count({ where: { bookId, status: "failed" } })).toBe(0);
    expect((await outline(bookId)).bookCheck).toMatchObject({ failed: true, reason: "Skipped: today's free budget is used up." });
    expect(vision.state.bookInputs).toHaveLength(0);
  });

  it("a continuity redraw that gives up, or meets the budget or a deficit, leaves its page flagged with its note", async () => {
    vision.state.breaks = [brk(3), brk(5, { subject: "Dad" }), brk(7, { subject: "Oliver" })];
    const bookId = await newBook();
    await runUntil(checkDone(bookId));
    const pages = await story(bookId);
    // Page 3's redraw fails for good.
    images.failFor.add("Page 3");
    await runUntil(async () => (await db.generationJob.count({ where: { pageId: pages[2].id, status: "failed" } })) > 0);
    // Then the free budget is used up for page 5's and 7's.
    setEnv({ FREE_DAILY_BUDGET_USD: "1" });
    await db.spendLog.create({ data: { userId: null, costUsd: 5, kind: "test", payer: false } });
    const drawn = images.reqs.length;
    await drainQueue();
    expect(images.reqs.length).toBe(drawn);
    const after = await story(bookId);
    for (const i of [2, 4, 6]) {
      expect(after[i]).toMatchObject({ imageStatus: "flagged", imageKey: pages[i].imageKey });
      expect((after[i].qaIssues as string[]).some((q) => q.startsWith("Continuity: "))).toBe(true);
    }
    expect((await bookOf(bookId)).status).toBe("ready");
  });

  it("a continuity redraw on a book refunded meanwhile leaves its page flagged too", async () => {
    vision.state.breaks = [brk(4)];
    const bookId = await newBook();
    await runUntil(checkDone(bookId));
    const before = (await story(bookId))[3];
    setEnv({ PAY_FIRST: "true" });
    await recordCost(userId, 50, { note: "test" });
    await drainQueue();
    expect((await story(bookId))[3]).toMatchObject({ imageStatus: "flagged", imageKey: before.imageKey });
    expect((await bookOf(bookId)).status).toBe("ready");
  });

  it("never checks an old book with no key, offline pictures, the offline checker, or when switched off", async () => {
    // An old book: plans saved before the check existed.
    const old = await newBook();
    await runUntil(async () => (await db.generationJob.count({ where: { bookId: old, type: "page.illustrate" } })) > 0);
    const o = (await bookOf(old)).outline as Record<string, unknown>;
    delete o.bookCheckKey;
    delete o.bookCheck;
    await db.book.update({ where: { id: old }, data: { outline: o as Prisma.InputJsonValue } });
    await drainQueue();
    expect((await bookOf(old)).status).toBe("ready");
    expect(await checkJobs(old)).toHaveLength(0);
    expect((await outline(old)).bookCheck).toBeUndefined();

    const skipped = async (why: string) => {
      const id = await newBook();
      await drainQueue();
      expect((await bookOf(id)).status).toBe("ready");
      expect(await checkJobs(id)).toHaveLength(0);
      expect((await outline(id)).bookCheck).toMatchObject({ skipped: why });
    };
    resetProviders({ image: new MockImageProvider(), vision: vision.v, upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider() });
    await skipped("offline (SVG) pictures");
    resetProviders({ image: images, vision: new MockVisionProvider(), upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider() });
    await skipped("no checker that can look at a whole book");
    resetProviders({ image: images, vision: vision.v, upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider() });
    setEnv({ BOOK_CHECK: "off" });
    await skipped("BOOK_CHECK is off");
    setEnv({ BOOK_CHECK: "redraw", CONSISTENCY_QA: "false" });
    await skipped("CONSISTENCY_QA is off");
    expect(vision.state.bookInputs).toHaveLength(0);
  });

  it("a cover redraw or a parent's redraw on a ready book runs no second check", async () => {
    const bookId = await newBook();
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    expect((await requestNewCover(userId, bookId)).ok).toBe(true);
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    const page = (await story(bookId))[1];
    expect((await requestNewArt(userId, page.id, "redraw", "make him smile")).ok).toBe(true);
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    expect(await checkJobs(bookId)).toHaveLength(1);
    expect(vision.state.bookInputs).toHaveLength(1);
  });

  it("overnight: the check runs after the pictures the batch drew", async () => {
    setEnv({ STORY_REVIEW: "true" });
    const bookId = await newBook();
    await drainQueue();
    expect((await approveStory(userId, bookId, "overnight")).ok).toBe(true);
    await drainQueue();
    const jobs = await db.generationJob.findMany({ where: { bookId }, orderBy: { createdAt: "asc" } });
    const types = jobs.map((j) => j.type);
    expect(types.indexOf("book.batch")).toBeGreaterThan(-1);
    expect(types.lastIndexOf("page.illustrate")).toBeLessThan(types.indexOf("book.check"));
    expect(vision.state.bookInputs).toHaveLength(1);
    expect((await bookOf(bookId)).status).toBe("ready");
  });

  it("refreshed plans get a new key and a fresh check", async () => {
    setEnv({ STORY_REVIEW: "true" });
    const bookId = await newBook();
    await drainQueue();
    const o = (await bookOf(bookId)).outline as Record<string, unknown>;
    await db.book.update({ where: { id: bookId }, data: { outline: { ...o, bookCheckKey: "old", bookCheck: { key: "old", skipped: "earlier plans" } } as Prisma.InputJsonValue } });
    expect((await approveStory(userId, bookId)).ok).toBe(true);
    await runUntil(async () => (await db.generationJob.count({ where: { bookId, type: "book.artdirect", status: "succeeded" } })) > 0);
    const fresh = await outline(bookId);
    expect(fresh.bookCheckKey).toMatch(/^[0-9a-f]{32}$/);
    expect(fresh.bookCheck).toBeNull();
    // The refreshed plans froze each page's lines too.
    expect((await story(bookId)).every((p) => (p.scene as { plan?: { lines: string[] } }).plan?.lines.length)).toBe(true);
    await drainQueue();
    expect(await checkJobs(bookId)).toHaveLength(1);
    expect((await outline(bookId)).bookCheck).toMatchObject({ key: fresh.bookCheckKey, mode: "redraw" });
  });

  it("approval holds the check and its usual redraws, but only when a real checker will run it", async () => {
    setEnv({ STORY_REVIEW: "true" });
    const approveAtGeminiPrices = async (id: string, speed?: string) => {
      setEnv({ IMAGE_PROVIDER: "gemini" });
      try {
        return await approveStory(userId, id, speed);
      } finally {
        delete process.env.IMAGE_PROVIDER;
        resetConfigCache();
      }
    };
    const held = async (id: string) => (await bookOf(id)).estimatedCostUsd! - jobEstimate("book.artdirect");
    const checked = await newBook();
    await drainQueue();
    expect((await approveAtGeminiPrices(checked)).ok).toBe(true);
    // 12 pages and the cover; their checks (17, this checker's at $0.02) and usual redraws (4); then the look at
    // the whole book ($0.20) and ceil(12/8) = 2 redraws with their checks. A picture is $0.0504 at 2K, with up to 6 references.
    const page = 0.0504 + 6 * 0.0017;
    const cents = (n: number) => Math.round(n * 100) / 100;
    expect(await held(checked)).toBeCloseTo(cents(13 * page) + cents(17 * 0.02 + 4 * page) + cents(0.2 + 2 * (page + 0.02)), 9);
    resetProviders({ image: images, vision: new MockVisionProvider(), upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider() });
    const offline = await newBook();
    await drainQueue();
    expect((await approveAtGeminiPrices(offline)).ok).toBe(true);
    expect(await held(offline)).toBeCloseTo(cents(13 * page), 9);
    // The drawings the pages copy are made on their own first, so they are held at the full price even when the pages go overnight.
    setEnv({ SET_PICTURE: "true" });
    for (const speed of ["now", "overnight"] as const) {
      const id = await newBook();
      await drainQueue();
      expect((await approveAtGeminiPrices(id, speed)).ok).toBe(true);
      expect(await held(id)).toBeCloseTo(cents(13 * page * (speed === "overnight" ? 0.5 : 1)) + cents(6 * (0.0336 + 0.0017)), 9);
    }
    // More than 3 people beside the hero: 7 crowded pictures get a fix pass (an edit and a check that costs double).
    setEnv({ SET_PICTURE: "false" });
    resetProviders({ image: images, vision: vision.v, upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider() });
    const family = await newBook();
    await drainQueue();
    await db.book.update({ where: { id: family }, data: { castSnapshot: [{}, {}, {}, {}] } });
    expect((await approveAtGeminiPrices(family)).ok).toBe(true);
    expect((await held(family)) - (await held(checked))).toBeCloseTo(cents(7 * (page + 0.04)), 9);
  }, 20_000);

  it("the check's ceiling covers all its automatic tries", async () => {
    // max(2 x $0.20, $0.20 + one full try of 24,000 out and 40,000 in at Sonnet prices)
    expect(await jobCeilingUsd({ type: "book.check", bookId: null })).toBeCloseTo(0.52, 6);
    expect(jobEstimate("book.check")).toBe(0.2);
  });
});
