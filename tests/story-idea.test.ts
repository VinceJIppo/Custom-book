/** The story's own idea reaches every later writing step, and the plan's page numbers follow the pages (HOLD_TO_IDEA). */
import { afterEach, describe, expect, it } from "vitest";
import { resetConfigCache } from "@/lib/config";
import { applySetup } from "@/lib/books/setup";
import { continuityProblems } from "@/lib/books/continuity";
import { blindReadPrompt, editorPrompt, fullRewritePrompt, manuscriptPrompt, openingPrompt, outlinePrompt, rewritePrompt, setupPrompt, versifyPrompt } from "@/lib/providers/anthropic/storyPrompts";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import type { StoryContext } from "@/lib/providers/story/types";
import { OutlineSchema, type Outline, type StorySetup } from "@/lib/schemas/story";
import type { ThemeConfig } from "@/lib/schemas/theme";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { sampleChild, sampleOptions } from "./helpers";

const moon = loadBuiltInThemeFiles().find((t) => t.id === "telling-the-moon")!;
const bare: ThemeConfig = { ...moon, starters: [{ ...moon.starters![0], plan: undefined }] };
const ctxFor = (theme: ThemeConfig, over: Partial<StoryContext["options"]> = {}): StoryContext => ({
  child: { ...sampleChild, lesson: undefined },
  theme,
  options: { ...sampleOptions, voice: "big-hearted", starterId: theme.starters![0].id, length: 20, includePet: false, includeFriend: false, ...over },
  cast: [],
});
const draft = [{ pageNumber: 1, text: "A line." }];
const issues = [{ page: 1, problem: "x", fix: "y" }];
async function later(ctx: StoryContext) {
  const o = (await new MockStoryProvider().generateOutline(ctx)).value;
  return {
    setup: setupPrompt(ctx, o),
    write: manuscriptPrompt(ctx, o),
    edit: editorPrompt(ctx, o, draft),
    fullRewrite: fullRewritePrompt(ctx, o, draft, issues),
    rewrite: rewritePrompt(ctx, o, draft, issues),
    polish: rewritePrompt(ctx, o, draft, issues, undefined, "polish"),
    verse: versifyPrompt(ctx, o, draft),
  };
}
const HEADER = "THE STORY IDEA this book was chosen for";

describe("the story's own idea", () => {
  afterEach(() => {
    delete process.env.HOLD_TO_IDEA;
    resetConfigCache();
  });

  it("reaches every step after the plan, once, and never the first-time listener or the steps that have it already", async () => {
    const ctx = ctxFor(bare);
    for (const [step, text] of Object.entries(await later(ctx))) {
      expect(text.split(HEADER), step).toHaveLength(2);
      expect(text, step).toContain(bare.starters![0].idea);
      expect(text, step).toContain("Hold to this idea.");
    }
    for (const text of [blindReadPrompt(ctx, draft), outlinePrompt(ctx), openingPrompt(ctx)]) expect(text).not.toContain(HEADER);
  });

  it("makes drifting away from it a serious problem for the editor, but not what the parent asked for", async () => {
    const { edit } = await later(ctxFor(bare, { instructions: "No fridge page." }));
    expect(edit).toContain("Flag as major a draft that has become another story");
    expect(edit).toContain("never a missing event:\n- No fridge page.");
  });

  it("steps aside for a page plan and for approved words, and comes back when the plan is for another number of pages", async () => {
    const plan = { pages: Array.from({ length: 20 }, (_, i) => `The child does thing ${i + 1}.`), samples: [], notes: [] };
    const planned = { ...bare, starters: [{ ...bare.starters![0], plan }] };
    for (const [step, text] of Object.entries(await later(ctxFor(planned)))) expect(text, step).not.toContain(HEADER);
    expect((await later(ctxFor(planned, { length: 12 }))).write).toContain(HEADER);
    const hat = loadBuiltInThemeFiles().find((t) => t.id === "littlest-hat")!;
    const ctx = ctxFor(hat);
    for (const text of Object.values(await later({ ...ctx, child: { ...ctx.child, newborn: true } }))) expect(text).not.toContain(HEADER);
  });

  it("can be switched off", async () => {
    process.env.HOLD_TO_IDEA = "false";
    resetConfigCache();
    for (const text of Object.values(await later(ctxFor(bare)))) expect(text).not.toContain(HEADER);
  });
});

describe("the plan's page numbers after the opening is planned again", () => {
  const page = (pageNumber: number, summary: string) => ({ pageNumber, beat: `Beat ${pageNumber}`, summary, causeFromPrevious: pageNumber > 1 ? "So" : "", characters: [], visualState: "" });
  const SPINE = ["Teddy finds a brass whistle in the grass", "The ducks wander away across the field", "Teddy shouts and the ducks run further", "Teddy blows the whistle softly and they follow", "Everyone naps beside the pond"];
  const spine = {
    pages: SPINE.map((s, i) => page(i + 1, s)),
    characters: [],
    setups: [{ item: "a helmet", setUpOnPage: 1, paysOffOnPage: 4 }, { item: "the gate", setUpOnPage: 3, paysOffOnPage: 5 }],
    continuity: [{ fact: "the ducks are gone", fromPage: 2, toPage: 4 }, { fact: "it is summer", fromPage: 1, toPage: 5 }],
  } as unknown as Outline;
  const setup = (pages: string[]) => ({ journeyStartsOnPage: 3, decision: "Teddy goes.", openingPages: pages.slice(0, 2).map((s, i) => page(i + 1, s)), pages: pages.map((s, i) => page(i + 1, s)) }) as unknown as StorySetup;

  it("move with the page they meant, and are left out when no page tells it any more", () => {
    const next = applySetup(spine, setup(["Teddy feeds the ducks each morning", "In the long grass Teddy finds a brass whistle", "The ducks wander away across the field", "Teddy blows the whistle softly and they follow", "Everyone naps beside the pond"]));
    expect(next.setups).toEqual([{ item: "a helmet", setUpOnPage: 2, paysOffOnPage: 4 }, { item: "the gate", paysOffOnPage: 5 }]);
    expect(next.continuity).toEqual([{ fact: "the ducks are gone", fromPage: 3, toPage: 4 }, { fact: "it is summer", fromPage: 1, toPage: 5 }]);
  });

  it("stay as they are when the pages did, and never put the payoff first", () => {
    expect(applySetup(spine, setup(SPINE))).toMatchObject({ setups: spine.setups, continuity: spine.continuity });
    const turned = applySetup(spine, setup([SPINE[3], SPINE[1], SPINE[2], SPINE[0], SPINE[4]]));
    expect(turned.setups[0]).toEqual({ item: "a helmet" });
  });

  it("keep what they were about, so the free check still knows the helmet was planned, and the plan can be read back", async () => {
    const next = applySetup(spine, setup(["Breakfast at home", "A letter comes", "The road is long", "A bridge", "Home again"]));
    expect(next.setups).toEqual([{ item: "a helmet" }, { item: "the gate" }]);
    expect(continuityProblems([{ pageNumber: 1, text: "Hi." }, { pageNumber: 3, text: "On went the helmet." }], next, "Teddy")).toEqual([]);
    const whole = (await new MockStoryProvider().generateOutline(ctxFor(bare))).value;
    expect(OutlineSchema.parse({ ...whole, setups: next.setups, continuity: next.continuity }).setups).toEqual(next.setups);
  });

  it("an older kind of opening plan renumbers only what the opening replaced", () => {
    const { pages: _, ...old } = setup(["Teddy feeds the ducks", "A windy day"]);
    void _;
    const next = applySetup(spine, old as StorySetup);
    expect(next.setups).toEqual([{ item: "a helmet", paysOffOnPage: 4 }, { item: "the gate", setUpOnPage: 3, paysOffOnPage: 5 }]);
    expect(applySetup(spine, old as StorySetup, false).setups).toEqual(spine.setups);
  });
});
