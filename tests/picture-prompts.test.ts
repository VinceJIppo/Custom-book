import { describe, expect, it } from "vitest";
import type { Book } from "@prisma/client";
import { buildCharacterSheetPrompt, buildEditPrompt, buildIllustrationPrompt, STYLE_DESCRIPTIONS, techniqueOf } from "@/lib/providers/image/prompt";
import { ART_SYSTEM_PROMPT, artDirectionPrompt } from "@/lib/providers/anthropic/storyPrompts";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { misplacedSpreads, paginate, settleLayouts, type LogicalPageRef } from "@/lib/books/paginate";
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

  it("recurring characters keep their kind and never gain glasses, but may change what the scene changes", () => {
    const p = buildIllustrationPrompt(request({ story: { summary: "", pageText: "", characters: ["Teddy (a young boy): yellow t-shirt, no hat.", "Pip (a small red fox): blue scarf."] } }));
    expect(p).toMatch(/never change their species and never add glasses/);
    expect(p).toMatch(/keep their colors, size, clothes and accessories the same, and add no hats or anything not listed, unless this page's scene says something changed/);
    // The old blanket order fought a scene that puts on a helmet or pajamas.
    expect(p).not.toMatch(/never change their species, colors, size, clothes or accessories/);
  });

  it("a spread keeps faces off the fold and the words' side clear", () => {
    const left = buildIllustrationPrompt(request({ style: "crayon", layout: "spread", textZone: "left" }));
    expect(left).toMatch(/spans two facing pages that fold down the middle: keep every face and the main action well to one side of the center line/);
    expect(left).toMatch(/Keep the left third of the image calm/);
    expect(left).toMatch(/Put the faces and main action in the right half of the picture, well away from the middle/);
    expect(left).not.toMatch(/right two thirds/);
    expect(buildIllustrationPrompt(request({ style: "crayon", layout: "spread", textZone: "right" }))).toMatch(/in the left half of the picture/);
    // A spread in a vignette book (only older books have one) is not centered on the fold either.
    const vignette = buildIllustrationPrompt(request({ layout: "spread", textZone: "left" }));
    expect(vignette).toMatch(/fold down the middle/);
    expect(vignette).not.toMatch(/vignette in the middle of a plain white page/);
  });

  it("single pages get no fold line", () => {
    const page = buildIllustrationPrompt(request({ style: "crayon", layout: "fullBleed", textZone: "left" }));
    expect(page).not.toMatch(/fold/);
    expect(page).toMatch(/Put the main action in the right two thirds/);
    expect(buildIllustrationPrompt(request({ layout: "fullBleed" }))).toMatch(/vignette in the middle of a plain white page/);
  });
});

describe("character sheets and edits use the painting technique only", () => {
  it("the house style's scene dressing stays off sheets and edits, but pages keep it", () => {
    const sheet = buildCharacterSheetPrompt({ style: "painted-whimsy", variant: 0 });
    const grownup = buildCharacterSheetPrompt({ style: "painted-whimsy", variant: 0, subject: "grownup" });
    const edit = buildEditPrompt({ instruction: "make him smile", style: "painted-whimsy", childName: "Teddy", hasCharacterRef: true, textZone: null });
    for (const p of [sheet, grownup, edit]) {
      expect(p).toContain(techniqueOf("painted-whimsy"));
      expect(p).not.toMatch(/gingham|bows|polka dots|belong in this story's world|warm cream paper/);
    }
    expect(techniqueOf("painted-whimsy")).toMatch(/gouache and soft watercolor/);
    expect(buildIllustrationPrompt(request())).toContain(STYLE_DESCRIPTIONS["painted-whimsy"]);
  });

  it("other styles keep their full text everywhere", () => {
    expect(techniqueOf("crayon")).toBe(STYLE_DESCRIPTIONS.crayon);
    expect(buildCharacterSheetPrompt({ style: "crayon", variant: 0 })).toContain(STYLE_DESCRIPTIONS.crayon);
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
    expect(tries[2]).toMatch(/shy smile with hands clasped in front in the front view/);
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
    expect(third).toMatch(/hands clasped in front in the front view/);
    expect(buildCharacterSheetPrompt({ style: "painted-whimsy", variant: 2, subject: "grownup", outfit: "a blue sweater" })).not.toMatch(/sage green/);
    expect(buildCharacterSheetPrompt({ style: "painted-whimsy", variant: 1, subject: "grownup" })).toMatch(/laugh/);
  });
});

describe("a newborn drawn from a description", () => {
  const description = "a newborn baby with a soft fuzz of fine light brown hair, dark brown eyes and light olive skin; a dimple";
  const newborn = (over: { variant?: number; outfit?: string } = {}) => buildCharacterSheetPrompt({ style: "painted-whimsy", variant: 0, subject: "newborn", description, ...over });

  it("says there are no photos and draws exactly the baby described", () => {
    const p = newborn();
    expect(p).toContain("There are no photos.");
    expect(p).toContain(`exactly as described: ${description}.`);
    expect(p).not.toMatch(/attached photos/);
    expect(p).toContain(techniqueOf("painted-whimsy"));
  });

  it("keeps a tiny baby who is never standing, always dressed, and on their own", () => {
    const p = newborn();
    expect(p).toMatch(/Never a toddler: never standing, sitting up alone, crawling or holding anything\./);
    expect(p).toContain("Outfit: a soft plain long-sleeved sleepsuit.");
    expect(p).toMatch(/Always fully dressed\. No grown-ups, hands, toys or bottles/);
    // The home page's portrait crop expects the front view on the left with the head at the top; eyes open for their color.
    expect(p).toMatch(/on the left a front view .* with the head at the top/);
    expect(p).toMatch(/eyes open so their color shows/);
  });

  it("names its own pose on each try, and a typed outfit replaces the sleepsuit", () => {
    const tries = [0, 1, 2].map((variant) => newborn({ variant }));
    expect(new Set(tries).size).toBe(3);
    expect(tries[1]).toMatch(/little fists up by the cheeks/);
    expect(tries[2]).toMatch(/one tiny foot kicking/);
    expect(tries[2]).toContain("sleepsuit in soft sage green");
    const typed = newborn({ variant: 2, outfit: "a white swaddle with blue stars" });
    expect(typed).toContain("Outfit: a white swaddle with blue stars.");
    expect(typed).not.toMatch(/sage green|sleepsuit/);
  });

  it("has no dashes the image service would read", () => {
    expect([0, 1, 2].map((variant) => newborn({ variant })).join(" ")).not.toMatch(/[–—]/);
  });
});

describe("a pet drawn from photos", () => {
  const pet = (over: { variant?: number; outfit?: string; species?: string } = {}) => buildCharacterSheetPrompt({ style: "painted-whimsy", variant: 0, subject: "pet", species: "golden retriever", ...over });

  it("draws only the pet, as a real animal, with no people", () => {
    const p = pet();
    expect(p).toContain("The attached photos show a real family pet, a golden retriever.");
    expect(p).toContain("Draw only the pet: leave out every person, other animal and the photo's background.");
    expect(p).toMatch(/natural animal anatomy: it stands and moves like a real golden retriever, never like a person/);
    expect(p).toMatch(/every marking in the same place/);
    expect(p).not.toMatch(/the real child|grown-up|Keep the child's age/);
    expect(p).toMatch(/on the left a front view of the whole animal with the face toward us and the head at the top/);
  });

  it("wears nothing unless the parent asks, and each try is a different look", () => {
    expect(pet()).toContain("No clothes. Keep a collar only if the photos show one.");
    expect(pet({ outfit: "a red bandana" })).toContain("It wears: a red bandana.");
    expect(pet({ outfit: "a red bandana" })).not.toMatch(/No clothes/);
    expect(new Set([0, 1, 2].map((variant) => pet({ variant }))).size).toBe(3);
    expect(pet({ species: "owl" })).toContain("a real family pet, an owl.");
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
    expect(p).toMatch(/into continuity on every page it applies to; use mustShow for it only when that page's words are about it, and keep mustShow to at most 6 items/);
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
    expect(ART_SYSTEM_PROMPT).toMatch(/Keep faces and the main action out of the middle of the picture, where the pages fold, and say in that page's action where the faces go/);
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

  it("settles a misplaced spread into one page, keeping its words' side, so paginate has nothing to cut", () => {
    const planned = plan(16, [3, 9]).map((p) => ({ ...p, textZone: p.layout === "spread" ? "left" : "top" }));
    const settled = settleLayouts(planned, "crayon");
    expect(settled.find((p) => p.pageNumber === 3)).toMatchObject({ layout: "spread", textZone: "left" });
    expect(settled.find((p) => p.pageNumber === 9)).toMatchObject({ layout: "fullBleed", textZone: "left" });
    expect(misplacedSpreads(settled)).toEqual([]);
    expect(paginate(book(settled.map((p) => p.layout)), rules).warnings).toEqual([]);
    // Nothing to fix: the same plans come back.
    const fine = plan(16, [3, 8]);
    expect(settleLayouts(fine, "crayon")).toBe(fine);
  });

  it("vignette books get one layout on every page, from any plan", () => {
    const settled = settleLayouts(plan(12, [3, 8]).map((p) => ({ ...p, textZone: "bottom" })), "gentle-ink-wash");
    expect(settled.every((p) => p.layout === "fullBleed" && p.textZone === "top")).toBe(true);
    expect(settleLayouts(plan(12, []).map((p) => ({ ...p, textZone: "bottom" })), "painted-whimsy").every((p) => p.textZone === "top")).toBe(true);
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
