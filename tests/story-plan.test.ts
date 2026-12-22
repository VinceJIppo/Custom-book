import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { ThemeConfigSchema, type StoryPlan, type ThemeConfig } from "@/lib/schemas/theme";
import { approvedPlan, blindReadPrompt, editorPrompt, fullRewritePrompt, manuscriptPrompt, outlinePrompt, rewritePrompt, setupPrompt } from "@/lib/providers/anthropic/storyPrompts";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import type { StoryContext } from "@/lib/providers/story/types";
import type { CastMemberSnapshot } from "@/lib/schemas/child";
import { sampleChild, sampleOptions } from "./helpers";

const HEADER = "APPROVED PAGE PLAN";
const mama: CastMemberSnapshot = { id: "g", kind: "grownup", name: "Mom", nickname: "Mama", pronouns: "she", relationship: "parent" };
const moon = loadBuiltInThemeFiles().find((t) => t.id === "telling-the-moon")!;
const plan: StoryPlan = {
  pages: Array.from({ length: 20 }, (_, i) => `The child does planned thing number ${i + 1}.`),
  samples: [
    { page: 1, text: "Every night, {child} and {grownup} sat down." },
    { page: 20, text: "{grownup} smiled. {child} said goodnight to {grownup}." },
  ],
  notes: ["Never tell the secret before page 16.", "Keep word for word: \"There you are.\""],
};
const planned: ThemeConfig = { ...moon, starters: [{ ...moon.starters![0], plan }] };
const ctxFor = (theme: ThemeConfig, over: { length?: 12 | 20; cast?: CastMemberSnapshot[] } = {}): StoryContext => ({
  child: { ...sampleChild, lesson: undefined },
  theme,
  options: { ...sampleOptions, voice: "big-hearted", starterId: theme.starters![0].id, length: over.length ?? 20, includePet: false, includeFriend: false },
  cast: over.cast ?? [mama],
});
const draft = [{ pageNumber: 1, text: "A line." }];
const issues = [{ page: 1, problem: "x", fix: "y" }];
async function prompts(ctx: StoryContext) {
  const o = (await new MockStoryProvider().generateOutline(ctx)).value;
  return {
    plan: outlinePrompt(ctx),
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
    expect(withPlan.edit).toContain("Never ask for a change that moves, removes or contradicts a planned page");
    expect(withPlan.parent).toContain("The parent's change wins over the plan");
    expect((await prompts(ctxFor(moon))).rewrite).toContain("Change the plan where the editor's fixes need it");
  });

  it("changes nothing for a story without one: no built-in story has a plan, and their prompts never mention it", async () => {
    for (const theme of loadBuiltInThemeFiles()) {
      for (const s of theme.starters ?? []) expect(s.plan, `${theme.id}: ${s.id}`).toBeUndefined();
    }
    for (const [step, text] of Object.entries(await prompts(ctxFor(moon)))) expect(text, step).not.toContain(HEADER);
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

  it("is checked when a story is saved, survives being saved, and stays optional for older books", () => {
    expect(ThemeConfigSchema.parse(planned).starters![0].plan).toEqual(plan);
    expect(ThemeConfigSchema.safeParse(moon).success).toBe(true);
    const bad = (patch: Partial<StoryPlan>) => ThemeConfigSchema.safeParse({ ...moon, starters: [{ ...moon.starters![0], plan: { ...plan, ...patch } }] }).success;
    expect(bad({ pages: plan.pages.slice(0, 11) })).toBe(false);
    expect(bad({ pages: [...plan.pages.slice(0, 19), "x".repeat(201)] })).toBe(false);
    expect(bad({ samples: Array.from({ length: 4 }, () => ({ page: 1, text: "Too many." })) })).toBe(false);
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
