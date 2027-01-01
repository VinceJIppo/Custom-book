/** The finished words keep the page plan: a free check that feeds the editor and, at the end, the admin's note. */
import { describe, expect, it, vi } from "vitest";
import { planKept } from "@/lib/books/planKept";
import { AnthropicStoryProvider } from "@/lib/providers/anthropic/story";
import { planWords } from "@/lib/providers/anthropic/storyPrompts";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import type { StoryContext } from "@/lib/providers/story/types";
import type { StoryPlan } from "@/lib/schemas/theme";
import { sampleChild, sampleOptions, superhero } from "./helpers";

vi.spyOn(console, "warn").mockImplementation(() => {});

const mustSay: StoryPlan["mustSay"] = [
  { page: 2, any: ["lantern", "light"], when: "by" },
  { page: 12, any: ["goodnight"], when: "on" },
];
const plan: StoryPlan = { pages: Array.from({ length: 12 }, (_, i) => `The child does thing ${i + 1}.`), samples: [], notes: [], mustSay };
const theme = { ...superhero(), starters: [{ id: "lamp", title: "The Lamp", idea: "A child finds a lantern and lights the way home.", plan }] };
const ctx: StoryContext = { child: sampleChild, theme, options: { ...sampleOptions, length: 12, voice: "classic", starterId: "lamp" } };
const pages = (said: Record<number, string> = {}) => Array.from({ length: 12 }, (_, i) => ({ pageNumber: i + 1, text: said[i + 1] ?? `Teddy walked on, page ${i + 1}.` }));
const GOOD = { 2: "Teddy found a lantern.", 12: "Goodnight, said the moon." };

describe("words the plan can't do without", () => {
  it("are looked for on their page or by it, and a missing one is a serious problem with a fix", () => {
    expect(planKept(mustSay, pages(GOOD))).toEqual([]);
    expect(planKept(mustSay, pages({ 1: "The lights went out.", 12: "GOODNIGHT!" }))).toEqual([]);
    const late = planKept(mustSay, pages({ 3: "A lantern!", 11: "Goodnight." }));
    expect(late.map((i) => [i.page, i.severity])).toEqual([[2, "major"], [12, "major"]]);
    expect(late[0].fix).toContain('Say "lantern" or "light" on page 2');
    expect(planKept(undefined, pages())).toEqual([]);
  });

  it("nothing is asked of pages the family has read: what they left out may come on the next page", () => {
    expect(planKept(mustSay, pages({ 3: "A lantern!", 12: "Goodnight." }), 2)).toEqual([]);
    expect(planKept(mustSay, pages({ 12: "Goodnight." }), 2).map((i) => i.page)).toEqual([3]);
    expect(planKept([{ page: 1, any: ["moon"], when: "on" }], pages(), 2)).toEqual([]);
  });

  it("use the family's own names, and only this book's plan", () => {
    const named = (any: string[], cast: StoryContext["cast"] = []) => planWords({ ...ctx, cast, theme: { ...theme, starters: [{ ...theme.starters[0], plan: { ...plan, mustSay: [{ page: 3, any, when: "by" }] } }] } });
    expect(named(["{child}'s lantern"])).toEqual([{ page: 3, any: ["Teddy's lantern"], when: "by" }]);
    expect(named(["{grownup}"])).toEqual([]);
    expect(named(["{grownup}"], [{ id: "g", kind: "grownup", name: "Mom", nickname: "Mama", pronouns: "she", relationship: "parent" }])![0].any).toEqual(["Mama"]);
    expect(planWords({ ...ctx, options: { ...ctx.options, length: 20 } })).toBeUndefined();
  });
});

describe("in the writing of a book", () => {
  const blind = { whatTheHeroWanted: "Home.", whatWentWrong: "Dark.", whyItWentWrong: "Night.", tries: [], howItWasSolved: "A lantern.", howItEnded: "Home.", confusing: [] };
  const passed = { verdict: "pass", overall: "Fine.", retellingMatch: 1, issues: [] };
  const book = (said?: Record<number, string>) => ({ pages: pages(said), dedication: "For Teddy.", backCoverBlurb: "A walk home in the dark." });
  const patch = (pageNumber: number, text: string) => ({ pages: [{ pageNumber, text }], dedication: "", backCoverBlurb: "" });
  async function write(steps: unknown[], c: StoryContext = ctx, finalRead = true) {
    const prompts: string[] = [];
    const provider = new AnthropicStoryProvider({
      model: "claude-sonnet-5-5", effort: "high", fallbacks: true, finalRead,
      caller: async ({ content }) => (prompts.push(String(content)), { text: JSON.stringify(steps.shift()), stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 1, output_tokens: 1 } }) as never,
    });
    const res = await provider.writeManuscript((await new MockStoryProvider().generateOutline(c)).value, c);
    expect(steps).toEqual([]);
    return { ...res.value, prompts };
  }

  it("a word left out goes back to the writer even when the editor was happy", async () => {
    const r = await write([book({ 2: GOOD[2] }), blind, passed, book(GOOD), blind, passed]);
    expect(r.prompts[3]).toContain('Page 12 must say "goodnight", and it doesn\'t.');
    expect(r.editorNotes[0]).toMatchObject({ verdict: "revise", issues: [{ page: 12, severity: "major" }] });
    expect(r.wordsNote).toBeUndefined();
  });

  it("a word the last patch lost is left for an admin, with or without the last reading", async () => {
    const polish = { verdict: "revise", overall: "One line.", retellingMatch: 1, issues: [{ page: 12, problem: "Clunky.", fix: "Smooth it.", severity: "minor" }] };
    for (const finalRead of [true, false]) {
      const r = await write([book(GOOD), blind, polish, patch(12, "And they slept.")], ctx, finalRead);
      expect(r.wordsNote).toEqual(['Page 12 must say "goodnight", and it doesn\'t.']);
    }
  });

  it("the last rewrite puts it right when it can", async () => {
    const worse = patch(2, "Teddy walked on.");
    const hole = (page: number) => ({ verdict: "revise", overall: "A hole.", retellingMatch: 0.5, issues: [{ page, problem: `Hole ${page}.`, fix: "Mend.", severity: "major" }] });
    const r = await write([book(GOOD), blind, { ...hole(5), issues: [...hole(5).issues, ...hole(6).issues] }, book(GOOD), blind, { ...hole(5), issues: [...hole(5).issues, ...hole(6).issues] }, worse, blind, passed, patch(2, "Teddy found a lantern.")]);
    expect(r.pages[1].text).toBe("Teddy found a lantern.");
    expect(r.wordsNote).toBeUndefined();
  });
});
