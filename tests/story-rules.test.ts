import { describe, expect, it } from "vitest";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { houseStories, ThemeConfigSchema, type ThemeConfig } from "@/lib/schemas/theme";
import { FAMILY_WORDS, storyProblems } from "@/lib/schemas/storyRules";
import { fromStandIns, IdeaSetSchema, StoryVersionSchema, withStandIns } from "@/lib/schemas/storyMaker";
import { blockedWordMessage } from "@/lib/safety/blockedWords";
import { findProtectedNames, matchedWordsMessage } from "@/lib/safety/protectedNames";
import { MockStoryProvider } from "@/lib/providers/story/mock";

const files = loadBuiltInThemeFiles();
const listed = [...houseStories(files), ...houseStories(files, { newborn: true }), ...houseStories(files, { pet: true }), ...houseStories(files, { grandparent: true })].map((s) => s.theme);
const stories = [...new Map(listed.map((t) => [t.id, t])).values()];
const moon = stories.find((t) => t.id === "telling-the-moon")!;
const starter = moon.starters![0];
const withStarter = (patch: object): ThemeConfig => ({ ...moon, starters: [{ ...starter, ...patch }] });

describe("the house rules for a story", () => {
  it("find nothing wrong with any story parents can pick today", () => {
    expect(stories.length).toBeGreaterThanOrEqual(18);
    for (const t of stories) expect(storyProblems(t, stories), t.id).toEqual([]);
  });

  it("say in plain words what is wrong, one rule at a time", () => {
    const cases: Array<[ThemeConfig, RegExp]> = [
      [{ ...moon, starters: [] }, /no ready-made story yet/],
      [{ ...moon, starters: [starter, { ...starter, id: "two" }] }, /This one has 2/],
      [{ ...moon, artDirection: { ...moon.artDirection, defaultStyle: "crayon" } }, /art style/],
      [{ ...moon, name: "moon, again" }, /The name needs/],
      [withStarter({ title: "Moon, Again" }), /The title needs/],
      [withStarter({ summary: undefined }), /no summary/],
      [withStarter({ trait: undefined }), /no trait/],
      [withStarter({ whimsy: undefined }), /make-believe/],
      [withStarter({ voice: "classic" }), /voice/],
      [withStarter({ summary: "Your little one tells the moon everything." }), /your star/],
      [{ ...moon, pitch: "The child and Mama look at the moon." }, /"Mama" names a family member/],
      [{ ...moon, familyParts: { ...moon.familyParts, olderChild: undefined } }, /no family part for an older child/],
    ];
    for (const [config, expected] of cases) {
      const found = storyProblems(config);
      expect(found, String(expected)).toHaveLength(1);
      expect(found[0]).toMatch(expected);
      expect(found[0]).not.toMatch(/[\u2013\u2014]/);
    }
    // The page plan is part of the story too.
    const plan = { pages: Array.from({ length: 20 }, () => "The child waits for Grandpa."), samples: [], notes: [] };
    expect(storyProblems(withStarter({ plan }))[0]).toMatch(/Grandpa/);
  });

  it("compare a story with the others, and never with itself", () => {
    const giant = stories.find((t) => t.id === "giant-who-flipped-the-board")!;
    const copy: ThemeConfig = { ...giant, id: "my-giant", name: "My giant" };
    const found = storyProblems(copy, stories).join(" ");
    for (const part of [/is already used by/, /already called/, /short name/, /a character called Grumbold/]) expect(found).toMatch(part);
    expect(storyProblems(giant, stories)).toEqual([]);
  });
});

describe("the offline story maker", () => {
  const mock = new MockStoryProvider();
  const used = { titles: [], traits: [], characters: [] };
  const base = { idea: "My dad and I found a tiny door in the garden", voice: "big-hearted", feel: "cozy", used } as const;

  it("gives three new cards each time, and says the note back", async () => {
    const first = (await mock.suggestStories({ ...base, note: null, shown: [] })).value.cards;
    const second = (await mock.suggestStories({ ...base, note: "more adventurous", shown: first })).value.cards;
    const third = (await mock.suggestStories({ ...base, note: null, shown: [...first, ...second] })).value.cards;
    for (const cards of [first, second, third]) IdeaSetSchema.parse({ note: null, cards });
    expect(new Set([...first, ...second, ...third].map((c) => c.title)).size).toBe(9);
    expect(second[0].fun).toContain("more adventurous");
  });

  it("writes an outline that passes the schema and the house rules, and changes only the page a note names", async () => {
    for (const card of (await mock.suggestStories({ ...base, note: null, shown: [] })).value.cards) {
      const planned = (await mock.planStory({ ...base, card })).value;
      ThemeConfigSchema.parse(planned.theme);
      expect(storyProblems(planned.theme, files)).toEqual([]);
      expect(planned.theme.starters![0]).toMatchObject({ title: card.title, trait: card.trait, voice: "big-hearted" });
      const changed = (await mock.planStory({ ...base, card, change: { current: planned.theme, note: "On page 9 make it a goat", earlierNotes: [] } })).value;
      const [before, after] = [planned, changed].map((p) => p.theme.starters![0].plan!.pages);
      expect(after.filter((l, i) => l !== before[i])).toEqual([expect.stringContaining("make it a goat")]);
      expect(changed.changedPages).toEqual([9]);
      StoryVersionSchema.parse({ kind: "change", note: "x", ...changed, at: new Date().toISOString() });
    }
  });

  it("shows Theo and Mama on the page without putting them in the story", () => {
    expect(withStandIns("The child and a grown-up wait. {grownup} waves at {child}.")).toBe("Theo and Mama wait. Mama waves at Theo.");
    expect(withStandIns("A grown-up's flashlight finds the child's sock.")).toBe("Mama's flashlight finds Theo's sock.");
    expect(FAMILY_WORDS.test("a grown-up")).toBe(false);
  });
});

describe("words an admin copies or types", () => {
  it("turns the stand-ins back into the child and a grown-up, at the start of a sentence too", () => {
    expect(fromStandIns("Theo finds a red hat. Theo's boat is there, and Mama laughs with Theo.")).toBe("The child finds a red hat. The child's boat is there, and a grown-up laughs with the child.");
    expect(fromStandIns('"Mama will look," says Theo. "Theo!"')).toBe('"A grown-up will look," says the child. "The child!"');
    expect(fromStandIns("Theo waves. Mama's hat falls off.", true)).toBe("{child} waves. {grownup}'s hat falls off.");
    // Only the names themselves: nothing inside another word, and a line without them stays as it is.
    expect(fromStandIns("Theodore and the mamas wait.")).toBe("Theodore and the mamas wait.");
  });

  it("goes there and back without changing a plan's line", () => {
    const line = "The child and a grown-up sit down. A grown-up's lamp is lit.";
    expect(fromStandIns(withStandIns(line))).toBe(line);
  });

  it("names the word that is the trouble", () => {
    expect(blockedWordMessage("Only a grown-up uses the oven or a knife.")).toBe('StoryStar never uses the word "knife" in a book. Say it another way.');
    expect(blockedWordMessage("They skill up on the hello hill.")).toBeNull();
    const [hit] = findProtectedNames("A child helps a big bird that has lost its nest");
    expect(matchedWordsMessage(hit)).toMatch(/^The words "Big Bird" are also a trademarked name \(.+\), so no book can use them\. Say it another way\.$/);
  });
});
