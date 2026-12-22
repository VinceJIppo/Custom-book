import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/lib/db";
import { createChild } from "@/lib/children/service";
import { getStorage } from "@/lib/storage";
import { createAndStartBook } from "@/lib/books/service";
import { approveStory } from "@/lib/books/pictures";
import { drainQueue } from "@/lib/jobs/runner";
import { resetProviders } from "@/lib/providers/registry";
import { resetConfigCache } from "@/lib/config";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import { GeminiImageProvider } from "@/lib/providers/gemini/image";
import type { BatchItem, BatchReadOptions, BatchResult, BatchState } from "@/lib/providers/image/types";
import { makeUser, resetDb } from "./helpers";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const childInput = { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: { colors: ["green"], animals: ["otters"], foods: ["pancakes"], activities: ["building forts"] }, friends: [] };
const options = { length: 12, readingLevel: "4-6", style: "bold-comic", trimSize: "square-8.5", includePet: false, includeFriend: false, pictureSpeed: "overnight" };

/** Mock pictures sent as two batches; the second is still being drawn at the first check. */
class TwoBatches extends MockImageProvider {
  batches = new Map<string, BatchItem[]>();
  reads: Array<{ name: string; images?: boolean; onImage: boolean }> = [];
  events: string[] = [];
  inFlight = 0;
  mostInFlight = 0;
  checks = 0;
  override async submitIllustrationBatch(items: BatchItem[]) {
    const half = Math.ceil(items.length / 2);
    this.batches.set("batches/one", items.slice(0, half));
    this.batches.set("batches/two", items.slice(half));
    return ["batches/one", "batches/two"];
  }
  override async getIllustrationBatch(name: string, opts: BatchReadOptions = {}): Promise<{ state: BatchState; results?: BatchResult[] }> {
    this.inFlight++;
    this.mostInFlight = Math.max(this.mostInFlight, this.inFlight);
    try {
      this.reads.push({ name, images: opts.images, onImage: !!opts.onImage });
      // Each check of the book starts with a look at the first batch's state.
      if (name === "batches/one" && opts.images === false) this.checks++;
      await sleep(5);
      if (name === "batches/two" && this.checks < 2) return { state: "running" };
      const results: BatchResult[] = [];
      for (const it of this.batches.get(name) ?? []) {
        const usage = { provider: "fake", costUsd: 0.025, imageCalls: 1 };
        if (opts.images === false) {
          results.push({ key: it.key, usage });
          continue;
        }
        const img = await super.generateIllustration(it.req);
        this.events.push(`decoded ${it.key}`);
        if (opts.onImage) {
          await opts.onImage(it.key, { value: img.value, usage });
          results.push({ key: it.key, usage });
        } else results.push({ key: it.key, image: { value: img.value, usage } });
      }
      return { state: "succeeded", results };
    } finally {
      this.inFlight--;
    }
  }
}

describe("collecting an overnight book", () => {
  let userId: string;
  let themeId: string;
  let childId: string;
  let images: TwoBatches;
  beforeEach(async () => {
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
    themeId = (await listThemesForUser(userId)).find((t) => t.slug === "superhero-squad")!.id;
    const child = await createChild(userId, childInput);
    if (!child.ok) throw new Error("child");
    childId = child.id;
    images = new TwoBatches();
    resetProviders({ image: images, upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider() });
    process.env.STORY_REVIEW = "true";
    resetConfigCache();
  });
  afterEach(() => {
    process.env.STORY_REVIEW = "false";
    resetConfigCache();
    resetProviders();
    vi.restoreAllMocks();
  });

  it("reads one batch at a time, stores nothing until every batch is done, and stores each picture before the next is decoded", async () => {
    const res = await createAndStartBook(userId, { childId, themeId, options });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();
    const storage = getStorage();
    const put = storage.put.bind(storage);
    vi.spyOn(storage, "put").mockImplementation(async (key, ...rest) => {
      const m = /\/batch\/[^-]+-(.+)\.\w+$/.exec(key);
      if (m) images.events.push(`stored ${m[1]}`);
      return put(key, ...rest);
    });
    expect(await approveStory(userId, res.bookId)).toEqual({ ok: true, mode: "overnight" });
    await drainQueue();

    expect(images.mostInFlight).toBe(1);
    expect(images.reads).toEqual([
      // The first check: the first batch's state only, then the second, still being drawn.
      { name: "batches/one", images: false, onImage: false },
      { name: "batches/two", images: undefined, onImage: true },
      // The second: both states, the last batch collected as it is read, then the first.
      { name: "batches/one", images: false, onImage: false },
      { name: "batches/two", images: undefined, onImage: true },
      { name: "batches/one", images: undefined, onImage: true },
    ]);
    const all = [...images.batches.values()].flat().map((i) => i.key);
    expect(all).toHaveLength(13);
    // Every picture went to storage right after it was decoded, before the next one was.
    expect(images.events).toHaveLength(26);
    for (let i = 0; i < images.events.length; i += 2) {
      const key = images.events[i].replace("decoded ", "");
      expect(images.events.slice(i, i + 2)).toEqual([`decoded ${key}`, `stored ${key}`]);
    }
    expect(new Set(images.events.filter((e) => e.startsWith("stored")))).toEqual(new Set(all.map((k) => `stored ${k}`)));

    // Charged once for all 13 pictures, and the book finishes from them without drawing any again.
    const polls = await db.generationJob.findMany({ where: { bookId: res.bookId, type: "book.batch.poll" }, orderBy: { createdAt: "asc" } });
    expect(polls).toHaveLength(2);
    expect(polls[1].costUsd).toBeCloseTo(13 * 0.025, 9);
    expect((await db.spendLog.aggregate({ where: { userId }, _sum: { costUsd: true } }))._sum.costUsd).toBeCloseTo(13 * 0.025, 9);
    const book = await db.book.findUniqueOrThrow({ where: { id: res.bookId }, include: { pages: true } });
    expect(book.status).toBe("ready");
    expect(book.pages.filter((p) => p.kind === "story").every((p) => p.imageStatus === "ready")).toBe(true);
    const pageJobs = await db.generationJob.findMany({ where: { bookId: res.bookId, type: "page.illustrate" }, orderBy: { runAfter: "asc" } });
    expect(pageJobs.every((j) => (j.payload as { predrawnKey?: string }).predrawnKey)).toBe(true);
    // Handed on in the book's page order, though the second batch was collected first.
    const storyPages = book.pages.filter((p) => p.kind === "story").sort((a, b) => a.index - b.index);
    expect(pageJobs.map((j) => j.pageId)).toEqual(storyPages.map((p) => p.id));
  });
});

describe("the Gemini adapter reading a finished batch", () => {
  async function finished() {
    const out = (await sharp({ create: { width: 32, height: 32, channels: 3, background: "#ff0000" } }).jpeg().toBuffer()).toString("base64");
    const picture = (key: string) => ({ metadata: { key, size: "2K", refs: "1" }, response: { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/jpeg", data: out } }] } }] } });
    const fetchImpl = (async () =>
      Response.json({
        name: "batches/abc",
        done: true,
        metadata: { state: "BATCH_STATE_SUCCEEDED", output: { inlinedResponses: { inlinedResponses: [picture("p1"), { metadata: { key: "p2", size: "2K", refs: "1" }, error: { message: "Blocked for safety" } }, picture("p3")] } } },
      })) as unknown as typeof fetch;
    return new GeminiImageProvider({ apiKey: "k", model: "gemini-nano-banana-2.1", pageSize: "2K", fetchImpl });
  }
  const price = (0.0504 + 0.0017) / 2;

  it("hands each picture over one at a time as it is decoded, keeping only its cost", async () => {
    const g = await finished();
    const calls: string[] = [];
    let open = 0;
    const r = await g.getIllustrationBatch("batches/abc", {
      onImage: async (key, image) => {
        open++;
        expect(open).toBe(1);
        expect(image.value.width).toBe(32);
        expect(image.usage.costUsd).toBeCloseTo(price, 6);
        calls.push(key);
        await sleep(5);
        open--;
      },
    });
    expect(calls).toEqual(["p1", "p3"]);
    expect(r.state).toBe("succeeded");
    expect(r.results!.map((x) => [x.key, !!x.image, x.error ?? null])).toEqual([
      ["p1", false, null],
      ["p2", false, "Blocked for safety"],
      ["p3", false, null],
    ]);
    expect(r.results![0].usage?.costUsd).toBeCloseTo(price, 6);
  });

  it("decodes nothing for a look at the state or the cost", async () => {
    const g = await finished();
    const decode = vi.spyOn(Buffer, "from");
    const r = await g.getIllustrationBatch("batches/abc", { images: false });
    expect(decode.mock.calls.filter((c) => (c as unknown[])[1] === "base64")).toHaveLength(0);
    expect(r.results!.map((x) => x.key)).toEqual(["p1", "p2", "p3"]);
    expect(r.results!.every((x) => !x.image)).toBe(true);
    expect(r.results![2].usage?.costUsd).toBeCloseTo(price, 6);
    decode.mockRestore();
    // Without options, as before: the pictures come back in the results.
    const all = await g.getIllustrationBatch("batches/abc");
    expect(all.results![0].image?.value.width).toBe(32);
  });
});
