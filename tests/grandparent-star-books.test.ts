import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import sharp from "sharp";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { createChild, createGrownUp } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { outlineFor, storyContextFor } from "@/lib/books/context";
import { completeGuide } from "@/lib/books/appearance";
import { coStarsOf, heroCallName, namingRule, realPeopleForEditor, starsOf } from "@/lib/books/familyNames";
import { drainQueue } from "@/lib/jobs/runner";
import { listThemesForUser, loadBuiltInThemeFiles, syncBuiltInThemes } from "@/lib/themes";
import { resetProviders } from "@/lib/providers/registry";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import {
  artDirectionPrompt,
  describeContext,
  editorPrompt,
  grandparentHeroBlock,
  manuscriptPrompt,
  outlinePrompt,
  petHeroBlock,
  revisePrompt,
  rewritePrompt,
  spotlightName,
  voiceBlock,
} from "@/lib/providers/anthropic/storyPrompts";
import { buildEditPrompt, buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import { castRefsFor } from "@/lib/jobs/handlers/illustrate";
import { planNames, stateProblems, withEveryGrandkid } from "@/lib/books/state";
import { SetSheetSchema } from "@/lib/schemas/story";
import { artDirectionUsd } from "@/lib/spending/hold";
import { ceilingFor, storyTryUsd } from "@/lib/cost/ceiling";
import { INPUT_TOKENS, MAX_TOKENS } from "@/lib/providers/anthropic/limits";
import { HOUSE_STYLE, houseStories, maxCastFor } from "@/lib/schemas/theme";
import { safeReturnTo } from "@/lib/family";
import { canStarInGrandparentStory, ChildSnapshotSchema, heroIsGrownUp, isGrandparentWord, notAGrandparent, type CastMemberSnapshot, type ChildSnapshot } from "@/lib/schemas/child";
import type { StoryContext } from "@/lib/providers/story/types";
import type { CharacterBible } from "@/lib/schemas/story";
import type { IllustrationRequest } from "@/lib/providers/image/types";
import type { PageCheckInput, VisionProvider } from "@/lib/providers/vision/types";
import type { ImageData } from "@/lib/providers/types";
import { makeUser, resetDb } from "./helpers";

// The new book page reads the signed-in parent; the cast picker reads the page address from the app router.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("@/lib/features", () => ({ FAMILY_EXTRAS_LIVE: true }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => "/books/new",
  useSearchParams: () => new URLSearchParams("childId=hero"),
}));

import NewBook from "@/app/books/new/page";
import { CastPicker, examplePart, type CastOption } from "@/components/CastPicker";

const lane = loadBuiltInThemeFiles().find((t) => t.id === "kettle-lane")!;
const linda: ChildSnapshot = {
  id: "gma_1",
  firstName: "Linda",
  age: 0,
  pronouns: "she",
  favorites: { colors: [], animals: [], foods: [], activities: [] },
  friends: [],
  kind: "grownup",
  relationship: "Grandma",
  about: "bakes on Sundays and fixes every bike in town",
};
const joe: CastMemberSnapshot = { id: "gpa_1", kind: "grownup", name: "Joe", relationship: "Grandpa", pronouns: "he" };
const mom: CastMemberSnapshot = { id: "mom_1", kind: "grownup", name: "Bina", relationship: "Mom", pronouns: "she" };
const KIDS = ["Ava", "Ben", "Cleo", "Dev", "Eli", "Fern", "Gus", "Hana", "Ivy", "Jude"];
const grandkids: CastMemberSnapshot[] = KIDS.map((name, i) => ({ id: `kid_${i}`, kind: "child", name, pronouns: i % 2 ? "he" : "she", age: 2 + i }));
const ctx: StoryContext = {
  child: linda,
  theme: lane,
  options: { length: 24, readingLevel: "6-8", style: "painted-whimsy", trimSize: "square-8.5", includePet: false, includeFriend: false, voice: "big-hearted", starterId: "superpower-called-helping" },
  cast: [joe, mom, ...grandkids],
};
const alone: StoryContext = { ...ctx, cast: [mom, ...grandkids.slice(0, 2)] };
const bible: CharacterBible = {
  hair: "short silver curls",
  eyes: "hazel",
  skinTone: "light warm beige",
  faceShape: "round with laugh lines",
  glasses: "red reading glasses",
  freckles: "none",
  signatureOutfit: "a long red knitted cardigan",
  otherDetails: "",
};

describe("who can star in a grandparent's book", () => {
  it("knows the words families use for a grandparent, and nobody else's", () => {
    for (const w of ["Grandma", "grandpa", "Grandad", "Grandmum", "Granny", "Nana", "Nonna", "Opa", "Abuela", "Gramps", "Pop", "Meemaw", "Great-grandma", "Great-great-grandma", "great grandpa", "Step-grandpa", "Grandma (Dad's mom)", "Papa (Mom's dad)", "Mom's mom", "Grandparents"])
      expect(isGrandparentWord(w), w).toBe(true);
    // Never a parent or aunt, a bare "Grand", a possessive or a word whose note says otherwise.
    for (const w of ["Mom", "Dad", "Papa", "Aunt", "Uncle", "Godmother", "Granddaughter", "Grandson", "Neighbor", "Grand", "Grand aunt", "Nana's sister", "Grandma's friend", "Pop (step-dad)", "Nanny", "", null])
      expect(isGrandparentWord(w), String(w)).toBe(false);
  });

  it("is a grown-up whose relationship or nickname is a grandparent word", () => {
    expect(canStarInGrandparentStory({ kind: "grownup", relationship: "Grandma" })).toBe(true);
    expect(canStarInGrandparentStory({ kind: "grownup", relationship: "Mom's mom", nickname: null })).toBe(true);
    expect(canStarInGrandparentStory({ kind: "grownup", relationship: "", nickname: "Nana" })).toBe(true);
    // A nickname never outranks a relationship that says otherwise, and "Baba" or "Pop" alone is often Dad.
    expect(canStarInGrandparentStory({ kind: "grownup", relationship: "Dad", nickname: "Baba" })).toBe(false);
    expect(canStarInGrandparentStory({ kind: "grownup", relationship: "Aunt", nickname: "Lola" })).toBe(false);
    expect(canStarInGrandparentStory({ kind: "grownup", relationship: "Family friend", nickname: "Nana" })).toBe(false);
    expect(canStarInGrandparentStory({ kind: "grownup", relationship: "Grown-up", nickname: "Pop" })).toBe(false);
    expect(canStarInGrandparentStory({ kind: "grownup", relationship: "Mom" })).toBe(false);
    expect(canStarInGrandparentStory({ kind: "child", relationship: "Grandma" })).toBe(false);
    expect(notAGrandparent("Bina")).toBe("The stories made for grandparents star a grandma or grandpa. Bina can join a child's book instead, or say on Bina's page that they are a grandparent.");
  });

  it("is frozen onto the book as a grown-up, with no child's age rule", () => {
    expect(ChildSnapshotSchema.safeParse(linda).success).toBe(true);
    expect(heroIsGrownUp(linda)).toBe(true);
    // A child still needs an age.
    expect(ChildSnapshotSchema.safeParse({ ...linda, kind: "child" }).success).toBe(false);
  });

  it("is called what the grandkids call them, on every page and button", () => {
    expect(heroCallName(linda)).toBe("Grandma Linda");
    expect(heroCallName({ ...linda, nickname: "Nana" })).toBe("Nana");
    expect(heroCallName({ ...linda, relationship: "Gramps", firstName: "Joe" })).toBe("Gramps");
    expect(heroCallName({ ...linda, relationship: "Papa (Mom's dad)", firstName: "Joe" })).toBe("Papa");
    expect(heroCallName({ ...linda, relationship: "Grandad", firstName: "Ted" })).toBe("Grandad Ted");
    expect(heroCallName({ ...linda, relationship: "Mom's mom" })).toBe("Grandma Linda");
    // A child or pet keeps their nickname or name.
    expect(heroCallName({ firstName: "Theo", nickname: "T" })).toBe("T");
    expect(heroCallName({ firstName: "Theo" })).toBe("Theo");
  });

  it("stars with the other grandparents in the cast, never with the grandkids' parents", () => {
    expect(coStarsOf(ctx).map((m) => m.name)).toEqual(["Joe"]);
    expect(starsOf(ctx)).toBe("Grandma Linda and Grandpa Joe");
    expect(coStarsOf({ ...ctx, child: { ...linda, kind: "child" } })).toEqual([]);
    expect(spotlightName(ctx)).toBe("Grandma Linda and Grandpa Joe");
    expect(spotlightName(alone)).toBe("Grandma Linda");
    // Dad nicknamed Baba is one of the grown-up kids, never a co-star.
    const baba: CastMemberSnapshot = { id: "dad_1", kind: "grownup", name: "Wei", nickname: "Baba", relationship: "Dad", pronouns: "he" };
    expect(coStarsOf({ ...ctx, cast: [joe, baba] }).map((m) => m.name)).toEqual(["Joe"]);
    // A grandparent word the family table doesn't hold is what the grandkids call them.
    const pop: CastMemberSnapshot = { id: "pop_1", kind: "grownup", name: "Bill", relationship: "Pop", pronouns: "he" };
    expect(starsOf({ ...ctx, cast: [pop] })).toBe("Grandma Linda and Pop");
  });
});

describe("the writer's view of a grandparent's book", () => {
  it("describes the star as a grown-up with the family's notes, never as a 0-year-old", () => {
    const payload = JSON.parse(describeContext(ctx));
    expect(payload.child).toMatchObject({ name: "Linda", callThem: "Grandma Linda", aboutThem: "bakes on Sundays and fixes every bike in town", starsWith: ["Grandpa Joe"], pet: null, bestFriend: null });
    expect(payload.child.age).toBe("not a child: a grown-up, the grandchildren's grandma (see GRANDPARENT HERO)");
    expect(payload.child.favorites).toBeUndefined();
    expect(payload.family.onlyThesePeople).toBe("The hero (Grandma Linda) and otherPeopleInTheStory are the whole family in this book. Never invent a grandparent, parent, grandchild or other relative.");
    expect(payload.storyCentersOn).toBe("Grandma Linda and Grandpa Joe");
    const [co, mother, ava, , , , , , , , jude] = payload.otherPeopleInTheStory;
    expect(co.whoTheyAre).toBe("Grandpa to the grandchildren: the other grandparent, who stars in this book with Grandma Linda (see GRANDPARENT HERO)");
    expect(mother.whoTheyAre).toBe("Mom to the grandchildren (a real grown-up in Grandma Linda's family, never Grandma Linda's own mom or dad)");
    expect(ava.whoTheyAre).toBe("one of Grandma Linda's grandchildren, aged 2");
    // The story's own parts: partner, grown-up kid, a little grandkid and a big one.
    expect(co.theirPartInThisStory).toBe(lane.familyParts!.partner);
    expect(mother.theirPartInThisStory).toBe(lane.familyParts!.grownUp);
    expect(ava.theirPartInThisStory).toBe(lane.familyParts!.youngerChild);
    expect(jude.theirPartInThisStory).toBe(lane.familyParts!.olderChild);
  });

  it("gets the GRANDPARENT HERO rules in every writing step: a capable grown-up who solves it, with every grandkid in", () => {
    const block = grandparentHeroBlock(ctx);
    expect(block).toMatch(/^GRANDPARENT HERO: Grandma Linda is the grandchildren's grandma and the hero of this book, and Grandma Linda and Grandpa Joe star in it together\. It is read aloud to the grandchildren \(a seven-year-old\)/);
    expect(block).toContain("never frail, forgetful, grumpy or a joke about being old");
    expect(block).toContain("never call them Grandma Linda's mom or dad");
    expect(block).toContain("Every grandchild in otherPeopleInTheStory (all 10 of them) is in the story");
    expect(block).toContain("no page names more than three grandchildren except the ending");
    expect(block).toContain('Name them in the title ("Grandma Linda and Grandpa Joe")');
    expect(block).toContain('List Grandma Linda in characters with species "a grandmother (a grown-up woman)", and Grandpa Joe as "a grandfather (a grown-up man)"');
    for (const p of [outlinePrompt(ctx), manuscriptPrompt(ctx, outline), rewritePrompt(ctx, outline, [{ pageNumber: 1, text: "x" }], [])]) expect(p).toContain("GRANDPARENT HERO:");
    expect(outlinePrompt(ctx)).toContain('tell it with Grandma Linda and Grandpa Joe as the heroes (see GRANDPARENT HERO)');
    expect(outlinePrompt(ctx)).toContain('- title: short, includes "Grandma Linda and Grandpa Joe" exactly, suits the voice, and has no commas or dashes.');
    expect(manuscriptPrompt(ctx, outline)).toContain("- dedication: a short, warm thank-you to Grandma Linda and Grandpa Joe from the family who made the book");
    // With no other grandparent, the block names one star and no partner rules.
    expect(grandparentHeroBlock(alone)).not.toMatch(/star in it together|are all the stars/);
    // A child's or a pet's book never gets the block.
    expect(grandparentHeroBlock({ ...ctx, child: { ...linda, kind: "child", age: 6 } })).toBe("");
    expect(petHeroBlock(ctx)).toBe("");
  });

  it("names both grandparents in the title, or the hero alone when more grandparents star (a title stays short)", () => {
    const rose: CastMemberSnapshot = { id: "gma_2", kind: "grownup", name: "Rose", relationship: "Grandma", pronouns: "she" };
    const bill: CastMemberSnapshot = { id: "gpa_2", kind: "grownup", name: "Bill", relationship: "Grandpa", pronouns: "he" };
    const crowd = { ...ctx, cast: [joe, rose, bill, ...grandkids] };
    expect(outlinePrompt(crowd)).toContain('- title: short, includes "Grandma Linda" exactly');
    expect(grandparentHeroBlock(crowd)).toContain('Name Grandma Linda in the title ("Grandma Linda") and all of them in kidSummary ("Grandma Linda and Grandpa Joe and Grandma Rose and Grandpa Bill want ...")');
    // The other grandma is never cut to a bare "Grandma", the hero's own title.
    expect(namingRule(crowd) ?? "").not.toContain('"Grandma Rose" may be just "Grandma"');
  });

  it("tells the writer how to show the grown-up kids when only grandparents and grandkids are added", () => {
    const noKidsParents = JSON.parse(describeContext({ ...ctx, cast: [joe, ...grandkids] }));
    expect(noKidsParents.family.ifNoGrownUp).toContain(lane.familyParts!.withoutGrownUp);
    expect(JSON.parse(describeContext(ctx)).family.ifNoGrownUp).toBeNull();
  });

  it("reads the voice's 'the child' as the hero, and the editor judges the grandparents by the same rules", () => {
    expect(voiceBlock(ctx)).toContain("The hero is a grandparent:");
    expect(voiceBlock(ctx)).not.toMatch(/\bthe child\b/);
    const editor = editorPrompt(ctx, outline, [{ pageNumber: 1, text: "Grandma Linda tied on her cardigan." }]);
    expect(editor).toContain("never flag that a grown-up acts, decides or solves the problem when it is Grandma Linda and Grandpa Joe");
    expect(editor).toContain("as major (page 0) a story where Grandpa Joe vanishes for pages or only watches and hands things over");
    expect(editor).toContain("a seven-year-old");
    expect(revisePrompt("Grandma Linda zoomed off.", null, "make it funnier", ctx)).toContain("Grandma Linda is the grandchildren's grandma, a grown-up and the hero of this book with Grandpa Joe");
  });

  it("names the grown-up kids as the grandkids' parents, never the hero's", () => {
    const rule = namingRule(ctx) ?? "";
    expect(rule).toContain('"the grandkids\' mom"');
    expect(rule).not.toContain("Grandma Linda's mom");
    expect(realPeopleForEditor(ctx)).toEqual(["Grandpa Joe (the grandkids' grandpa, who stars with Grandma Linda)", "Mom (the grandkids' mom)"]);
    // A child's book is unchanged.
    const childCtx = { ...ctx, child: { ...linda, kind: "child" as const, firstName: "Nell", age: 6, relationship: undefined }, cast: [mom] };
    expect(realPeopleForEditor(childCtx)).toEqual(["Mom (Nell's mom)"]);
  });
});

const outline = {
  title: "Grandma Linda and Grandpa Joe",
  premise: "x",
  worldRule: "x",
  problem: "x",
  goal: "x",
  attempts: [],
  turningPoint: "x",
  resolution: "x",
  lessonShown: "",
  kidSummary: ["Grandma Linda and Grandpa Joe help everyone."],
  setups: [],
  continuity: [],
  characters: [],
  endingEcho: "x",
  pages: [],
} as unknown as Parameters<typeof manuscriptPrompt>[1];

describe("pictures of a grandparent's book", () => {
  it("plan the grandparents as grown-ups and give every grandkid their turn", () => {
    const p = artDirectionPrompt(ctx, outline, [{ pageNumber: 1, text: "x" }]);
    expect(p).toContain("The hero: Grandma Linda, the grandchildren's grandma, a grown-up (never a child), who stars with Grandpa Joe.");
    expect(p).toContain("Grandma Linda and Grandpa Joe are grown-ups, drawn at grown-up height exactly as on the character sheets in every scene and on the cover");
    expect(p).toContain(`put each of ${KIDS.join(", ")} in the characters of at least two pages, and at most three grandchildren in one scene`);
    expect(p).toContain("Joe (Grandpa, who stars with the hero, a real person)");
    expect(p).toContain("Ava (grandchild, age 2, a real person)");
    expect(p).toContain("And a coverScene: Grandma Linda and Grandpa Joe in a joyful, proud pose with a few of the grandchildren");
  });

  it("draw the grown-up of the sheet, never a child, and keep a child's prompt word for word", () => {
    const base: IllustrationRequest = {
      characterRef: { data: Buffer.from(""), mimeType: "image/png", width: 1, height: 1 },
      bible,
      childName: "Grandma Linda",
      scene: { action: "Grandma Linda zooms to school with a lunchbox", characters: ["Grandma Linda", "Ava"], setting: "the school gate", mood: "bustling", framing: "wide", mustShow: [], continuity: "" },
      style: "painted-whimsy",
      aspect: 1,
      textZone: null,
      palette: ["#C4473A"],
      label: "page 3",
    };
    const grand = buildIllustrationPrompt({ ...base, heroGrownUp: true });
    expect(grand).toContain("Grandma Linda (the hero, a grown-up grandparent) must look exactly like the character in the reference image");
    expect(grand).toContain("Grandma Linda is a grown-up grandparent on every page: adult height and build, taller than every child");
    expect(grand).not.toContain("a young child");
    const child = buildIllustrationPrompt({ ...base, childName: "Teddy" });
    expect(child).toContain("(the hero, a young child)");
    expect(child).not.toContain("grandparent");
    expect(buildEditPrompt({ instruction: "add rain", style: "painted-whimsy", childName: "Grandma Linda", hasCharacterRef: true, textZone: null, heroGrownUp: true })).toContain("never drawn as a child or a teenager");
  });

  it("lock both grandparents as grown-ups and every grandkid's look in the character guide", () => {
    const guide = completeGuide([{ name: "Grandma Linda", species: "a woman", look: "red cardigan" }], { ...ctx, appearance: { hero: "silver curls", people: { Ava: "two puffs and a yellow raincoat" } } });
    expect(guide.find((c) => c.name === "Grandma Linda")?.species).toBe("a grandmother (a grown-up woman)");
    // The other grandparent goes by what the words call him.
    expect(guide.find((c) => c.name === "Grandpa Joe")?.species).toBe("a grandfather (a grown-up man)");
    // A grandkid named after a grandparent is never merged into the grandparent's entry.
    const rose: CastMemberSnapshot = { id: "gma_2", kind: "grownup", name: "Rose", relationship: "Grandma", pronouns: "she" };
    const kidRose: CastMemberSnapshot = { id: "kid_rose", kind: "child", name: "Rose", pronouns: "she", age: 5 };
    const both = completeGuide([{ name: "Grandma Rose", species: "a woman", look: "a blue shawl" }], { ...ctx, cast: [rose, kidRose] });
    expect(both.find((c) => c.name === "Grandma Rose")?.species).toBe("a grandmother (a grown-up woman)");
    expect(both.find((c) => c.name === "Rose")?.species).toBe("a child aged 5");
    // With only the child listed by the plan, the grandma gets her own entry and the child keeps hers.
    const kidOnly = completeGuide([{ name: "Rose", species: "a girl", look: "red wellies" }], { ...ctx, cast: [rose, kidRose] });
    expect(kidOnly.find((c) => c.name === "Rose")).toMatchObject({ species: "a girl", look: "red wellies" });
    expect(kidOnly.find((c) => c.name === "Grandma Rose")?.species).toBe("a grandmother (a grown-up woman)");
    expect(guide.find((c) => c.name === "Ava")).toMatchObject({ species: "a child aged 2", look: "two puffs and a yellow raincoat" });
    for (const k of KIDS) expect(guide.some((c) => c.name === k), k).toBe(true);
  });

  it("never ask the planner to track where every grandkid stands: each page's scene places them", () => {
    const set = SetSheetSchema.parse({ world: "a small hometown", places: [{ id: "kitchen", name: "the kitchen", indoor: true, layout: "a big table by the window" }], props: [], platePlace: "", states: [] });
    const at = (characters: string[]) => ({ action: "x", characters, setting: "the kitchen", mood: "warm", framing: "wide", mustShow: [], continuity: "", place: "kitchen" });
    const scenes = [{ pageNumber: 3, scene: at(["Grandma Linda", "Ava", "Gus"]) }, { pageNumber: 4, scene: at(["Grandma Linda"]) }];
    const words = [{ pageNumber: 3, text: "x" }, { pageNumber: 4, text: "x" }];
    const grand = stateProblems(set, scenes, words, planNames(ctx, [], set));
    expect(grand.join(" ")).not.toMatch(/Ava|Gus/);
    // A child's book keeps the rule: someone who vanishes from the same place is flagged.
    const childCtx = { ...ctx, child: { ...linda, kind: "child" as const, firstName: "Nell", age: 6, relationship: undefined } };
    const child = stateProblems(set, [{ pageNumber: 3, scene: at(["Nell", "Ava", "Gus"]) }, { pageNumber: 4, scene: at(["Nell"]) }], words, planNames(childCtx, [], set));
    expect(child.join(" ")).toMatch(/leaves out Ava and Gus/);
    expect(artDirectionPrompt(ctx, outline, [{ pageNumber: 1, text: "x" }])).toContain("Give the grandchildren no where of their own in the set's states");
  });

  it("give the picture plans of a whole family room to finish: the cost ceiling grows past four people", () => {
    expect(artDirectionUsd(24, 13)).toBeGreaterThan(artDirectionUsd(24));
    expect(artDirectionUsd(24, 4)).toBe(artDirectionUsd(24));
    // The sample book's plans spent $1.28 on one try and one cut-off retry, over the old $0.96 ceiling.
    expect(ceilingFor(artDirectionUsd(24), storyTryUsd(MAX_TOKENS.artDirection, INPUT_TOKENS.artDirection))).toBeLessThan(1.28);
    expect(ceilingFor(artDirectionUsd(24, 13), storyTryUsd(MAX_TOKENS.artDirection, INPUT_TOKENS.artDirection))).toBeGreaterThan(1.28);
  });

  it("plan every grandkid into a picture: anyone the plans leave out joins the last page", () => {
    const scene = (characters: string[]) => ({ action: "x", characters, setting: "home", mood: "warm", framing: "wide", mustShow: [], continuity: "" });
    const art = { pages: [1, 2, 3].map((n) => ({ pageNumber: n, scene: scene(n === 1 ? ["Grandma Linda", "Ava", "Ben"] : ["Grandma Linda", "Cleo"]) })) };
    const out = withEveryGrandkid(art, ctx);
    expect(out.pages[0].scene.characters).toEqual(["Grandma Linda", "Ava", "Ben"]);
    expect(out.pages[2].scene.characters).toEqual(["Grandma Linda", "Cleo", ...KIDS.filter((k) => !["Ava", "Ben", "Cleo"].includes(k))]);
    // A child's book is left as it is.
    expect(withEveryGrandkid(art, { ...ctx, child: { ...linda, kind: "child", age: 6 } })).toBe(art);
  });

  it("send the other grandparent's sheet first, everyone for the whole family, and rotate the grandkids by page", async () => {
    const scene = (action: string, characters: string[]) => ({ action, characters, setting: "the kitchen", mood: "warm", framing: "wide", mustShow: [], continuity: "" });
    const named = await castRefsFor(ctx, scene("Ava and Grandpa Joe bake", ["Grandma Linda", "Ava", "Grandpa Joe"]), "Grandma Linda", { page: 2 });
    expect(named.map((r) => r.name)).toEqual(["Joe", "Ava"]);
    expect(named[0].label).toBe("the grandchildren's grandpa, a grown-up who stars with Grandma Linda");
    expect(named[1].label).toBe("Grandma Linda's grandchild");
    const crowd = (page: number) => castRefsFor(ctx, scene("all the grandkids say thank you", ["Grandma Linda", "the grandkids"]), "Grandma Linda", { page });
    const p5 = (await crowd(5)).map((r) => r.name);
    const p6 = (await crowd(6)).map((r) => r.name);
    expect(p5).toHaveLength(10);
    expect(new Set(p5)).toEqual(new Set(KIDS));
    // The first three (the ones drawn from their sheets) move along with the page.
    expect(p5.slice(0, 3)).not.toEqual(p6.slice(0, 3));
    // Grandkids mentioned only in the action ("packs the grandkids' lunches") are not in the picture.
    expect(await castRefsFor(ctx, scene("Before dawn Grandma Linda packs the grandkids' lunches", ["Grandma Linda"]), "Grandma Linda", { page: 4 })).toEqual([]);
    // The other grandma shares the hero's title: "Grandma Linda" in the words never brings her in.
    const rose: CastMemberSnapshot = { id: "gma_2", kind: "grownup", name: "Rose", relationship: "Grandma", pronouns: "she" };
    const twoGrandmas = await castRefsFor({ ...ctx, cast: [rose, ...grandkids] }, scene("Grandma Linda finds Ava's lamb", ["Grandma Linda", "Ava"]), "Grandma Linda", { words: "Grandma Linda found the lamb.", page: 3 });
    expect(twoGrandmas.map((r) => r.name)).toEqual(["Ava"]);
  });
});

describe("starting a grandparent's book", () => {
  it("offers grandparents only the stories made for grandparents, with room for the whole family", () => {
    const all = loadBuiltInThemeFiles();
    expect(houseStories(all, { grandparent: true }).map((s) => s.starter.id)).toEqual(["superpower-called-helping"]);
    expect(houseStories(all).some((s) => s.theme.forGrandparents)).toBe(false);
    expect(houseStories(all, { pet: true }).some((s) => s.theme.forGrandparents)).toBe(false);
    expect(maxCastFor(lane)).toBe(14);
    expect(maxCastFor(all.find((t) => t.id === "hearthlight")!)).toBe(3);
  });

  it("suggests parts that suit a grandparent's book", () => {
    const kid: CastOption = { id: "k", name: "Ava", label: "child, 6", kind: "child", age: 6, approvedStyles: [], hasLook: false };
    expect(examplePart(kid, 0, "Grandma Linda", false, false, true)).toBe("Ava is one of the grandkids Grandma Linda secretly helps every week.");
  });

  it("the picker holds the whole family, offers every grandkid at once and never moves the story off the grandparents", () => {
    const people: CastOption[] = [
      { id: "gpa", name: "Joe", label: "Grandpa", kind: "grownup", age: null, approvedStyles: [], hasLook: true },
      ...KIDS.map((name, i): CastOption => ({ id: `k${i}`, name, label: `child, ${2 + i}`, kind: "child", age: 2 + i, approvedStyles: [], hasLook: true })),
    ];
    const html = renderToStaticMarkup(createElement(CastPicker, { onAnswered: () => {}, heroId: "gma", heroName: "Grandma Linda", heroGrandparent: true, max: 14, people, style: HOUSE_STYLE, needsCharacter: false, showAbout: false, step: 2, storyParts: lane.familyParts }));
    expect(html).toContain("Add the grandkids, their parents and the other grandparent: up to 14 people.");
    // The star is an adult already.
    expect(html).not.toContain("at least one adult");
    expect(html).toContain("No additional characters");
    expect(html).toContain("0 of up to 14 picked");
    expect(html).toContain("Pick all the grandkids");
    // Everyone is shown at once (no "Show all").
    for (const k of KIDS) expect(html).toContain(`data-testid="cast-${k}"`);
    expect(html).not.toContain("Show all");
    expect(html).not.toContain("Who is the story mostly about?");
    // A child's book keeps its picker as it was: 3 people, no count.
    const child = renderToStaticMarkup(createElement(CastPicker, { onAnswered: () => {}, heroId: "t", heroName: "Theo", heroAge: 6, people, style: HOUSE_STYLE, needsCharacter: false, showAbout: false }));
    expect(child).not.toContain("picked");
    expect(child).toContain("Show all 11 people");
  });

  it("the offline writer makes the grandparent a grown-up who helps", async () => {
    const o = (await new MockStoryProvider().generateOutline(ctx)).value;
    expect(o.characters[0]).toMatchObject({ name: "Grandma Linda", species: "a grandparent (a grown-up)" });
  });
});

describe("making a grandparent's book", () => {
  let userId: string;
  let lindaId: string;
  let joeId: string;
  let momId: string;
  let kidIds: string[];
  let laneId: string;
  const none = { colors: [], animals: [], foods: [], activities: [] };
  const opts = { length: 24, readingLevel: "2-4", style: HOUSE_STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false, voice: "big-hearted", starterId: "superpower-called-helping" };
  const page = async (childId?: string) => renderToStaticMarkup(await NewBook({ searchParams: Promise.resolve({ childId }) }));

  beforeEach(async () => {
    resetProviders();
    await resetDb();
    await syncBuiltInThemes(true);
    const user = await makeUser();
    session.user = user;
    userId = user.id;
    laneId = (await listThemesForUser(userId)).find((t) => t.slug === "kettle-lane")!.id;
    const ids = await Promise.all([
      createGrownUp(userId, { firstName: "Linda", relationship: "Grandma", pronouns: "she", about: "fixes every bike in town" }),
      createGrownUp(userId, { firstName: "Joe", relationship: "Grandpa", pronouns: "he" }),
      createGrownUp(userId, { firstName: "Bina", relationship: "Mom", pronouns: "she" }),
    ]);
    for (const r of ids) if (!r.ok) throw new Error("setup");
    [lindaId, joeId, momId] = ids.map((r) => (r.ok ? r.id : ""));
    kidIds = [];
    for (const [i, name] of KIDS.entries()) {
      const r = await createChild(userId, { firstName: name, age: 2 + i, pronouns: i % 2 ? "he" : "she", favorites: none, friends: [] });
      if (!r.ok) throw new Error("setup");
      kidIds.push(r.id);
    }
  });
  afterEach(() => resetProviders());

  it("links to Add family members from the first step, coming back here afterwards", async () => {
    const html = await page();
    expect(html).toContain("Whose book is it?");
    expect(html).toContain('data-testid="add-family-link"');
    expect(html).toContain('href="/people/new?returnTo=%2Fbooks%2Fnew"');
    expect(html).toContain(">Add family members</a>");
    expect(safeReturnTo(new URLSearchParams("returnTo=%2Fbooks%2Fnew").get("returnTo"))).toBe("/books/new");
    // Next to it, for everyone: the photo sorter (a text link, never a second persimmon).
    const line = /<p class="body-s text-ink-muted" data-testid="add-family-link">([\s\S]*?)<\/p>/.exec(html)?.[1] ?? "";
    expect(line).toMatch(/^Someone missing\? <a [^>]*href="\/people\/new\?returnTo=%2Fbooks%2Fnew"[^>]*>Add family members<\/a>$/);
    const photos = /<p class="body-s -mt-3 text-ink-muted" data-testid="add-from-photos-line">([\s\S]*?)<\/p>/.exec(html)?.[1] ?? "";
    expect(photos).toMatch(/^<a [^>]*href="\/family\/photos"[^>]*>Add from photos of multiple family members at once<\/a>$/);
    expect(line + photos).not.toContain("ss-btn");
  });

  it("refuses every pairing but a grandparent in a story made for grandparents", async () => {
    const superhero = (await listThemesForUser(userId)).find((t) => t.slug === "superhero-squad")!.id;
    expect(await createAndStartBook(userId, { childId: kidIds[0], themeId: laneId, options: opts })).toMatchObject({ ok: false, message: "That story is made for grandparents to star in. Please pick another story for Ava." });
    expect(await createAndStartBook(userId, { childId: lindaId, themeId: superhero, options: { ...opts, length: 12, starterId: undefined } })).toMatchObject({ ok: false, message: "Linda is a grown-up, so Linda's book needs a story made for grandparents. Please pick one of those." });
    expect(await createAndStartBook(userId, { childId: momId, themeId: laneId, options: opts })).toMatchObject({ ok: false, message: notAGrandparent("Bina") });
  });

  it("holds up to 14 other people in the story, and says so when there are more", async () => {
    const extra = await Promise.all(["Kai", "Lou", "Mo", "Nia"].map((firstName, i) => createChild(userId, { firstName, age: 3 + i, pronouns: "they", favorites: none, friends: [] })));
    const fifteen = [joeId, momId, ...kidIds, ...extra.map((r) => (r.ok ? r.id : ""))];
    expect(fifteen).toHaveLength(16);
    const over = await createAndStartBook(userId, { childId: lindaId, themeId: laneId, options: { ...opts, cast: fifteen.slice(0, 15).map((profileId) => ({ profileId })) } });
    expect(over).toMatchObject({ ok: false, errors: { cast: "Choose up to 14 other people" } });
    // A story with no room set keeps the old 3.
    const superhero = (await listThemesForUser(userId)).find((t) => t.slug === "superhero-squad")!.id;
    expect(await createAndStartBook(userId, { childId: kidIds[5], themeId: superhero, options: { ...opts, length: 12, readingLevel: "4-6", starterId: undefined, cast: kidIds.slice(0, 4).map((profileId) => ({ profileId })) } })).toMatchObject({ ok: false, message: "This story has room for up to 3 other people. Please pick fewer." });
  });

  it("refuses two grandkids who would both be called the same name", async () => {
    const twin = await createChild(userId, { firstName: "Ava", age: 9, pronouns: "she", favorites: none, friends: [] });
    if (!twin.ok) throw new Error("setup");
    const res = await createAndStartBook(userId, { childId: lindaId, themeId: laneId, options: { ...opts, cast: [{ profileId: kidIds[0] }, { profileId: twin.id }] } });
    expect(res).toMatchObject({ ok: false, message: "Two people in this book go by Ava. Give one of them a nickname on their page so every page can tell them apart." });
  });

  it("refuses a grandparent and a co-star the grandkids call by the same name, never a child's book", async () => {
    const nana1 = await createGrownUp(userId, { firstName: "Ruth", nickname: "Nana", relationship: "Grandma", pronouns: "she" });
    const nana2 = await createGrownUp(userId, { firstName: "Joan", nickname: "Nana", relationship: "Grandma", pronouns: "she" });
    if (!nana1.ok || !nana2.ok) throw new Error("setup");
    expect(await createAndStartBook(userId, { childId: nana1.id, themeId: laneId, options: { ...opts, cast: [{ profileId: nana2.id }] } })).toMatchObject({
      ok: false,
      message: "Two people in this book go by Nana. Give one of them a nickname on their page so every page can tell them apart.",
    });
    // A child's book is as it was: a cousin with the hero's own name is fine.
    const superhero = (await listThemesForUser(userId)).find((t) => t.slug === "superhero-squad")!.id;
    const cousin = await createChild(userId, { firstName: "Ava", age: 9, pronouns: "she", favorites: none, friends: [] });
    if (!cousin.ok) throw new Error("setup");
    expect(await createAndStartBook(userId, { childId: kidIds[0], themeId: superhero, options: { ...opts, length: 12, readingLevel: "4-6", starterId: undefined, voice: undefined, cast: [{ profileId: cousin.id }] } })).toMatchObject({ ok: true });
  });

  it("makes the whole book: the grandparents star, every grandkid is in it, read at 6 to 8", async () => {
    const reqs: IllustrationRequest[] = [];
    const checks: PageCheckInput[] = [];
    const image = new MockImageProvider();
    image.generateIllustration = async (req) => {
      reqs.push(req);
      const data = await sharp({ create: { width: 100, height: 100, channels: 3, background: "#abcdef" } }).png().toBuffer();
      const value: ImageData = { data, mimeType: "image/png", width: 100, height: 100 };
      return { value, usage: { provider: "fake", costUsd: 0, imageCalls: 1 } };
    };
    const vision: VisionProvider = {
      name: "fake",
      model: "fake",
      async checkPhoto() {
        return { value: { faces: 1, ok: true, problems: [] }, usage: { provider: "fake", costUsd: 0 } };
      },
      async checkPage(input) {
        checks.push(input);
        return { value: { likeness: null, story: { score: 1, missing: [] }, ok: true }, usage: { provider: "fake", costUsd: 0 } };
      },
    };
    resetProviders({ story: new MockStoryProvider(), image, vision, upscaler: new MockUpscaler(), moderation: new MockModerationProvider() });

    const cast = [joeId, momId, ...kidIds].map((profileId) => ({ profileId }));
    const res = await createAndStartBook(userId, { childId: lindaId, themeId: laneId, options: { ...opts, spotlightId: kidIds[0], includePet: true, cast } });
    if (!res.ok) throw new Error(res.message);
    const made = await db.book.findUniqueOrThrow({ where: { id: res.bookId } });
    expect(made.childSnapshot).toMatchObject({ kind: "grownup", firstName: "Linda", relationship: "Grandma", about: "fixes every bike in town", age: 0 });
    // The reading level is always 6 to 8, and the story never moves off the grandparents.
    expect(made.options).toMatchObject({ readingLevel: "6-8", includePet: false, includeFriend: false });
    expect((made.options as { spotlightId?: string }).spotlightId).toBeUndefined();
    expect((made.castSnapshot as unknown[]).length).toBe(12);
    const frozen = storyContextFor(made);
    expect(heroCallName(frozen.child)).toBe("Grandma Linda");
    expect(starsOf(frozen)).toBe("Grandma Linda and Grandpa Joe");

    await drainQueue();
    const book = await db.book.findUniqueOrThrow({ where: { id: res.bookId } });
    expect(book.status).toBe("ready");
    const guide = outlineFor(book)!.characters;
    expect(guide.find((c) => c.name === "Grandma Linda")?.species).toBe("a grandmother (a grown-up woman)");
    for (const k of KIDS) expect(guide.some((c) => c.name === k), k).toBe(true);
    // Every picture draws the grandparent as a grown-up.
    const pages = reqs.filter((r) => r.kind !== "set");
    expect(pages.length).toBeGreaterThan(0);
    for (const r of pages) expect(r.heroGrownUp).toBe(true);
    expect(checks.every((c) => c.heroGrownUp)).toBe(true);
  });

  it("lists grandparents on the start page and opens their own stories", async () => {
    const pick = await page();
    expect(pick).toContain("Or a grandparent in their own story");
    expect(pick).toContain(`childId=${lindaId}`);
    expect(pick).toContain(">Grandma Linda<");
    expect(pick).toContain(`childId=${joeId}`);
    // A grown-up who is not a grandparent joins a child's book instead.
    expect(pick).not.toContain(`childId=${momId}`);
    const own = await page(lindaId);
    expect(own).toContain("A new book starring Grandma Linda");
    expect(own).toContain("A Superpower Called Helping");
    expect(own).not.toContain("story-snow-house");
    expect(own).toContain('name="readingLevel" value="6-8"');
    expect(own).toContain("0 of up to 14 picked");
    expect(own).not.toContain("All options (admin)");
    // A child is never offered the grandparents' story.
    expect(await page(kidIds[3])).not.toContain("A Superpower Called Helping");
  });
});
