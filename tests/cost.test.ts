import { afterEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { estimateFor } from "@/lib/books/service";
import { sheetOptionCost, sheetRoomUsd } from "@/lib/characters/service";
import { resetConfigCache } from "@/lib/config";
import { estimateBookCost, estimatePictures } from "@/lib/cost/estimate";
import { MAX_PAGE_REFERENCES, picturePrices } from "@/lib/cost/pictures";
import { STORY_TOKEN_BUDGET, tokenCostUsd } from "@/lib/cost/prices";
import { drawingsCoveredFor } from "@/lib/familyPhotos/service";
import { GeminiImageProvider } from "@/lib/providers/gemini/image";
import type { IllustrationRequest } from "@/lib/providers/image/types";
import { resetProviders } from "@/lib/providers/registry";
import { sampleEstimateUsd } from "@/lib/samples/make";
import { jobCeilingUsd, jobEstimate, redrawsUsd } from "@/lib/spending/hold";

/** A page at the standard 2K: the picture ($0.0504) and up to 6 reference pictures ($0.0017 each). */
const PAGE = 0.0504 + 6 * 0.0017;
/** The set picture at 1K, and its layout sketch. */
const SET = 0.0336 + 0.0017;

const kept = { ...process.env };
afterEach(() => {
  for (const k of ["IMAGE_PROVIDER", "GEMINI_PAGE_SIZE", "GEMINI_IMAGE_MODEL", "GEMINI_API_KEY", "VISION_PROVIDER", "ANTHROPIC_API_KEY"]) {
    if (kept[k] === undefined) delete process.env[k];
    else process.env[k] = kept[k];
  }
  resetConfigCache();
  resetProviders();
});

describe("cost", () => {
  it("prices tokens per million", () => {
    expect(tokenCostUsd("claude-sonnet-5-5", { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(12);
    // Unknown models are priced high, never free.
    expect(tokenCostUsd("some-new-model", { inputTokens: 1_000_000 })).toBeGreaterThanOrEqual(4);
  });
  it("mock everything costs nothing", () => {
    expect(estimateBookCost({ storyPages: 16, storyProvider: "mock", storyModel: "mock", imageProvider: "mock", upscaler: "mock" }).totalUsd).toBe(0);
  });
  it("the drawings the pages copy are held with room for second tries and listed once in the book's estimate", () => {
    process.env.IMAGE_PROVIDER = "gemini";
    resetConfigCache();
    expect(jobEstimate("book.set")).toBeCloseTo(6 * 1.5 * (SET + 0.03), 9);
    const real = { storyPages: 16, storyProvider: "mock", storyModel: "mock", imageProvider: "gemini", upscaler: "mock", vision: "anthropic" };
    const withSet = estimateBookCost({ ...real, setPicture: true });
    const without = estimateBookCost(real);
    // The story line stays first (the story jobs' cost ceilings read it).
    expect(withSet.lines[0].label).toMatch(/^Story text/);
    expect(withSet.lines.find((l) => l.label === "About 6 drawings for the pages to copy (places, changes of clothes, made-up characters)")?.usd).toBe(0.39); // each 1K: $0.0353, and its check
    expect(without.lines.some((l) => /pages to copy/.test(l.label))).toBe(false);
    expect(withSet.totalUsd).toBeGreaterThan(without.totalUsd);
  });
  it("the whole-book check: $0.20 a book, a $0.52 ceiling for all its tries, and one line in the estimate with its usual redraws", async () => {
    expect(jobEstimate("book.check")).toBe(0.2);
    expect(await jobCeilingUsd({ type: "book.check", bookId: null })).toBeCloseTo(0.52, 6);
    const real = { storyPages: 16, storyProvider: "mock", storyModel: "mock", imageProvider: "gemini", upscaler: "mock", vision: "anthropic" };
    const line = (e: ReturnType<typeof estimateBookCost>) => e.lines.find((l) => l.label === "1 look at the whole book and a few continuity redraws");
    // $0.20 and about one redraw (and its check) per 8 pages.
    expect(line(estimateBookCost({ ...real, bookCheck: true }))?.usd).toBeCloseTo(0.2 + 2 * (PAGE + 0.03), 2);
    expect(line(estimateBookCost(real))).toBeUndefined();
    // The offline checker never runs it, so it costs nothing there.
    expect(line(estimateBookCost({ ...real, vision: "mock", bookCheck: true }))).toBeUndefined();
  });
  it("art direction has room for the continuity plan it writes first", () => {
    expect(STORY_TOKEN_BUDGET.artDirection.base.output).toBe(12_000);
    expect(jobEstimate("book.artdirect")).toBe(0.25);
  });
  it("a 16-page Claude story is estimated high-side at well under a dollar", () => {
    const e = estimateBookCost({ storyPages: 16, storyProvider: "anthropic", storyModel: "claude-sonnet-5-5", imageProvider: "mock", upscaler: "mock" });
    expect(e.totalUsd).toBeGreaterThan(0.1);
    expect(e.totalUsd).toBeLessThan(1); // plan, draft, review, rewrite, review, polish, art direction
    // What it would cost with Gemini on: everything the real estimate counts.
    const args = { storyPages: 16, storyProvider: "anthropic", storyModel: "claude-sonnet-5-5", upscaler: "mock", setPicture: true, bookCheck: true };
    expect(estimateBookCost({ ...args, imageProvider: "mock", vision: "mock" }).withRealImagesUsd).toBeCloseTo(estimateBookCost({ ...args, imageProvider: "gemini", vision: "anthropic" }).totalUsd, 1); // each line is rounded to the cent
  });
});

describe("picture prices follow the settings", () => {
  const settings = (vars: Record<string, string>) => {
    Object.assign(process.env, vars);
    resetConfigCache();
  };

  it("a picture is priced at the size and by the model the site draws with", () => {
    expect(picturePrices("gemini").perIllustration).toBeCloseTo(PAGE, 9); // the standard setting, 2K
    settings({ GEMINI_PAGE_SIZE: "1K" });
    expect(picturePrices("gemini").perIllustration).toBeCloseTo(0.0336 + 6 * 0.0017, 9);
    settings({ GEMINI_PAGE_SIZE: "4K" });
    const at4K = picturePrices("gemini").perIllustration;
    expect(at4K).toBeCloseTo(0.113 + 6 * 0.0017, 9);
    // "auto" draws full pages at 4K.
    settings({ GEMINI_PAGE_SIZE: "auto" });
    expect(picturePrices("gemini").perIllustration).toBe(at4K);
    settings({ GEMINI_PAGE_SIZE: "2K", GEMINI_IMAGE_MODEL: "gemini-3-pro-image" });
    expect(picturePrices("gemini").perIllustration).toBeCloseTo(0.134 + 6 * 0.0011, 9);
    // A model that isn't in the table is priced like the dearest, as the adapter charges it.
    settings({ GEMINI_IMAGE_MODEL: "some-new-model" });
    expect(picturePrices("gemini").perIllustration).toBeCloseTo(0.134 + 6 * 0.0011, 9);
    // No provider set up yet: planned at Gemini's price. The offline one is free.
    expect(picturePrices("none yet")).toEqual(picturePrices("gemini"));
    expect(picturePrices("mock")).toEqual({ perIllustration: 0, perSet: 0, perSheetOption: 0 });
  });

  it("is what the adapter really charges for a picture with every reference, and never less", async () => {
    const data = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#ffffff" } }).png().toBuffer();
    const image = { data, mimeType: "image/png" as const, width: 32, height: 32 };
    const fetchImpl = (async () => Response.json({ steps: [{ type: "model_output", content: [{ type: "image", data: data.toString("base64"), mime_type: "image/png" }] }] })) as typeof fetch;
    // The hero, up to 3 more people and the set picture. The set picture itself sends its layout sketch.
    const request = (people: number, kind?: "set") =>
      ({
        characterRef: kind ? null : image, bible: null, childName: "Mia", style: "crayon", aspect: 1, targetPx: { widthPx: 2625, heightPx: 2625 }, textZone: null, layout: "fullBleed", palette: ["#ffffff"], label: "Page 1", kind,
        scene: { action: "waves", characters: ["Mia"], setting: "a hill", mood: "happy", framing: "wide", mustShow: [] },
        cast: Array.from({ length: people }, (_, i) => ({ name: `Person ${i}`, label: "a friend", image, bible: null })),
        set: { world: "hills", indoor: false, place: { name: "Hill", layout: "a hill" }, props: [], ...(kind ? { sketch: { image } } : { plate: { image, same: true } }) },
      }) as unknown as IllustrationRequest;
    for (const model of ["gemini-nano-banana-2.1", "gemini-3-pro-image"]) {
      for (const size of ["1K", "2K", "4K"] as const) {
        settings({ GEMINI_IMAGE_MODEL: model, GEMINI_PAGE_SIZE: size });
        const g = new GeminiImageProvider({ apiKey: "k", model, pageSize: size, fetchImpl });
        const price = picturePrices("gemini");
        const full = await g.generateIllustration(request(MAX_PAGE_REFERENCES - 2));
        expect(full.usage.costUsd).toBeCloseTo(price.perIllustration, 9);
        expect((await g.generateIllustration(request(0))).usage.costUsd).toBeLessThan(price.perIllustration);
        expect((await g.generateIllustration(request(0, "set"))).usage.costUsd).toBeCloseTo(price.perSet, 9);
        const sheet = await g.generateCharacterSheet({ photos: [image, image, image], previous: image, style: "crayon", count: 1 } as never);
        expect(sheet.usage.costUsd).toBeLessThanOrEqual(price.perSheetOption);
        expect(price.perSheetOption - sheet.usage.costUsd).toBeLessThan(0.02);
      }
    }
  });

  it("a book's estimate follows the size, and sample books say what they cost at it", () => {
    const real = { storyPages: 20, storyProvider: "anthropic", storyModel: "claude-sonnet-5-5", imageProvider: "gemini", upscaler: "sharp", vision: "anthropic", setPicture: true, bookCheck: true };
    const at2K = estimateBookCost(real).totalUsd;
    expect(at2K).toBeGreaterThan(3.5);
    expect(at2K).toBeLessThan(4.5);
    expect(estimateBookCost(real).lines[1]).toEqual({ label: "21 illustrations (gemini)", usd: 1.27 });
    settings({ GEMINI_PAGE_SIZE: "4K" });
    expect(estimateBookCost(real).totalUsd).toBeGreaterThan(at2K + 1.5);
    // A sample is its book, and each of its people drawn ($0.06) and described ($0.05).
    const books: number[] = [];
    for (const size of ["2K", "4K"]) {
      settings({ IMAGE_PROVIDER: "gemini", GEMINI_PAGE_SIZE: size, GEMINI_API_KEY: "placeholder" });
      resetProviders();
      const book = estimateFor({ length: 20 }).totalUsd;
      books.push(book);
      expect(sampleEstimateUsd("lumas-glow")).toBeCloseTo(book + 0.11, 9);
      expect(sampleEstimateUsd("before-the-tide")).toBeCloseTo(book + 0.22, 9);
    }
    // 20 pages and the cover, each about $0.063 dearer at 4K (lines are rounded to cents).
    expect(books[1] - books[0]).toBeGreaterThan(1.3);
  });

  it("a customer's free drawings stay the same whatever size the pages are drawn at", () => {
    for (const size of ["1K", "2K", "4K", "auto"]) {
      settings({ IMAGE_PROVIDER: "gemini", GEMINI_PAGE_SIZE: size });
      expect(sheetOptionCost(1)).toBe(0.06);
      expect(jobEstimate("character.sheet")).toBeCloseTo(0.12, 9);
      expect(jobEstimate("sample.make")).toBeCloseTo(0.12, 9);
      expect(sheetRoomUsd()).toBeCloseTo(0.12, 9);
      // The $2 that comes with an account covers 16 drawings started at once, as it always has.
      expect(drawingsCoveredFor(2, 0, sheetRoomUsd(), jobEstimate("character.sheet"))).toBe(16);
    }
  });

  it("drawing a finished book's pictures again counts a big family's crowded pages", () => {
    settings({ IMAGE_PROVIDER: "gemini", GEMINI_API_KEY: "placeholder", VISION_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "placeholder" });
    resetProviders();
    expect(redrawsUsd(25, 3)).toBeCloseTo(25 * (PAGE + 0.03), 9);
    expect(redrawsUsd(25, 4)).toBeCloseTo(25 * (PAGE + 0.03) + 13 * (PAGE + 0.06), 9);
    expect(redrawsUsd(0, 9)).toBe(0);
  });

  it("overnight halves the pages and the cover, never what is drawn on its own", () => {
    const real = { storyPages: 12, imageProvider: "gemini", upscaler: "sharp", vision: "anthropic", setPicture: true, bookCheck: true };
    expect(estimatePictures(real) - estimatePictures({ ...real, overnight: true })).toBeCloseTo((13 * PAGE) / 2, 1);
    expect(estimatePictures({ ...real, imageProvider: "mock", vision: "mock" })).toBe(0);
  });
});
