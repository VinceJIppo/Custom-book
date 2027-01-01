import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { ThemeConfigSchema, type StoryPlan, type ThemeConfig } from "@/lib/schemas/theme";
import { approvedPlan, blindReadPrompt, editorPrompt, fullRewritePrompt, ideaText, manuscriptPrompt, openingPrompt, outlinePrompt, rewritePrompt, setupPrompt } from "@/lib/providers/anthropic/storyPrompts";
import { planRuleProblems } from "@/lib/schemas/planRules";
import { LIVE_BEFORE_THE_GATE } from "@/lib/storyReceipts";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import type { StoryContext } from "@/lib/providers/story/types";
import type { CastMemberSnapshot } from "@/lib/schemas/child";
import { sampleChild, sampleOptions } from "./helpers";

const HEADER = "APPROVED PAGE PLAN";
const mama: CastMemberSnapshot = { id: "g", kind: "grownup", name: "Mom", nickname: "Mama", pronouns: "she", relationship: "parent" };
// The moon without its own plan: these tests give it one, or look at a story that has none.
const own = loadBuiltInThemeFiles().find((t) => t.id === "telling-the-moon")!;
const moon: ThemeConfig = { ...own, starters: own.starters!.map((s) => ({ ...s, plan: undefined })) };
const plan: StoryPlan = {
  pages: Array.from({ length: 20 }, (_, i) => `The child does planned thing number ${i + 1}.`),
  samples: [
    { page: 1, text: "Every night, {child} and {grownup} sat down." },
    { page: 20, text: "{grownup} smiled. {child} said goodnight to {grownup}." },
  ],
  notes: ["Never tell the secret before page 16.", "Keep word for word: \"There you are.\""],
};
const planned: ThemeConfig = { ...moon, starters: [{ ...moon.starters![0], plan }] };
const ctxFor = (theme: ThemeConfig, over: { length?: 12 | 20; cast?: CastMemberSnapshot[]; readingLevel?: "2-4" | "4-6" | "6-8"; starter?: number } = {}): StoryContext => ({
  child: { ...sampleChild, lesson: undefined },
  theme,
  options: { ...sampleOptions, voice: "big-hearted", starterId: theme.starters![over.starter ?? 0].id, length: over.length ?? 20, readingLevel: over.readingLevel ?? "4-6", includePet: false, includeFriend: false },
  cast: over.cast ?? [mama],
});
const draft = [{ pageNumber: 1, text: "A line." }];
const issues = [{ page: 1, problem: "x", fix: "y" }];
async function prompts(ctx: StoryContext) {
  const o = (await new MockStoryProvider().generateOutline(ctx)).value;
  return {
    plan: outlinePrompt(ctx),
    opening: openingPrompt(ctx),
    setup: setupPrompt(ctx, o),
    write: manuscriptPrompt(ctx, o),
    fullRewrite: fullRewritePrompt(ctx, o, draft, issues),
    edit: editorPrompt(ctx, o, draft),
    rewrite: rewritePrompt(ctx, o, draft, issues),
    polish: rewritePrompt(ctx, o, draft, issues, undefined, "polish"),
    parent: rewritePrompt(ctx, o, draft, [], undefined, "parent", { from: 2, to: 3, note: "Make it sillier" }),
    listener: blindReadPrompt(ctx, draft),
  };
}

describe("an approved page plan", () => {
  it("reaches every step that plans, writes or edits, and never the first-time listener", async () => {
    const { listener, ...rest } = await prompts(ctxFor(planned));
    for (const [step, text] of Object.entries(rest)) {
      expect(text, step).toContain(HEADER);
      expect(text, step).toContain("Page 20: The child does planned thing number 20.");
      expect(text, step).toContain("Never tell the secret before page 16.");
      expect(text.split(HEADER), step).toHaveLength(2);
    }
    expect(listener).not.toContain(HEADER);
    expect(listener).not.toContain("planned thing");
  });

  it("is not something the last rewrite may change, but a parent's own change wins", async () => {
    const withPlan = await prompts(ctxFor(planned));
    expect(withPlan.rewrite).not.toContain("Change the plan where the editor's fixes need it");
    expect(withPlan.edit).toContain("Never ask for a change that adds an event to a planned page, or moves, removes or contradicts one");
    expect(withPlan.parent).toContain("The parent's change wins over the plan");
    // The first real story from the story maker explained why the child did each thing; the plan never had.
    for (const step of ["write", "fullRewrite", "rewrite"] as const) expect(withPlan[step], step).toContain("Never put a motive in front of an event");
    expect(withPlan.edit).toContain("Flag as minor any motive or explanation the words put on a planned event");
    // Its family parts were pasted in as they stood ("Mama clapped, the first to admire them").
    expect(withPlan.write).toContain("is a direction for you, never words to copy");
    // Its second book lost "from down on the path", which kept the child away from the bird.
    expect(withPlan.write).toContain("Keep the words that say where someone stands when it keeps them safe");
    expect((await prompts(ctxFor(moon))).rewrite).toContain("Change the plan where the editor's fixes need it");
  });

  it("changes nothing for a story without one: for every built-in story, a plan only adds its own block to each prompt", async () => {
    // What a plan swaps in the last rewrite: with one, the writer isn't told it may change the plan.
    const free = " Change the plan where the editor's fixes need it, but keep the story's cause and effect";
    const held = ", and keep the story's cause and effect";
    const stepOf = { plan: "plan", opening: "opening", setup: "setup", write: "write", fullRewrite: "rewrite", edit: "edit", rewrite: "rewrite", polish: "rewrite", parent: "parent" } as const;
    // Without a plan, each later step holds to the story's idea instead.
    const ideaOf = { setup: "setup", write: "write", fullRewrite: "rewrite", edit: "edit", rewrite: "rewrite", polish: "rewrite" } as const;
    for (const file of loadBuiltInThemeFiles()) {
      const theme = { ...file, starters: file.starters?.map((x) => ({ ...x, plan: undefined })) };
      for (const [i, s] of (theme.starters ?? []).entries()) {
        // A story that keeps its approved words has those in the plan's place (tests/approved-words.test.ts).
        if (s.words) continue;
        const withPlan = ctxFor({ ...theme, starters: theme.starters!.map((x) => ({ ...x, plan })) }, { starter: i });
        const { listener, ...bare } = await prompts(ctxFor(theme, { starter: i }));
        const without = { ...bare };
        for (const [step, kind] of Object.entries(ideaOf) as Array<[keyof typeof ideaOf, (typeof ideaOf)[keyof typeof ideaOf]]>) {
          const idea = `${ideaText(ctxFor(theme, { starter: i }), kind)}\n`;
          expect(bare[step].split(idea), `${theme.id} ${step}`).toHaveLength(2);
          without[step] = bare[step].replace(idea, "");
        }
        const { listener: plannedListener, ...added } = await prompts(withPlan);
        expect(plannedListener, theme.id).toBe(listener);
        for (const step of Object.keys(stepOf) as Array<keyof typeof stepOf>) {
          const block = `${approvedPlan(withPlan, stepOf[step])}\n`;
          expect(without[step], `${theme.id} ${step}`).not.toContain(HEADER);
          expect(added[step].split(block), `${theme.id} ${step}`).toHaveLength(2);
          // The editor also gets a last word after the listener's questions.
          const rest = added[step].replace(block, "").replace(/This story's pages were approved one by one, .*\n/, "");
          // Before it is bought, only the first pages are made: the plan says what they hold, and not the usual advice.
          if (step === "opening") {
            const advice = /  - (?:Pages 1 and 2 hold what is approved|This story opens slowly on purpose|Page 1 opens on|Page 2 follows because).*\n/g;
            expect(added[step], theme.id).toContain("- Pages 1 and 2 hold what is approved for them above");
            expect(rest.replace(advice, ""), `${theme.id} ${step}`).toBe(without[step].replace(advice, ""));
            continue;
          }
          expect(step === "rewrite" ? rest.replace(`already works${held}`, `already works.${free}`) : rest, `${theme.id} ${step}`).toBe(without[step]);
        }
      }
    }
  });

  it("steps aside for a book with another number of pages", () => {
    expect(approvedPlan(ctxFor(planned, { length: 12 }), "write")).toBe("");
    expect(approvedPlan(ctxFor(planned), "write")).not.toBe("");
  });

  it("fills in the real family, and never leaves a stand-in or invents a relative", () => {
    const text = approvedPlan(ctxFor(planned), "write");
    expect(text).toContain("Every night, Teddy and Mama sat down.");
    expect(text).toContain("Mama smiled. Teddy said goodnight to Mama.");
    const alone = approvedPlan(ctxFor(planned, { cast: [] }), "write");
    expect(alone).toContain("Every night, Teddy and a grown-up sat down.");
    expect(alone).toContain("A grown-up smiled. Teddy said goodnight to a grown-up.");
    for (const t of [text, alone]) expect(t).not.toMatch(/[{}]/);
    expect(alone).not.toMatch(/\b(Mama|Mom)\b/);
  });

  it("calls a grown-up we have no family word for by name, and starts sentences with a capital only where one starts", () => {
    const godmother: CastMemberSnapshot = { id: "j", kind: "grownup", name: "Jess", pronouns: "she", relationship: "Godmother" };
    expect(approvedPlan(ctxFor(planned, { cast: [godmother, mama] }), "write")).toContain("Every night, Teddy and Jess sat down.");
    const called = (name: string, relationship: string) => approvedPlan(ctxFor(planned, { cast: [{ ...godmother, name, relationship }] }), "write").match(/Every night, Teddy and (.*?) sat down/)![1];
    expect(called("Jess Smith", "Godmother")).toBe("Jess");
    // A grandparent is never called by a bare first name.
    expect(called("Frank", "Pop")).toBe("Pop");
    expect(called("Rose", "Meemaw")).toBe("Meemaw");
    const say = (text: string) => approvedPlan(ctxFor({ ...moon, starters: [{ ...moon.starters![0], plan: { ...plan, samples: [{ page: 1, text }] } }] }, { cast: [] }), "write").match(/sound here:\nPage 1: (.*)/)![1];
    expect(say('"Is it there?" {grownup} asked.')).toBe('"Is it there?" a grown-up asked.');
    expect(say('"Look!" {grownup} took the lamp.')).toBe('"Look!" A grown-up took the lamp.');
    expect(say('"{grownup} will look," said {child}.')).toBe('"A grown-up will look," said Teddy.');
    expect(say('"I see it." {grownup} smiled at {child}.')).toBe('"I see it." A grown-up smiled at Teddy.');
    expect(say("Nobody but {grownup} knew.")).toBe("Nobody but a grown-up knew.");
  });

  it("says what a planned grown-up becomes when none was added, to the editor too, and never sends the child instead", async () => {
    const alone = await prompts(ctxFor(planned, { cast: [] }));
    for (const step of ["plan", "write", "edit", "rewrite"] as const) {
      expect(alone[step], step).toContain(`do this instead, and it is not a missing event: ${moon.familyParts!.withoutGrownUp}`);
    }
    expect((await prompts(ctxFor(planned))).edit).not.toContain("do this instead");
  });

  it("keeps the story's own characters and the friend and pet the book has, and never invents a friend or pet it hasn't", () => {
    const without = approvedPlan(ctxFor(planned), "write");
    expect(without).toContain("The story's own characters keep their planned part. If");
    expect(without).toContain("the hero's own friend or pet, who is not in this book goes to the hero");
    const ctx = ctxFor(planned);
    const having = { ...ctx, child: { ...ctx.child, friends: ["Maya"], petName: "Biscuit" }, options: { ...ctx.options, includeFriend: true, includePet: true } };
    expect(approvedPlan(having, "write")).toContain("keep their planned part, and so do Maya and Biscuit.");
  });

  it("has the last word with the editor, after the first-time listener's questions, so none becomes an added reason", async () => {
    const ctx = ctxFor(planned);
    const o = (await new MockStoryProvider().generateOutline(ctx)).value;
    const blind = { whatTheHeroWanted: "to tell the moon", whatWentWrong: "no moon", whyItWentWrong: "not said", tries: [], howItWasSolved: "the drawings", howItEnded: "it came back", confusing: [{ page: 9, question: "Why look there?" }] };
    const withListener = editorPrompt(ctx, o, draft, blind);
    const lastWord = withListener.indexOf("Never ask for a reason, a guess, a hint or an explanation the plan does not have.");
    expect(lastWord).toBeGreaterThan(withListener.indexOf("trust the listener"));
    expect(withListener.indexOf("trust the listener")).toBeGreaterThan(0);
    expect(editorPrompt(ctxFor(moon), o, draft)).not.toContain("approved one by one");
  });

  it("asks nobody to say how another child is related, or how old they are", () => {
    const oliver: CastMemberSnapshot = { id: "o", kind: "child", name: "Oliver", age: 3, pronouns: "he" };
    expect(approvedPlan(ctxFor(planned, { cast: [mama, oliver] }), "edit")).toContain("Oliver is a real child in this book: the name, and what they do, is introduction enough.");
    expect(approvedPlan(ctxFor(planned), "edit")).not.toContain("a real child in this book");
  });

  it("tells the editor what the parent asked for, so following the parent is never marked as a mistake", async () => {
    const ctx = ctxFor(planned, { cast: [{ ...mama, part: "Tells her favorite by phone." }] });
    const asked = { ...ctx, options: { ...ctx.options, instructions: "No fridge page.", storyAbout: "Missing someone", storyFeedback: { note: "Take out the streetlight." } } };
    const { edit } = await prompts(asked);
    for (const words of ["never a missing event:", "- No fridge page.", "Missing someone", "Take out the streetlight.", "The part for Mama: Tells her favorite by phone."]) expect(edit).toContain(words);
    expect((await prompts(ctxFor(planned))).edit).not.toContain("The parent asked for this");
  });

  it("happens at every age: the age decides how a page is told, and the failed tries are the budget's number", () => {
    const at = (readingLevel: "2-4" | "4-6" | "6-8") => approvedPlan(ctxFor(planned, { readingLevel }), "write");
    for (const level of ["2-4", "4-6", "6-8"] as const) expect(at(level)).toContain("never whether it happens");
    expect(at("2-4")).toContain("counts the failed tries: exactly 1.");
    expect(at("4-6")).toContain("counts the failed tries: 1 or 2.");
    expect(at("6-8")).toContain("counts the failed tries: exactly 2.");
  });

  it("is checked when a story is saved, survives being saved, and stays optional for older books", () => {
    expect(ThemeConfigSchema.parse(planned).starters![0].plan).toEqual(plan);
    expect(ThemeConfigSchema.safeParse(moon).success).toBe(true);
    const bad = (patch: Partial<StoryPlan>) => ThemeConfigSchema.safeParse({ ...moon, starters: [{ ...moon.starters![0], plan: { ...plan, ...patch } }] }).success;
    expect(bad({ pages: plan.pages.slice(0, 11) })).toBe(false);
    expect(bad({ pages: [...plan.pages.slice(0, 19), "x".repeat(201)] })).toBe(false);
    expect(bad({ samples: Array.from({ length: 4 }, () => ({ page: 1, text: "Too many." })) })).toBe(false);
  });
});

/**
 * RED UNTIL THE PLANS ARE IN. Until 2027 no built-in story had a plan, and a test said so. Now every story
 * parents can pick must have one, or approved words, and its file must agree with itself. Each story's test
 * turns green when its themes/*.json has starters[0].plan (with mustSay) and hardPages. Never loosen these to
 * make them pass: finish the story's file, or hide the story.
 */
describe("every story parents can pick", () => {
  const all = loadBuiltInThemeFiles().filter((t) => !t.hidden);
  // Held back (workshop/story-reliability/park.json): these of the first 20 stay as parents already had them, until they pass.
  const held: Record<string, string> = JSON.parse(fs.readFileSync("workshop/story-reliability/park.json", "utf8"));
  const visible = all.filter((t) => !(t.id in held && LIVE_BEFORE_THE_GATE.includes(t.id)));
  it("is in this list", () => expect([all.length, visible.length]).toEqual([20, 20 - Object.keys(held).length]));

  it.each(visible.map((t) => [t.id, t] as const))("%s has a page plan or approved words", (_, t) => {
    for (const s of t.starters ?? []) expect(!!s.plan || !!s.words, `${t.id}: ${s.id}`).toBe(true);
    expect(t.starters?.length).toBeGreaterThan(0);
  });

  it.each(visible.map((t) => [t.id, t] as const))("%s has a file that agrees with itself", (_, t) => {
    expect(planRuleProblems(t)).toEqual([]);
  });
});

describe("the moon outline for the phase 1 test", () => {
  const own = ThemeConfigSchema.parse(JSON.parse(fs.readFileSync("workshop/story-maker/phase-1/telling-the-moon-planned.json", "utf8")));
  it("has 20 pages, samples of the first and last, and keeps the secret until page 16", () => {
    const p = own.starters![0].plan!;
    expect(p.pages).toHaveLength(20);
    expect(p.samples.map((s) => s.page)).toEqual([1, 13, 20]);
    for (const line of p.pages.slice(0, 15)) expect(line).not.toMatch(/\bthin/i);
    expect(p.pages[15]).toMatch(/thinner/);
  });
});
