/** Who gets the writing and painting steps of 2027 (lib/books/newSteps.ts): the stories tested with them, and nobody else. */
import { afterEach, describe, expect, it } from "vitest";
import { newSteps } from "@/lib/books/newSteps";
import { planNames, refersTo } from "@/lib/books/state";
import { getConfig, resetConfigCache } from "@/lib/config";
import { ART_SYSTEM_PROMPT, EDITOR_SYSTEM_PROMPT, STORY_SYSTEM_PROMPT, describeContext, ideaText, systemFor, unsaidRules } from "@/lib/providers/anthropic/storyPrompts";
import type { StoryContext } from "@/lib/providers/story/types";
import { builtInStories } from "@/lib/storyReceipts";
import { sampleChild, sampleOptions } from "./helpers";

const before = process.env.STORY_STEPS;
const steps = (value?: string) => {
  if (value === undefined) delete process.env.STORY_STEPS;
  else process.env.STORY_STEPS = value;
  resetConfigCache();
};
afterEach(() => steps(before));

const tested = builtInStories().find((t) => t.starters?.[0]?.hardPages?.length && t.contentRules.length)!;
const old = { ...tested, starters: tested.starters!.map((s) => ({ ...s, hardPages: undefined, plan: undefined })) };
const ctx = (theme: StoryContext["theme"]): StoryContext => ({ child: sampleChild, theme, options: { ...sampleOptions, starterId: theme.starters![0].id } });

describe("the steps of 2027", () => {
  it("go to a story with tested hard pages, and to no other, unless they are on for every book", () => {
    steps();
    expect(getConfig().STORY_STEPS).toBe("tested");
    expect([newSteps(tested), newSteps(old)]).toEqual([true, false]);
    steps("all");
    expect(newSteps(old)).toBe(true);
  });

  it("leave every other story's instructions as they were", () => {
    steps("tested");
    for (const prompt of [STORY_SYSTEM_PROMPT, EDITOR_SYSTEM_PROMPT, ART_SYSTEM_PROMPT]) {
      expect(systemFor(tested, prompt)).toBe(prompt);
      expect(systemFor(old, prompt).length).toBeLessThan(prompt.length);
    }
    expect(systemFor(old, ART_SYSTEM_PROMPT)).toContain("- Describe one clear moment that matches the words on that page: the action, who is present (the hero by name;");
    expect(systemFor(old, `${STORY_SYSTEM_PROMPT}${EDITOR_SYSTEM_PROMPT}${ART_SYSTEM_PROMPT}`)).not.toMatch(/Looks are for the pictures|note to the illustrator|as a camera would|goes away: the first pages/);
    expect([ideaText(ctx(old), "edit"), unsaidRules(ctx(old), "edit")]).toEqual(["", ""]);
    expect(unsaidRules(ctx(tested), "edit")).not.toBe("");
    expect(describeContext(ctx(old))).not.toContain("grown-up hands");
  });

  it("tell names apart in the old way for the other stories", () => {
    steps("tested");
    expect(planNames(ctx(tested), []).asBefore).toBeUndefined();
    expect(planNames(ctx(old), []).asBefore).toBe(true);
    const all = Object.assign(["the windowsill row", "the treasure row"], { asBefore: true });
    expect(refersTo("a row of stones", "the treasure row", all)).toBe(true);
    expect(refersTo("a row of stones", "the treasure row", [...all])).toBe(false);
  });
});
