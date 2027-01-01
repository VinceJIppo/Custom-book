import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CAR_ASK } from "@/lib/books/car";
import sharp from "sharp";
import { db } from "@/lib/db";
import { createChild, createGrownUp, deleteChildEverything } from "@/lib/children/service";
import { getStorage, keys } from "@/lib/storage";
import { createAndStartBook } from "@/lib/books/service";
import { approveStory } from "@/lib/books/pictures";
import { requestNewArt, updatePageText } from "@/lib/books/pages";
import { drainQueue } from "@/lib/jobs/runner";
import { resetProviders } from "@/lib/providers/registry";
import { resetConfigCache } from "@/lib/config";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import { GeminiImageProvider, GEMINI_BASE } from "@/lib/providers/gemini/image";
import { buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import { getTrim, illustrationTargetPx } from "@/lib/print/geometry";
import { PermanentProviderError, type ImageData } from "@/lib/providers/types";
import type { BatchItem, BatchResult, BatchState, IllustrationRequest } from "@/lib/providers/image/types";
import type { PageCheckInput, VisionProvider } from "@/lib/providers/vision/types";
import { getBookProgress } from "@/lib/books/progress";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { emailsWhenPicturesDone } from "@/lib/books/notify";
import { makeUser, resetDb } from "./helpers";

const childInput = {
  firstName: "Theodore",
  nickname: "Teddy",
  age: 5,
  pronouns: "he",
  favorites: { colors: ["green"], animals: ["otters"], foods: ["pancakes"], activities: ["building forts"] },
  friends: [],
};
const options = { length: 12, readingLevel: "4-6", style: "bold-comic", trimSize: "square-8.5", includePet: false, includeFriend: false };

function setEnv(vars: Record<string, string>) {
  Object.assign(process.env, vars);
  resetConfigCache();
}

/** Mock pictures, plus a batch queue whose behavior each test controls. */
class FakeBatchImages extends MockImageProvider {
  singles = 0;
  submitted: BatchItem[][] = [];
  polls = 0;
  states: BatchState[] = ["succeeded"];
  failKeys = new Set<string>();
  refuse = false;
  override async generateIllustration(req: IllustrationRequest) {
    this.singles++;
    return super.generateIllustration(req);
  }
  override async submitIllustrationBatch(items: BatchItem[]) {
    if (this.refuse) throw new PermanentProviderError("model has no batch mode");
    this.submitted.push(items);
    return [`batches/fake-${this.submitted.length}`];
  }
  override async getIllustrationBatch(): Promise<{ state: BatchState; results?: BatchResult[] }> {
    const state = this.states[Math.min(this.polls++, this.states.length - 1)];
    if (state !== "succeeded") return { state };
    const results: BatchResult[] = [];
    for (const it of this.submitted.at(-1) ?? []) {
      if (this.failKeys.has(it.key)) results.push({ key: it.key, error: "blocked" });
      else {
        const img = await super.generateIllustration(it.req);
        results.push({ key: it.key, image: { value: img.value, usage: { provider: "fake", costUsd: 0.025, imageCalls: 1 } } });
      }
    }
    return { state, results };
  }
}

/** The offline writer, with a prop the story's problem depends on in its one place. */
class PropStory extends MockStoryProvider {
  override async generatePages(...args: Parameters<MockStoryProvider["generatePages"]>) {
    const r = await super.generatePages(...args);
    r.value.set = { ...r.value.set!, props: [{ name: "the round rock", look: "a smooth round rust-red boulder as tall as the handlebars", place: "main", fromPage: 1, untilPage: 0 }] };
    return r;
  }
}

function failingVision(): VisionProvider & { checks: number } {
  const v = {
    name: "fake",
    model: "fake-vision",
    checks: 0,
    async checkPhoto() {
      return { value: { faces: 1, ok: true, problems: [] }, usage: { provider: "fake", costUsd: 0 } };
    },
    async checkPage() {
      v.checks++;
      return { value: { likeness: null, story: { score: 0.2, missing: ["the hat"] }, ok: false }, usage: { provider: "fake", costUsd: 0.01 } };
    },
  };
  return v;
}

describe("cost savers", () => {
  let userId: string;
  let themeId: string;
  let childId: string;
  let images: FakeBatchImages;
  beforeEach(async () => {
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
    themeId = (await listThemesForUser(userId)).find((t) => t.slug === "superhero-squad")!.id;
    const child = await createChild(userId, childInput);
    if (!child.ok) throw new Error("child");
    childId = child.id;
    images = new FakeBatchImages();
    resetProviders({ image: images, upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider() });
    setEnv({ STORY_REVIEW: "true" });
  });
  afterEach(() => {
    setEnv({ STORY_REVIEW: "false", PICTURE_CHECK: "redraw", SET_PICTURE: "false" });
    resetProviders();
  });

  /** Runs queued jobs one at a time until `done`. */
  async function runUntil(done: () => Promise<boolean>) {
    for (let i = 0; i < 30 && !(await done()); i++) await drainQueue({ maxJobs: 1 });
  }

  async function newBook(extra: Record<string, unknown> = {}) {
    const res = await createAndStartBook(userId, { childId, themeId, options: { ...options, ...extra } });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();
    return res.bookId;
  }
  const jobsOf = (bookId: string, type: string) => db.generationJob.findMany({ where: { bookId, type } });

  it("stops after the words for the parent to review: no pictures are drawn or paid for", async () => {
    const bookId = await newBook();
    const book = await db.book.findUniqueOrThrow({ where: { id: bookId }, include: { pages: true } });
    expect(book.status).toBe("story_review");
    expect(await jobsOf(bookId, "page.illustrate")).toHaveLength(0);
    // The progress panel shows the story steps, all done, and the parent got an email.
    const progress = await getBookProgress(bookId, 12);
    expect(progress.phase).toBe("story");
    expect(progress.steps.at(-1)).toMatchObject({ label: "Ready for you to read", state: "done" });
    expect(new MockEmailProvider().lastTo("test@example.com")?.subject).toMatch(/Your story is ready to read/);
    expect(await jobsOf(bookId, "book.cover")).toHaveLength(0);
    expect(images.singles).toBe(0);

    // Edits during review are free and are what gets drawn.
    const first = book.pages.find((p) => p.storyNumber === 1)!;
    expect((await updatePageText(userId, first.id, "Teddy found a tiny red hat.")).ok).toBe(true);

    const other = await makeUser("other@example.com");
    expect((await approveStory(other.id, bookId)).ok).toBe(false);
    const readyEmails = () => new MockEmailProvider().sent.filter((m) => m.to === "test@example.com" && /^Ready to read/.test(m.subject)).length;
    const before = readyEmails();
    expect(await approveStory(userId, bookId, "now")).toEqual({ ok: true, mode: "now" });
    expect((await approveStory(userId, bookId)).ok).toBe(false); // only once
    await drainQueue();
    const done = await db.book.findUniqueOrThrow({ where: { id: bookId }, include: { pages: true } });
    expect(done.status).toBe("ready");
    // Right-away pictures send the "Ready to read" email too, so nobody has to wait on the page.
    expect(readyEmails()).toBe(before + 1);
    expect(done.pages.find((p) => p.id === first.id)?.text).toBe("Teddy found a tiny red hat.");
    expect(images.singles).toBe(13); // 12 pages + cover, once each
    // Redrawing one page afterwards sends nothing more.
    expect((await requestNewArt(userId, first.id, "redraw")).ok).toBe(true);
    await drainQueue();
    expect(images.singles).toBe(14);
    expect(readyEmails()).toBe(before + 1);
  });

  it("emails when the pictures are done for every book a parent starts, but not an admin's whole-book redraw or the local account", () => {
    expect(emailsWhenPicturesDone({ outline: null }, "parent@example.com")).toBe(true);
    expect(emailsWhenPicturesDone({ outline: { spine: {} } }, "parent@example.com")).toBe(true);
    expect(emailsWhenPicturesDone({ outline: { wholeRedraw: { n: 1, at: "2026-12-01T00:00:00Z", pending: false } } }, "parent@example.com")).toBe(false);
    expect(emailsWhenPicturesDone({ outline: null }, "you@storystar.local")).toBe(false);
  });

  it("overnight: one batch for every picture, finished by the normal picture step without redrawing", async () => {
    const bookId = await newBook({ pictureSpeed: "overnight" });
    expect(await approveStory(userId, bookId)).toEqual({ ok: true, mode: "overnight" });
    await drainQueue();
    expect(images.submitted).toHaveLength(1);
    expect(images.submitted[0].map((i) => i.key)).toContain("cover");
    expect(images.submitted[0]).toHaveLength(13);
    expect(images.singles).toBe(0);
    const book = await db.book.findUniqueOrThrow({ where: { id: bookId }, include: { pages: true } });
    expect(book.status).toBe("ready");
    expect(book.coverImageKey).toBeTruthy();
    expect(book.pages.filter((p) => p.kind === "story").every((p) => p.imageStatus === "ready" && p.imageKey)).toBe(true);
    const pageJobs = await jobsOf(bookId, "page.illustrate");
    expect(pageJobs.every((j) => (j.payload as { predrawnKey?: string }).predrawnKey)).toBe(true);
    // The batch is charged once, when it is collected (13 pictures at the batch price) ...
    const polls = await jobsOf(bookId, "book.batch.poll");
    expect(polls).toHaveLength(1);
    expect(polls[0].costUsd).toBeCloseTo(13 * 0.025, 9);
    expect((await db.spendLog.aggregate({ where: { userId }, _sum: { costUsd: true } }))._sum.costUsd).toBeCloseTo(13 * 0.025, 9);
    // ... and each picture job only counts its draw, so nothing is charged twice.
    expect(pageJobs.every((j) => j.costUsd === 0 && (j.usage as { imageCalls?: number }).imageCalls === 1)).toBe(true);
  });

  it("overnight: a finished batch is still charged when the child is deleted before its pictures are saved", async () => {
    const bookId = await newBook({ pictureSpeed: "overnight" });
    await approveStory(userId, bookId);
    // The batch is sent, then collected: the picture jobs are queued but haven't run.
    await runUntil(async () => (await jobsOf(bookId, "page.illustrate")).length > 0);
    expect(await db.generationJob.count({ where: { bookId, type: "page.illustrate", status: "queued" } })).toBe(12);
    expect((await deleteChildEverything(userId, childId)).ok).toBe(true);
    await drainQueue();
    expect((await db.spendLog.aggregate({ where: { userId }, _sum: { costUsd: true } }))._sum.costUsd).toBeCloseTo(13 * 0.025, 9);
    expect(await getStorage().deletePrefix(keys.childPrefix(userId, childId))).toBe(0);
  });

  it("overnight: a batch that finished but was never collected is charged when the child is deleted", async () => {
    const bookId = await newBook({ pictureSpeed: "overnight" });
    await approveStory(userId, bookId);
    // Only the batch is sent; the check that would collect it is still queued.
    await runUntil(async () => (await db.generationJob.count({ where: { bookId, type: "book.batch.poll" } })) > 0);
    expect(await db.generationJob.count({ where: { bookId, type: "book.batch.poll", status: "queued" } })).toBe(1);
    expect((await deleteChildEverything(userId, childId)).ok).toBe(true);
    await drainQueue();
    expect((await db.spendLog.aggregate({ where: { userId }, _sum: { costUsd: true } }))._sum.costUsd).toBeCloseTo(13 * 0.025, 9);
    expect(images.polls).toBe(1); // checked once, by the delete
  });

  it("overnight: a collection that fails after the batch is charged is tried again without charging it twice", async () => {
    const bookId = await newBook({ pictureSpeed: "overnight" });
    await approveStory(userId, bookId);
    await runUntil(async () => (await db.generationJob.count({ where: { bookId, type: "book.batch.poll" } })) > 0);
    // Storing the first collected picture fails once: the batch was already paid for.
    const storage = getStorage();
    const put = storage.put.bind(storage);
    let failed = 0;
    const spy = vi.spyOn(storage, "put").mockImplementation(async (key, ...rest) => {
      if (key.includes("/batch/") && !failed++) throw new Error("storage unavailable");
      return put(key, ...rest);
    });
    await drainQueue({ maxJobs: 1 });
    const poll = (await jobsOf(bookId, "book.batch.poll"))[0];
    expect(poll.status).toBe("queued");
    expect(poll.costUsd).toBeCloseTo(13 * 0.025, 9);
    const spent = async () => (await db.spendLog.aggregate({ where: { userId }, _sum: { costUsd: true } }))._sum.costUsd;
    expect(await spent()).toBeCloseTo(13 * 0.025, 9);
    // The retry collects the pictures and hands them on, charging nothing more.
    spy.mockRestore();
    await db.generationJob.updateMany({ where: { status: "queued" }, data: { runAfter: new Date(0) } });
    await drainQueue();
    expect((await jobsOf(bookId, "book.batch.poll"))[0]).toMatchObject({ status: "succeeded" });
    expect((await jobsOf(bookId, "book.batch.poll"))[0].costUsd).toBeCloseTo(13 * 0.025, 9);
    expect(await spent()).toBeCloseTo(13 * 0.025, 9);
    expect(images.singles).toBe(0);
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("ready");
  });

  it("overnight: checks back until the batch is done, and draws anything it missed the normal way", async () => {
    images.states = ["pending", "running", "succeeded"];
    const bookId = await newBook({ pictureSpeed: "overnight" });
    const page3 = (await db.page.findFirstOrThrow({ where: { bookId, storyNumber: 3 } })).id;
    images.failKeys.add(page3);
    await approveStory(userId, bookId);
    await drainQueue();
    expect(images.polls).toBe(3);
    expect(await jobsOf(bookId, "book.batch.poll")).toHaveLength(3);
    expect(images.singles).toBe(1); // only page 3, at the normal price
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("ready");
  });

  it("overnight: if the batch service refuses, the pictures are drawn right away instead", async () => {
    images.refuse = true;
    const bookId = await newBook({ pictureSpeed: "overnight" });
    await approveStory(userId, bookId);
    await drainQueue();
    expect(images.singles).toBe(13);
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("ready");
  });

  it("a picture check that fails after paid tries keeps the picture unchecked, and its cost is charged with the picture", async () => {
    setEnv({ PICTURE_CHECK: "flag", STORY_REVIEW: "false" });
    // A raster mock so the check runs (SVG mock art is never checked).
    images.generateIllustration = async (req) => {
      const w = 200;
      const h = Math.round(200 / req.aspect);
      const data = await sharp({ create: { width: w, height: h, channels: 3, background: "#abcdef" } }).png().toBuffer();
      return { value: { data, mimeType: "image/png", width: w, height: h }, usage: { provider: "fake", costUsd: 0.05, imageCalls: 1 } };
    };
    const vision = failingVision();
    vision.checkPage = async () => {
      vision.checks++;
      throw Object.assign(new Error("checkPage failed after 3 attempts"), { usage: { provider: "anthropic", costUsd: 0.04, attempts: 3 } });
    };
    resetProviders({ image: images, vision, upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider() });
    const bookId = await newBook();
    const pages = await db.page.findMany({ where: { bookId, kind: "story" } });
    expect(pages.every((p) => p.imageStatus === "flagged")).toBe(true);
    expect(pages[0].qaIssues).toEqual(["Not checked: the picture check was unavailable"]);
    expect(vision.checks).toBe(13);
    const pictureJobs = await db.generationJob.findMany({ where: { bookId, type: { in: ["page.illustrate", "book.cover"] } } });
    expect(pictureJobs).toHaveLength(13);
    expect(pictureJobs.every((j) => Math.abs(j.costUsd - 0.09) < 1e-9)).toBe(true);
    expect((await db.spendLog.aggregate({ where: { userId }, _sum: { costUsd: true } }))._sum.costUsd).toBeCloseTo(13 * 0.09, 9);
  });

  it("flag mode: a failed picture check keeps the picture and flags it, with no automatic redraw", async () => {
    setEnv({ PICTURE_CHECK: "flag", STORY_REVIEW: "false" });
    // A raster mock so the check runs (SVG mock art is never checked).
    const png = async (req: IllustrationRequest): Promise<ImageData> => {
      images.singles++;
      const w = 200;
      const h = Math.round(200 / req.aspect);
      return { data: await sharp({ create: { width: w, height: h, channels: 3, background: "#abcdef" } }).png().toBuffer(), mimeType: "image/png", width: w, height: h };
    };
    images.generateIllustration = async (req) => ({ value: await png(req), usage: { provider: "fake", costUsd: 0.05, imageCalls: 1 } });
    const vision = failingVision();
    resetProviders({ image: images, vision, upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider() });
    const bookId = await newBook();
    const pages = await db.page.findMany({ where: { bookId, kind: "story" } });
    expect(pages.every((p) => p.imageStatus === "flagged")).toBe(true);
    expect(pages[0].qaIssues).toEqual(["Story: the hat"]);
    expect(images.singles).toBe(13);
    expect(vision.checks).toBe(13);
  });

  it("flag mode: a car with the baby's seat the wrong way round is drawn once more at once, and only that page", async () => {
    setEnv({ PICTURE_CHECK: "flag", STORY_REVIEW: "false" });
    const fixes: string[] = [];
    images.generateIllustration = async (req) => {
      images.singles++;
      if (req.note) fixes.push(req.note);
      const w = 200;
      const h = Math.round(200 / req.aspect);
      const data = await sharp({ create: { width: w, height: h, channels: 3, background: "#abcdef" } }).png().toBuffer();
      return { value: { data, mimeType: "image/png", width: w, height: h }, usage: { provider: "fake", costUsd: 0.05, imageCalls: 1 } };
    };
    const vision = failingVision();
    const seen = new Map<string, number>();
    vision.checkPage = async (input: PageCheckInput) => {
      const times = (seen.get(input.pageText) ?? 0) + 1;
      seen.set(input.pageText, times);
      const asked = (input.ask ?? []).map((question) => ({ question, how: "the feet point to the driver", answer: question === CAR_ASK && input.pageText.includes("buckled you into your car seat") && times === 1 ? ("no" as const) : ("yes" as const) }));
      const wrong = input.pageText.includes("whole row of empty hooks") ? ["the green hat"] : [];
      return { value: { likeness: null, story: { score: wrong.length ? 0.4 : 1, missing: wrong }, asked, ok: !wrong.length && asked.every((a) => a.answer === "yes") }, usage: { provider: "fake", costUsd: 0.01 } };
    };
    resetProviders({ image: images, vision, upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider() });
    const baby = await createChild(userId, { ...childInput, firstName: "Rosie", nickname: undefined, age: 0, newborn: true, babyLook: { hairAmount: "fuzz", hairColor: "brown", eyeColor: "brown", skinTone: "fair" }, pronouns: "she" });
    const mama = await createGrownUp(userId, { firstName: "Jess", nickname: "Mama", relationship: "Mom", pronouns: "she", about: "Laughs easily", look: "shoulder-length black curls, a plum coat" });
    if (!baby.ok || !mama.ok) throw new Error("family");
    const hat = (await listThemesForUser(userId)).find((t) => t.slug === "littlest-hat")!.id;
    const res = await createAndStartBook(userId, { childId: baby.id, themeId: hat, options: { ...options, length: 20, readingLevel: "2-4", style: "painted-whimsy", starterId: "littlest-hat", cast: [{ profileId: mama.id }] } });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();
    const pages = await db.page.findMany({ where: { bookId: res.bookId, kind: "story" }, orderBy: { storyNumber: "asc" } });
    const draws = pages.map((p) => seen.get(p.text));
    expect(draws[2]).toBe(2);
    expect(draws.filter((n) => n === 2)).toHaveLength(1);
    expect(pages[2]).toMatchObject({ imageStatus: "ready" });
    expect(fixes).toEqual([expect.stringContaining(CAR_ASK)]);
    // Anything else the check finds is still only flagged, for the parent to decide.
    expect(pages[19]).toMatchObject({ imageStatus: "flagged", qaIssues: ["Story: the green hat"] });
  });
});

describe("the set picture's check", () => {
  let userId: string;
  let childId: string;
  let themeId: string;
  beforeEach(async () => {
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
    themeId = (await listThemesForUser(userId)).find((t) => t.slug === "superhero-squad")!.id;
    const child = await createChild(userId, childInput);
    if (!child.ok) throw new Error("child");
    childId = child.id;
    setEnv({ PICTURE_CHECK: "flag", STORY_REVIEW: "false", SET_PICTURE: "true" });
  });
  afterEach(() => {
    setEnv({ STORY_REVIEW: "false", PICTURE_CHECK: "redraw", SET_PICTURE: "false" });
    resetProviders();
  });

  it("in flag mode a failing set picture is redrawn exactly once and pages are not; every check holds the picture to the set and the parent's note", async () => {
    const images = new FakeBatchImages();
    const drawn: string[] = [];
    const setDraws: IllustrationRequest[] = [];
    // A raster mock so the checks run (SVG mock art is never checked).
    images.generateIllustration = async (req) => {
      drawn.push(req.kind ?? "page");
      if (req.kind === "set") setDraws.push(req);
      const w = 200;
      const h = Math.round(200 / req.aspect);
      return { value: { data: await sharp({ create: { width: w, height: h, channels: 3, background: "#c65a3a" } }).png().toBuffer(), mimeType: "image/png", width: w, height: h }, usage: { provider: "fake", costUsd: 0.05, imageCalls: 1 } };
    };
    const inputs: PageCheckInput[] = [];
    const vision = failingVision();
    vision.checkPage = async (input: PageCheckInput) => {
      inputs.push(input);
      vision.checks++;
      return { value: { likeness: null, story: { score: 0.2, missing: ["the rock should fill the bend"] }, ok: false }, usage: { provider: "fake", costUsd: 0.01 } };
    };
    resetProviders({ image: images, vision, upscaler: new MockUpscaler(), story: new PropStory(), moderation: new MockModerationProvider() });
    const res = await createAndStartBook(userId, { childId, themeId, options });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();

    // The set picture: drawn, checked, redrawn once with the fixes, checked again, and never a third time.
    expect(drawn.filter((k) => k === "set")).toHaveLength(2);
    expect(inputs.filter((i) => i.subject === "set")).toHaveLength(2);
    expect(inputs.find((i) => i.subject === "set")!.sheet).toBeNull();
    // The redraw is told what the check found, not drawn blind from the same words.
    expect(buildIllustrationPrompt(setDraws[0])).not.toContain("Important corrections");
    expect(buildIllustrationPrompt(setDraws[1])).toContain("Important corrections: The picture must match the place's description. Fix: the rock should fill the bend.");
    // The pages and the cover: one draw each in flag mode, flagged for the parent.
    expect(drawn.filter((k) => k === "page")).toHaveLength(13);
    const pages = await db.page.findMany({ where: { bookId: res.bookId, kind: "story" }, orderBy: { index: "asc" } });
    expect(pages.every((p) => p.imageStatus === "flagged")).toBe(true);
    const pageChecks = inputs.filter((i) => i.subject !== "set" && i.pageText);
    expect(pageChecks).toHaveLength(12);
    expect(pageChecks.every((i) => i.continuity.includes("The land: ") && i.continuity.includes("a smooth round rust-red boulder as tall as the handlebars"))).toBe(true);
    expect(pageChecks.every((i) => i.parentNote === undefined)).toBe(true);

    // A redraw's note reaches the check, so what the parent asked for is never counted as a mistake.
    expect(await requestNewArt(userId, pages[2].id, "redraw", "make the rock a little smaller")).toEqual({ ok: true });
    await drainQueue();
    expect(inputs.at(-1)!.parentNote).toBe("make the rock a little smaller");
    expect(drawn.filter((k) => k === "set")).toHaveLength(2);
  });
});

describe("Gemini Batch Mode adapter", () => {
  const square = getTrim("square-8.5");
  async function item(key: string, refBytes = 64): Promise<BatchItem> {
    const ref = await sharp({ create: { width: refBytes, height: refBytes, channels: 3, background: "#88aaff" } }).png().toBuffer();
    return {
      key,
      req: {
        characterRef: { data: ref, mimeType: "image/png", width: refBytes, height: refBytes },
        bible: null,
        childName: "Teddy",
        scene: { action: "Teddy waves", characters: ["Teddy"], setting: "a boat", mood: "happy", framing: "wide", mustShow: [], continuity: "" },
        style: "watercolor-storybook",
        aspect: 1,
        targetPx: illustrationTargetPx("fullBleed", square),
        textZone: "top",
        palette: ["#123456"],
        label: key,
      },
    };
  }

  it("sends inlined generateContent requests and prices finished pictures at half", async () => {
    const calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }> = [];
    const out = (await sharp({ create: { width: 32, height: 32, channels: 3, background: "#ff0000" } }).jpeg().toBuffer()).toString("base64");
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : null });
      if (init.method === "POST") return Response.json({ name: "batches/abc123", metadata: { state: "BATCH_STATE_PENDING" } });
      return Response.json({
        name: "batches/abc123",
        done: true,
        metadata: {
          state: "BATCH_STATE_SUCCEEDED",
          output: {
            inlinedResponses: {
              inlinedResponses: [
                { metadata: { key: "p1", size: "2K", refs: "1" }, response: { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/jpeg", data: "eA==" }, thought: true }, { inlineData: { mimeType: "image/jpeg", data: out } }] } }] } },
                { metadata: { key: "p2", size: "2K", refs: "1" }, error: { message: "Blocked for safety" } },
              ],
            },
          },
        },
      });
    }) as unknown as typeof fetch;
    const g = new GeminiImageProvider({ apiKey: "k", model: "gemini-nano-banana-2.1", pageSize: "2K", fetchImpl });
    const names = await g.submitIllustrationBatch([await item("p1"), await item("p2")], "Teddy's book");
    expect(names).toEqual(["batches/abc123"]);
    expect(calls[0].url).toBe(`${GEMINI_BASE}/models/gemini-nano-banana-2.1:batchGenerateContent`);
    const batch = calls[0].body!.batch as { displayName: string; inputConfig: { requests: { requests: Array<{ request: { contents: Array<{ parts: unknown[] }>; generationConfig: unknown }; metadata: unknown }> } } };
    expect(batch.displayName).toBe("Teddy's book");
    const first = batch.inputConfig.requests.requests[0];
    expect(first.metadata).toEqual({ key: "p1", size: "2K", refs: "1" });
    expect(first.request.generationConfig).toEqual({ responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "1:1", imageSize: "2K" } });
    expect(first.request.contents[0].parts[1]).toMatchObject({ inlineData: { mimeType: "image/png" } });

    const status = await g.getIllustrationBatch("batches/abc123");
    expect(calls[1]).toMatchObject({ url: `${GEMINI_BASE}/batches/abc123`, method: "GET" });
    expect(status.state).toBe("succeeded");
    const [ok, bad] = status.results!;
    expect(ok.key).toBe("p1");
    expect(ok.image?.value.width).toBe(32); // the thought image is skipped
    expect(ok.image?.usage.costUsd).toBeCloseTo((0.0504 + 0.0017) / 2, 6);
    expect(bad).toEqual({ key: "p2", error: "Blocked for safety" });
    await expect(g.getIllustrationBatch("../files/x")).rejects.toThrow(/Not a batch name/);
  });

  it("reports unfinished batches and splits requests that would pass the size limit", async () => {
    const posts: number[] = [];
    let n = 0;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      if (init.method === "POST") {
        posts.push(String(init.body).length);
        return Response.json({ name: `batches/b${++n}` });
      }
      return Response.json({ name: "batches/b1", metadata: { state: "BATCH_STATE_RUNNING" } });
    }) as unknown as typeof fetch;
    const g = new GeminiImageProvider({ apiKey: "k", model: "m", pageSize: "1K", fetchImpl });
    expect(await g.getIllustrationBatch("batches/b1")).toEqual({ state: "running" });
    const items = await Promise.all(["a", "b", "c", "d", "e", "f"].map((k) => item(k)));
    const one = JSON.stringify(g.buildBatchRequest(items[0])).length;
    const small = new GeminiImageProvider({ apiKey: "k", model: "m", pageSize: "1K", fetchImpl, batchMaxBytes: one * 2 + 10 });
    const names = await small.submitIllustrationBatch(items, "big");
    expect(names).toHaveLength(3); // two requests per batch
    expect(posts.every((b) => b < one * 2 + 500)).toBe(true);
  });
});
