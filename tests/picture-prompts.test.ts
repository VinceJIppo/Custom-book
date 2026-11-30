import { describe, expect, it } from "vitest";
import type { Book } from "@prisma/client";
import { buildCharacterSheetPrompt, buildEditPrompt, buildIllustrationPrompt, STYLE_DESCRIPTIONS } from "@/lib/providers/image/prompt";
import { ART_SYSTEM_PROMPT, artDirectionPrompt } from "@/lib/providers/anthropic/storyPrompts";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { misplacedSpreads, paginate, type LogicalPageRef } from "@/lib/books/paginate";
import { artTargetPx, pictureTextZone } from "@/lib/jobs/handlers/illustrate";
import { getTrim, illustrationTargetPx } from "@/lib/print/geometry";
import type { IllustrationRequest } from "@/lib/providers/image/types";
import type { StoryContext } from "@/lib/providers/story/types";
import { sampleChild, sampleOptions, superhero } from "./helpers";

const bible = { hair: "curly red hair", eyes: "green", skinTone: "fair", faceShape: "round", glasses: "none", freckles: "none", signatureOutfit: "yellow t-shirt and blue shorts", otherDetails: "" };
const img = (w: number, h = w) => ({ data: Buffer.from("x"), mimeType: "image/png", width: w, height: h });
const request = (over: Partial<IllustrationRequest> = {}): IllustrationRequest => ({
  characterRef: img(10),
  bible,
  childName: "Teddy",
  scene: { action: "Teddy builds a snowman in his coat and mittens", characters: ["Teddy"], setting: "a snowy yard", mood: "happy", framing: "wide", mustShow: ["Teddy's red mittens"], continuity: "" },
  style: "painted-whimsy",
  aspect: 1,
  textZone: "top",
  palette: [],
  label: "Page 1",
  ...over,
});

describe("house style", () => {
  const whimsy = STYLE_DESCRIPTIONS["painted-whimsy"];
  it("keeps the hand-painted look without freckles or forced magic details", () => {
    expect(whimsy).toMatch(/hand-painted/);
    expect(whimsy).toMatch(/rosy cheeks/);
    expect(whimsy).not.toMatch(/freckle/i);
    expect(whimsy).not.toMatch(/magical|enchanted|strawberr|teacup|butterfl|little stars/i);
    expect(whimsy).toMatch(/belong in this story's world/);
  });
});

describe("page picture prompt", () => {
  it("locks the hero's face and body, but lets clothes follow the scene", () => {
    const p = buildIllustrationPrompt(request());
    expect(p).toMatch(/exactly the same face, hair, skin tone and proportions as in that sheet/);
    expect(p).not.toMatch(/proportions and outfit/);
    expect(p).toMatch(/wears the sheet's outfit unless this page's scene says otherwise/);
    expect(p).toContain("usual outfit: yellow t-shirt and blue shorts");
    // A child without freckles is still told so.
    expect(p).toContain("freckles: none");
  });

  it("family members with a sheet change clothes only when the scene says so", () => {
    const p = buildIllustrationPrompt(request({ cast: [{ name: "Mama", label: "Teddy's mom", image: img(20), bible: null }] }));
    expect(p).toMatch(/Draw Mama exactly like that sheet, in the same art style, changing clothes only when this page's scene says so/);
  });
});

describe("picture edit prompt", () => {
  it("house-style edits keep the soft edges and never ask to clear room for words", () => {
    const p = buildEditPrompt({ instruction: "make him smile", style: "painted-whimsy", childName: "Teddy", hasCharacterRef: true, textZone: "top" });
    expect(p).not.toMatch(/Keep the top third/);
    expect(p).toMatch(/soft edges fading into the plain paper/);
  });

  it("classic-style edits still keep the text area calm", () => {
    const p = buildEditPrompt({ instruction: "make him smile", style: "crayon", childName: "Teddy", hasCharacterRef: false, textZone: "top" });
    expect(p).toMatch(/Keep the top third/);
    expect(p).not.toMatch(/soft edges fading/);
  });
});

describe("character drawing tries", () => {
  it("each try names its own pose, so tries look different without seeing each other", () => {
    const tries = [0, 1, 2].map((variant) => buildCharacterSheetPrompt({ style: "painted-whimsy", variant }));
    expect(new Set(tries).size).toBe(3);
    expect(tries[1]).toMatch(/open-mouthed laugh/);
    expect(tries[2]).toMatch(/shy smile with hands clasped/);
    expect(tries.join(" ")).not.toMatch(/interpretation/);
  });

  it("the third try changes the outfit color only when the parent typed no outfit", () => {
    expect(buildCharacterSheetPrompt({ style: "painted-whimsy", variant: 2 })).toMatch(/neutral everyday outfit in soft sage green/);
    const typed = buildCharacterSheetPrompt({ style: "painted-whimsy", variant: 2, outfit: "red dinosaur hoodie" });
    expect(typed).toContain("Outfit: red dinosaur hoodie.");
    expect(typed).not.toMatch(/sage green|different.*color/);
    expect(buildCharacterSheetPrompt({ style: "painted-whimsy", variant: 0 })).not.toMatch(/sage green/);
  });

  it("grown-ups get the same concrete tries", () => {
    const third = buildCharacterSheetPrompt({ style: "painted-whimsy", variant: 2, subject: "grownup" });
    expect(third).toMatch(/outfit in soft sage green/);
    expect(third).toMatch(/hands clasped/);
    expect(buildCharacterSheetPrompt({ style: "painted-whimsy", variant: 2, subject: "grownup", outfit: "a blue sweater" })).not.toMatch(/sage green/);
    expect(buildCharacterSheetPrompt({ style: "painted-whimsy", variant: 1, subject: "grownup" })).toMatch(/laugh/);
  });
});

describe("art direction prompt", () => {
  const theme = (id: string) => loadBuiltInThemeFiles().find((t) => t.id === id)!;
  const ctx = (over: Partial<StoryContext> = {}, style: StoryContext["options"]["style"] = "bold-comic"): StoryContext => ({
    child: sampleChild,
    theme: superhero(),
    options: { ...sampleOptions, style },
    ...over,
  });
  const draft = [{ pageNumber: 1, text: "Teddy rode down the trail." }];
  async function prompt(c: StoryContext) {
    const outline = (await new MockStoryProvider().generateOutline(c)).value;
    return artDirectionPrompt(c, outline, draft);
  }

  it("carries the story's picture rules into the scenes", async () => {
    const p = await prompt(ctx({ theme: theme("red-rock-loop") }));
    expect(p).toMatch(/This story's rules \(the pictures must follow them too/);
    expect(p).toMatch(/into mustShow or continuity on every page it applies to/);
    expect(p).toContain("a buckled helmet on every riding page");
  });

  it("tells the art director about the vignette look only for vignette styles", async () => {
    expect(await prompt(ctx({}, "painted-whimsy"))).toMatch(/This book uses the vignette look.*Use layout "fullBleed" and textZone "top" for every page and no spreads/);
    expect(await prompt(ctx({}, "gentle-ink-wash"))).toMatch(/vignette look/);
    expect(await prompt(ctx({}, "bold-comic"))).not.toMatch(/vignette look/);
  });

  it("asks for a cover with whole figures and no empty sky for the title", async () => {
    const p = await prompt(ctx());
    expect(p).toMatch(/coverScene: .*whole head and body in view/);
    expect(p).toMatch(/title is printed in its own band above the picture/);
    expect(p).not.toMatch(/open sky at the top for the title/);
  });

  it("describes family members from their character sheets and chosen hair length", async () => {
    const mama = { id: "m1", kind: "grownup" as const, name: "Bina", nickname: "Mama", relationship: "Mom", pronouns: "she" as const, look: "curly black hair" };
    const withSheet = await prompt(ctx({ cast: [mama], appearance: { people: { Mama: "hair: long black curls; eyes: brown; glasses: round gold glasses; hair length: long hair that falls well past the shoulders" } } }));
    expect(withSheet).toMatch(/Mama \(Mom, a real person\): hair: long black curls; eyes: brown; glasses: round gold glasses; hair length: long hair/);
    // No sheet description: the typed look, then the fallback.
    expect(await prompt(ctx({ cast: [mama] }))).toMatch(/Mama \(Mom, a real person\): curly black hair/);
    expect(await prompt(ctx({ cast: [{ ...mama, look: undefined }] }))).toMatch(/Mama \(Mom, a real person\): drawn from their character reference sheet/);
  });

  it("places a second spread on an even page and keeps faces off the fold", () => {
    expect(ART_SYSTEM_PROMPT).toMatch(/a second spread goes on an even page number/);
    expect(ART_SYSTEM_PROMPT).toMatch(/Keep faces and the main action out of the middle of the picture, where the pages fold/);
    expect(ART_SYSTEM_PROMPT).not.toMatch(/only on odd page numbers/);
    expect(ART_SYSTEM_PROMPT).toMatch(/On "imageTop" and "textSpot" pages the words sit outside the picture/);
  });
});

describe("spread placement", () => {
  const plan = (n: number, spreads: number[]) => Array.from({ length: n }, (_, i) => ({ pageNumber: i + 1, layout: spreads.includes(i + 1) ? "spread" : "fullBleed" }));
  const book = (layouts: string[]): LogicalPageRef[] =>
    [
      { id: "b", kind: "belongsTo", layout: "belongsTo" },
      { id: "d", kind: "dedication", layout: "dedication" },
      { id: "t", kind: "title", layout: "title" },
      ...layouts.map((l, i) => ({ id: `s${i + 1}`, kind: "story", layout: l })),
      { id: "e", kind: "theEnd", layout: "theEnd" },
    ] as LogicalPageRef[];
  const rules = { minPages: 24, maxPages: 800, multiple: 2 };

  it("flags a second spread on an odd page, and agrees with paginate", () => {
    expect(misplacedSpreads(plan(16, [3, 9]))).toEqual([9]);
    expect(misplacedSpreads(plan(16, [3, 8]))).toEqual([]);
    expect(misplacedSpreads(plan(16, [2]))).toEqual([2]);
    expect(misplacedSpreads(plan(16, []))).toEqual([]);
    expect(paginate(book(plan(16, [3, 8]).map((p) => p.layout)), rules).warnings).toEqual([]);
    expect(paginate(book(plan(16, [3, 9]).map((p) => p.layout)), rules).warnings[0]).toMatch(/right-hand page/);
  });
});

describe("picture shape and text room", () => {
  const square = getTrim("square-8.5");
  const bookOf = (style: string) => ({ style, trimSize: "square-8.5" }) as unknown as Book;

  it("pages with the words beside the picture reserve no text room in it", () => {
    expect(pictureTextZone({ layout: "imageTop", textZone: "bottom" })).toBeNull();
    expect(pictureTextZone({ layout: "textSpot", textZone: "bottom" })).toBeNull();
    expect(pictureTextZone({ layout: "fullBleed", textZone: "top" })).toBe("top");
    expect(pictureTextZone({ layout: "spread", textZone: "left" })).toBe("left");
  });

  it("vignette pictures all share one shape that fits under the words", () => {
    const shape = illustrationTargetPx("imageTop", square);
    for (const layout of ["fullBleed", "imageTop", "textSpot"] as const) expect(artTargetPx({ book: bookOf("painted-whimsy"), layout })).toEqual(shape);
    expect(artTargetPx({ book: bookOf("gentle-ink-wash"), layout: "textSpot" })).toEqual(shape);
    // A spread is still drawn across two pages.
    expect(artTargetPx({ book: bookOf("painted-whimsy"), layout: "spread" })).toEqual(illustrationTargetPx("spread", square));
  });

  it("classic styles keep each layout's own shape", () => {
    expect(artTargetPx({ book: bookOf("crayon"), layout: "fullBleed" })).toEqual(illustrationTargetPx("fullBleed", square));
    expect(artTargetPx({ book: bookOf("crayon"), layout: "textSpot" })).toEqual(illustrationTargetPx("textSpot", square));
  });

  it("a vignette edit keeps the shape the picture was drawn at, and the cover keeps its own size", () => {
    const edited = artTargetPx({ book: bookOf("painted-whimsy"), layout: "fullBleed", editFrom: img(1024, 1024) });
    expect(edited.aspect).toBe(1);
    expect(edited.widthPx).toBe(edited.heightPx);
    expect(artTargetPx({ book: bookOf("painted-whimsy"), layout: "fullBleed", targetOverride: { widthPx: 2000, heightPx: 1000 } })).toEqual({ widthPx: 2000, heightPx: 1000, aspect: 2 });
  });
});
