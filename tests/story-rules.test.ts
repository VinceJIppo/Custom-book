import { describe, expect, it } from "vitest";
import { loadBuiltInThemeFiles } from "@/lib/themes";
import { houseStories, ThemeConfigSchema, type ThemeConfig } from "@/lib/schemas/theme";
import { FAMILY_WORDS, standInProblems, storyProblems } from "@/lib/schemas/storyRules";
import { fromStandIns, IdeaSetSchema, STAND_IN, StoryVersionSchema, withStandIns } from "@/lib/schemas/storyMaker";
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

  const planned = (lines: string[], patch: Partial<ThemeConfig> = {}): ThemeConfig => ({
    ...moon,
    ...patch,
    starters: [{ ...starter, plan: { pages: Array.from({ length: 20 }, (_, i) => lines[i] ?? "The child waits."), samples: [], notes: [] } }],
  });

  it("find a mother, a father, a parent, a grandparent or a cousin that is the child's", () => {
    const childs = [
      ["The child's mother and father tell theirs.", "mother"],
      ["{child}'s father waves from the step.", "father"],
      ["A cousin and the grandparents laugh, and so does the whole family.", "cousin"],
      ["The grandparents laugh.", "grandparents"],
      ["The child waves to their parents.", "parents"],
      ["The child's own dear mother sings to the duck.", "mother"],
      ["The duck follows the child and her mother home.", "mother"],
      ["Mother feeds the ducks.", "Mother"],
      ["The other children hug their parents at the gate.", "parents"],
      ["The mother of the child laughs.", "mother"],
      ["The child can't find her cousins.", "cousins"],
    ];
    for (const [line, word] of childs) {
      const found = storyProblems(planned([line]));
      expect(found, line).toHaveLength(1);
      expect(found[0]).toContain(`"${word}" names a family member in "${line}"`);
      expect(found[0]).toMatch(/An animal may have its own, said plainly: "the foal's mother"/);
    }
  });

  it("leave an animal's own mother and father alone, and a line that says there is none", () => {
    const fine = [
      "The mother duck counts her ducklings.",
      "The foal's mother calls from the gate.",
      "The child helps the ducklings find their mother.",
      "The duckling follows its mother and father into the reeds.",
      "A mother hen and six chicks cross the road, and the child waits.",
      "The mother and father ducks take turns on the nest.",
      "The giant's cousin has an even bigger hat.",
      "Nobody has seen the mother of the smallest duckling.",
      "a grown-up from outside the family is never an invented parent",
      "a queen is only ever a grown-up the parent added",
      "The transparent motorboat belongs to Mother Nature.",
    ];
    for (const line of fine) expect(storyProblems(planned([line])), line).toEqual([]);
    // Once the foal's mother is in the story, "the mother" is hers, and so is an animal character's.
    expect(storyProblems(planned(["The foal's mother calls from the gate.", "Far away, the mother calls again."]))).toEqual([]);
    expect(storyProblems(planned(["Far away, the mother calls again."]))).toHaveLength(1);
    const cast = [{ name: "Pebble", role: "the lost one", look: "a small grey foal with a white star" }];
    expect(storyProblems(planned(["Pebble runs to her mother.", "The mother nudges Pebble."], { supportingCast: cast }))).toEqual([]);
    // Any other family word is for people only, in an animal's mouth too.
    expect(storyProblems(planned(["Mama duck counts her ducklings."]))[0]).toMatch(/"Mama" names a family member/);
  });

  it("tell the reader's own parent, and every animal's, from a family the story made up", () => {
    for (const line of ["Every moment is one a careful parent would be glad to see copied", "a favorite color is the crayon the parent chose", "The mother hummingbird is back on the branch.", "The father seahorse carries all of them."])
      expect(storyProblems(planned([line])), line).toEqual([]);
    // A line about whoever makes the book doesn't bring a mother or parents into the story.
    const adds = { powerIdeas: "If a parent adds a favorite color, it is the crayon." };
    expect(storyProblems(planned(["The mother calls the child in for supper."], adds))).toHaveLength(1);
    expect(storyProblems(planned(["The parents wave from the step."], adds))).toHaveLength(1);
    // Nor is anybody the story makes up the child's own family, or the grown-up of a book with none added.
    const tansy = [{ name: "Old Tansy", role: "the child's grandmother, who keeps the bees", look: "a green coat" }];
    expect(storyProblems({ ...moon, supportingCast: tansy })[0]).toMatch(/"grandmother" names a family member/);
    expect(storyProblems({ ...moon, familyParts: { ...moon.familyParts, withoutGrownUp: "The child's mother calls from the doorway." } })[0]).toMatch(/"mother" names a family member/);
  });

  it("find a stand-in name in the theme's own name, which every book prints", () => {
    expect(storyProblems({ ...moon, name: "Theo and the Lantern" })).toEqual([expect.stringMatching(/^Theo is only a stand-in.*"Theo and the Lantern"/)]);
  });

  it("find the stand-in names from the outline page, and braces no book can fill in, and say in which line", () => {
    const cases: Array<[ThemeConfig, RegExp]> = [
      [planned([, , , , , "Theo plays the note, and the lantern winks once."] as string[]), /^Theo is only a stand-in on the outline page.*"Theo plays the note, and the lantern winks once\." Say "the child", or \{child\} in a sample page\.$/],
      [{ ...moon, familyParts: { ...moon.familyParts, olderChild: "Holds the bucket for Theo." } }, /^Theo is only a stand-in/],
      [{ ...moon, familyParts: { ...moon.familyParts, grownUp: "Mama carries the flashlight." } }, /^Mama is only a stand-in.*Say "a grown-up", or \{grownup\}/],
      [planned(["{friend} waves at the moon."]), /^Only \{child\} and \{grownup\} can be filled in.*"\{friend\} waves/],
      [{ ...moon, familyParts: { ...moon.familyParts, youngerChild: "Waves at {name} from the bed." } }, /^Only \{child\} and \{grownup\}/],
    ];
    for (const [config, expected] of cases) {
      const found = storyProblems(config);
      expect(found, String(expected)).toHaveLength(1);
      expect(found[0]).toMatch(expected);
    }
    expect(storyProblems(withStarter({ plan: { pages: planned([]).starters![0].plan!.pages, samples: [{ page: 1, text: "{child} waves. {grownup} waves too." }], notes: ['Keep word for word: "Good night, {child}."'] } }))).toEqual([]);
    // A story may have somebody who is truly called Theo.
    const theo = { name: "Theo the bear", role: "a sleepy bear", look: "a round brown bear in a blue scarf" };
    expect(storyProblems(planned(["Theo snores under the hill."], { supportingCast: [theo] }))).toEqual([]);
  });

  it("names the words that are the trouble, however far along the line they are", () => {
    const long = `The child looks ${"under the bed and behind the door and ".repeat(4)}and there is Theo with a hat.`;
    const [found] = storyProblems(planned([long]));
    expect(found).toMatch(/there is Theo with a hat\." Say/);
    expect(found.length).toBeLessThan(260);
  });

  it("find a copy that still goes by its copied name", () => {
    expect(storyProblems({ ...moon, name: "Telling the Moon (my version)" })).toEqual(['The name still ends in "(my version)". Give the story a name of its own.']);
  });

  it("know the page's own stand-ins", () => {
    for (const [name, line] of Object.values(STAND_IN).map((n) => [n, `${n} waves.`])) expect(standInProblems([line])[0]).toContain(`${name} is only a stand-in`);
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
