import { z } from "zod";
import { describe, expect, it } from "vitest";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { AnthropicStoryProvider, normalizeSet } from "@/lib/providers/anthropic/story";
import { jsonFormat, type ModelCallResult, type ModelCaller } from "@/lib/providers/anthropic/client";
import { parseStepEffort } from "@/lib/providers/anthropic/effort";
import { readingRule, revisePrompt, rewritePrompt } from "@/lib/providers/anthropic/storyPrompts";
import { OutlineSchema, StoryPagesResultSchema, validateStoryPages } from "@/lib/schemas/story";
import { PermanentProviderError } from "@/lib/providers/types";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { STORY_LENGTHS, READING_LEVELS } from "@/lib/schemas/book";
import { sampleChild, sampleOptions, superhero } from "./helpers";

describe("MockStoryProvider", () => {
  const p = new MockStoryProvider();
  for (const theme of loadBuiltInThemeFiles()) {
    for (const length of STORY_LENGTHS) {
      it(`${theme.id} x ${length} pages produces a valid book`, async () => {
        const ctx = { child: sampleChild, theme, options: { ...sampleOptions, length } };
        const outline = (await p.generateOutline(ctx)).value;
        expect(OutlineSchema.parse(outline).pages).toHaveLength(length);
        const res = (await p.generatePages(outline, ctx)).value;
        StoryPagesResultSchema.parse(res);
        expect(validateStoryPages(res.pages, length)).toEqual([]);
        expect(res.pages.every((pg) => !/\{\w+\}/.test(pg.text))).toBe(true);
      });
    }
  }

  it("respects reading level sentence counts", async () => {
    for (const readingLevel of READING_LEVELS) {
      const ctx = { child: sampleChild, theme: superhero(), options: { ...sampleOptions, readingLevel } };
      const res = (await p.generatePages((await p.generateOutline(ctx)).value, ctx)).value;
      const maxSentences = Math.max(...res.pages.map((pg) => pg.text.split(/(?<=[.!?]["”]?)\s+/).length));
      if (readingLevel === "2-4") {
        expect(maxSentences).toBeLessThanOrEqual(3);
        for (const pg of res.pages) expect(pg.text.split(/\s+/).length, pg.text).toBeLessThanOrEqual(30);
      }
      if (readingLevel === "6-8") expect(maxSentences).toBeGreaterThanOrEqual(3);
    }
  });

  it("only includes the pet when asked", async () => {
    const ctx = { child: sampleChild, theme: superhero(), options: { ...sampleOptions, includePet: false, includeFriend: false } };
    const res = (await p.generatePages((await p.generateOutline(ctx)).value, ctx)).value;
    expect(res.pages.some((pg) => pg.text.includes("Biscuit"))).toBe(false);
    const ctx2 = { ...ctx, options: { ...ctx.options, includePet: true } };
    const res2 = (await p.generatePages((await p.generateOutline(ctx2)).value, ctx2)).value;
    expect(res2.pages.some((pg) => pg.text.includes("Biscuit"))).toBe(true);
  });
});

function reply(obj: unknown, extra: Partial<ModelCallResult> = {}): ModelCallResult {
  return {
    text: typeof obj === "string" ? obj : JSON.stringify(obj),
    stopReason: "end_turn",
    model: "claude-sonnet-5-5",
    usage: { input_tokens: 1000, output_tokens: 2000 },
    ...extra,
  };
}

function scripted(replies: ModelCallResult[]) {
  const prompts: string[] = [];
  const caller: ModelCaller = async ({ content }) => {
    prompts.push(typeof content === "string" ? content : JSON.stringify(content));
    const r = replies.shift();
    if (!r) throw new Error("no more scripted replies");
    return r;
  };
  return { caller, prompts };
}

/** A mock outline with the story spine filled in, as a real model must return it. */
async function spineOutline(ctx: Parameters<MockStoryProvider["generateOutline"]>[0]) {
  const good = (await new MockStoryProvider().generateOutline(ctx)).value;
  return {
    ...good,
    worldRule: "The bell only rings when everyone laughs together.",
    problem: "The bell went quiet and nobody knows why.",
    goal: "Make the whole town laugh at once.",
    attempts: [{ attempt: "The Mayor orders everyone to laugh.", whyItFails: "Laughs on command are not real." }],
    turningPoint: "Teddy notices the grump is hungry.",
    resolution: "A shared snack and a silly game make everyone laugh. DING!",
    lessonShown: "Teddy shares first.",
    kidSummary: ["Teddy loves the town bell.", "But the bell stops, because nobody laughs together.", "The Mayor orders a laugh, but that does not work.", "Teddy shares his cheese with the grump.", "So everyone laughs and the bell rings."],
    setups: [{ item: "the cheese in Teddy's pocket", setUpOnPage: 2, paysOffOnPage: 9 }],
    continuity: [{ fact: "the town is upside down", fromPage: 1, toPage: 12 }],
    endingEcho: "The bell rings again at bedtime.",
    pages: good.pages.map((pg) => ({ ...pg, causeFromPrevious: pg.pageNumber > 1 ? "because of the page before" : "" })),
  };
}

describe("AnthropicStoryProvider (no network)", () => {
  // A prose voice: these tests follow the writing and checking steps (rhyming books get their own test).
  const ctx = { child: sampleChild, theme: superhero(), options: { ...sampleOptions, length: 12 as const, voice: "classic" as const } };
  const provider = (caller: ModelCaller) => new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: true, caller });
  const manuscript = (tag: string) => ({ pages: Array.from({ length: 12 }, (_, i) => ({ pageNumber: i + 1, text: `${tag} page ${i + 1}.` })), dedication: "For Teddy.", backCoverBlurb: "A giggly tale about a quiet bell." });
  async function art() {
    const mock = new MockStoryProvider();
    const pages = (await mock.generatePages((await mock.generateOutline(ctx)).value, ctx)).value;
    return {
      pages: pages.pages.map((p) => ({ pageNumber: p.pageNumber, scene: p.scene, layout: p.layout, textZone: p.textZone })),
      storySummary: "Teddy helps an upside-down town make its quiet bell ring again by getting everyone to laugh together.",
      coverScene: pages.coverScene,
    };
  }

  it("retries invalid JSON and wrong page counts, feeding problems back, and sums cost", async () => {
    const good = await spineOutline(ctx);
    const { caller, prompts } = scripted([reply("not json {"), reply({ ...good, pages: good.pages.slice(0, 5) }), reply(good)]);
    const p = new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: true, caller });
    const res = await p.generateOutline(ctx);
    expect(res.value.pages).toHaveLength(12);
    expect(prompts).toHaveLength(3);
    expect(prompts[1]).toMatch(/not valid JSON/);
    expect(prompts[2]).toMatch(/exactly 12 pages/);
    // 3 calls x (1000 in @ $2/M + 2000 out @ $10/M) = 3 x 0.022
    expect(res.usage.costUsd).toBeCloseTo(0.066, 6);
    expect(res.usage.attempts).toBe(3);
  });

  it("rejects an outline without a story spine and says what is missing", async () => {
    const good = await spineOutline(ctx);
    const noSpine = { ...good, worldRule: "", attempts: [], setups: [{ item: "a ladder", setUpOnPage: 10, paysOffOnPage: 3 }], pages: good.pages.map((pg) => ({ ...pg, causeFromPrevious: "" })) };
    const { caller, prompts } = scripted([reply(noSpine), reply(good)]);
    const res = await provider(caller).generateOutline(ctx);
    expect(res.value.worldRule).toMatch(/laughs together/);
    expect(prompts[1]).toMatch(/worldRule, problem and goal/);
    expect(prompts[1]).toMatch(/at least one attempt/);
    expect(prompts[1]).toMatch(/causeFromPrevious for pages 2, 3/);
    expect(prompts[1]).toMatch(/Set these up before they pay off: a ladder/);
  });

  const blind = (confusing: Array<{ page: number; question: string }> = []) =>
    reply({ whatTheHeroWanted: "To make the bell ring.", whatWentWrong: "The bell went quiet.", whyItWentWrong: "Nobody laughed together.", tries: [{ what: "The Mayor ordered a laugh.", whyItFailed: "Laughs on command aren't real." }], howItWasSolved: "Teddy shared his cheese and everyone laughed.", howItEnded: "The bell rang at bedtime.", confusing });
  const pass = () => reply({ verdict: "pass", overall: "Clear and funny.", retellingMatch: 1, issues: [] });

  it("writes the manuscript, has it read blind, edited against that retelling, then directs the art", async () => {
    const outline = await spineOutline(ctx);
    const { caller, prompts } = scripted([reply(manuscript("Draft")), blind(), pass(), reply(await art())]);
    const res = await provider(caller).generatePages(outline, ctx);
    expect(prompts).toHaveLength(4);
    // The blind reader hears only the words: never the plan.
    expect(prompts[1]).toContain("Draft page 4.");
    expect(prompts[1]).not.toContain("kidSummary");
    expect(prompts[1]).not.toContain("laughs together");
    // The editor compares the plan with what the listener understood.
    expect(prompts[2]).toContain("Wanted: To make the bell ring.");
    expect(prompts[2]).toContain("kidSummary");
    expect(prompts[3]).toContain("Draft page 4."); // art direction reads the final words
    expect(res.value.pages[3].text).toBe("Draft page 4.");
    expect(res.value.editorNotes).toHaveLength(1);
    expect(res.value.editorNotes[0]).toMatchObject({ retellingMatch: 1, round: "draft" });
    expect(res.value.editorNotes[0].retelling).toMatch(/Confusing: nothing/);
    expect(res.value.pages.every((p) => p.scene.mustShow.length > 0)).toBe(true);
  });

  it("serious problems: the whole story is rewritten, read blind and edited again, then polished", async () => {
    const outline = await spineOutline(ctx);
    const issue = { page: 8, problem: "Why doesn't pulling the rope ring the bell?", fix: "Say earlier that the bell ignores pulling and shouting.", severity: "major" };
    const { caller, prompts } = scripted([
      reply(manuscript("Draft")),
      blind([{ page: 8, question: "Why not just pull the rope?" }]),
      reply({ verdict: "revise", overall: "The rule is never stated.", retellingMatch: 0.6, issues: [issue] }),
      reply({ ...manuscript("Fixed"), dedication: "", backCoverBlurb: "" }),
      blind(),
      reply({ verdict: "revise", overall: "One slip left.", retellingMatch: 0.95, issues: [{ page: 12, problem: "A clunky last line.", fix: "Smooth it.", severity: "minor" }] }),
      reply({ pages: [{ pageNumber: 12, text: "A sleepy giggle, and a soft ding." }], dedication: "", backCoverBlurb: "" }),
      blind(),
      pass(),
      reply(await art()),
    ]);
    const res = await provider(caller).generatePages(outline, ctx);
    expect(prompts).toHaveLength(10);
    expect(prompts[2]).toContain("Why not just pull the rope?");
    expect(prompts[3]).toMatch(/Write the whole story again/);
    expect(prompts[3]).toContain("Why doesn't pulling the rope ring the bell?");
    expect(prompts[4]).toContain("Fixed page 4."); // the rewrite is read blind again
    expect(prompts[6]).toMatch(/final polish/);
    const text = res.value.pages.map((p) => p.text);
    expect(text[3]).toBe("Fixed page 4.");
    expect(text[11]).toBe("A sleepy giggle, and a soft ding.");
    expect(res.value.backCoverBlurb).toBe("A giggly tale about a quiet bell."); // empty means keep
    expect(res.value.editorNotes.map((n) => [n.round, n.retellingMatch])).toEqual([["draft", 0.6], ["rewrite", 0.95], ["final", 1]]);
    expect(prompts[7]).toContain("A sleepy giggle, and a soft ding."); // the finished words are read once more
    expect(res.value.wordsNote).toBeUndefined();
    expect(res.usage.costUsd).toBeCloseTo(0.22, 6); // 10 calls x $0.022
  });

  it("only wording notes: a light polish and no second round; checks think at medium effort", async () => {
    const outline = await spineOutline(ctx);
    const efforts: Array<string | undefined> = [];
    const replies = [
      reply(manuscript("Draft")),
      blind(),
      reply({ verdict: "revise", overall: "Lovely; one wording note.", retellingMatch: 1, issues: [{ page: 3, problem: "A clunky line.", fix: "Smooth it.", severity: "minor" }] }),
      reply({ pages: [{ pageNumber: 3, text: "A smoother line." }], dedication: "", backCoverBlurb: "" }),
    ];
    const caller: ModelCaller = async ({ effort }) => {
      efforts.push(effort);
      return replies.shift()!;
    };
    const saved: string[] = [];
    const stages: string[] = [];
    const res = await provider(caller).writeManuscript(outline, ctx, { save: async (cp) => void saved.push(cp.stage), onStage: async (s) => void stages.push(s) });
    expect(efforts).toEqual([undefined, "medium", "medium", "medium"]); // write, blind read, edit, polish
    expect(res.value.pages[2].text).toBe("A smoother line.");
    expect(saved).toEqual(["written", "written", "polished", "done"]); // the second time with the editor's report
    expect(stages).toEqual(["writing", "editing"]);
  });

  it("serious problems use full thinking for the rewrite and medium for the checks", async () => {
    const outline = await spineOutline(ctx);
    const efforts: Array<string | undefined> = [];
    const replies = [
      reply(manuscript("Draft")),
      blind(),
      reply({ verdict: "revise", overall: "A plot hole.", retellingMatch: 0.5, issues: [{ page: 8, problem: "The rule is never stated.", fix: "State it on page 2.", severity: "major" }] }),
      reply(manuscript("Fixed")),
      blind(),
      pass(),
    ];
    const caller: ModelCaller = async ({ effort }) => {
      efforts.push(effort);
      return replies.shift()!;
    };
    const saved: string[] = [];
    const res = await provider(caller).writeManuscript(outline, ctx, { save: async (cp) => void saved.push(cp.stage) });
    expect(efforts).toEqual([undefined, "medium", "medium", undefined, "medium", "medium"]);
    expect(saved).toEqual(["written", "written", "rewritten", "rewritten", "polished", "done"]);
    expect(res.value.pages[0].text).toBe("Fixed page 1.");
    expect(res.value.editorNotes).toHaveLength(2);
  });

  it("a retry picks up from the saved draft instead of writing again", async () => {
    const outline = await spineOutline(ctx);
    const { caller, prompts } = scripted([blind(), pass()]);
    const draft = { stage: "written" as const, ...manuscript("Saved"), editorNotes: [] };
    const res = await provider(caller).writeManuscript(outline, ctx, { resume: draft });
    expect(prompts).toHaveLength(2); // blind read and editor; no new manuscript
    expect(prompts[0]).toContain("Saved page 4.");
    expect(res.value.pages[3].text).toBe("Saved page 4.");
  });

  it("a chosen story idea is the spine of the plan, with full thinking", async () => {
    const theme = { ...superhero(), starters: [{ id: "first-power", title: "The Power Nobody Saw", idea: "The child helps a crying kid first, and that kindness is their power." }] };
    const c2 = { ...ctx, theme, options: { ...ctx.options, starterId: "first-power" } };
    const good = await spineOutline(c2);
    const efforts: Array<string | undefined> = [];
    const prompts: string[] = [];
    const caller: ModelCaller = async ({ content, effort }) => {
      efforts.push(effort);
      prompts.push(String(content));
      return reply(good);
    };
    await provider(caller).generateOutline(c2);
    expect(prompts[0]).toContain('Story idea "The Power Nobody Saw"');
    expect(prompts[0]).toMatch(/STORY BUDGET for 12 pages/);
    expect(efforts).toEqual([undefined]);
  });

  it("a parent's change to a range of pages: the note once, for the range, with the pages around it held fixed", async () => {
    const outline = await spineOutline(ctx);
    const note = "add a dragon who helps";
    const draft = manuscript("Draft").pages;
    const { caller, prompts } = scripted([
      reply({ pages: [{ pageNumber: 3, text: "A dragon peeked over the hill." }, { pageNumber: 12, text: "Stray change." }], dedication: "", backCoverBlurb: "" }),
    ]);
    const res = await provider(caller).revisePages(outline, draft, [3, 4, 5, 6, 7, 8, 9, 10], note, ctx);
    const prompt = prompts[0];
    expect(prompt.split(JSON.stringify(note)).length - 1).toBe(1); // the note appears once, not once per page
    expect(prompt).toMatch(/asked for this change to pages 3 to 10/);
    expect(prompt).toMatch(/Apply the note to the range as a whole, not to every page/);
    expect(prompt).toMatch(/page 3 must still follow from page 2 and page 10 must lead into page 11/);
    expect(prompt).not.toMatch(/previous answer/);
    expect(prompt).not.toMatch(/The editor found these problems/);
    expect(prompt).not.toMatch(/Change the plan where the editor's fixes need it/);
    // Pages outside the range never change, even if the model returns them.
    expect(res.value.pages).toEqual([{ pageNumber: 3, text: "A dragon peeked over the hill." }]);
  });

  it("a parent's change that starts on page 1 or ends on the last page names no page outside the book", async () => {
    const outline = await spineOutline(ctx);
    const draft = manuscript("Draft").pages;
    const first = rewritePrompt(ctx, outline, draft, [], undefined, "parent", { from: 1, to: 1, note: "make it sunny" });
    expect(first).toMatch(/asked for this change to page 1: "make it sunny"/);
    expect(first).toMatch(/so page 1 must lead into page 2\./);
    expect(first).not.toMatch(/page 0/);
    const last = rewritePrompt(ctx, outline, draft, [], undefined, "parent", { from: 11, to: 12, note: "a cozier ending" });
    expect(last).toMatch(/so page 11 must still follow from page 10\./);
    expect(last).not.toMatch(/page 13/);
  });

  it("a one-page edit sees the pages on either side and the character guide", async () => {
    const { caller, prompts } = scripted([reply({ text: "A funnier line." })]);
    const res = await provider(caller).reviseText({ text: "Old line.", scene: null }, "make it funnier", ctx, {
      before: "The page before this one.",
      after: "The page after this one.",
      characters: [{ name: "Pip", species: "a small red fox" }],
    });
    expect(res.value.text).toBe("A funnier line.");
    expect(prompts[0]).toContain('The page before: "The page before this one."');
    expect(prompts[0]).toContain('The page after: "The page after this one."');
    expect(prompts[0]).toContain("Characters (keep each one's kind and the same names): Pip: a small red fox");
    expect(prompts[0]).toMatch(/so the new text must follow from the page before and lead into the page after\./);
    // Without neighbours it never pretends to show them.
    const alone = revisePrompt("Old line.", "Teddy waves", "shorter", ctx);
    expect(alone).not.toMatch(/The page before|The page after/);
    expect(alone).toMatch(/The new text must match the picture\./);
  });

  it("STORY_STEP_EFFORT overrides chosen steps and leaves every other step at today's level", async () => {
    const outline = await spineOutline(ctx);
    const efforts: Array<string | undefined> = [];
    const replies = [
      reply(manuscript("Draft")),
      blind(),
      reply({ verdict: "revise", overall: "A plot hole.", retellingMatch: 0.5, issues: [{ page: 8, problem: "The rule is never stated.", fix: "State it on page 2.", severity: "major" }] }),
      reply(manuscript("Fixed")),
      blind(),
      pass(),
    ];
    const caller: ModelCaller = async ({ effort }) => {
      efforts.push(effort);
      return replies.shift()!;
    };
    const p = new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: true, caller, stepEffort: parseStepEffort("manuscript=medium, fullRewrite=low") });
    await p.writeManuscript(outline, ctx);
    // write, blind, edit, full rewrite, blind, edit: only the two listed steps change.
    expect(efforts).toEqual(["medium", "medium", "medium", "low", "medium", "medium"]);
  });

  it("parses step efforts strictly, so a typo can't run a comparison at today's levels", () => {
    expect(parseStepEffort("")).toEqual({});
    expect(parseStepEffort("setup=medium,manuscript=medium,fullRewrite=medium,rewrite=medium")).toEqual({ setup: "medium", manuscript: "medium", fullRewrite: "medium", rewrite: "medium" });
    expect(() => parseStepEffort("manuscrpt=medium")).toThrow(/not step=level/);
    expect(() => parseStepEffort("setup=fast")).toThrow(/Levels: low, medium/);
  });

  it("removes long dashes from the printed words", async () => {
    const outline = await spineOutline(ctx);
    const m = manuscript("Draft");
    m.pages[0].text = "Zizzle bounced in—polka-dot paws—and sang.";
    m.pages[1].text = "'A sock sneezed ah-ah-ah—?' 'CHOO!'";
    const { caller } = scripted([reply({ ...m, dedication: "For Teddy—always." }), blind(), pass(), reply(await art())]);
    const res = await provider(caller).generatePages(outline, ctx);
    expect(res.value.pages[0].text).toBe("Zizzle bounced in, polka-dot paws, and sang.");
    expect(res.value.pages[1].text).toBe("'A sock sneezed ah-ah-ah...?' 'CHOO!'");
    expect(res.value.dedication).toBe("For Teddy, always.");
    expect(JSON.stringify(res.value)).not.toMatch(/[—–]/);
  });

  describe("the real family goes by what the child calls them", () => {
    // Invented family: Rita is Mom and Sam is Dad, with no nicknames (the family screen asks for none).
    const family = [
      { id: "mom", kind: "grownup" as const, name: "Rita", relationship: "Mom", pronouns: "she" as const },
      { id: "dad", kind: "grownup" as const, name: "Sam", relationship: "Dad", pronouns: "he" as const },
    ];
    const withFamily = (options: Partial<typeof ctx.options> = {}) => ({ ...ctx, cast: family, options: { ...ctx.options, ...options } });

    it("in every printed word: the pages, the blurb and the model's dedication", async () => {
      const c = withFamily();
      const outline = await spineOutline(c);
      const m = manuscript("Draft");
      m.pages[2].text = "Mom Rita and Dad Sam brought home tiny Teddy.";
      const { caller, prompts } = scripted([reply({ ...m, dedication: "From Mom Rita, with love.", backCoverBlurb: "Dad Sam's hat and a giggly bell." }), blind(), pass(), reply(await art())]);
      const res = await provider(caller).generatePages(outline, c);
      expect(res.value.pages[2].text).toBe("Mom and Dad brought home tiny Teddy.");
      expect(res.value.dedication).toBe("From Mom, with love.");
      expect(res.value.backCoverBlurb).toBe("Dad's hat and a giggly bell.");
      expect(JSON.stringify(res.value)).not.toMatch(/Mom Rita|Dad Sam/);
      expect(prompts[0]).toContain('"callThem": "Mom"');
      expect(prompts[1]).toContain("Mom and Dad brought home tiny Teddy."); // the blind reader hears the clean words
    });

    it("keeps the parent's own words: their dedication and a name their note asks for", async () => {
      const typed = withFamily({ dedication: "For Teddy, love Mom Rita" });
      const outline = await spineOutline(typed);
      const { caller } = scripted([reply(manuscript("Draft")), blind(), pass()]);
      expect((await provider(caller).writeManuscript(outline, typed)).value.dedication).toBe("For Teddy, love Mom Rita");

      const asked = withFamily({ instructions: "We call her Mom Rita." });
      const m = manuscript("Draft");
      m.pages[2].text = "Mom Rita waved.";
      const again = scripted([reply(m), blind(), pass()]);
      const res = await provider(again.caller).writeManuscript(outline, asked);
      expect(res.value.pages[2].text).toBe("Mom Rita waved.");
      expect(again.prompts).toHaveLength(3); // no naming note, so no polish
    });

    it("a page that calls Mom by her first name goes to the polish", async () => {
      const c = withFamily();
      const outline = await spineOutline(c);
      const m = manuscript("Draft");
      m.pages[1].text = "Rita set up the crib.";
      const { caller, prompts } = scripted([reply(m), blind(), pass(), reply({ pages: [{ pageNumber: 2, text: "Mom set up the crib." }], dedication: "", backCoverBlurb: "" })]);
      const res = await provider(caller).writeManuscript(outline, c);
      expect(prompts).toHaveLength(4);
      expect(prompts[3]).toMatch(/final polish/);
      expect(prompts[3]).toContain('Page 2 calls Mom "Rita" in the telling. Fix: Call her only "Mom" there, never "Rita" or "Mom Rita".');
      expect(res.value.pages[1].text).toBe("Mom set up the crib.");
      expect(res.value.editorNotes[0].issues[0]).toMatchObject({ page: 2, severity: "minor" });
    });

    it("a parent's change to a range of pages: the net, a note that asks for the name, and one more try for a bare first name", async () => {
      const c = withFamily();
      const outline = await spineOutline(c);
      const draft = manuscript("Draft").pages;
      const glued = scripted([reply({ pages: [{ pageNumber: 3, text: "Mom Rita laughed." }], dedication: "", backCoverBlurb: "" })]);
      expect((await provider(glued.caller).revisePages(outline, draft, [3], "make it sunnier", c)).value.pages).toEqual([{ pageNumber: 3, text: "Mom laughed." }]);
      expect(glued.prompts).toHaveLength(1); // a name the net removes costs no retry

      const asked = scripted([reply({ pages: [{ pageNumber: 3, text: "Mom Rita laughed." }], dedication: "", backCoverBlurb: "" })]);
      expect((await provider(asked.caller).revisePages(outline, draft, [3], "We call her Mom Rita, so have her laugh", c)).value.pages).toEqual([{ pageNumber: 3, text: "Mom Rita laughed." }]);

      const bare = scripted([
        reply({ pages: [{ pageNumber: 3, text: "Rita laughed." }], dedication: "", backCoverBlurb: "" }),
        reply({ pages: [{ pageNumber: 3, text: "Mom laughed." }], dedication: "", backCoverBlurb: "" }),
      ]);
      expect((await provider(bare.caller).revisePages(outline, draft, [3], "make it sunnier", c)).value.pages).toEqual([{ pageNumber: 3, text: "Mom laughed." }]);
      expect(bare.prompts).toHaveLength(2);
      expect(bare.prompts[1]).toContain('Page 3 calls Mom "Rita" in the telling.');
    });

    it("a one-page edit: the net on the new text", async () => {
      const { caller, prompts } = scripted([reply({ text: "Dad Sam's hat flew off." })]);
      const res = await provider(caller).reviseText({ text: "Old line.", scene: null }, "make it windy", withFamily());
      expect(res.value.text).toBe("Dad's hat flew off.");
      expect(prompts[0]).toContain('Sam is only "Dad"');
    });

    it("a draft resumed after its last stage still comes back clean", async () => {
      const c = withFamily();
      const outline = await spineOutline(c);
      const m = manuscript("Saved");
      m.pages[0].text = "Mom Rita waved.";
      const { caller, prompts } = scripted([]);
      const res = await provider(caller).writeManuscript(outline, c, { resume: { stage: "done", ...m, editorNotes: [] } });
      expect(prompts).toHaveLength(0);
      expect(res.value.pages[0].text).toBe("Mom waved.");
    });

    it("the title and premise", async () => {
      const c = withFamily();
      const good = await spineOutline(c);
      const { caller } = scripted([reply({ ...good, title: "Mom Rita and Teddy", premise: "Dad Sam and Teddy fix the bell." })]);
      const res = await provider(caller).generateOutline(c);
      expect(res.value.title).toBe("Mom and Teddy");
      expect(res.value.premise).toBe("Dad and Teddy fix the bell.");
    });
  });

  describe("the words never say how old anyone is", () => {
    const lucy = [{ id: "lucy", kind: "child" as const, name: "Lucy", pronouns: "she" as const, age: 3 }];
    const withLucy = (options: Partial<typeof ctx.options> = {}) => ({ ...ctx, cast: lucy, options: { ...ctx.options, ...options } });

    it("the writer is told so, and a page or back cover that says an age goes to the polish", async () => {
      const c = withLucy();
      const outline = await spineOutline(c);
      const m = manuscript("Draft");
      m.pages[2].text = "Lucy, who was three, handed Teddy a block.";
      m.backCoverBlurb = "Six-year-old Teddy and a quiet bell.";
      const { caller, prompts } = scripted([
        reply(m),
        blind(),
        pass(),
        reply({ pages: [{ pageNumber: 3, text: "Little Lucy handed Teddy a block." }], dedication: "", backCoverBlurb: "Teddy and a quiet bell." }),
      ]);
      const res = await provider(caller).writeManuscript(outline, c);
      expect(prompts).toHaveLength(4);
      expect(prompts[3]).toMatch(/final polish/);
      expect(prompts[3]).toContain('Page 3 says how old someone is ("who was three").');
      expect(prompts[3]).toContain('The back cover says how old someone is ("Six-year-old").');
      expect(res.value.pages[2].text).toBe("Little Lucy handed Teddy a block.");
      expect(res.value.backCoverBlurb).toBe("Teddy and a quiet bell.");
      expect(res.value.editorNotes[0].issues.map((i) => [i.page, i.severity])).toEqual([[3, "minor"], [0, "minor"]]);
    });

    it("a polish that leaves the age in gets one more try", async () => {
      const c = withLucy();
      const outline = await spineOutline(c);
      const m = manuscript("Draft");
      m.pages[2].text = "Lucy, who was three, handed Teddy a block.";
      const { caller, prompts } = scripted([
        reply(m),
        blind(),
        pass(),
        reply({ pages: [{ pageNumber: 3, text: "Lucy was only three, so she handed Teddy a block." }], dedication: "", backCoverBlurb: "" }),
        reply({ pages: [{ pageNumber: 3, text: "Lucy handed Teddy a block with both hands." }], dedication: "", backCoverBlurb: "" }),
      ]);
      const res = await provider(caller).writeManuscript(outline, c);
      expect(prompts).toHaveLength(5);
      expect(prompts[4]).toContain('Page 3 says how old someone is ("Lucy was only three")');
      expect(res.value.pages[2].text).toBe("Lucy handed Teddy a block with both hands.");
    });

    it("an age the parent asks for stays, and so does a baby's first birthday in a first-year story", async () => {
      const asked = withLucy({ instructions: "It's Lucy's birthday: she is turning four." });
      const outline = await spineOutline(asked);
      const m = manuscript("Draft");
      m.pages[2].text = "Lucy was four today!";
      const { caller, prompts } = scripted([reply(m), blind(), pass()]);
      const res = await provider(caller).writeManuscript(outline, asked);
      expect(prompts).toHaveLength(3); // no polish
      expect(res.value.pages[2].text).toBe("Lucy was four today!");
    });

    it("a parent's change to some pages, and a one-page edit, get one more try for an age", async () => {
      const c = withLucy();
      const outline = await spineOutline(c);
      const draft = manuscript("Draft").pages;
      const range = scripted([
        reply({ pages: [{ pageNumber: 3, text: "Lucy, aged three, giggled." }], dedication: "", backCoverBlurb: "" }),
        reply({ pages: [{ pageNumber: 3, text: "Lucy giggled." }], dedication: "", backCoverBlurb: "" }),
      ]);
      expect((await provider(range.caller).revisePages(outline, draft, [3], "make it sillier", c)).value.pages).toEqual([{ pageNumber: 3, text: "Lucy giggled." }]);
      expect(range.prompts[1]).toContain('Page 3 says how old someone is ("aged three")');
      // The parent's own note may ask for the age.
      const asked = scripted([reply({ pages: [{ pageNumber: 3, text: "Lucy, who is three, giggled." }], dedication: "", backCoverBlurb: "" })]);
      expect((await provider(asked.caller).revisePages(outline, draft, [3], "say that Lucy is three", c)).value.pages).toEqual([{ pageNumber: 3, text: "Lucy, who is three, giggled." }]);
      expect(asked.prompts).toHaveLength(1);

      const one = scripted([reply({ text: "\"I'm three!\" Lucy shouted." }), reply({ text: "\"Me too!\" Lucy shouted." })]);
      expect((await provider(one.caller).reviseText({ text: "Old line.", scene: null }, "make Lucy louder", c)).value.text).toBe("\"Me too!\" Lucy shouted.");
      expect(one.prompts[1]).toContain('The new text says how old someone is ("I\'m three")');
    });

    it("an age a page already said before the parent's change is left to the parent", async () => {
      const c = withLucy();
      const kept = scripted([reply({ text: "Lucy, who was three, smiled in the sun." })]);
      expect((await provider(kept.caller).reviseText({ text: "Lucy, who was three, waved.", scene: null }, "make it sunnier", c)).value.text).toBe("Lucy, who was three, smiled in the sun.");
      expect(kept.prompts).toHaveLength(1);
    });
  });

  it("rhyming books: written and checked in prose, then put into verse, which is read blind again", async () => {
    const rhymeCtx = { ...ctx, options: { ...ctx.options, voice: "rhyming-mischief" as const, readingLevel: "4-6" as const } };
    const outline = await spineOutline(rhymeCtx);
    const long = manuscript("Verse");
    long.pages[0].text = "Oliver woke in his moon pajamas and gasped at the wonderful sight\nhis bed on the ceiling!";
    const stillLong = manuscript("Verse");
    stillLong.pages[0].text = "Oliver woke in his moon pajamas and gasped at the curious sight\nhis bed on the ceiling!";
    const { caller, prompts } = scripted([reply(manuscript("Prose")), blind(), pass(), reply(long), reply(stillLong), blind(), pass(), reply(await art())]);
    const saved: string[] = [];
    const written = await provider(caller).writeManuscript(outline, rhymeCtx, { save: async (cp) => void saved.push(cp.stage) });
    expect(prompts[0]).toMatch(/clear, warm storytelling prose \(no rhyme\)/);
    expect(prompts[3]).toMatch(/turn it into verse/);
    expect(prompts[3]).toContain("Prose page 4."); // the verse is made from the checked prose
    expect(prompts[4]).toMatch(/Page 1, line 1 has 12 words; keep every line to 10 words or fewer/);
    expect(prompts[5]).toContain("Verse page 4."); // the verse is read blind
    expect(prompts).toHaveLength(7);
    expect(written.value.pages[0].text).toContain("curious sight");
    expect(written.value.editorNotes.map((n) => n.round)).toEqual(["draft", "verse"]);
    expect(saved).toEqual(["written", "written", "polished", "versified", "versified", "done"]);
  });

  describe("the 30-word page for the youngest", () => {
    const young = (voice: "classic" | "quiet-wisdom" | "big-hearted" | "rhyming-mischief") => ({ ...ctx, options: { ...ctx.options, voice, readingLevel: "2-4" as const } });
    const say = (n: number) => Array.from({ length: n }, () => "hop").join(" ");
    const pages = (text: string) => reply({ pages: [{ pageNumber: 3, text }], dedication: "", backCoverBlurb: "" });

    it("a first draft with a longer page is sent back once, in every prose voice", async () => {
      for (const voice of ["classic", "quiet-wisdom", "big-hearted"] as const) {
        const c = young(voice);
        const outline = await spineOutline(c);
        const long = manuscript("Draft");
        long.pages[2].text = say(31);
        const { caller, prompts } = scripted([reply(long), reply(manuscript("Shorter")), blind(), pass()]);
        const written = await provider(caller).writeManuscript(outline, c);
        expect(prompts[0], voice).toContain("At most 30 words on any page.");
        expect(prompts[1], voice).toContain("Page 3 has 31 words; keep it to 30 words or fewer");
        expect(prompts, voice).toHaveLength(4);
        expect(written.value.pages[2].text, voice).toContain("Shorter page 3");
      }
    });

    it("prose on its way to verse keeps its own short rule and costs no extra try", async () => {
      const c = young("rhyming-mischief");
      const outline = await spineOutline(c);
      const long = manuscript("Prose");
      long.pages[2].text = say(34);
      const { caller, prompts } = scripted([reply(long), blind(), pass(), reply(manuscript("Verse")), blind(), pass()]);
      await provider(caller).writeManuscript(outline, c);
      expect(prompts).toHaveLength(6);
      expect(prompts[0]).toContain("One short, simple sentence per page (about 5 to 12 words).");
      expect(prompts.join("\n")).not.toMatch(/30 words/);
    });

    it("a page a parent changes keeps about its own length, and is sent back once when it goes over", async () => {
      const c = young("quiet-wisdom");
      const outline = await spineOutline(c);
      const draft = manuscript("Draft").pages;
      const range = scripted([pages(say(41)), pages(say(22))]);
      expect((await provider(range.caller).revisePages(outline, draft, [3], "more about the dog", c)).value.pages).toEqual([{ pageNumber: 3, text: say(22) }]);
      expect(range.prompts[0]).toContain("at most 30 words on a page. Keep each page you change about as long as it is now, unless the parent asks for more or less.");
      expect(range.prompts[0]).not.toMatch(/15 to 30 words/); // a book from before has shorter pages
      expect(range.prompts[1]).toContain("Page 3 has 41 words; keep it to 30 words or fewer.");

      const one = scripted([reply({ text: say(41) }), reply({ text: say(12) })]);
      expect((await provider(one.caller).reviseText({ text: "Old line.", scene: null }, "more about the dog", c)).value.text).toBe(say(12));
      expect(one.prompts[0]).toContain("Keep each page you change about as long as it is now");
      expect(one.prompts[1]).toContain("The new text has 41 words; keep it to 30 words or fewer.");
      // A page the parent had made longer may stay as long as it was.
      const was = scripted([reply({ text: say(40) })]);
      await provider(was.caller).reviseText({ text: say(40), scene: null }, "call the dog Biscuit", c);
      expect(was.prompts).toHaveLength(1);
    });

    it("leaves changed pages in older children's books and rhyming books to the rules they had", async () => {
      for (const c of [{ ...ctx, options: { ...ctx.options, voice: "big-hearted" as const, readingLevel: "4-6" as const } }, young("rhyming-mischief")]) {
        const one = scripted([reply({ text: say(70) })]);
        await provider(one.caller).reviseText({ text: "Old line.", scene: null }, "more about the dog", c);
        expect(one.prompts).toHaveLength(1);
        expect(one.prompts[0]).toContain(`Reading level: ${readingRule(c)}`);
      }
    });
  });

  it("art direction may not show a prop before the words introduce it", async () => {
    const outline = await spineOutline(ctx);
    const m = manuscript("Draft");
    m.pages[3].text = "Professor Quibblewick handed Teddy the Gizmo.";
    const a = await art();
    const early = { ...a, props: [{ name: "Gizmo" }], pages: a.pages.map((p) => (p.pageNumber === 3 ? { ...p, scene: { ...p.scene, mustShow: [...p.scene.mustShow, "Teddy holding the brass Giggle-Gizmo"] } } : p)) };
    const fixed = { ...a, props: [{ name: "Gizmo" }] };
    const { caller, prompts } = scripted([reply(m), blind(), pass(), reply(early), reply(fixed)]);
    await provider(caller).generatePages(outline, ctx);
    expect(prompts[4]).toMatch(/Page 3's picture shows "Gizmo", but the words only bring it in on page 4/);
  });

  it("trims wordy editor notes and continuity facts instead of failing the step", async () => {
    const long = "The bell rule is never stated, so a reader wonders why pulling the rope does nothing at all. ".repeat(8);
    const outline = { ...(await spineOutline(ctx)), continuity: [{ fact: long, fromPage: 1, toPage: 12 }] };
    const { caller, prompts } = scripted([reply(outline), reply(manuscript("Draft")), blind(), reply({ verdict: "pass", overall: long, retellingMatch: 1, issues: Array.from({ length: 15 }, (_, i) => ({ page: i, problem: long, fix: long })) }), reply(await art())]);
    // (verdict "pass" with leftover notes: no rewrite)
    const p = provider(caller);
    const o = await p.generateOutline(ctx);
    expect(o.value.continuity[0].fact.length).toBeLessThanOrEqual(240);
    expect(o.value.continuity[0].fact).toMatch(/\.\.\.$/);
    const res = await p.generatePages(o.value, ctx);
    expect(prompts).toHaveLength(5); // no retries
    const notes = res.value.editorNotes[0];
    expect(notes.issues).toHaveLength(12);
    expect(notes.issues.every((x) => x.problem.length <= 400 && x.fix.length <= 400)).toBe(true);
  });

  it("asks art direction again when a page has no must-show details", async () => {
    const outline = await spineOutline(ctx);
    const a = await art();
    const missing = { ...a, pages: a.pages.map((p, i) => (i === 2 ? { ...p, scene: { ...p.scene, mustShow: [] } } : p)) };
    const { caller, prompts } = scripted([reply(manuscript("Draft")), blind(), pass(), reply(missing), reply(a)]);
    await provider(caller).generatePages(outline, ctx);
    expect(prompts[4]).toMatch(/List mustShow details for pages 3/);
  });

  it("asks art direction again when a second spread would start on a right-hand page", async () => {
    const outline = await spineOutline(ctx);
    const a = await art();
    const flat = a.pages.map((p) => ({ ...p, layout: "fullBleed", textZone: "top" }));
    const spreadsOn = (pages: number[]) => ({ ...a, pages: flat.map((p) => (pages.includes(p.pageNumber) ? { ...p, layout: "spread", textZone: "left" } : p)) });
    const { caller, prompts } = scripted([reply(manuscript("Draft")), blind(), pass(), reply(spreadsOn([3, 9])), reply(spreadsOn([3, 8]))]);
    const res = await provider(caller).generatePages(outline, ctx);
    expect(prompts[4]).toMatch(/The spread on page 9 would start on a right-hand page/);
    expect(prompts[4]).not.toMatch(/The spread on page 3 /);
    expect(res.value.pages.filter((p) => p.layout === "spread").map((p) => p.pageNumber)).toEqual([3, 8]);
  });

  it("a spread still misplaced after one more try becomes a single page instead of failing the book", async () => {
    const outline = await spineOutline(ctx);
    const a = await art();
    const flat = a.pages.map((p) => ({ ...p, layout: "fullBleed", textZone: "top" }));
    const bad = { ...a, pages: flat.map((p) => ([3, 9].includes(p.pageNumber) ? { ...p, layout: "spread", textZone: "left" } : p)) };
    const { caller, prompts } = scripted([reply(manuscript("Draft")), blind(), pass(), reply(bad), reply(bad)]);
    const res = await provider(caller).generatePages(outline, ctx);
    expect(prompts).toHaveLength(5); // one more try, then accepted
    expect(prompts[4]).toMatch(/The spread on page 9 would start on a right-hand page/);
    const page = (n: number) => res.value.pages.find((p) => p.pageNumber === n)!;
    expect(page(3)).toMatchObject({ layout: "spread", textZone: "left" });
    expect(page(9)).toMatchObject({ layout: "fullBleed", textZone: "left" });
  });

  it("the set: an unknown place is pointed out once, then code tidies the places, the set picture's place and when each prop arrives", async () => {
    const outline = await spineOutline(ctx);
    const m = manuscript("Draft");
    m.pages[2].text = "A round rock sat in the narrow bend.";
    const a = await art();
    const placeFor = (n: number) => (n <= 2 ? "home" : n === 9 ? "bend" : "Narrow Bend");
    const planned = {
      ...a,
      props: [],
      pages: a.pages.map((p) => ({ ...p, scene: { ...p.scene, place: placeFor(p.pageNumber), mustShow: p.pageNumber === 2 ? [...p.scene.mustShow, "the round rock by the trail"] : p.scene.mustShow } })),
      set: {
        world: "smooth rust-red dirt with little bumps; never green lawn",
        places: [
          { id: "Narrow Bend", name: "the narrow bend", indoor: false, layout: "seen from the trail looking into the bend, which curves to the right" },
          { id: "home", name: "home", indoor: true, layout: "a small kitchen seen from the back door" },
        ],
        props: [{ name: "a round rock", look: "a smooth round rust-red boulder as tall as the handlebars", place: "narrow-bend", fromPage: 5, untilPage: 0 }],
        platePlace: "home",
      },
    };
    const { caller, prompts } = scripted([reply(m), blind(), pass(), reply(planned), reply(planned)]);
    const res = await provider(caller).generatePages(outline, ctx);
    expect(prompts).toHaveLength(5); // one more try, then accepted
    expect(prompts[3]).toContain("First write the set (world, places with their spots, props, platePlace and states)");
    expect(prompts[3]).toContain("(action, characters, setting, mood, framing, mustShow, continuity, place)");
    expect(prompts[4]).toContain('Page 9\'s place "bend" is not one of your places (Narrow Bend, home).');
    expect(prompts[4].match(/is not one of your places/g)).toHaveLength(1);
    // The set's props are held to the words too: the rock may not show before page 3.
    expect(prompts[4]).toMatch(/Page 2's picture shows "round rock", but the words only bring it in on page 3/);
    const set = res.value.set!;
    expect(set.places.map((p) => p.id)).toEqual(["narrow-bend", "home"]);
    expect(res.value.pages.find((p) => p.pageNumber === 9)!.scene.place).toBe("");
    expect(res.value.pages.find((p) => p.pageNumber === 3)!.scene.place).toBe("narrow-bend");
    expect(res.value.pages.find((p) => p.pageNumber === 1)!.scene.place).toBe("home");
    // The set picture is never an indoor place: the outdoor place most pages use.
    expect(set.platePlace).toBe("narrow-bend");
    // The words bring the rock in on page 3, whatever the plan said.
    expect(set.props[0]).toMatchObject({ fromPage: 3, place: "narrow-bend" });
  });

  it("the set's ids are made unique, and a set picture with no outdoor place in use is left empty", () => {
    const scene = (place: string) => ({ action: "x", characters: [], setting: "y", mood: "z", framing: "w", mustShow: [], continuity: "", place });
    const art = {
      pages: [1, 2, 3].map((n) => ({ pageNumber: n, scene: scene(n === 3 ? "nowhere" : "kitchen") })),
      coverScene: scene("kitchen"),
      set: {
        world: "a warm yellow house",
        places: [{ id: "Kitchen", name: "the kitchen", indoor: true, layout: "a yellow kitchen seen from the door", spots: [] }, { id: "kitchen", name: "the other kitchen", indoor: false, layout: "a garden kitchen seen from the gate", spots: [] }],
        props: [{ name: "the blue cup", look: "a small blue cup", place: "Kitchen", fromPage: 2, untilPage: 0 }],
        platePlace: "",
        states: [],
      },
    };
    const out = normalizeSet(art, [{ pageNumber: 1, text: "Teddy woke up." }]);
    expect(out.set!.places.map((p) => p.id)).toEqual(["kitchen", "kitchen-2"]);
    expect(out.pages.map((p) => p.scene.place)).toEqual(["kitchen", "kitchen", ""]);
    // Only the indoor kitchen is used, so there is no set picture.
    expect(out.set!.platePlace).toBe("");
    // The words never name the cup: the art director's page is kept.
    expect(out.set!.props[0]).toMatchObject({ place: "kitchen", fromPage: 2 });
  });

  it("the continuity plan: the set comes first on the wire, spots and states are read, and a choice is asked about once", async () => {
    const outline = await spineOutline(ctx);
    const a = await art();
    const states = [
      { subject: "Teddy", aspect: "where", steps: [{ page: 1, spot: "Left Bench", facing: "right", value: "", because: "" }, { page: 5, spot: "bell", facing: "right", value: "", because: "Final page 5" }] },
      { subject: "Teddy", aspect: "holds", steps: [{ page: 2, spot: "", facing: "", value: "the cheese or the map", because: "page 2" }] },
    ];
    const set = {
      world: "an upside-down town with pink cobbles",
      places: [{ id: "town", name: "the town square", indoor: false, layout: "seen from the side, the square runs from the bench on the left to the bell on the right", spots: [{ id: "Left Bench", at: "by the bench on the left" }, { id: "bell", at: "under the bell on the right" }] }],
      props: [],
      platePlace: "town",
      states,
    };
    const planned = { ...a, props: [], set, pages: a.pages.map((p) => ({ ...p, scene: { ...p.scene, place: "town" } })) };
    const fixed = { ...planned, set: { ...set, states: [states[0], { ...states[1], steps: [{ ...states[1].steps[0], value: "the cheese" }] }] } };
    const formats: Array<Record<string, unknown>> = [];
    const { caller: inner, prompts } = scripted([reply(planned), reply(fixed)]);
    const caller: ModelCaller = (args) => (formats.push(args.format.schema), inner(args));
    const res = await provider(caller).directArt(outline, manuscript("Final").pages, ctx);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain("First write the set (world, places with their spots, props, platePlace and states)");
    expect(prompts[1]).toContain('Page 2: "Teddy the cheese or the map" offers a choice: pick one.');
    // The plan is written before the scenes: set is the first field, with spots, states and facing.
    expect(Object.keys(formats[0].properties as object)).toEqual(["set", "storySummary", "pages", "coverScene", "props"]);
    const wire = JSON.stringify(formats[0]);
    expect(wire).toContain('"spots"');
    expect(wire).toContain('"enum":["","right","left"]');
    expect(wire).toContain('"enum":["where","moves","holds","wears","state","count","sky"]');
    expect(res.value.set!.places[0].spots).toEqual(set.places[0].spots);
    expect(res.value.set!.states[1].steps[0].value).toBe("the cheese");
    // An older set with no spots or states reads as none.
    const olderPlan = reply({ ...planned, set: { world: set.world, places: [{ id: "town", name: "the town square", indoor: false, layout: set.places[0].layout }], props: [], platePlace: "town" } });
    const { caller: old, prompts: oldPrompts } = scripted([olderPlan, olderPlan]);
    const older = await provider(old).directArt(outline, manuscript("Final").pages, ctx);
    expect(older.value.set).toMatchObject({ states: [], places: [{ id: "town", spots: [] }] });
    // People together in a place with no seats get one retry asking for seats, so nobody moves between pages.
    expect(oldPrompts[1]).toMatch(/give the town square spots for its seats/);
  });

  it("the offline writer's set has a place with spots and a small plan", async () => {
    const mock = new MockStoryProvider();
    const res = (await mock.generatePages((await mock.generateOutline(ctx)).value, ctx)).value;
    expect(res.set!.places[0].spots.map((s) => s.id)).toEqual(["main-start", "main-end"]);
    expect(res.set!.states.map((t) => [t.subject, t.aspect])).toEqual([["Teddy", "where"], ["the sky", "sky"]]);
  });

  it("art direction without a set still works (older answers)", async () => {
    const outline = await spineOutline(ctx);
    const { caller } = scripted([reply(await art())]);
    const res = await provider(caller).directArt(outline, manuscript("Final").pages, ctx);
    expect(res.value.set).toBeUndefined();
    expect(res.value.pages.every((p) => p.scene.place === "")).toBe(true);
  });

  it("vignette books get the same layout on every page, whatever the plan picked", async () => {
    const vctx = { ...ctx, options: { ...ctx.options, style: "painted-whimsy" as const } };
    const outline = await spineOutline(vctx);
    const a = await art();
    // Three spreads, one on a right-hand page: no retry, the layouts are set in code.
    const planned = { ...a, pages: a.pages.map((p) => ([2, 5, 7].includes(p.pageNumber) ? { ...p, layout: "spread", textZone: "left" } : p)) };
    const { caller, prompts } = scripted([reply(planned)]);
    const res = await provider(caller).directArt(outline, manuscript("Final").pages, vctx);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatch(/This book uses the vignette look/);
    expect(res.value.pages.every((p) => p.layout === "fullBleed" && p.textZone === "top")).toBe(true);
  });

  it("retries a cut-off answer (max tokens) with feedback instead of crashing", async () => {
    const good = await spineOutline(ctx);
    const cut = JSON.stringify(good).slice(0, 500);
    const { caller, prompts } = scripted([reply(cut, { stopReason: "max_tokens" }), reply(good)]);
    const res = await provider(caller).generateOutline(ctx);
    expect(res.value.pages).toHaveLength(12);
    expect(prompts[1]).toMatch(/cut off because it was too long/);
  });

  it("sends the JSON schema without the SDK's own parser, so our retry loop sees cut-offs", () => {
    const f = jsonFormat(z.object({ title: z.string(), pages: z.array(z.object({ text: z.string() })) }));
    expect(f.type).toBe("json_schema");
    expect(f.schema).toBeTypeOf("object");
    expect("parse" in f).toBe(false);
  });

  it("treats a refusal as permanent (no pointless retries)", async () => {
    const { caller, prompts } = scripted([reply("", { stopReason: "refusal" })]);
    const p = new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: true, caller });
    await expect(p.generateOutline(ctx)).rejects.toBeInstanceOf(PermanentProviderError);
    expect(prompts).toHaveLength(1);
  });

  it("gives up after max attempts and reports the spend", async () => {
    const { caller } = scripted([reply("x"), reply("y"), reply("z")]);
    const p = new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: true, caller });
    const err = await p.generateOutline(ctx).catch((e) => e);
    expect(err.message).toMatch(/failed after 3 attempts/);
    expect(err.usage.costUsd).toBeGreaterThan(0);
  });

  it("a later step that fails still reports what the earlier steps cost", async () => {
    const outline = await spineOutline(ctx);
    // The manuscript and the blind read answer; the editor gives invalid JSON three times.
    const { caller } = scripted([reply(manuscript("Draft")), blind(), reply("x"), reply("y"), reply("z")]);
    const err = await provider(caller).writeManuscript(outline, ctx).catch((e) => e);
    expect(err.message).toMatch(/editor failed after 3 attempts/);
    expect(err.usage.costUsd).toBeCloseTo(5 * 0.022, 6);
    expect(err.usage.attempts).toBe(5);
  });

  it("a save that fails mid-manuscript carries the cost so far, and stops the writing", async () => {
    const outline = await spineOutline(ctx);
    const { caller, prompts } = scripted([reply(manuscript("Draft")), blind(), pass()]);
    const save = async () => {
      throw new PermanentProviderError("Book no longer exists");
    };
    const err = await provider(caller).writeManuscript(outline, ctx, { save }).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentProviderError);
    expect(prompts).toHaveLength(1);
    expect(err.usage.costUsd).toBeCloseTo(0.022, 6);
  });

  it("generatePages keeps the words' cost when the picture plans fail", async () => {
    const outline = await spineOutline(ctx);
    const { caller } = scripted([reply(manuscript("Draft")), blind(), pass(), reply("x"), reply("y"), reply("z")]);
    const err = await provider(caller).generatePages(outline, ctx).catch((e) => e);
    expect(err.message).toMatch(/art direction failed after 3 attempts/);
    expect(err.usage.costUsd).toBeCloseTo(6 * 0.022, 6);
    expect(err.usage.attempts).toBe(6);
  });

  it("a try that fails to connect after a paid try still carries the paid try's cost", async () => {
    const good = await spineOutline(ctx);
    const { caller } = scripted([reply(JSON.stringify(good).slice(0, 300), { stopReason: "max_tokens" })]);
    const err = await provider(caller).generateOutline(ctx).catch((e) => e);
    expect(err.message).toBe("no more scripted replies");
    expect(err.usage.costUsd).toBeCloseTo(0.022, 6);
    expect(err.permanent).toBeUndefined();
  });

  it("puts the child and theme in the prompt but never raw instructions outside the JSON payload", async () => {
    const good = await spineOutline(ctx);
    const { caller, prompts } = scripted([reply(good)]);
    await new AnthropicStoryProvider({ model: "m", effort: "high", fallbacks: false, caller }).generateOutline({
      ...ctx,
      options: { ...ctx.options, instructions: "Make it rhyme" },
    });
    expect(prompts[0]).toContain('"name": "Theodore"');
    expect(prompts[0]).toContain('"extraInstructionsFromParent": "Make it rhyme"');
    expect(prompts[0]).toContain("Sparkport");
  });
});
