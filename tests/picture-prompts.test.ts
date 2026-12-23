import { describe, expect, it } from "vitest";
import type { Book } from "@prisma/client";
import { buildCharacterSheetPrompt, buildEditPrompt, buildIllustrationPrompt, buildSetPicturePrompt, STYLE_DESCRIPTIONS, techniqueOf, WOMAN_OUTFITS } from "@/lib/providers/image/prompt";
import { ART_SYSTEM_PROMPT, artDirectionPrompt } from "@/lib/providers/anthropic/storyPrompts";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { misplacedSpreads, paginate, settleLayouts, type LogicalPageRef } from "@/lib/books/paginate";
import { artTargetPx, pictureTextZone } from "@/lib/jobs/handlers/illustrate";
import { getTrim, illustrationTargetPx } from "@/lib/print/geometry";
import { referenceImages, sheetImages, type IllustrationRequest, type SceneSet } from "@/lib/providers/image/types";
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
    expect(p).toMatch(/keep their hair, colors, size, clothes and accessories the same, and add no hats or anything not listed, unless this page's scene says something changed/);
    // One character per line, so a busy page never runs two descriptions together.
    expect(p).toContain("\n- Teddy (a young boy): yellow t-shirt, no hat.\n- Pip (a small red fox): blue scarf.");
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

/** Today's prompts, stored before the set lines were added: a request without a set must still give exactly these. */
const BEFORE_SET = {
  "rich": "Illustration for one page of a children's picture book. Art style: delicate hand-painted children's book illustration in gouache and soft watercolor with fine colored-pencil linework, a nostalgic vintage-storybook feeling of childlike wonder: a soft, dreamy pastel palette of blush pink, butter yellow, powder blue, mint and cream with small touches of rose red; soft rosy cheeks; dainty florals, ribbons, bows, gingham and polka dots; small, charming details to discover that belong in this story's world; gentle glowing light and visible brush and paper texture; sweet and tender; the scene floats on warm cream paper with soft painterly edges that fade into the paper, no border or frame.\nThe first attached image is the approved character sheet for Teddy. Draw Teddy with exactly the same face, hair, skin tone and proportions as in that sheet, in the same art style. Teddy wears the sheet's outfit unless this page's scene says otherwise (for example pajamas, a coat and mittens, or a helmet).\nTeddy (the hero, a young child) must look exactly like the character in the reference image: hair: curly red hair; eyes: green; skin tone: fair; face: round; glasses: none; freckles: none; usual outfit: yellow t-shirt and blue shorts.\nThe second attached image is the approved character sheet for Mama, Teddy's mom. Draw Mama exactly like that sheet: curly black hair, in the same art style, changing clothes only when this page's scene says so.\nRex, Teddy's dog, looks like this: a friendly beagle. Keep them looking the same on every page. Rex is always a real beagle with natural animal anatomy, the same size next to Teddy, no clothes unless the scene says so.\nRecurring characters, drawn the same on every page of this book (never change their species and never add glasses; keep their hair, colors, size, clothes and accessories the same, and add no hats or anything not listed, unless this page's scene says something changed):\n- Teddy (a young boy): yellow t-shirt.\nThe whole story, for context (draw only this page's moment): Teddy learns to look where he wants to go.\nThe page before shows: Teddy rides past the twisty tree.\nThe page after shows: Teddy tries to bump over the rock.\nThe words on this page (for meaning only; never draw any words): \"The rock sat in the bend.\"\nScene: Teddy rolls up to the round rock in the narrow bend.\nThe picture MUST clearly show, exactly as described: the round rock filling the bend.\nKeep consistent with the rest of the book: Teddy wears his buckled helmet.\nCharacters present: Teddy, Mama.\nSetting: the narrow bend of a red desert trail.\nMood: puzzled. Camera: from behind Teddy.\nColor palette leaning on #C65A3A, #E6B98F.\nDraw the scene as a small, airy vignette in the middle of a plain white page: generous empty white space all around, edges fading softly into the white paper, no background color filling the frame.\nParent's note for this picture: make him smile\nKeep every face and important detail well inside the frame, away from the edges (the page will be trimmed and bound). Show every character's whole head, hair and raised hands, with clear space above the tallest head: the top edge must never cut through a head or face.\nAbsolutely no text, no letters, no numbers, no words, no captions, no speech bubbles, no signs with words, no logos, no watermarks.\nWholesome and G-rated for young children. Nothing scary, violent or unsafe. Only original characters; no trademarked or copyrighted characters.",
  "plain": "Illustration for one page of a children's picture book. Art style: hand-drawn crayon and colored pencil illustration as a talented child might draw: waxy strokes, textured fills, cheerful and loose.\nScene: Teddy waves.\nCharacters present: Teddy.\nSetting: a yard.\nMood: happy. Camera: wide.\nKeep every face and important detail well inside the frame, away from the edges (the page will be trimmed and bound). Show every character's whole head, hair and raised hands, with clear space above the tallest head: the top edge must never cut through a head or face.\nAbsolutely no text, no letters, no numbers, no words, no captions, no speech bubbles, no signs with words, no logos, no watermarks.\nWholesome and G-rated for young children. Nothing scary, violent or unsafe. Only original characters; no trademarked or copyrighted characters.",
  "edit": "Edit the first attached image (a children's picture book illustration) as requested, keeping everything else the same: composition, art style, colors and characters.\nThe second attached image is the character sheet for Teddy; keep Teddy looking exactly like it.\nRequested change: make him smile\nArt style: hand-drawn crayon and colored pencil illustration as a talented child might draw: waxy strokes, textured fills, cheerful and loose.\nKeep the top third of the image calm and uncluttered (open sky, a plain wall or soft background) with no faces or important details there, because text will be placed over it.\nAbsolutely no text, no letters, no numbers, no words, no captions, no speech bubbles, no signs with words, no logos, no watermarks.\nWholesome and G-rated for young children. Nothing scary, violent or unsafe. Only original characters; no trademarked or copyrighted characters."
};

describe("the book's set in the picture prompt", () => {
  const world = "smooth rust-red dirt with little bumps; red sandstone towers far back under a clear blue sky; grey-green junipers and sage; never green lawn, meadow or pale sand";
  const bend = { name: "the narrow bend", layout: "seen from the trail looking into the bend, which curves to the right: the trail narrows to one small bike wide; the twisty juniper stands on the right just past the bend" };
  const rock = { name: "the round rock", look: "a smooth round rust-red boulder as tall as the hero's handlebars; it fills the narrowest point of the bend, leaving one wheel-wide strip of smooth dirt on the juniper side" };
  const plateImg = img(1024, 683);
  const plate = (same: boolean) => ({ image: plateImg, placeName: "the narrow bend", same });
  const sameBend: SceneSet = { world, indoor: false, place: bend, props: [{ ...rock, here: true }], plate: plate(true) };
  const cast = [{ name: "Mama", label: "Teddy's mom", kind: "grownup" as const, image: img(20), bible: null, look: "curly black hair" }];

  it("a page in the set picture's place gets the land right after the art style, the set picture, the place and the prop", () => {
    const lines = buildIllustrationPrompt(request({ set: sameBend })).split("\n");
    expect(lines[0]).toMatch(/^Illustration for one page of a children's picture book\. Art style: /);
    expect(lines[1]).toBe(`The land in this book, the same on every page (keep these colors even where the art style's own palette would differ): ${world}`);
    const p = lines.join("\n");
    expect(p).toContain("The last attached image is this book's set picture of the narrow bend, drawn with nobody in it. This page happens in exactly that place:");
    expect(p).toContain(`The narrow bend always looks like this, whatever the camera angle: ${bend.layout}`);
    expect(p).toContain(`The round rock looks exactly like this wherever it appears: ${rock.look}`);
    // The set lines come after the people and before the story.
    expect(p.indexOf("set picture of the narrow bend")).toBeGreaterThan(p.indexOf("character sheet for Teddy"));
    expect(p.indexOf("set picture of the narrow bend")).toBeLessThan(p.indexOf("Scene:"));
  });

  it("a page somewhere else matches only the land, with none of the bend's props", () => {
    const p = buildIllustrationPrompt(request({ set: { world, indoor: false, props: [], plate: plate(false) } }));
    expect(p).toContain("This page happens somewhere else in the same land, so do not copy that place's layout or the objects in it");
    expect(p).not.toMatch(/round rock|always looks like this|in exactly that place/);
  });

  it("a bend page before the words bring the rock in keeps its spot clear", () => {
    const p = buildIllustrationPrompt(request({ set: { ...sameBend, props: [{ ...rock, here: false }] } }));
    expect(p).toContain("The round rock is not here on this page: leave its spot clear. Everything else in the place stays as described.");
    expect(p).not.toContain("looks exactly like this wherever it appears");
  });

  it("an indoor page has no land line and no set picture", () => {
    const p = buildIllustrationPrompt(request({ set: { world: "", indoor: true, place: { name: "the kitchen", layout: "a small yellow kitchen seen from the door" }, props: [] } }));
    expect(p).not.toMatch(/The land in this book|set picture/);
    expect(p).toContain("The kitchen always looks like this, whatever the camera angle: a small yellow kitchen seen from the door");
  });

  it("the cover matches the land only: no place and no props", () => {
    const p = buildIllustrationPrompt(request({ label: "Cover", set: { world, indoor: false, props: [], plate: plate(false) } }));
    expect(p).toContain("The land in this book, the same on every page");
    expect(p).toContain("This page happens somewhere else in the same land");
    expect(p).not.toMatch(/always looks like this|round rock/);
  });

  it("a parent's note wins over the set picture", () => {
    expect(buildIllustrationPrompt(request({ note: "make him smile", set: sameBend }))).toContain("Parent's note for this picture (follow it where it differs from the set picture or the descriptions above): make him smile");
  });

  it("without a set the prompt is exactly today's", () => {
    const bibleRich = { hair: "curly red hair", eyes: "green", skinTone: "fair", faceShape: "round", glasses: "none", freckles: "none", signatureOutfit: "yellow t-shirt and blue shorts", otherDetails: "" };
    const rich = buildIllustrationPrompt({
      characterRef: img(10), bible: bibleRich, childName: "Teddy",
      scene: { action: "Teddy rolls up to the round rock in the narrow bend", characters: ["Teddy", "Mama"], setting: "the narrow bend of a red desert trail", mood: "puzzled", framing: "from behind Teddy", mustShow: ["the round rock filling the bend"], continuity: "Teddy wears his buckled helmet" },
      style: "painted-whimsy", aspect: 1.5, textZone: "top", layout: "fullBleed", palette: ["#C65A3A", "#E6B98F"], label: "Page 4", note: "make him smile",
      story: { summary: "Teddy learns to look where he wants to go.", pageText: "The rock sat in the bend.", previousMoment: "Teddy rides past the twisty tree", nextMoment: "Teddy tries to bump over the rock", characters: ["Teddy (a young boy): yellow t-shirt."] },
      cast: [{ name: "Mama", label: "Teddy's mom", kind: "grownup", image: img(20), bible: null, look: "curly black hair" }, { name: "Rex", label: "Teddy's dog", kind: "pet", species: "beagle", image: null, bible: null }],
    });
    expect(rich).toBe(BEFORE_SET.rich);
    const plain = buildIllustrationPrompt({ characterRef: null, bible: null, childName: "Teddy", scene: { action: "Teddy waves", characters: [], setting: "a yard", mood: "happy", framing: "wide", mustShow: [], continuity: "" }, style: "crayon", aspect: 1, textZone: null, palette: [], label: "Cover" });
    expect(plain).toBe(BEFORE_SET.plain);
    expect(buildEditPrompt({ instruction: "make him smile", style: "crayon", childName: "Teddy", hasCharacterRef: true, textZone: "top" })).toBe(BEFORE_SET.edit);
  });

  it("attaches the set picture last, so the cast's ordinals don't move", () => {
    const req = request({ cast, set: sameBend });
    expect(referenceImages(req)).toEqual([req.characterRef, cast[0].image, plateImg]);
    expect(buildIllustrationPrompt(req)).toContain("The second attached image is the approved character sheet for Mama");
    expect(referenceImages(request({ cast }))).toEqual([req.characterRef, cast[0].image]);
  });

  it("the set picture is drawn with nobody in it, from the land, the place and its props only", () => {
    const p = buildSetPicturePrompt(request({ kind: "set", characterRef: null, bible: null, set: { world, indoor: false, place: bend, props: [{ ...rock, here: true }] } }));
    expect(buildIllustrationPrompt(request({ kind: "set", characterRef: null, bible: null, set: { world, indoor: false, place: bend, props: [{ ...rock, here: true }] } }))).toBe(p);
    expect(p).toMatch(/^A set picture for a children's picture book: one place from the story, drawn once with nobody in it/);
    expect(p).toContain("Nobody is in the picture: no people, no animals, no bikes, toys or bags.");
    expect(p).toContain(`The land in this book (keep these colors even where the art style's own palette would differ): ${world}`);
    expect(p).toContain(`The place: the narrow bend. ${bend.layout}`);
    expect(p).toContain(`Show these exactly as described, in their places: the round rock: ${rock.look}.`);
    expect(p).toContain("let only the outer edges fade softly into the paper");
    expect(p).not.toMatch(/character sheet|Characters present|The words on this page|Scene:/);
    expect(buildSetPicturePrompt(request({ kind: "set", style: "crayon", set: { world, indoor: false, place: bend, props: [] } }))).not.toMatch(/Show these exactly|fade softly/);
    // The automatic redraw after a failed check tells the model what to fix.
    expect(p).not.toContain("Important corrections");
    const redraw = buildSetPicturePrompt(request({ kind: "set", note: "Important corrections: The picture must match the words on the page. Fix: the rock should fill the bend.", set: { world, indoor: false, place: bend, props: [] } }));
    expect(redraw).toContain("Important corrections: The picture must match the words on the page. Fix: the rock should fill the bend.");
    expect(redraw.indexOf("Important corrections")).toBeLessThan(redraw.indexOf("Absolutely no text"));
  });

  it("an edit keeps the place and the land", () => {
    const p = buildEditPrompt({ instruction: "make him smile", style: "crayon", childName: "Teddy", hasCharacterRef: true, textZone: "top", keep: `${world}; the round rock: ${rock.look}` });
    expect(p).toContain(`Keep the place and the land exactly as they are in the first image unless the requested change is about them: ${world}; the round rock:`);
    expect(p.indexOf("Keep the place and the land")).toBeGreaterThan(p.indexOf("Requested change: make him smile"));
  });
});

/** Today's prompts for a book with a set picture, stored before the continuity plan existed: a page with no plan must still give exactly these. */
const BEFORE_PLAN = {
  "same": "Illustration for one page of a children's picture book. Art style: hand-drawn crayon and colored pencil illustration as a talented child might draw: waxy strokes, textured fills, cheerful and loose.\nThe land in this book, the same on every page (keep these colors even where the art style's own palette would differ): smooth rust-red dirt with little bumps; red sandstone towers far back under a clear blue sky; grey-green junipers and sage; never green lawn, meadow or pale sand\nThe first attached image is the approved character sheet for Teddy. Draw Teddy with exactly the same face, hair, skin tone and proportions as in that sheet, in the same art style. Teddy wears the sheet's outfit unless this page's scene says otherwise (for example pajamas, a coat and mittens, or a helmet).\nTeddy (the hero, a young child) must look exactly like the character in the reference image: hair: curly red hair; eyes: green; skin tone: fair; face: round; glasses: none; freckles: none; usual outfit: yellow t-shirt and blue shorts.\nThe second attached image is the approved character sheet for Mama, Teddy's mom. Draw Mama exactly like that sheet: curly black hair, in the same art style, changing clothes only when this page's scene says so.\nThe last attached image is this book's set picture of the narrow bend, drawn with nobody in it. This page happens in exactly that place: copy its ground color and texture, its rocks, trees and plants and where each one stands, its light, and every object in it at the same size, shape and color. The camera may come closer, pull back or turn a little as this page's camera line asks, but nothing in the place moves, grows, shrinks or changes color. Do not copy its empty look: add this page's people and action, drawn only from their character sheets and descriptions. If this page's scene says something in the place has changed, show that change and keep everything else.\nThe narrow bend always looks like this, whatever the camera angle: seen from the trail looking into the bend, which curves to the right: the trail narrows to one small bike wide; the twisty juniper stands on the right just past the bend\nThe round rock looks exactly like this wherever it appears: a smooth round rust-red boulder as tall as the hero's handlebars; it fills the narrowest point of the bend, leaving one wheel-wide strip of smooth dirt on the juniper side\nThe whole story, for context (draw only this page's moment): Teddy learns to look where he wants to go.\nThe page before shows: Teddy rides past the twisty tree.\nThe page after shows: Teddy tries to bump over the rock.\nThe words on this page (for meaning only; never draw any words): \"The rock sat in the bend.\"\nScene: Teddy rolls up to the round rock in the narrow bend.\nThe picture MUST clearly show, exactly as described: the round rock filling the bend.\nKeep consistent with the rest of the book: Teddy wears his buckled helmet.\nCharacters present: Teddy, Mama.\nSetting: the narrow bend of a red desert trail.\nMood: puzzled. Camera: from behind Teddy.\nKeep the top third of the image calm and uncluttered (open sky, a plain wall or soft background) with no faces or important details there, because text will be placed over it.\nParent's note for this picture (follow it where it differs from the set picture or the descriptions above): make him smile\nKeep every face and important detail well inside the frame, away from the edges (the page will be trimmed and bound). Show every character's whole head, hair and raised hands, with clear space above the tallest head: the top edge must never cut through a head or face.\nAbsolutely no text, no letters, no numbers, no words, no captions, no speech bubbles, no signs with words, no logos, no watermarks.\nWholesome and G-rated for young children. Nothing scary, violent or unsafe. Only original characters; no trademarked or copyrighted characters.",
  "elsewhere": "Illustration for one page of a children's picture book. Art style: hand-drawn crayon and colored pencil illustration as a talented child might draw: waxy strokes, textured fills, cheerful and loose.\nThe land in this book, the same on every page (keep these colors even where the art style's own palette would differ): smooth rust-red dirt with little bumps; red sandstone towers far back under a clear blue sky; grey-green junipers and sage; never green lawn, meadow or pale sand\nThe first attached image is the approved character sheet for Teddy. Draw Teddy with exactly the same face, hair, skin tone and proportions as in that sheet, in the same art style. Teddy wears the sheet's outfit unless this page's scene says otherwise (for example pajamas, a coat and mittens, or a helmet).\nTeddy (the hero, a young child) must look exactly like the character in the reference image: hair: curly red hair; eyes: green; skin tone: fair; face: round; glasses: none; freckles: none; usual outfit: yellow t-shirt and blue shorts.\nThe second attached image is the approved character sheet for Mama, Teddy's mom. Draw Mama exactly like that sheet: curly black hair, in the same art style, changing clothes only when this page's scene says so.\nThe last attached image is this book's set picture of the narrow bend, drawn with nobody in it. This page happens somewhere else in the same land, so do not copy that place's layout or the objects in it; match only the land: the same ground color and texture, the same kinds and colors of rock and plants, the same sky and light.\nThe whole story, for context (draw only this page's moment): Teddy learns to look where he wants to go.\nThe page before shows: Teddy rides past the twisty tree.\nThe page after shows: Teddy tries to bump over the rock.\nThe words on this page (for meaning only; never draw any words): \"The rock sat in the bend.\"\nScene: Teddy rolls up to the round rock in the narrow bend.\nThe picture MUST clearly show, exactly as described: the round rock filling the bend.\nKeep consistent with the rest of the book: Teddy wears his buckled helmet.\nCharacters present: Teddy, Mama.\nSetting: the narrow bend of a red desert trail.\nMood: puzzled. Camera: from behind Teddy.\nKeep the top third of the image calm and uncluttered (open sky, a plain wall or soft background) with no faces or important details there, because text will be placed over it.\nParent's note for this picture (follow it where it differs from the set picture or the descriptions above): make him smile\nKeep every face and important detail well inside the frame, away from the edges (the page will be trimmed and bound). Show every character's whole head, hair and raised hands, with clear space above the tallest head: the top edge must never cut through a head or face.\nAbsolutely no text, no letters, no numbers, no words, no captions, no speech bubbles, no signs with words, no logos, no watermarks.\nWholesome and G-rated for young children. Nothing scary, violent or unsafe. Only original characters; no trademarked or copyrighted characters.",
  "set": "A set picture for a children's picture book: one place from the story, drawn once with nobody in it, so every page set there can match it. Art style: hand-drawn crayon and colored pencil illustration as a talented child might draw: waxy strokes, textured fills, cheerful and loose.\nThe land in this book (keep these colors even where the art style's own palette would differ): smooth rust-red dirt with little bumps; red sandstone towers far back under a clear blue sky; grey-green junipers and sage; never green lawn, meadow or pale sand\nThe place: the narrow bend. seen from the trail looking into the bend, which curves to the right: the trail narrows to one small bike wide; the twisty juniper stands on the right just past the bend\nShow these exactly as described, in their places: the round rock: a smooth round rust-red boulder as tall as the hero's handlebars; it fills the narrowest point of the bend, leaving one wheel-wide strip of smooth dirt on the juniper side.\nNobody is in the picture: no people, no animals, no bikes, toys or bags. Show the whole place large and clear from the viewpoint its description gives, filling most of the picture, in the story's usual light.\nAbsolutely no text, no letters, no numbers, no words, no captions, no speech bubbles, no signs with words, no logos, no watermarks.\nWholesome and G-rated for young children. Nothing scary, violent or unsafe. Only original characters; no trademarked or copyrighted characters."
};

describe("this page's plan in the picture prompt", () => {
  const world = "smooth rust-red dirt with little bumps; red sandstone towers far back under a clear blue sky; grey-green junipers and sage; never green lawn, meadow or pale sand";
  const bend = { name: "the narrow bend", layout: "seen from the trail looking into the bend, which curves to the right: the trail narrows to one small bike wide; the twisty juniper stands on the right just past the bend" };
  const rock = { name: "the round rock", look: "a smooth round rust-red boulder as tall as the hero's handlebars; it fills the narrowest point of the bend, leaving one wheel-wide strip of smooth dirt on the juniper side" };
  const spots = ["on the trail left of the round rock", "on the thin smooth strip in front of the round rock", "on the trail right of the round rock, by the twisty tree", "on the trail right of the twisty tree, where it starts to widen"];
  const planned = {
    lines: [
      "Theo: on the trail right of the twisty tree, where it starts to widen, facing right; rides his small green pedal bike; wears his usual outfit from the character sheet and his buckled green helmet.",
      "Dad: on the thin smooth strip in front of the round rock, just left of Theo, following him, facing right; walks, no bike; carries the water bag on one shoulder.",
      "Oliver: rides in the back carrier on Dad's back.",
      "The sky and light: warm afternoon after night rain, clear blue sky.",
    ],
    away: ["the small grey bird (flew off)"],
    changed: ['Theo moved right, from "on the thin smooth strip in front of the round rock" to "on the trail right of the twisty tree, where it starts to widen".'],
  };
  const old = (over: Partial<IllustrationRequest> = {}): IllustrationRequest => ({
    characterRef: img(10),
    bible,
    childName: "Teddy",
    scene: { action: "Teddy rolls up to the round rock in the narrow bend", characters: ["Teddy", "Mama"], setting: "the narrow bend of a red desert trail", mood: "puzzled", framing: "from behind Teddy", mustShow: ["the round rock filling the bend"], continuity: "Teddy wears his buckled helmet", place: "bend" },
    style: "crayon",
    aspect: 1.5,
    textZone: "top",
    layout: "fullBleed",
    palette: [],
    label: "Page 4",
    note: "make him smile",
    story: { summary: "Teddy learns to look where he wants to go.", pageText: "The rock sat in the bend.", previousMoment: "Teddy rides past the twisty tree", nextMoment: "Teddy tries to bump over the rock", characters: [] },
    cast: [{ name: "Mama", label: "Teddy's mom", kind: "grownup", image: img(20), bible: null, look: "curly black hair" }],
    set: { world, indoor: false, place: bend, props: [{ ...rock, here: true }], plate: { image: img(1024, 683), placeName: "the narrow bend", same: true } },
    ...over,
  });
  const withPlan = (over: Partial<IllustrationRequest> = {}) => {
    const base = old(over);
    return { ...base, scene: { ...base.scene, plan: planned }, set: { ...base.set!, place: { ...bend, spots } } };
  };

  it("an old book with a set picture but no plan gets exactly today's prompt, even where its place now has spots", () => {
    expect(buildIllustrationPrompt(old())).toBe(BEFORE_PLAN.same);
    expect(buildIllustrationPrompt(old({ set: { world, indoor: false, props: [], plate: { image: img(1024, 683), placeName: "the narrow bend", same: false } } }))).toBe(BEFORE_PLAN.elsewhere);
    // A stale plan is dropped before the prompt (lib/books/state.ts freshScene); spots alone change nothing.
    const spotsOnly = old();
    expect(buildIllustrationPrompt({ ...spotsOnly, set: { ...spotsOnly.set!, place: { ...bend, spots } } })).toBe(BEFORE_PLAN.same);
    expect(buildIllustrationPrompt({ ...spotsOnly, scene: { ...spotsOnly.scene, plan: { lines: [], away: [], changed: [] } } })).toBe(BEFORE_PLAN.same);
  });

  it("puts the plan between the words and the scene, with who is not there, what changed and the spots left to right", () => {
    const p = buildIllustrationPrompt(withPlan());
    const lines = p.split("\n");
    const start = lines.indexOf("This page's plan, made from the words of the whole book: where everyone is and how things stand on this page. The pages are drawn one at a time, so follow it exactly, even where the set picture, the camera line or anything else here suggests something different:");
    expect(start).toBeGreaterThan(lines.findIndex((l) => l.startsWith("The words on this page")));
    expect(lines.slice(start + 1, start + 5)).toEqual(planned.lines.map((l) => `- ${l}`));
    expect(lines[start + 5]).toBe("Not in this picture at all: the small grey bird (flew off).");
    expect(lines[start + 6]).toBe(`Since the page before: ${planned.changed[0]}`);
    expect(lines[start + 7]).toBe(`In the narrow bend, from left to right: ${spots.join("; ")}.`);
    expect(lines[start + 8]).toBe("Scene: Teddy rolls up to the round rock in the narrow bend.");
    // Clothes and the parent's note give way to the plan in words too.
    expect(p).toContain("Teddy wears the sheet's outfit unless this page's plan or scene says otherwise");
    expect(p).toContain("changing clothes only when this page's plan or scene says so");
    expect(p).toContain("Parent's note for this picture (follow it where it differs from the set picture, this page's plan or the descriptions above): make him smile");
  });

  it("with plan lines the set picture is the map of the place, never turned round, and the plan gives the light", () => {
    const p = buildIllustrationPrompt(withPlan());
    expect(p).toContain("Use it as the map of this place, not as this page's picture");
    expect(p).toContain("Keep its viewpoint whatever this page's camera line says: the camera may come closer, pull back or slide sideways to follow the people, but it never turns round");
    expect(p).toContain("draw each one at the spot this page's plan gives them, left or right of the things in the place exactly as the plan says");
    expect(p).toContain("Take the light and sky from this page's plan.");
    expect(p).not.toContain("This page happens in exactly that place");
    expect(p).not.toMatch(/turn a little|past means/);
    const elsewhere = buildIllustrationPrompt(withPlan({ set: { world, indoor: false, props: [], plate: { image: img(1024, 683), placeName: "the narrow bend", same: false } } }));
    expect(elsewhere).toContain("the same sky and light, unless this page's plan gives a different time of day or weather.");
  });

  it("names the set picture only when one is attached, and the spot line only for a place with spots", () => {
    const noPlate = withPlan({ set: { world, indoor: false, place: bend, props: [] } });
    const p = buildIllustrationPrompt({ ...noPlate, set: { ...noPlate.set!, place: bend } });
    expect(p).toContain("follow it exactly, even where the camera line or anything else here suggests something different:");
    expect(p).not.toMatch(/even where the set picture|attached image is this book's set picture|from left to right/);
  });

  it("a whole-book check's correction is its own line, before and apart from the parent's note", () => {
    const p = buildIllustrationPrompt({ ...withPlan(), fix: "Put Theo on the trail right of the twisty tree, facing right." });
    const fix = p.indexOf("Correction for this redraw (a look at the whole book found that this page did not fit the pages around it; the correction agrees with this page's plan): Put Theo on the trail right of the twisty tree, facing right.");
    expect(fix).toBeGreaterThan(-1);
    expect(fix).toBeLessThan(p.indexOf("Parent's note"));
    expect(p.slice(p.indexOf("Parent's note"))).not.toContain("twisty tree");
    expect(buildIllustrationPrompt(withPlan())).not.toContain("Correction for this redraw");
  });

  it("the set picture of a place with spots is drawn side-on with them open, in its first page's light", () => {
    const setReq = (place: SceneSet["place"], sky?: string) => old({ kind: "set", characterRef: null, bible: null, cast: [], note: undefined, set: { world, indoor: false, place, props: [{ ...rock, here: true }], ...(sky ? { sky } : {}) } });
    expect(buildSetPicturePrompt(setReq(bend))).toBe(BEFORE_PLAN.set);
    const p = buildSetPicturePrompt(setReq({ ...bend, spots }, "warm afternoon after night rain, clear blue sky."));
    const lines = p.split("\n");
    expect(lines[lines.findIndex((l) => l.startsWith("The place: the narrow bend.")) + 1]).toBe(`Draw it from the side, or at a slant from a little above, so the way runs from left to right across the picture. From left to right, these spots must be open and easy to see: ${spots.join("; ")}.`);
    expect(p).toContain("filling most of the picture, in this light: warm afternoon after night rain, clear blue sky.");
    expect(p).not.toContain("in the story's usual light");
  });

  it("the edit prompt never carries the plan", () => {
    expect(buildEditPrompt({ instruction: "make him smile", style: "crayon", childName: "Teddy", hasCharacterRef: true, textZone: "top" })).toBe(BEFORE_SET.edit);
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

  it("a woman with no outfit chosen wears slim-cut jeans and a t-shirt, a little different on each try", () => {
    const tries = [0, 1, 2].map((variant) => buildCharacterSheetPrompt({ style: "painted-whimsy", variant, subject: "grownup", pronouns: "she" }));
    tries.forEach((t, i) => expect(t).toContain(`Outfit: ${WOMAN_OUTFITS[i]}.`));
    expect(new Set(WOMAN_OUTFITS).size).toBe(3);
    for (const t of tries) {
      expect(t).not.toMatch(/neutral everyday outfit/);
      expect(t).toMatch(/slim-cut [a-z -]*jeans and a [a-z -]*t-shirt/);
      // Only the t-shirt on top: never a dress, or a sweater or cardigan over it.
      expect(t).toMatch(/no sweater, cardigan or jacket/);
      expect(t).not.toMatch(/dress|blouse/);
    }
    // The parent's own outfit always wins, and anyone else keeps the plain everyday outfit.
    expect(buildCharacterSheetPrompt({ style: "painted-whimsy", variant: 0, subject: "grownup", pronouns: "she", outfit: "a yellow raincoat" })).toContain("Outfit: a yellow raincoat.");
    expect(buildCharacterSheetPrompt({ style: "painted-whimsy", variant: 0, subject: "grownup", pronouns: "he" })).toMatch(/neutral everyday outfit/);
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
    // The front view on the left is what a family line-up is made from (lib/images/lineup.ts); eyes open for their color.
    expect(p).toMatch(/on the left a front view .* with the head at the top/);
    expect(p).toMatch(/eyes open so their color shows/);
    // The bookshelf's round preview looks for the face on the right (lib/images/findFace.ts).
    expect(p).toMatch(/on the right a close-up portrait of the face/);
    // A pet's too: a side view of an animal is as wide as its close-up, so the order matters.
    expect(buildCharacterSheetPrompt({ style: "painted-whimsy", variant: 0, subject: "pet", description: "a small gray cat" })).toMatch(/on the right a close-up of the face/);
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
    // A rule about a person or a thing goes in the set's states; one about the world in continuity.
    expect(p).toMatch(/into the set's states when it is about a person or a thing \(a helmet goes in wears, a grown-up nearby goes in where\), or into continuity when it is about the world, on every page it applies to; use mustShow for it only when that page's words are about it, and keep mustShow to at most 6 items/);
    expect(p).toContain("a buckled helmet on every riding page");
  });

  it("tells the art director the layouts a whole-book redraw keeps, and only then", async () => {
    const c = ctx({ theme: theme("red-rock-loop") });
    const outline = (await new MockStoryProvider().generateOutline(c)).value;
    const kept = artDirectionPrompt(c, outline, draft, undefined, [{ pageNumber: 1, layout: "imageTop", textZone: "bottom" }]);
    expect(kept).toContain("These pages' layouts and text positions are already chosen and stay exactly as they are, so frame each scene for its own (and return these same layouts and text positions): page 1: imageTop, text at the bottom.");
    expect(await prompt(c)).not.toContain("already chosen and stay exactly");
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

describe("drawing a character again with changes", () => {
  it("tells the image service what to change and that the last image is the earlier drawing", () => {
    for (const subject of ["child", "grownup", "pet", "newborn"] as const) {
      const p = buildCharacterSheetPrompt({ style: "painted-whimsy", subject, species: "dog", variant: 1, note: "curlier hair, add freckles.", hasPrevious: true });
      expect(p, subject).toContain("The last attached image is an earlier drawing of this same character: keep what is right in it (the same character, likeness and art style).");
      expect(p, subject).toContain("The person making the book asked for these changes on this try, so make them clearly while keeping everything else as described above: curlier hair, add freckles.");
    }
    // A fresh try says nothing of the kind.
    expect(buildCharacterSheetPrompt({ style: "painted-whimsy", variant: 1 })).not.toMatch(/earlier drawing|asked for these changes/);
  });

  it("sends the photos first and the earlier drawing last", () => {
    const img = (n: number) => ({ data: Buffer.from([n]), mimeType: "image/png", width: 1, height: 1 });
    expect(sheetImages({ photos: [img(1), img(2)], previous: img(9) }).map((i) => i.data[0])).toEqual([1, 2, 9]);
    expect(sheetImages({ photos: [img(1), img(2), img(3), img(4), img(5)], previous: null }).map((i) => i.data[0])).toEqual([1, 2, 3, 4]);
  });
});
