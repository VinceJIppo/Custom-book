import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { createChild } from "@/lib/children/service";
import { createAndStartBook, retryBook } from "@/lib/books/service";
import { approveStory } from "@/lib/books/pictures";
import { rewritePageRange, rewriteWholeStory, undoRewrite } from "@/lib/books/review";
import { requestNewCover, updatePageText } from "@/lib/books/pages";
import { buildBookView } from "@/lib/books/view";
import { drainQueue } from "@/lib/jobs/runner";
import { getModeration, resetProviders } from "@/lib/providers/registry";
import { resetConfigCache } from "@/lib/config";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { getStorage } from "@/lib/storage";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import { buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import type { IllustrationRequest } from "@/lib/providers/image/types";
import type { ArtInputPage } from "@/lib/providers/story/types";
import { AnthropicStoryProvider } from "@/lib/providers/anthropic/story";
import type { ModelCaller } from "@/lib/providers/anthropic/client";
import { MAX_TOKENS } from "@/lib/providers/anthropic/limits";
import { makeUser, resetDb } from "./helpers";

const childInput = { firstName: "Charlie", age: 3, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] };
const options = { length: 12, readingLevel: "2-4", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false };

class RecordingStory extends MockStoryProvider {
  artCalls: ArtInputPage[][] = [];
  override async directArt(...args: Parameters<MockStoryProvider["directArt"]>) {
    this.artCalls.push(args[1]);
    return super.directArt(...args);
  }
}

describe("changing the story during review", () => {
  let userId: string;
  let bookId: string;
  let story: RecordingStory;
  let images: { reqs: IllustrationRequest[] };
  beforeEach(async () => {
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
    const themeId = (await listThemesForUser(userId)).find((t) => t.slug === "superhero-squad")!.id;
    story = new RecordingStory();
    const img = new MockImageProvider();
    images = { reqs: [] };
    const draw = img.generateIllustration.bind(img);
    img.generateIllustration = async (req) => {
      images.reqs.push(req);
      return draw(req);
    };
    resetProviders({ image: img, upscaler: new MockUpscaler(), story, moderation: new MockModerationProvider() });
    process.env.STORY_REVIEW = "true";
    resetConfigCache();
    const child = await createChild(userId, childInput);
    if (!child.ok) throw new Error("child");
    const res = await createAndStartBook(userId, { childId: child.id, themeId, options });
    if (!res.ok) throw new Error(res.message);
    bookId = res.bookId;
    await drainQueue();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.env.STORY_REVIEW = "false";
    process.env.PAY_FIRST = "false";
    process.env.SET_PICTURE = "false";
    resetConfigCache();
    resetProviders();
  });
  const storyPages = () => db.page.findMany({ where: { bookId, kind: "story" }, orderBy: { index: "asc" } });

  it("rewrites only the chosen pages, and Undo puts them back", async () => {
    const before = await storyPages();
    const res = await rewritePageRange(userId, bookId, 3, 5, "make Charlie braver");
    expect(res).toMatchObject({ ok: true, message: "Rewrote pages 3, 4, 5." });
    const after = await storyPages();
    after.forEach((p, i) => {
      if ([3, 4, 5].includes(p.storyNumber!)) expect(p.text).toContain("(Revised: make Charlie braver)");
      else expect(p.text).toBe(before[i].text);
    });
    expect(await db.generationJob.count({ where: { bookId, type: "page.revise" } })).toBe(1); // one AI rewrite used
    if (!res.ok) throw new Error();
    expect((await undoRewrite(userId, bookId, res.undoTag!)).ok).toBe(true);
    expect((await storyPages()).map((p) => p.text)).toEqual(before.map((p) => p.text));
    expect((await undoRewrite(userId, bookId, "../../x")).ok).toBe(false);
  });

  it("starts the whole story over from the parent's notes, then comes back for review", async () => {
    const res = await rewriteWholeStory(userId, bookId, "set it at the beach");
    expect(res.ok).toBe(true);
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("generating");
    await drainQueue();
    const book = await db.book.findUniqueOrThrow({ where: { id: bookId } });
    expect(book.status).toBe("story_review");
    expect((book.options as { storyFeedback?: { note: string } }).storyFeedback?.note).toBe("set it at the beach");
    expect(await storyPages()).toHaveLength(12);
    expect(await db.generationJob.count({ where: { bookId, type: "book.outline" } })).toBe(2);
  });

  it("refreshes the picture plans before drawing when the words changed", async () => {
    const first = (await storyPages())[0];
    await updatePageText(userId, first.id, "Charlie skipped to the stream with a red bucket.");
    await approveStory(userId, bookId);
    await drainQueue();
    expect(story.artCalls).toHaveLength(1);
    expect(story.artCalls[0][0].text).toBe("Charlie skipped to the stream with a red bucket.");
    const page1 = images.reqs.find((r) => r.label === "Page 1")!;
    expect(page1.scene.mustShow[0]).toContain("red bucket");
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("ready");
  });

  it("plans the pictures once, after approval, and refuses changes once pictures start", async () => {
    // Picture plans aren't made while the story is written (faster drafting): no scenes yet.
    expect((await storyPages()).every((p) => p.scene === null)).toBe(true);
    await approveStory(userId, bookId);
    await drainQueue();
    expect(story.artCalls).toHaveLength(1);
    expect((await rewritePageRange(userId, bookId, 1, 2, "shorter")).ok).toBe(false);
    expect((await rewriteWholeStory(userId, bookId, "shorter")).ok).toBe(false);
  });

  it("the cover is drawn for the space under the title, and can be redrawn with a note", async () => {
    await approveStory(userId, bookId);
    await drainQueue();
    const cover = images.reqs.find((r) => r.label === "Cover")!;
    // Wider than the page: the picture fills the area below the title band.
    expect(cover.aspect).toBeGreaterThan(1.4);
    expect(cover.textZone).toBeNull();
    expect(cover.scene.mustShow.join(" ")).toMatch(/whole head and face/);
    expect(buildIllustrationPrompt(cover)).toMatch(/never cut through a head or face/);
    let book = await db.book.findUniqueOrThrow({ where: { id: bookId } });
    const oldKey = book.coverImageKey!;
    expect((await buildBookView(await db.book.findUniqueOrThrow({ where: { id: bookId }, include: { pages: true } }))).cover.fit).toBe("below-title");

    expect((await requestNewCover(userId, bookId, "show Charlie waving by the stream")).ok).toBe(true);
    expect((await requestNewCover(userId, bookId)).ok).toBe(false); // already redrawing
    await drainQueue();
    book = await db.book.findUniqueOrThrow({ where: { id: bookId } });
    expect(book.status).toBe("ready");
    expect(book.coverImageKey).not.toBe(oldKey);
    expect(await getStorage().exists(oldKey)).toBe(false);
    expect(images.reqs.filter((r) => r.label === "Cover").at(-1)!.note).toBe("show Charlie waving by the stream");

    const other = await makeUser("other@example.com");
    expect((await requestNewCover(other.id, bookId)).ok).toBe(false);
  });

  it("the cover, and a cover redraw, match the set picture's land only: no place and no props", async () => {
    process.env.SET_PICTURE = "true";
    resetConfigCache();
    await approveStory(userId, bookId);
    await drainQueue();
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("ready");
    expect((await requestNewCover(userId, bookId, "show Charlie waving by the stream")).ok).toBe(true);
    await drainQueue();
    const covers = images.reqs.filter((r) => r.label === "Cover");
    expect(covers).toHaveLength(2);
    for (const cover of covers) {
      expect(cover.set?.plate?.same).toBe(false);
      expect(cover.set?.place).toBeUndefined();
      expect(cover.set?.props).toEqual([]);
      expect(buildIllustrationPrompt(cover)).toContain("This page happens somewhere else in the same land");
    }
  });

  it("a cover redraw that would be refused never pays for a word check on its note", async () => {
    await approveStory(userId, bookId);
    await drainQueue();
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("ready");
    process.env.PAY_FIRST = "true";
    resetConfigCache();
    // Bought, with every picture change it came with used.
    await db.order.create({ data: { userId, bookId, provider: "mock", bookTitle: "T", status: "delivered", paidAt: new Date() } });
    await db.book.update({ where: { id: bookId }, data: { pictureChanges: 10 } });
    const check = vi.spyOn(getModeration(), "check");
    expect(await requestNewCover(userId, bookId, "show Charlie waving")).toMatchObject({ ok: false, message: expect.stringMatching(/used all 10 picture changes/) });
    expect(check).not.toHaveBeenCalled();
    expect(await db.generationJob.count({ where: { bookId, type: "book.cover", status: { in: ["queued", "running"] } } })).toBe(0);
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("ready");
  });

  it("a cover note is still word-checked once the free checks pass", async () => {
    await approveStory(userId, bookId);
    await drainQueue();
    const check = vi.spyOn(getModeration(), "check");
    expect(await requestNewCover(userId, bookId, "show Spider-Man waving")).toMatchObject({ ok: false, message: expect.stringMatching(/Spider-Man/) });
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("ready");
    expect(await db.generationJob.count({ where: { bookId, type: "book.cover", status: "queued" } })).toBe(0);
    expect(await requestNewCover(userId, bookId, "show Charlie waving")).toEqual({ ok: true });
    expect(check).toHaveBeenCalledTimes(1);
    expect(await db.generationJob.count({ where: { bookId, type: "book.cover", status: "queued" } })).toBe(1);
  });

  it("charges a page-range rewrite that fails after the AI answered and changes nothing", async () => {
    const before = await storyPages();
    vi.spyOn(story, "revisePages").mockRejectedValue(Object.assign(new Error("rewrite pages failed after 3 attempts: (root): bad"), { usage: { provider: "anthropic", costUsd: 0.3, attempts: 3 } }));
    const res = await rewritePageRange(userId, bookId, 3, 5, "make Charlie braver");
    expect(res).toEqual({ ok: false, message: "We couldn't rewrite those pages just now. Try saying it differently." });
    expect((await storyPages()).map((p) => p.text)).toEqual(before.map((p) => p.text));
    expect(await db.pageVersion.count({ where: { page: { bookId } } })).toBe(0);
    const row = await db.generationJob.findFirstOrThrow({ where: { bookId, type: "page.revise" } });
    expect(row.costUsd).toBe(0.3);
    expect((row.payload as { failed?: string; scope?: string })).toMatchObject({ scope: "pages", failed: expect.stringMatching(/failed after 3 attempts/) });
    expect((await db.spendLog.aggregate({ where: { userId }, _sum: { costUsd: true } }))._sum.costUsd).toBeCloseTo(0.3, 6);
  });

  /** A real story provider whose every answer runs out of room (`output` tokens), with `input` tokens in. */
  function alwaysCutOff(output: number, input: number) {
    let calls = 0;
    const caller: ModelCaller = async () => {
      calls++;
      return { text: "{\"pages\":", stopReason: "max_tokens", model: "claude-sonnet-5-5", usage: { input_tokens: input, output_tokens: output } };
    };
    resetProviders({ image: new MockImageProvider(), upscaler: new MockUpscaler(), story: new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: false, caller }), moderation: new MockModerationProvider() });
    return () => calls;
  }

  it("a page-range rewrite cut off at its full room still gets its one retry before its cost ceiling", async () => {
    // 32,000 tokens out and 8,000 in: $0.336 a try. The ceiling ($0.15 plus one full try) is above
    // one try, so the retry runs, and below two, so a third doesn't.
    const calls = alwaysCutOff(MAX_TOKENS.revisePages, 8000);
    const before = await storyPages();
    const res = await rewritePageRange(userId, bookId, 3, 5, "make Charlie braver");
    expect(res).toEqual({ ok: false, message: "This took much longer than usual, so we stopped it to keep costs down. Please try again with shorter or simpler wording." });
    expect(calls()).toBe(2);
    expect((await storyPages()).map((p) => p.text)).toEqual(before.map((p) => p.text));
    const row = await db.generationJob.findFirstOrThrow({ where: { bookId, type: "page.revise" } });
    expect(row.costUsd).toBeCloseTo(2 * 0.336, 6);
  });

  it("the picture plans, cut off at their full room, still get their one retry before the job's cost ceiling", async () => {
    // The words changed since plans were made (none yet), so approving runs the art direction job.
    expect((await approveStory(userId, bookId, "now")).ok).toBe(true);
    expect(await db.generationJob.count({ where: { bookId, type: "book.artdirect", status: "queued" } })).toBe(1);
    // 64,000 tokens out and 12,000 in: $0.664 a try, over twice the job's $0.25 figure.
    const calls = alwaysCutOff(MAX_TOKENS.artDirection, 12_000);
    await drainQueue({ maxJobs: 1 });
    expect(calls()).toBe(2);
    const job = await db.generationJob.findFirstOrThrow({ where: { bookId, type: "book.artdirect" } });
    expect(job.status).toBe("failed");
    expect(job.error).toMatch(/longer than usual/);
    expect(job.costUsd).toBeCloseTo(2 * 0.664, 6);
    // The story was read first, so its pages have no plans: no picture can be drawn, and the book stops
    // with "Try again" instead of queuing pictures that can only fail.
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("failed");
    expect(await db.generationJob.count({ where: { bookId, type: "page.illustrate" } })).toBe(0);
    // Try again plans the pictures and draws them.
    resetProviders({ image: new MockImageProvider(), upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider() });
    expect(await retryBook(userId, bookId)).toMatchObject({ ok: true, retried: 1 });
    await drainQueue();
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("ready");
  });

  it("a page rewrite refused for a missing story plan never pays for a word check on its note", async () => {
    await db.book.update({ where: { id: bookId }, data: { outline: Prisma.DbNull } });
    const check = vi.spyOn(getModeration(), "check");
    expect(await rewritePageRange(userId, bookId, 1, 2, "make Charlie braver")).toMatchObject({ ok: false, message: expect.stringMatching(/no plan/) });
    expect(check).not.toHaveBeenCalled();
  });
});
