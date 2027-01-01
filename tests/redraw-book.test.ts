import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { createChild } from "@/lib/children/service";
import { createAndStartBook, retryBook } from "@/lib/books/service";
import { approveStory } from "@/lib/books/pictures";
import { changeLayout, requestNewArt, requestNewCover, restoreVersion, updatePageText } from "@/lib/books/pages";
import { ADMIN_ONLY, redrawWholeBook, wholeRedrawEstimate, wholeRedrawOf } from "@/lib/books/redraw";
import { getBookProgress } from "@/lib/books/progress";
import { ensurePrintFiles } from "@/lib/books/export";
import { buildBookView } from "@/lib/books/view";
import { plateOf } from "@/lib/books/set";
import { drainQueue } from "@/lib/jobs/runner";
import { maybeFinalizeBook } from "@/lib/jobs/handlers/finalize";
import { artDirectionUsd, bookSpentSoFar, heldUsd } from "@/lib/spending/hold";
import { resetProviders } from "@/lib/providers/registry";
import { resetConfigCache } from "@/lib/config";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { getStorage } from "@/lib/storage";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import type { IllustrationRequest } from "@/lib/providers/image/types";
import type { ArtInputPage, StoryContext } from "@/lib/providers/story/types";
import type { BookCheckInput, VisionProvider } from "@/lib/providers/vision/types";
import type { Outline, Scene } from "@/lib/schemas/story";
import { PermanentProviderError, type ImageData } from "@/lib/providers/types";
import { LOCK_BUSY, SITE_BUSY } from "@/lib/spending/lock";
import { holdSiteLock, makeUser, resetDb } from "./helpers";

const ADMIN = "owner@storystar.test";
const childInput = { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: { colors: ["green"], animals: [], foods: [], activities: ["biking"] }, friends: [] };
const options = { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false };
const ENV = ["ADMIN_EMAILS", "SET_PICTURE", "BOOK_CHECK", "STORY_REVIEW", "IMAGE_PROVIDER", "DAILY_COST_CAP_USD"];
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

/** The offline image service, but drawing real (PNG) pictures, so the whole-book check runs. */
class PngImages extends MockImageProvider {
  reqs: IllustrationRequest[] = [];
  override async generateIllustration(req: IllustrationRequest) {
    this.reqs.push(req);
    return { value: await png(160, Math.max(40, Math.round(160 / req.aspect))), usage: { provider: "mock", costUsd: 0.05 } };
  }
}

/** A checker that passes every page and finds no breaks in the whole book. */
function fakeVision() {
  const books: BookCheckInput[] = [];
  const v: VisionProvider = {
    name: "fake",
    model: "claude-sonnet-5-5",
    async checkPhoto() {
      return { value: { faces: 1, ok: true, problems: [] }, usage: { provider: "fake", costUsd: 0.01 } };
    },
    async checkPage() {
      return { value: { likeness: null, story: { score: 1, missing: [] }, plan: [], ok: true }, usage: { provider: "fake", costUsd: 0.01 } };
    },
    async checkBook(input) {
      books.push(input);
      return { value: { breaks: [], planGaps: [] }, usage: { provider: "fake", costUsd: 0.12 } };
    },
  };
  return { v, books };
}

/** An art director whose new plans are easy to tell apart, and who would change every layout if it could. */
class ReplanStory extends MockStoryProvider {
  inputs: ArtInputPage[][] = [];
  fail = false;
  override async directArt(outline: Outline, pages: ArtInputPage[], ctx: StoryContext) {
    this.inputs.push(pages);
    if (this.fail) throw new PermanentProviderError("The art director declined.");
    const r = await super.directArt(outline, pages, ctx);
    r.value.pages = r.value.pages.map((p) => ({ ...p, scene: { ...p.scene, action: `Replanned page ${p.pageNumber}` }, layout: "spread" as const, textZone: "top" as const }));
    r.value.set = { ...r.value.set!, world: "a replanned world of blue sand" };
    return r;
  }
}

describe("an admin redraws the whole book", () => {
  let adminId: string;
  let childId: string;
  let themeId: string;
  let images: PngImages;
  let vision: ReturnType<typeof fakeVision>;
  let story: ReplanStory;
  beforeEach(async () => {
    await resetDb();
    await syncBuiltInThemes(true);
    setEnv({ ADMIN_EMAILS: ADMIN, SET_PICTURE: "true", BOOK_CHECK: "redraw", STORY_REVIEW: "false" });
    adminId = (await makeUser(ADMIN)).id;
    themeId = (await listThemesForUser(adminId)).find((t) => t.slug === "red-rock-loop")!.id;
    const child = await createChild(adminId, childInput);
    if (!child.ok) throw new Error("child");
    childId = child.id;
    images = new PngImages();
    vision = fakeVision();
    story = new ReplanStory();
    resetProviders({ image: images, vision: vision.v, upscaler: new MockUpscaler(), story, moderation: new MockModerationProvider() });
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

  async function newBook(userId = adminId, kid = childId) {
    const res = await createAndStartBook(userId, { childId: kid, themeId, options });
    if (!res.ok) throw new Error(res.message);
    return res.bookId;
  }
  async function finishedBook(userId = adminId, kid = childId) {
    const id = await newBook(userId, kid);
    await drainQueue();
    expect((await bookOf(id)).status).toBe("ready");
    return id;
  }
  async function runUntil(done: () => Promise<boolean>) {
    for (let i = 0; i < 80 && !(await done()); i++) await drainQueue({ maxJobs: 1 });
  }
  const bookOf = (id: string) => db.book.findUniqueOrThrow({ where: { id } });
  const pagesOf = (id: string) => db.page.findMany({ where: { bookId: id, kind: "story" }, orderBy: { index: "asc" } });
  const jobsOf = (id: string, since?: Date) => db.generationJob.findMany({ where: { bookId: id, ...(since ? { createdAt: { gte: since } } : {}) }, orderBy: { createdAt: "asc" } });
  const artJobs = (id: string) => db.generationJob.count({ where: { bookId: id, type: "book.artdirect" } });
  const outlineOf = async (id: string) => (await bookOf(id)).outline as Record<string, unknown> & { bookCheckKey?: string; bookCheck?: Record<string, unknown> | null; set?: { world: string } };

  it("is refused for anyone who isn't an admin, and nothing happens", async () => {
    const parent = await makeUser("parent@example.com");
    const kid = await createChild(parent.id, childInput);
    if (!kid.ok) throw new Error("child");
    const bookId = await finishedBook(parent.id, kid.id);
    const jobs = (await jobsOf(bookId)).length;
    const before = await pagesOf(bookId);
    expect(await redrawWholeBook(parent.id, bookId, 0)).toEqual({ ok: false, message: ADMIN_ONLY });
    expect((await bookOf(bookId)).status).toBe("ready");
    expect(await jobsOf(bookId)).toHaveLength(jobs);
    expect((await pagesOf(bookId)).map((p) => p.imageStatus)).toEqual(before.map((p) => p.imageStatus));
    // Not even the money lock was taken.
    expect((await db.user.findUniqueOrThrow({ where: { id: parent.id } })).moneyLockUntil).toBeNull();
    // An admin can't redraw a book that isn't theirs.
    expect(await redrawWholeBook(adminId, bookId, 0)).toEqual({ ok: false, message: "Book not found." });
    expect(await jobsOf(bookId)).toHaveLength(jobs);
  });

  it("says the site is busy and starts nothing when it waited too long for its turn at the free budget", async () => {
    const bookId = await finishedBook();
    const jobs = (await jobsOf(bookId)).length;
    const lock = await holdSiteLock();
    try {
      expect(await redrawWholeBook(adminId, bookId, 0)).toEqual({ ok: false, message: SITE_BUSY });
    } finally {
      await lock.release();
    }
    expect((await bookOf(bookId)).status).toBe("ready");
    expect(await jobsOf(bookId)).toHaveLength(jobs);
    expect(wholeRedrawOf(await bookOf(bookId))).toBeNull();
    expect((await db.user.findUniqueOrThrow({ where: { id: adminId } })).moneyLockUntil).toBeNull();
    // Once the site is free again, the same press works.
    expect((await redrawWholeBook(adminId, bookId, 0)).ok).toBe(true);
  });

  it("is refused while the book is being made or any picture of it is being drawn", async () => {
    const bookId = await newBook();
    expect(await redrawWholeBook(adminId, bookId, 0)).toEqual({ ok: false, message: "This book is being made or redrawn right now. It can be redrawn again once it's ready." });
    await drainQueue();
    // A parent's redraw of one page leaves the book ready, but its job is waiting.
    const page = (await pagesOf(bookId))[1];
    expect((await requestNewArt(adminId, page.id, "redraw")).ok).toBe(true);
    expect(await redrawWholeBook(adminId, bookId, 0)).toEqual({ ok: false, message: "A picture in this book is being drawn right now. Try again once it's done." });
    await drainQueue();
    expect((await requestNewCover(adminId, bookId)).ok).toBe(true);
    expect((await redrawWholeBook(adminId, bookId, 0)).ok).toBe(false);
    await drainQueue();
    // A story still waiting for the parent to read it has no pictures to redraw.
    setEnv({ STORY_REVIEW: "true" });
    const review = await newBook();
    await drainQueue();
    expect(await redrawWholeBook(adminId, review, 0)).toEqual({ ok: false, message: "This book's pictures haven't been drawn yet." });
    expect(await artJobs(bookId)).toBe(0);
    expect(await artJobs(review)).toBe(0);
  });

  it("plans every picture again from the current words, keeping every page's words, layout and text position", async () => {
    const bookId = await finishedBook();
    const first = await pagesOf(bookId);
    // The parent changed a layout and some words after the book was made.
    expect((await changeLayout(adminId, first[1].id, "imageTop", "bottom")).ok).toBe(true);
    expect((await updatePageText(adminId, first[2].id, "Teddy rolls down the red trail, faster and faster.")).ok).toBe(true);
    const before = await pagesOf(bookId);
    const old = await outlineOf(bookId);
    story.inputs = [];

    const res = await redrawWholeBook(adminId, bookId, 0);
    expect(res).toEqual({ ok: true, pictures: 13, estimateUsd: wholeRedrawEstimate(12).totalUsd });
    // Clicked: the old set picture record and the old check are gone, and every page waits for its new picture.
    const clicked = await outlineOf(bookId);
    expect(clicked.setPlate).toBeNull();
    expect(clicked.bookCheck).toBeNull();
    expect(wholeRedrawOf(await bookOf(bookId))).toMatchObject({ n: 1, pending: true });
    expect((await pagesOf(bookId)).every((p) => p.imageStatus === "pending")).toBe(true);

    await runUntil(async () => (await db.generationJob.count({ where: { bookId, type: "book.artdirect", status: "succeeded" } })) > 0);
    // The art director read the words as they are now, and nothing of the old plans.
    expect(story.inputs).toHaveLength(1);
    // ...and the layouts and text positions it must keep, so each scene is framed for its page.
    expect(story.inputs[0]).toEqual(before.map((p) => ({ pageNumber: p.storyNumber, text: p.text, layout: p.layout, textZone: p.textZone, fixedLayout: true })));
    const after = await pagesOf(bookId);
    for (const [i, p] of after.entries()) {
      expect(p).toMatchObject({ text: before[i].text, layout: before[i].layout, textZone: before[i].textZone, storyNumber: before[i].storyNumber });
      const scene = p.scene as Scene;
      expect(scene.action).toBe(`Replanned page ${p.storyNumber}`);
      expect(scene.plan?.lines.length).toBeGreaterThan(0);
    }
    expect(after[1]).toMatchObject({ layout: "imageTop", textZone: "bottom" });
    expect(after[2].text).toBe("Teddy rolls down the red trail, faster and faster.");
    const fresh = await outlineOf(bookId);
    expect(fresh.set?.world).toBe("a replanned world of blue sand");
    expect(fresh.artText).toEqual(Object.fromEntries(before.map((p) => [String(p.storyNumber), p.text])));
    expect(fresh.bookCheckKey).toMatch(/^[0-9a-f]{32}$/);
    expect(fresh.bookCheckKey).not.toBe(old.bookCheckKey);
    expect(fresh.bookCheckKey).not.toBe(clicked.bookCheckKey);
    expect(fresh.bookCheck).toBeNull();
    expect(fresh.setPlate).toBeNull();

    await drainQueue();
    const done = await pagesOf(bookId);
    expect(done.map((p) => [p.text, p.layout, p.textZone])).toEqual(before.map((p) => [p.text, p.layout, p.textZone]));
    expect((await bookOf(bookId)).status).toBe("ready");
  });

  it("queues the art direction, then the set picture, then every page and the cover, one job each and never overnight", async () => {
    const bookId = await finishedBook();
    // Even a book made overnight is redrawn "now".
    const b = await bookOf(bookId);
    await db.book.update({ where: { id: bookId }, data: { options: { ...(b.options as object), pictureSpeed: "overnight" } as Prisma.InputJsonValue } });
    const since = new Date();
    const drawn = images.reqs.length;
    expect((await redrawWholeBook(adminId, bookId, 0)).ok).toBe(true);
    // The book shows the normal picture progress.
    let progress = await getBookProgress(bookId, 12);
    expect(progress.phase).toBe("pictures");
    expect(progress.illustrations).toEqual({ done: 0, failed: 0, total: 12 });
    expect(progress.steps[2]).toMatchObject({ state: "working", detail: "Planning each picture from your story..." });
    await drainQueue({ maxJobs: 1 });
    expect((await getBookProgress(bookId, 12)).steps[2].detail).toBe("Painting the places, clothes and characters every page will match");

    // The pages finish before the cover: the book waits for its new cover, then for the check.
    await runUntil(async () => (await db.page.count({ where: { bookId, kind: "story", imageStatus: "pending" } })) === 0);
    expect((await bookOf(bookId)).status).toBe("generating");
    expect(await db.generationJob.count({ where: { bookId, type: "book.check", createdAt: { gte: since } } })).toBe(0);
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    progress = await getBookProgress(bookId, 12);
    expect(progress.percent).toBe(100);

    const jobs = await jobsOf(bookId, since);
    expect(jobs.map((j) => j.type)).toEqual(["book.artdirect", "book.set", ...Array(12).fill("page.illustrate"), "book.cover", "book.check"]);
    expect(jobs.every((j) => j.status === "succeeded")).toBe(true);
    expect(jobs[0].payload).toEqual({ whole: true });
    const pages = await pagesOf(bookId);
    expect(jobs.filter((j) => j.type === "page.illustrate").map((j) => j.payload)).toEqual(pages.map((p) => ({ pageId: p.id, redraw: true, whole: true })));
    expect(jobs.find((j) => j.type === "book.cover")!.payload).toEqual({ redraw: true });
    // The check was queued by the new cover's job, once the cover was saved.
    const cover = jobs.find((j) => j.type === "book.cover")!;
    expect(jobs.at(-1)!.createdAt.getTime()).toBeGreaterThanOrEqual(cover.startedAt!.getTime());
    // The set picture first, then 12 pages and the cover: no overnight batch.
    const redrawn = images.reqs.slice(drawn);
    expect(redrawn[0].kind).toBe("set");
    expect(redrawn.slice(1).map((r) => r.label)).toEqual([...pages.map((p) => `Page ${p.storyNumber}`), "Cover"]);
    expect(redrawn.slice(1).every((r) => r.set?.plate)).toBe(true);
    expect(await db.generationJob.count({ where: { bookId, type: { in: ["book.batch", "book.batch.poll"] } } })).toBe(0);
  });

  it("keeps every old picture in its page's history, draws a new cover, and runs the whole-book check like a new book", async () => {
    const bookId = await finishedBook();
    const before = await pagesOf(bookId);
    const oldCover = (await bookOf(bookId)).coverImageKey!;
    const oldPlate = plateOf(await bookOf(bookId));
    expect(vision.books).toHaveLength(1);
    expect((await redrawWholeBook(adminId, bookId, 0)).ok).toBe(true);
    await drainQueue();

    const book = await bookOf(bookId);
    expect(book.status).toBe("ready");
    expect(wholeRedrawOf(book)).toMatchObject({ n: 1, pending: false });
    const after = await pagesOf(bookId);
    for (const [i, p] of after.entries()) {
      expect(p.imageStatus).toBe("ready");
      expect(p.imageKey).not.toBe(before[i].imageKey);
      const v = await db.pageVersion.findFirst({ where: { pageId: p.id, note: "Whole book redraw" } });
      expect(v).toMatchObject({ imageKey: before[i].imageKey, version: before[i].version, text: before[i].text });
      expect(await getStorage().exists(before[i].imageKey!)).toBe(true);
    }
    // Any page can go back to its old picture, exactly like after a single redraw.
    const v = (await db.pageVersion.findFirst({ where: { pageId: after[4].id, note: "Whole book redraw" } }))!;
    expect((await restoreVersion(adminId, after[4].id, v.id)).ok).toBe(true);
    expect((await pagesOf(bookId))[4].imageKey).toBe(before[4].imageKey);
    // A new cover (a new file) and a new set picture.
    expect(book.coverImageKey).not.toBe(oldCover);
    expect(plateOf(book)).toMatchObject({ placeId: "main" });
    expect(plateOf(book)).not.toEqual(oldPlate);
    // The look at the whole book ran again, for the new plans.
    expect(vision.books).toHaveLength(2);
    const o = book.outline as { bookCheckKey: string; bookCheck: Record<string, unknown> };
    expect(o.bookCheck).toMatchObject({ key: o.bookCheckKey, mode: "redraw", redrawn: [], flagged: [] });
  });

  it("can't be ordered while it is redrawn, and its old print files are stale afterwards", async () => {
    const bookId = await finishedBook();
    const key = (await buildBookView((await db.book.findUniqueOrThrow({ where: { id: bookId }, include: { pages: true } })))).contentKey;
    expect((await redrawWholeBook(adminId, bookId, 0)).ok).toBe(true);
    expect(await ensurePrintFiles(adminId, bookId)).toEqual({ state: "failed", message: "The book isn't finished yet." });
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    const fresh = (await buildBookView((await db.book.findUniqueOrThrow({ where: { id: bookId }, include: { pages: true } })))).contentKey;
    expect(fresh).not.toBe(key);
  });

  it("if the plans can't be made again, every page is still redrawn from the plans the book has", async () => {
    const bookId = await finishedBook();
    const before = await pagesOf(bookId);
    story.fail = true;
    expect((await redrawWholeBook(adminId, bookId, 0)).ok).toBe(true);
    await drainQueue();
    const book = await bookOf(bookId);
    expect(book.status).toBe("ready");
    const after = await pagesOf(bookId);
    expect(after.map((p) => [p.layout, p.textZone, p.scene])).toEqual(before.map((p) => [p.layout, p.textZone, p.scene]));
    expect(after.every((p, i) => p.imageKey !== before[i].imageKey)).toBe(true);
    expect(await db.pageVersion.count({ where: { page: { bookId }, note: "Whole book redraw" } })).toBe(12);
    // The set picture was drawn again, and the whole book was looked at once more.
    expect((await db.generationJob.findMany({ where: { bookId, type: "book.set" } })).map((j) => j.status)).toEqual(["succeeded", "succeeded"]);
    expect(vision.books).toHaveLength(2);
    expect((book.outline as { bookCheck?: { mode?: string } }).bookCheck?.mode).toBe("redraw");
  });

  it("Try again after the plans gave up finishes the book again, with no new plans to pay for and no stuck book", async () => {
    const bookId = await finishedBook();
    story.fail = true;
    expect((await redrawWholeBook(adminId, bookId, 0)).ok).toBe(true);
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    expect((await db.generationJob.findMany({ where: { bookId, status: "failed" } })).map((j) => j.type)).toEqual(["book.artdirect"]);
    // The failed job shows "Try again" on the finished book. Pressing it must not re-plan pictures that
    // are already drawn, nor leave the book "generating" with nothing queued.
    story.fail = false;
    story.inputs = [];
    const scenes = (await pagesOf(bookId)).map((p) => p.scene);
    const key = (await outlineOf(bookId)).bookCheckKey;
    expect((await retryBook(adminId, bookId)).ok).toBe(true);
    expect((await bookOf(bookId)).status).toBe("generating");
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    expect(story.inputs).toHaveLength(0);
    expect((await pagesOf(bookId)).map((p) => p.scene)).toEqual(scenes);
    expect((await outlineOf(bookId)).bookCheckKey).toBe(key);
    expect(await db.generationJob.count({ where: { bookId, status: { in: ["failed", "queued", "running"] } } })).toBe(0);
  });

  it("a cover job that has saved its picture never makes the last page wait for it; a whole redraw waits only until its new cover is saved", async () => {
    const bookId = await finishedBook();
    const book = await bookOf(bookId);
    // A new book whose cover job saved its picture and is still "running" (it calls finalize itself next)
    // while the last page finishes: the page's finalize makes the book ready.
    await db.book.update({ where: { id: bookId }, data: { status: "generating" } });
    const running = await db.generationJob.create({ data: { type: "book.cover", payload: {}, userId: adminId, bookId, status: "running" } });
    expect(await maybeFinalizeBook(bookId)).toBe(true);
    expect((await bookOf(bookId)).status).toBe("ready");

    // A whole redraw still showing the cover it started with waits for its cover job...
    const o = book.outline as Record<string, unknown>;
    await db.book.update({ where: { id: bookId }, data: { status: "generating", outline: { ...o, wholeRedraw: { n: 1, at: "", pending: false, oldCover: book.coverImageKey } } as Prisma.InputJsonValue } });
    expect(await maybeFinalizeBook(bookId)).toBe(false);
    expect(await maybeFinalizeBook(bookId, { coverJobId: running.id })).toBe(true);
    await db.book.update({ where: { id: bookId }, data: { status: "generating" } });
    // ...and not once the new cover is saved, even while that job is still running.
    await db.book.update({ where: { id: bookId }, data: { coverImageKey: `${book.coverImageKey}-new` } });
    expect(await maybeFinalizeBook(bookId)).toBe(true);
    // A cover job that gives up (no longer running) never holds the book either.
    await db.book.update({ where: { id: bookId }, data: { status: "generating", coverImageKey: book.coverImageKey } });
    await db.generationJob.update({ where: { id: running.id }, data: { status: "failed" } });
    expect(await maybeFinalizeBook(bookId)).toBe(true);
  });

  it("checks the whole redraw's estimate up front, refuses it over budget, and holds it while it runs", async () => {
    const bookId = await finishedBook();
    const atGeminiPrices = async <T,>(fn: () => Promise<T>) => {
      setEnv({ IMAGE_PROVIDER: "gemini" });
      try {
        return await fn();
      } finally {
        delete process.env.IMAGE_PROVIDER;
        resetConfigCache();
      }
    };
    const estimate = await atGeminiPrices(async () => wholeRedrawEstimate(12));
    // The new plans, 13 pictures, their checks and usual redraws, the 6 drawings a usual book's pages copy, and the look at the whole book.
    // At the site's 2K: $0.0504 a picture and up to 6 reference pictures at $0.0017. Those 6 are 1K, each with a check.
    const page = 0.0504 + 6 * 0.0017;
    const cents = (n: number) => Math.round(n * 100) / 100;
    expect(estimate.lines.map((l) => l.usd)).toEqual([cents(artDirectionUsd(12)), cents(13 * page), 0, cents(17 * 0.02 + 4 * page), cents(6 * (0.0336 + 0.0017 + 0.02)), cents(0.2 + 2 * (page + 0.02))]);
    expect(estimate.totalUsd).toBeGreaterThan(2);
    // A big family's book also has crowded pages to mend and longer picture plans.
    const family = await atGeminiPrices(async () => wholeRedrawEstimate(12, 9));
    expect(family.lines.some((l) => /^Family fix passes/.test(l.label))).toBe(true);
    expect(family.totalUsd).toBeGreaterThan(estimate.totalUsd + 0.5);

    // Over today's budget (admins are held to it here): refused with a plain message, and nothing changes.
    setEnv({ DAILY_COST_CAP_USD: "2" });
    const refused = await atGeminiPrices(() => redrawWholeBook(adminId, bookId, 0));
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.message).toMatch(/^Redrawing this book needs about \$\d+\.\d\d, which would go over today's generation budget of \$2\.00 \(\$\d+\.\d\d spent or set aside today\)\. Try again tomorrow, or raise DAILY_COST_CAP_USD\.$/);
    expect((await bookOf(bookId)).status).toBe("ready");
    expect(await artJobs(bookId)).toBe(0);
    expect((await pagesOf(bookId)).every((p) => p.imageStatus === "ready")).toBe(true);

    // Room for it: the book holds what it has spent plus the whole redraw while it runs.
    setEnv({ DAILY_COST_CAP_USD: "50" });
    const spent = await bookSpentSoFar(bookId);
    expect(await atGeminiPrices(() => redrawWholeBook(adminId, bookId, 0))).toEqual({ ok: true, pictures: 13, estimateUsd: estimate.totalUsd });
    expect((await bookOf(bookId)).estimatedCostUsd).toBeCloseTo(spent + estimate.totalUsd, 9);
    expect(await heldUsd(adminId)).toBeCloseTo(estimate.totalUsd, 6);
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    expect(await heldUsd(adminId)).toBe(0);
  });

  it("holds a big family's whole redraw with its crowded pages", async () => {
    const bookId = await finishedBook();
    await db.book.update({ where: { id: bookId }, data: { castSnapshot: [{}, {}, {}, {}, {}] } });
    setEnv({ DAILY_COST_CAP_USD: "50", IMAGE_PROVIDER: "gemini" });
    try {
      const family = wholeRedrawEstimate(12, 5).totalUsd;
      expect(family).toBeGreaterThan(wholeRedrawEstimate(12).totalUsd + 0.5);
      const spent = await bookSpentSoFar(bookId);
      expect(await redrawWholeBook(adminId, bookId, 0)).toEqual({ ok: true, pictures: 13, estimateUsd: family });
      expect((await bookOf(bookId)).estimatedCostUsd).toBeCloseTo(spent + family, 9);
    } finally {
      delete process.env.IMAGE_PROVIDER;
      resetConfigCache();
    }
  });

  it("starts at most one whole redraw for a double click or a retried request", async () => {
    const bookId = await finishedBook();
    const [a, b] = await Promise.all([redrawWholeBook(adminId, bookId, 0), redrawWholeBook(adminId, bookId, 0)]);
    expect([a, b].filter((r) => r.ok)).toHaveLength(1);
    const loser = (a.ok ? b : a) as { ok: false; message: string };
    expect([LOCK_BUSY, "This book is being made or redrawn right now. It can be redrawn again once it's ready."]).toContain(loser.message);
    expect(await artJobs(bookId)).toBe(1);
    // The same request again, while it runs and after it is done: still one.
    expect((await redrawWholeBook(adminId, bookId, 0)).ok).toBe(false);
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    expect(await redrawWholeBook(adminId, bookId, 0)).toEqual({ ok: false, message: "This book is already being redrawn, or was just redrawn. Refresh the page to see where it is." });
    expect(await artJobs(bookId)).toBe(1);
    expect(await db.pageVersion.count({ where: { page: { bookId }, note: "Whole book redraw" } })).toBe(12);
    // A new request from the refreshed page (which shows one redraw so far) starts the next one.
    expect((await redrawWholeBook(adminId, bookId, 1)).ok).toBe(true);
    expect(wholeRedrawOf(await bookOf(bookId))).toMatchObject({ n: 2, pending: true });
    expect(await artJobs(bookId)).toBe(2);
  });

  it("a story approved after review is unaffected: its pictures start as before", async () => {
    setEnv({ STORY_REVIEW: "true" });
    const bookId = await newBook();
    await drainQueue();
    expect((await approveStory(adminId, bookId)).ok).toBe(true);
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    expect(wholeRedrawOf(await bookOf(bookId))).toBeNull();
    expect((await db.generationJob.findMany({ where: { bookId, type: "page.illustrate" } })).every((j) => !(j.payload as { redraw?: boolean }).redraw)).toBe(true);
  });
});
