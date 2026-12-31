/** Writing a book's title, cover and first pages before it is bought, and the rest around them afterwards (no network). */
import { describe, expect, it } from "vitest";
import { drawnFrom, keepGuide, keepPlan, keepSetup, keepWords, openingBook, readOpening } from "@/lib/books/opening";
import type { ModelCaller } from "@/lib/providers/anthropic/client";
import { AnthropicStoryProvider } from "@/lib/providers/anthropic/story";
import { artDirectionPrompt, editorPrompt, manuscriptPrompt, openingPrompt, outlinePrompt } from "@/lib/providers/anthropic/storyPrompts";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import type { StoryContext } from "@/lib/providers/story/types";
import { OpeningSchema, type Opening } from "@/lib/schemas/opening";
import { HOUSE_STYLE } from "@/lib/schemas/theme";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { sampleChild, sampleOptions, superhero } from "./helpers";

const ctx: StoryContext = { child: sampleChild, theme: superhero(), options: { ...sampleOptions, length: 12 as const } };

const scene = (action: string, characters = ["Teddy (child)"]) => ({ action, characters, setting: "the bakery steps", mood: "warm", framing: "medium", mustShow: ["a brass bell"], continuity: "", place: "The Steps" });
const start = {
  plan: "Teddy rings the town bell every morning. One day it goes quiet because the town has stopped laughing. Teddy tries to shine it and that fails. He tells a joke and the bell rings.",
  title: "Teddy, and the Quiet Bell",
  characters: [{ name: "Teddy", species: "child", look: "a small boy in a yellow coat" }],
  world: "Warm red brick streets under a pale blue sky.",
  places: [{ id: "The Steps", name: "the bakery steps", indoor: false, layout: "Three stone steps, the bell on the left and the bakery door on the right.", spots: [{ id: "bell", at: "under the bell" }] }],
  pages: [
    { pageNumber: 1, text: "Every morning Teddy rang the big brass bell.", summary: "Teddy rings the bell.", scene: scene("Teddy pulls the rope of the bell"), layout: "imageTop", textZone: "bottom" },
    { pageNumber: 2, text: "One morning the bell made no sound at all.", summary: "The bell goes quiet.", scene: scene("Teddy looks up at the silent bell"), layout: "fullBleed", textZone: "bottom" },
  ],
  promises: ["Teddy wears a yellow coat."],
  coverScene: scene("Teddy smiles beside the bell"),
};

/** Answers each kind of request with what the test gives for it, in order, and keeps what was asked. */
function answering(replies: Array<[RegExp, unknown]>) {
  const asked: string[] = [];
  const caller: ModelCaller = async ({ content }) => {
    const text = typeof content === "string" ? content : JSON.stringify(content);
    asked.push(text);
    const next = replies.shift();
    if (!next) throw new Error(`No reply left for: ${text.slice(0, 200)}`);
    expect(text, `reply ${asked.length}`).toMatch(next[0]);
    return { text: JSON.stringify(next[1]), stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 1000, output_tokens: 1000 } };
  };
  return { asked, provider: new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: true, caller }) };
}

const written = async (c = ctx): Promise<Opening> => (await answering([[/Make the start of this book/, start]]).provider.writeOpening(c)).value;

describe("the start of a book, written before it is bought", () => {
  it("is one call that gives the title, the words, the people and the plans of three pictures", async () => {
    const { provider, asked } = answering([[/Make the start of this book/, start]]);
    const res = await provider.writeOpening(ctx);
    expect(asked).toHaveLength(1);
    expect(OpeningSchema.parse(res.value)).toEqual(res.value);
    // No title has a comma, and places are one kind of word everywhere.
    expect(res.value.title).toBe("Teddy and the Quiet Bell");
    expect(res.value.places[0].id).toBe(res.value.pages[0].scene.place);
    expect(res.value.coverScene.place).toBe(res.value.places[0].id);
    expect(res.value.pages.map((p) => [p.pageNumber, p.layout])).toEqual([
      [1, "imageTop"],
      [2, "fullBleed"],
    ]);
    expect(readOpening(JSON.parse(JSON.stringify(res.value)))).toEqual(res.value);
  });

  it("asks again when pages are missing", async () => {
    const { provider, asked } = answering([
      [/Make the start/, { ...start, pages: start.pages.slice(0, 1) }],
      [/exactly|pages/i, start],
    ]);
    const res = await provider.writeOpening(ctx);
    expect(asked).toHaveLength(2);
    expect(res.value.pages).toHaveLength(2);
    expect(res.usage.attempts).toBe(2);
  });

  it("the prompt keeps the pictures simple enough to be painted once, and fits the book's look", () => {
    const prompt = openingPrompt(ctx);
    expect(prompt).toContain("exactly 2, numbered 1 to 2");
    expect(prompt).toContain("At most 4 people and animals in any one picture");
    expect(prompt).toContain("Never a spread.");
    expect(openingPrompt({ ...ctx, options: { ...ctx.options, style: HOUSE_STYLE } })).toContain('use "fullBleed" and textZone "top" on both pages');
    expect(openingPrompt(ctx, ["Page 2 is too long."])).toContain("Page 2 is too long.");
    expect(prompt).not.toMatch(/[\u2013\u2014]/);
  });

  it("a story that opens slowly on purpose keeps its own first two things, and hints at nothing", () => {
    const slow = loadBuiltInThemeFiles().flatMap((theme) => (theme.starters ?? []).filter((s) => s.openingPages).map((s) => ({ theme, starterId: s.id })));
    expect(slow.length).toBeGreaterThan(3);
    for (const { theme, starterId } of slow) {
      const prompt = openingPrompt({ ...ctx, theme, options: { ...ctx.options, starterId } });
      expect(prompt).toContain("This story opens slowly on purpose.");
      expect(prompt).not.toContain("Page 2 follows because of page 1 and brings");
      expect(prompt).not.toMatch(/[\u2013\u2014]/);
    }
    expect(openingPrompt(ctx)).not.toContain("opens slowly on purpose");
    expect(openingPrompt(ctx)).toContain("Page 2 follows because of page 1 and brings");
  });
});

describe("the rest of the book, written around it", () => {
  it("every later writer is told what is made already; without an opening nothing in the prompts changes", async () => {
    const opening = await written();
    const outline = (await new MockStoryProvider().generateOutline(ctx)).value;
    const pages = outline.pages.map((p) => ({ pageNumber: p.pageNumber, text: `Page ${p.pageNumber}.` }));
    const later = { ...ctx, opening };
    for (const [before, after] of [
      [outlinePrompt(ctx), outlinePrompt(later)],
      [manuscriptPrompt(ctx, outline), manuscriptPrompt(later, outline)],
    ]) {
      expect(before).not.toContain("startOfTheBookAlreadyMade");
      expect(after).toContain("startOfTheBookAlreadyMade");
      expect(after).toContain("One morning the bell made no sound at all.");
    }
    const blind = { whatTheHeroWanted: "", whatWentWrong: "", whyItWentWrong: "", tries: [], howItWasSolved: "", howItEnded: "", confusing: [] };
    expect(editorPrompt(later, outline, pages, blind)).not.toBe(editorPrompt(ctx, outline, pages, blind));
    const story = (await new MockStoryProvider().generatePages(outline, ctx)).value.pages;
    const plain = artDirectionPrompt(ctx, outline, story);
    expect(artDirectionPrompt({ ...later, painted: { cover: true, pages: [1, 2] } }, outline, story)).not.toBe(plain);
    expect(artDirectionPrompt({ ...ctx, painted: { cover: true, pages: [1, 2] } }, outline, story)).toBe(plain);
  });

  it("the plan keeps its title, people and first pages, whatever the planner returns", async () => {
    const opening = await written();
    const plan = (await new MockStoryProvider().generateOutline(ctx)).value;
    const kept = keepPlan({ ...plan, title: "Another Title", characters: [{ name: "teddy", species: "child", look: "in a blue cape" }, { name: "Mayor Bell", species: "person", look: "tall" }] }, opening);
    expect(kept.title).toBe("Teddy and the Quiet Bell");
    expect(kept.characters).toEqual([{ name: "Teddy", species: "child", look: "a small boy in a yellow coat" }, { name: "Mayor Bell", species: "person", look: "tall" }]);
    expect(kept.pages.slice(0, 2).map((p) => p.summary)).toEqual(["Teddy rings the bell.", "The bell goes quiet."]);
    expect(kept.pages[2]).toEqual(plan.pages[2]);
    expect(keepPlan(plan, null)).toBe(plan);
    const setup = { openingPages: plan.pages.slice(0, 3), pages: plan.pages } as unknown as Parameters<typeof keepSetup>[0];
    const locked = keepSetup(setup, opening);
    expect(locked.openingPages.map((p) => p.summary)).toEqual(["Teddy rings the bell.", "The bell goes quiet.", plan.pages[2].summary]);
    expect(locked.pages![1].summary).toBe("The bell goes quiet.");
  });

  it("someone drawn in the first pages stays in the guide, and someone only planned there does not have to", async () => {
    const opening = await written();
    const extra = { ...opening, characters: [...opening.characters, { name: "Pip", species: "mouse", look: "grey" }, { name: "Nobody", species: "cat", look: "white" }], coverScene: { ...opening.coverScene, characters: ["Teddy (child)", "Pip (mouse)"] } };
    expect(keepGuide([{ name: "Teddy", species: "child", look: "x" }], extra).map((c) => c.name)).toEqual(["Teddy", "Pip"]);
  });

  it("the words come back after every stage, and notes about finished pages ask for nothing", async () => {
    const opening = await written();
    const plan = (await new MockStoryProvider().generateOutline(ctx)).value;
    const page = (n: number, text = `Teddy walked on, step ${n}, and hummed a tune.`) => ({ pageNumber: n, text });
    const draft = { pages: plan.pages.map((p) => page(p.pageNumber)), dedication: "For Teddy", backCoverBlurb: "A bell, a town and a very good joke." };
    const blind = { whatTheHeroWanted: "to ring the bell", whatWentWrong: "it went quiet", whyItWentWrong: "nobody laughed", tries: [], howItWasSolved: "a joke", howItEnded: "it rang", confusing: [] };
    const { provider, asked } = answering([
      [/./, draft],
      [/read aloud/i, blind],
      [
        /./,
        {
          verdict: "revise",
          overall: "Nearly there.",
          retellingMatch: 0.9,
          issues: [
            { page: 1, problem: "Page 1 is dull.", fix: "Start with a bang.", severity: "major" },
            { page: 5, problem: "Page 5 is flat.", fix: "Add a sound.", severity: "minor" },
          ],
        },
      ],
      [/Page 5 is flat|page 5/i, { pages: [page(1, "Bang went the bell."), page(5, "Clang went the lid of the bin.")], dedication: "", backCoverBlurb: "" }],
    ]);
    const saves: string[][] = [];
    const res = await provider.writeManuscript(plan, { ...ctx, opening }, { save: async (d) => void saves.push(d.pages.map((p) => p.text)) });
    // A major note about a finished page never sends the whole story back to be written again.
    expect(asked).toHaveLength(4);
    expect(asked[3]).not.toContain("Page 1 is dull.");
    const text = res.value.pages.map((p) => p.text);
    expect(text.slice(0, 2)).toEqual(["Every morning Teddy rang the big brass bell.", "One morning the bell made no sound at all."]);
    expect(text[4]).toBe("Clang went the lid of the bin.");
    expect(saves.length).toBeGreaterThan(1);
    for (const s of saves) expect(s.slice(0, 2)).toEqual(text.slice(0, 2));
  });

  it("a story picked up where it stopped keeps them too", async () => {
    const opening = await written();
    const plan = (await new MockStoryProvider().generateOutline(ctx)).value;
    const pages = plan.pages.map((p) => ({ pageNumber: p.pageNumber, text: `Teddy walked on, step ${p.pageNumber}.` }));
    const { provider } = answering([]);
    const res = await provider.writeManuscript(plan, { ...ctx, opening }, { resume: { stage: "done", pages, dedication: "For Teddy", backCoverBlurb: "A bell, a town and a joke.", editorNotes: [] } });
    expect(res.value.pages.slice(0, 3).map((p) => p.text)).toEqual(["Every morning Teddy rang the big brass bell.", "One morning the bell made no sound at all.", "Teddy walked on, step 3."]);
    expect(keepWords(pages, null)).toBe(pages);
  });

  it("the stand-in book for painting them has what the painter reads, and is never the book itself", async () => {
    const opening = await written();
    const book = { id: "b", title: null, outline: null, style: HOUSE_STYLE, trimSize: "square-8.5", characterSheetId: "s1", castSnapshot: [{ id: "p2", characterSheetId: "s2" }] } as unknown as Parameters<typeof openingBook>[0];
    const made = openingBook(book, opening);
    expect(made).toMatchObject({ title: "Teddy and the Quiet Bell", outline: { coverFit: "below-title", set: { platePlace: "", states: [] } } });
    expect(book).toMatchObject({ title: null, outline: null });
    expect(drawnFrom(book)).toBe(`${HOUSE_STYLE}|square-8.5|s1|p2:s2`);
    expect(drawnFrom({ ...book, characterSheetId: "s9" })).not.toBe(drawnFrom(book));
    expect(drawnFrom({ ...book, castSnapshot: [{ id: "p2", characterSheetId: "s3" }] })).not.toBe(drawnFrom(book));
  });
});
