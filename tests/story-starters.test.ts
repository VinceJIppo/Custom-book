import { DEFAULT_STORY_LENGTH } from "@/lib/schemas/book";
import { describe, expect, it } from "vitest";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { ThemeConfigSchema, type ThemeConfig } from "@/lib/schemas/theme";
import { describeContext, editorPrompt, openingPagesFor, setupPrompt } from "@/lib/providers/anthropic/storyPrompts";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import type { StoryContext } from "@/lib/providers/story/types";
import { sampleChild, sampleOptions } from "./helpers";

const theme = (id: string): ThemeConfig => loadBuiltInThemeFiles().find((t) => t.id === id)!;
const ctxFor = (id: string, extra: Partial<StoryContext["options"]> = {}): StoryContext => {
  const t = theme(id);
  const s = t.starters![0];
  return {
    child: { ...sampleChild, lesson: undefined },
    theme: t,
    options: { ...sampleOptions, voice: s.voice, starterId: s.id, length: (s.length ?? DEFAULT_STORY_LENGTH) as StoryContext["options"]["length"], includePet: false, includeFriend: false, ...extra },
  };
};
const optionsIn = (ctx: StoryContext) => (JSON.parse(describeContext(ctx)) as { options: { lesson: string | null } }).options;

describe("a base story's own settings", () => {
  it("accept only real book lengths and a short slow opening", () => {
    const base = theme("telling-the-moon");
    const withStarter = (patch: object) => ThemeConfigSchema.safeParse({ ...base, starters: [{ ...base.starters![0], ...patch }] }).success;
    expect(withStarter({ length: 12, openingPages: 6 })).toBe(true);
    expect(withStarter({ length: 14 })).toBe(false);
    expect(withStarter({ openingPages: 1 })).toBe(false);
    expect(withStarter({ openingPages: 9 })).toBe(false);
  });

  it("give the book its slow opening, and the setup plan is told so", async () => {
    const moon = ctxFor("telling-the-moon");
    expect(openingPagesFor(moon)).toBe(8);
    const outline = (await new MockStoryProvider().generateOutline(moon)).value;
    const prompt = setupPrompt(moon, outline);
    expect(prompt).toMatch(/Plan the opening: pages 1 to 8\./);
    expect(prompt).toMatch(/opens slowly on purpose/);
    const giant = ctxFor("giant-who-flipped-the-board");
    delete giant.theme.starters![0].openingPages; // a story that names no slow opening
    expect(openingPagesFor(giant)).toBe(5); // a quarter of 20 pages
    expect(setupPrompt(giant, (await new MockStoryProvider().generateOutline(giant)).value)).not.toMatch(/opens slowly on purpose/);
  });

  it("use the trait on the story card as the lesson when the parent gives none", () => {
    expect(optionsIn(ctxFor("telling-the-moon")).lesson).toBe("Gratitude");
    expect(optionsIn(ctxFor("telling-the-moon", { lesson: "sharing" })).lesson).toBe("sharing");
    expect(optionsIn({ ...ctxFor("telling-the-moon"), child: { ...sampleChild, lesson: "being kind" } }).lesson).toBe("being kind");
    expect(optionsIn(ctxFor("telling-the-moon", { starterId: undefined })).lesson).toBeNull();
  });

  it("show the editor the story's own rules", async () => {
    const cup = ctxFor("where-is-big-cup");
    const outline = (await new MockStoryProvider().generateOutline(cup)).value;
    const prompt = editorPrompt(cup, outline, [{ pageNumber: 1, text: "A line." }]);
    expect(prompt).toContain("This story's own rules");
    expect(prompt).toContain(cup.theme.contentRules[0]);
  });

  it("let the offline writer plan the same slow opening", async () => {
    const p = new MockStoryProvider();
    const cup = ctxFor("where-is-big-cup");
    const setup = (await p.planSetup((await p.generateOutline(cup)).value, cup)).value;
    expect(setup.openingPages).toHaveLength(8);
  });
});
