import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import type { GenerationJob, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { createChild } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { approveStory, queuePictures } from "@/lib/books/pictures";
import { getBookProgress } from "@/lib/books/progress";
import { plateOf, sceneSet, setCheckText } from "@/lib/books/set";
import sharp from "sharp";
import { GeminiImageProvider } from "@/lib/providers/gemini/image";
import type { Scene } from "@/lib/schemas/story";
import type { StoryContext } from "@/lib/providers/story/types";
import { drainQueue } from "@/lib/jobs/runner";
import { setHandler } from "@/lib/jobs/handlers/set";
import { resetProviders } from "@/lib/providers/registry";
import { resetConfigCache } from "@/lib/config";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { getStorage, keys } from "@/lib/storage";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import { referenceImages, type BatchItem, type IllustrationRequest } from "@/lib/providers/image/types";
import { PermanentProviderError } from "@/lib/providers/types";
import { makeUser, resetDb } from "./helpers";

const childInput = { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: { colors: ["green"], animals: ["lizards"], foods: [], activities: ["biking"] }, friends: [] };
const options = { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false };

/** The mock's own drawing, kept before any test spies on it. */
const mockDraw = MockImageProvider.prototype.generateIllustration;

function setEnv(vars: Record<string, string>) {
  Object.assign(process.env, vars);
  resetConfigCache();
}

/** An older story writer: picture plans with no set (books made before sets existed). */
class NoSetStory extends MockStoryProvider {
  override async generatePages(...args: Parameters<MockStoryProvider["generatePages"]>) {
    const r = await super.generatePages(...args);
    delete r.value.set;
    return r;
  }
}

describe("the set picture: drawn once before the pages, matched by every page", () => {
  let userId: string;
  let childId: string;
  let themeId: string;
  let theme: { setting: string; mood: string };
  let reqs: IllustrationRequest[];
  beforeEach(async () => {
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
    const t = (await listThemesForUser(userId)).find((x) => x.slug === "red-rock-loop")!;
    themeId = t.id;
    theme = { setting: t.config.setting, mood: t.config.artDirection.mood };
    const child = await createChild(userId, childInput);
    if (!child.ok) throw new Error("child");
    childId = child.id;
    reqs = [];
    vi.spyOn(MockImageProvider.prototype, "generateIllustration").mockImplementation(async function (this: MockImageProvider, req) {
      reqs.push(req);
      return mockDraw.call(this, req);
    });
    resetProviders();
    setEnv({ SET_PICTURE: "true", STORY_REVIEW: "false" });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    setEnv({ SET_PICTURE: "false", STORY_REVIEW: "false" });
    resetProviders();
  });

  async function newBook(extra: Record<string, unknown> = {}) {
    const res = await createAndStartBook(userId, { childId, themeId, options: { ...options, ...extra } });
    if (!res.ok) throw new Error(res.message);
    return res.bookId;
  }
  /** Runs queued jobs one at a time until `done`. */
  async function runUntil(done: () => Promise<boolean>) {
    for (let i = 0; i < 40 && !(await done()); i++) await drainQueue({ maxJobs: 1 });
  }
  const jobsOf = (bookId: string, type?: string) => db.generationJob.findMany({ where: { bookId, ...(type ? { type } : {}) }, orderBy: { createdAt: "asc" } });
  const bookOf = (bookId: string) => db.book.findUniqueOrThrow({ where: { id: bookId } });
  const setReqs = () => reqs.filter((r) => r.kind === "set");
  const pictureReqs = () => reqs.filter((r) => r.kind !== "set");

  it("now: the words queue only the set picture; once it is saved, every page and the cover match it", async () => {
    const bookId = await newBook();
    await runUntil(async () => (await jobsOf(bookId, "book.set")).length > 0);
    expect(await jobsOf(bookId, "book.set")).toHaveLength(1);
    expect(await jobsOf(bookId, "page.illustrate")).toHaveLength(0);
    expect(await jobsOf(bookId, "book.cover")).toHaveLength(0);
    // The progress panel says why the pages wait.
    expect((await getBookProgress(bookId, 12)).steps[2].detail).toBe("Painting the places, clothes and characters every page will match");

    await drainQueue();
    const book = await bookOf(bookId);
    expect(book.status).toBe("ready");
    const plate = plateOf(book);
    expect(plate).toMatchObject({ placeId: "main" });
    const key = (plate as { key: string }).key;
    expect(key.startsWith(`${keys.bookPrefix(userId, childId, bookId)}set/plate-`)).toBe(true);
    expect(await getStorage().exists(key)).toBe(true);

    // The set picture: drawn once, from words only, with nobody's sheet attached.
    expect(setReqs()).toHaveLength(1);
    expect(referenceImages(setReqs()[0])).toHaveLength(0);
    expect(buildIllustrationPrompt(setReqs()[0])).toMatch(/^A set picture for a children's picture book/);
    // Every page and the cover carry it (attached last); only the cover is in "same land" mode.
    expect(pictureReqs()).toHaveLength(13);
    expect(pictureReqs().every((r) => r.set?.plate && referenceImages(r).at(-1) === r.set.plate.image)).toBe(true);
    const cover = pictureReqs().find((r) => r.label === "Cover")!;
    expect(cover.set!.plate!.same).toBe(false);
    expect(cover.set!.props).toEqual([]);
    expect(cover.set!.place).toBeUndefined();
    expect(pictureReqs().filter((r) => r.label !== "Cover").every((r) => r.set!.plate!.same && r.set!.place?.name === "the main place")).toBe(true);
    // The set picture is the first picture drawn.
    expect(reqs[0].kind).toBe("set");
    expect((await jobsOf(bookId)).every((j) => j.status === "succeeded")).toBe(true);
  });

  it("review mode: approve, then the picture plans, then the set picture, then the pages", async () => {
    setEnv({ STORY_REVIEW: "true" });
    const bookId = await newBook();
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("story_review");
    expect(await jobsOf(bookId, "book.set")).toHaveLength(0);
    expect((await approveStory(userId, bookId)).ok).toBe(true);
    await drainQueue();
    const order = (await jobsOf(bookId)).map((j) => j.type).filter((t) => ["book.artdirect", "book.set", "page.illustrate", "book.cover"].includes(t));
    expect(order.slice(0, 2)).toEqual(["book.artdirect", "book.set"]);
    expect(order.filter((t) => t === "book.set")).toHaveLength(1);
    expect((await bookOf(bookId)).status).toBe("ready");
    expect(pictureReqs().every((r) => r.set?.plate)).toBe(true);
  });

  it("overnight: the set picture is drawn on its own first, then every batch picture carries it", async () => {
    setEnv({ STORY_REVIEW: "true" });
    const submitted: BatchItem[][] = [];
    const submit = MockImageProvider.prototype.submitIllustrationBatch;
    vi.spyOn(MockImageProvider.prototype, "submitIllustrationBatch").mockImplementation(async function (this: MockImageProvider, items: BatchItem[]) {
      submitted.push(items);
      return submit.call(this, items);
    });
    const bookId = await newBook();
    await drainQueue();
    expect((await approveStory(userId, bookId, "overnight")).ok).toBe(true);
    await drainQueue();
    const order = (await jobsOf(bookId)).map((j) => j.type);
    expect(order.indexOf("book.set")).toBeGreaterThan(-1);
    expect(order.indexOf("book.set")).toBeLessThan(order.indexOf("book.batch"));
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toHaveLength(13);
    expect(submitted[0].every((it) => it.req.set?.plate && referenceImages(it.req).at(-1) === it.req.set.plate.image)).toBe(true);
    // The set picture is a single picture at the normal price, never part of the half-price batch.
    expect(setReqs()).toHaveLength(1);
    expect(submitted[0].some((it) => it.req.kind === "set")).toBe(false);
    expect((await bookOf(bookId)).status).toBe("ready");
  });

  it("a set picture that can't be drawn is given up on: the pages are drawn with the words only and the book finishes", async () => {
    vi.mocked(MockImageProvider.prototype.generateIllustration).mockImplementation(async function (this: MockImageProvider, req) {
      reqs.push(req);
      if (req.kind === "set") throw new PermanentProviderError("The image service declined this picture.");
      return mockDraw.call(this, req);
    });
    const bookId = await newBook();
    await drainQueue();
    const book = await bookOf(bookId);
    expect(plateOf(book)).toEqual({ failed: true });
    expect(book.status).toBe("ready");
    expect((await jobsOf(bookId, "book.set"))[0]).toMatchObject({ status: "succeeded", result: { skipped: 1 } });
    expect(pictureReqs()).toHaveLength(13);
    expect(pictureReqs().every((r) => !r.set?.plate && r.set?.world)).toBe(true);
  });

  it("is queued once however often the pictures are queued, and a second run after it is saved queues nothing", async () => {
    const bookId = await newBook();
    await runUntil(async () => (await jobsOf(bookId, "book.set")).length > 0);
    const book = await bookOf(bookId);
    await queuePictures(book);
    await queuePictures(book);
    expect(await jobsOf(bookId, "book.set")).toHaveLength(1);
    await drainQueue();
    const covers = (await jobsOf(bookId, "book.cover")).length;
    const pages = (await jobsOf(bookId, "page.illustrate")).length;
    expect(covers).toBe(1);
    const again = await setHandler({ ...(await jobsOf(bookId, "book.set"))[0], usage: null } as GenerationJob);
    expect(again.result).toEqual({ skipped: true });
    expect(await jobsOf(bookId, "book.cover")).toHaveLength(covers);
    expect(await jobsOf(bookId, "page.illustrate")).toHaveLength(pages);
    expect(setReqs()).toHaveLength(1);
  });

  it("switched off: nothing is drawn or attached, but every picture still gets the land and the place", async () => {
    setEnv({ SET_PICTURE: "false" });
    const bookId = await newBook();
    await drainQueue();
    expect(await jobsOf(bookId, "book.set")).toHaveLength(0);
    expect((await bookOf(bookId)).status).toBe("ready");
    expect(setReqs()).toHaveLength(0);
    expect(pictureReqs().every((r) => !r.set?.plate)).toBe(true);
    const page = pictureReqs().find((r) => r.label === "Page 3")!;
    const prompt = buildIllustrationPrompt(page);
    expect(prompt).toContain(`The land in this book, the same on every page (keep these colors even where the art style's own palette would differ): ${theme.setting}`);
    expect(prompt).toContain("The main place always looks like this, whatever the camera angle:");
    expect(prompt).not.toContain("set picture");
  });

  it("switched off after it was queued: the pages and the cover are queued once, however often the job runs", async () => {
    const bookId = await newBook();
    await runUntil(async () => (await jobsOf(bookId, "book.set")).length > 0);
    setEnv({ SET_PICTURE: "false" });
    const job = (await jobsOf(bookId, "book.set"))[0];
    expect((await setHandler(job)).result).toEqual({ skipped: true });
    // A second run of the same job (a crash before it was marked done) queues nothing more.
    expect((await setHandler(job)).result).toEqual({ skipped: true });
    expect(plateOf(await bookOf(bookId))).toEqual({ failed: true });
    expect(await jobsOf(bookId, "book.cover")).toHaveLength(1);
    expect(await jobsOf(bookId, "page.illustrate")).toHaveLength(12);
    expect(setReqs()).toHaveLength(0);
  });

  it("a place with spots: the set picture is drawn side-on with them open, and each page there follows its plan on the map", async () => {
    const bookId = await newBook();
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    const plate = setReqs()[0];
    expect(plate.set!.place).toMatchObject({ name: "the main place", spots: ["on the left side of the main place", "on the right side of the main place"] });
    expect(plate.set!.sky).toBe("the story's usual daytime light");
    const p = buildIllustrationPrompt(plate);
    expect(p).toContain("Draw it from the side, or at a slant from a little above, so the way runs from left to right across the picture. From left to right, these spots must be open and easy to see: on the left side of the main place; on the right side of the main place.");
    expect(p).toContain("in this light: the story's usual daytime light");
    const page = pictureReqs().find((r) => r.label === "Page 3")!;
    const prompt = buildIllustrationPrompt(page);
    expect(prompt).toContain("Use it as the map of this place, not as this page's picture");
    expect(prompt).toContain("- Teddy: on the left side of the main place, facing right.");
    expect(prompt).toContain("In the main place, from left to right: on the left side of the main place; on the right side of the main place.");
  });

  it("a book whose set has no states keeps today's set picture text on every page", async () => {
    class NoStatesStory extends MockStoryProvider {
      override async generatePages(...args: Parameters<MockStoryProvider["generatePages"]>) {
        const r = await super.generatePages(...args);
        r.value.set = { ...r.value.set!, states: [] };
        return r;
      }
    }
    resetProviders({ story: new NoStatesStory() });
    const bookId = await newBook();
    await drainQueue();
    expect((await bookOf(bookId)).status).toBe("ready");
    const page = pictureReqs().find((r) => r.label === "Page 3")!;
    expect(page.scene.plan).toBeUndefined();
    const prompt = buildIllustrationPrompt(page);
    expect(prompt).toContain("This page happens in exactly that place: copy its ground color and texture");
    expect(prompt).not.toMatch(/map of this place|This page's plan|from left to right/);
  });

  it("an older book with no set is drawn as before, with the theme's land and mood as its world and no set picture", async () => {
    resetProviders({ story: new NoSetStory() });
    const bookId = await newBook();
    await drainQueue();
    expect(await jobsOf(bookId, "book.set")).toHaveLength(0);
    expect(await jobsOf(bookId, "page.illustrate")).toHaveLength(12);
    expect((await bookOf(bookId)).status).toBe("ready");
    const page = pictureReqs().find((r) => r.label === "Page 3")!;
    expect(page.set).toMatchObject({ world: `${theme.setting} Light and mood: ${theme.mood}.`, indoor: false, props: [] });
    expect(page.set!.place).toBeUndefined();
    expect(page.set!.plate).toBeUndefined();
    expect(buildIllustrationPrompt(page)).toContain(`The land in this book, the same on every page (keep these colors even where the art style's own palette would differ): ${theme.setting} Light and mood: ${theme.mood}.`);
  });
});

describe("what each picture is told about the set", () => {
  const ctx = { theme: { setting: "A red desert trail.", artDirection: { mood: "warm spring light" } } } as unknown as Pick<StoryContext, "theme">;
  const scene = (over: Partial<Scene> = {}): Scene => ({ action: "Teddy rides along", characters: ["Teddy"], setting: "a trail", mood: "happy", framing: "wide", mustShow: [], continuity: "", ...over });
  const set = {
    world: "smooth rust-red dirt with little bumps",
    places: [
      { id: "bend", name: "the narrow bend", indoor: false, layout: "seen from the trail looking into the bend" },
      { id: "kitchen", name: "the kitchen", indoor: true, layout: "a small yellow kitchen seen from the door" },
      { id: "lookout", name: "the Lookout", indoor: false, layout: "a flat rock over the red valley" },
    ],
    props: [
      { name: "the round rock", look: "a rust-red boulder filling the bend", place: "bend", fromPage: 3, untilPage: 0 },
      { name: "the water bottle", look: "a small blue bottle", place: "lookout", fromPage: 1, untilPage: 0 },
    ],
    platePlace: "bend",
  };
  const bookWith = (setPlate: unknown) => ({ outline: { set, setPlate } as Prisma.JsonValue });
  let jpeg: string;
  let svg: string;
  beforeEach(async () => {
    setEnv({ SET_PICTURE: "true" });
    resetProviders();
    jpeg = `test-set/${crypto.randomUUID()}.jpg`;
    svg = `test-set/${crypto.randomUUID()}.svg`;
    await getStorage().put(jpeg, await sharp({ create: { width: 32, height: 24, channels: 3, background: { r: 198, g: 90, b: 58 } } }).jpeg().toBuffer(), "image/jpeg");
    await getStorage().put(svg, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>'), "image/svg+xml");
  });
  afterEach(() => {
    setEnv({ SET_PICTURE: "false" });
    resetProviders();
  });

  it("pages in the set picture's place get it, its layout and its props; a prop the words haven't brought in keeps its spot clear", async () => {
    const book = bookWith({ key: jpeg, placeId: "bend" });
    const early = await sceneSet(book, ctx, scene({ place: "bend" }), 2);
    expect(early).toMatchObject({ world: set.world, indoor: false, place: { name: "the narrow bend" }, props: [{ name: "the round rock", here: false }], plate: { placeName: "the narrow bend", same: true } });
    expect(early.plate!.image.mimeType).toBe("image/jpeg");
    expect(setCheckText(early)).toBe("The land: smooth rust-red dirt with little bumps. the narrow bend: seen from the trail looking into the bend. the round rock is not there yet.");
    expect((await sceneSet(book, ctx, scene({ place: "bend" }), 4)).props).toEqual([{ name: "the round rock", look: set.props[0].look, here: true }]);
  });

  it("other places match only the land; a prop shows there only when the scene names it", async () => {
    const book = bookWith({ key: jpeg, placeId: "bend" });
    const lookout = await sceneSet(book, ctx, scene({ place: "lookout", mustShow: ["the round rock far behind"] }), 6);
    expect(lookout.plate!.same).toBe(false);
    expect(lookout.props.map((p) => [p.name, p.here])).toEqual([["the round rock", true], ["the water bottle", true]]);
    // A spot seen once: the land and the set picture, no place and no props it doesn't name.
    const once = await sceneSet(book, ctx, scene({ place: "" }), 6);
    expect(once).toMatchObject({ world: set.world, props: [], plate: { same: false } });
    expect(once.place).toBeUndefined();
  });

  it("indoor pages get no land and no set picture; the cover gets the land, the set picture and the props its own plan names", async () => {
    const book = bookWith({ key: jpeg, placeId: "bend" });
    const kitchen = await sceneSet(book, ctx, scene({ place: "kitchen" }), 5);
    expect(kitchen).toMatchObject({ world: "", indoor: true, place: { name: "the kitchen" }, props: [] });
    expect(kitchen.plate).toBeUndefined();
    const cover = await sceneSet(book, ctx, scene({ place: "bend", action: "Teddy by the round rock" }), null);
    expect(cover).toMatchObject({ world: set.world, indoor: false, props: [{ name: "the round rock", here: true }], plate: { same: false } });
    expect(cover.place).toBeUndefined();
    expect((await sceneSet(book, ctx, scene({ place: "bend", action: "Teddy on the trail" }), null)).props).toEqual([]);
  });

  it("never sends a mock's SVG set picture to Gemini, and a missing, failed or switched-off set picture leaves the words", async () => {
    const page = scene({ place: "bend" });
    expect((await sceneSet(bookWith({ key: svg, placeId: "bend" }), ctx, page, 4)).plate?.image.mimeType).toBe("image/svg+xml");
    resetProviders({ image: new GeminiImageProvider({ apiKey: "k", model: "gemini-nano-banana-2.1", pageSize: "2K", fetchImpl: async () => { throw new Error("no network in tests"); } }) });
    expect((await sceneSet(bookWith({ key: svg, placeId: "bend" }), ctx, page, 4)).plate).toBeUndefined();
    expect((await sceneSet(bookWith({ key: jpeg, placeId: "bend" }), ctx, page, 4)).plate?.image.mimeType).toBe("image/jpeg");
    const missing = await sceneSet(bookWith({ key: "test-set/gone.jpg", placeId: "bend" }), ctx, page, 4);
    expect(missing.plate).toBeUndefined();
    expect(missing.place?.name).toBe("the narrow bend");
    expect((await sceneSet(bookWith({ failed: true }), ctx, page, 4)).plate).toBeUndefined();
    // Any other storage error fails the try (the job retries) instead of paying for a page that can't match.
    const flaky = `test-set/${crypto.randomUUID()}.jpg`;
    vi.spyOn(getStorage(), "get").mockRejectedValueOnce(new Error("storage timed out"));
    await expect(sceneSet(bookWith({ key: flaky, placeId: "bend" }), ctx, page, 4)).rejects.toThrow("storage timed out");
    vi.restoreAllMocks();
    setEnv({ SET_PICTURE: "false" });
    const off = await sceneSet(bookWith({ key: jpeg, placeId: "bend" }), ctx, page, 4);
    expect(off.plate).toBeUndefined();
    expect(off).toMatchObject({ world: set.world, place: { name: "the narrow bend" }, props: [{ name: "the round rock", here: true }] });
  });
});
