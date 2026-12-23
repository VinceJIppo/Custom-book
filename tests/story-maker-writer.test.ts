import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { z } from "zod";
import { AnthropicStoryProvider } from "@/lib/providers/anthropic/story";
import type { ModelCaller } from "@/lib/providers/anthropic/client";
import { INPUT_TOKENS, MAX_TOKENS } from "@/lib/providers/anthropic/limits";
import { ASK, NEVER, OUTLINE_SYSTEM_PROMPT, STORY_IDEAS_SYSTEM_PROMPT, storyChangePrompt, storyIdeasPrompt, storyPlanPrompt } from "@/lib/providers/anthropic/storyMakerPrompts";
import { mockPlanStory } from "@/lib/providers/story/mockStories";
import type { StoryIdeasRequest, StoryPlanRequest, UsedInStories } from "@/lib/providers/story/types";
import { costOf, CostCeilingError, PermanentProviderError, RefusalError } from "@/lib/providers/types";
import { tokenCostUsd } from "@/lib/cost/prices";
import { spentUnderCeiling, withCostCeiling } from "@/lib/cost/ceiling";
import { alwaysBlockedIn } from "@/lib/safety/blockedWords";
import { alsoChanged, ChangeAnswerSchema, changeNotes, changeOf, changeProblems, ideaProblems, mergeChange, outlineNotes, outlineProblems, titleSlug, type ChangeAnswer, type OutlineAnswer } from "@/lib/books/storyMerge";
import { IDEA_MAX, IdeaSetSchema, NOTE_MAX, StoryCardSchema, StoryVersionSchema, type StoryCard, type StoryFeel } from "@/lib/schemas/storyMaker";
import { storyProblems } from "@/lib/schemas/storyRules";
import { HOUSE_STYLE, ThemeConfigSchema, type ThemeConfig } from "@/lib/schemas/theme";
import { loadBuiltInThemeFiles } from "@/lib/themes";

/** Something other than a good answer: an answer that was cut off or refused, or a call that never came back. */
class Bad {
  constructor(readonly what: "cut off" | "refused" | "no connection") {}
}

/** A story provider answering from a list, in order, and everything it was sent. No two answers cost the same, so a cost left out shows. */
function scripted(...answers: unknown[]) {
  const sent: Array<{ system: string; content: string; maxTokens: number; effort?: string }> = [];
  const caller: ModelCaller = async ({ system, content, maxTokens, effort }) => {
    sent.push({ system, content: String(content), maxTokens, effort });
    if (!answers.length) throw new Error("no more answers");
    const answer = answers.shift();
    const what = answer instanceof Bad ? answer.what : null;
    if (what === "no connection") throw new Error("no connection");
    return { text: JSON.stringify(answer), stopReason: what === "cut off" ? "max_tokens" : what === "refused" ? "refusal" : "end_turn", model: "test-model", usage: { input_tokens: 1000, output_tokens: 1000 * 2 ** (sent.length - 1) } };
  };
  const story = new AnthropicStoryProvider({ model: "test-model", effort: "high", fallbacks: false, caller, stepEffort: { theme: "medium" } });
  return { story, sent };
}

const used: UsedInStories = { titles: ["Telling the Moon"], traits: ["Gratitude", "Courage"], characters: ["Grumbold", "Pip"] };
const idea = "A small door in the garden wall that nobody has ever opened";

/* ---------- Ideas ---------- */

const card = (over: Partial<StoryCard> & { angle?: string; bigFriend?: boolean; buildsOn?: string } = {}) => ({
  angle: "It stays close to the door itself.",
  title: "The Door Behind the Ivy",
  summary: "There is a very small door in the garden wall. Today your child hears somebody knocking on it from the other side.",
  trait: "Noticing",
  whimsy: 2,
  fun: "The knocking turns out to be terribly polite.",
  plot: "Somebody knocks on the little door and the child cannot find the key. The child has a blue ribbon from page two, and it turns out to hold the key. The door opens on the garden next door.",
  bigFriend: false,
  buildsOn: "",
  ...over,
});
/** What a try cost, by its place in the list: 1,000 tokens in, and twice as many out each time. */
const costs = (...tries: number[]) => tries.reduce((sum, n) => sum + tokenCostUsd("test-model", { inputTokens: 1000, outputTokens: 1000 * 2 ** (n - 1) }), 0);
const three = (over: Parameters<typeof card>[0] = {}) => ({
  cards: [card(over), card({ title: "Knock Three Times", trait: "Patience", angle: "Someone else has the door." }), card({ title: "The Key in the Teapot", trait: "Tidiness", angle: "The key comes first.", bigFriend: true })],
});
const ideasReq = (over: Partial<StoryIdeasRequest> = {}): StoryIdeasRequest => ({ idea, voice: "big-hearted", feel: "cozy", note: null, shown: [], used, ...over });

describe("the real writer's three ideas", () => {
  it("come back as cards the app can keep, tidied, without what the writer only told us", async () => {
    const { story, sent } = scripted(three({ title: "the door, behind the ivy", fun: "It knocks \u2014 politely." }));
    const { value, usage } = await story.suggestStories(ideasReq());
    IdeaSetSchema.parse({ note: null, cards: value.cards });
    expect(value.cards.map((c) => c.title)).toEqual(["The door behind the ivy", "Knock Three Times", "The Key in the Teapot"]);
    expect(value.cards[0].fun).toBe("It knocks, politely.");
    for (const c of value.cards) expect(Object.keys(c).sort()).toEqual(["fun", "plot", "summary", "title", "trait", "whimsy"]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ maxTokens: 8_000, effort: "medium", system: STORY_IDEAS_SYSTEM_PROMPT });
    expect(usage.costUsd).toBeGreaterThan(0);
  });

  const shown = [StoryCardSchema.parse(card({ title: "Lost Kite", trait: "Sharing" }))];
  const wrong: Array<[string, unknown, RegExp]> = [
    ["a family word in the hidden plot", three({ plot: `${card().plot} Grandpa laughs.` }), /"Grandpa" names a family member/],
    ["a family word in the fun line", three({ fun: "Her brother knocks back." }), /"brother" names a family member/],
    ["a trait another story has", three({ trait: "gratitude" }), /The trait Gratitude is already taken/],
    ["a trait already shown", three({ trait: "Sharing" }), /The trait Sharing is already taken/],
    ["a title another story has", three({ title: "Telling the Moon" }), /title is already taken/],
    ["a title already shown, with a word in front", three({ title: "The Lost Kite" }), /title is already taken/],
    ["the same title twice", three({ title: "Knock three times" }), /Two cards have the same title/],
    ["the same trait twice", three({ trait: "patience" }), /Two cards have the trait Patience/],
    ["a family of the child's own", three({ plot: `${card().plot} The child's mother laughs.` }), /"mother" names a family member/],
    ["a word no book can have", three({ fun: "Nobody can find the butter knife." }), /The word "knife" can never be in a book, so say it another way in "Nobody can find the butter knife\."/],
    ["a protected name", three({ plot: `A big bird sits on the wall. ${card().plot}` }), /The words "Big Bird" are also a trademarked name \(Sesame Street\).*The line: "A big bird sits on the wall/],
    ["a stand-in name", three({ summary: "Theo hears knocking behind the little door, and so does your child." }), /Theo is only a stand-in/],
    ["a cute name for the child", three({ summary: "Your little one hears knocking. So does your child." }), /Say "your star" or "your child"/],
    ["two cards", { cards: three().cards.slice(1) }, /cards: Too small/],
    ["a summary that is too long", three({ summary: `Your child ${"waits ".repeat(40)}` }), /cards\.0\.summary: Too big/],
  ];
  it.each(wrong)("are sent back for %s", async (_what, bad, expected) => {
    const { story, sent } = scripted(bad, three());
    const { value } = await story.suggestStories(ideasReq({ shown }));
    expect(sent).toHaveLength(2);
    expect(sent[1].content).toMatch(expected);
    expect(sent[0].content).not.toMatch(expected);
    expect(value.cards[0].title).toBe("The Door Behind the Ivy");
  });

  it("get one more try, and no more, when two of them lean on a creature nobody asked for", async () => {
    const two = three({ bigFriend: true });
    const { story, sent } = scripted(two, two);
    const { value } = await story.suggestStories(ideasReq());
    expect(sent).toHaveLength(2);
    expect(sent[1].content).toMatch(/The Door Behind the Ivy and The Key in the Teapot are carried by a big creature/);
    expect(value.cards).toHaveLength(3);
  });

  it("get one more try when the summary isn't written for a parent, or a name is borrowed", async () => {
    const { story, sent } = scripted(three({ summary: "The child hears somebody knocking on the little door.", fun: "Grumbold holds the ladder." }), three());
    await story.suggestStories(ideasReq());
    expect(sent[1].content).toMatch(/so it says "your child"/);
    expect(sent[1].content).toMatch(/Grumbold is a character in another story/);
  });

  it("are asked for with the idea, the note, everything used or shown, and the rules", () => {
    const text = storyIdeasPrompt(ideasReq({ shown, note: "more adventurous" }));
    for (const part of [idea, '"more adventurous"', "Telling the Moon", "Gratitude; Courage", "Grumbold; Pip", "Set 1, card 1: Lost Kite (Sharing)", "not reworded", "exactly three", "says \"your child\"", "No spoiler", "differ in kind"]) expect(text, part).toContain(part);
    // This overrides the guide, which is there in full.
    expect(text).toContain("Most stories have one big creature");
    expect(text).toContain("The guide says most stories have one big creature. That does not hold here");
    expect(text).toContain("At most one of the three has a big creature or an animal friend");
    expect(text).toContain("At most one of the three is about being brave");
    expect(storyIdeasPrompt(ideasReq({ voice: "quiet-wisdom" }))).not.toContain("That does not hold here");
    expect(storyIdeasPrompt(ideasReq())).not.toMatch(/ALREADY SHOWN|THEIR NOTE/);
    const feel = (f: StoryFeel) => storyIdeasPrompt(ideasReq({ feel: f }));
    expect(feel("cozy")).toMatch(/No mission, no clock, no race, no danger/);
    expect(feel("adventure")).toMatch(/a mission the child chooses, a clock .* one tense moment that ends in relief/);
    expect(feel("surprise")).toMatch(/Mix them/);
    expect(storyIdeasPrompt(ideasReq())).toMatch(/two or three sentences, 200 to 650 characters in all/);
  });

  describe('when the note asks for more of one shown before ("like the second one, but...")', () => {
    const plot = `The child has a red kite and a ball of string. ${"The wind takes it over one more roof. ".repeat(9)}In the end the string from page two is long enough.`;
    const before = ["Lost Kite", "The Snoring Shed", "Rain on Tuesday", "A Hat for the Moon", "Nine Umbrellas", "The Quiet Drum"].map((title, i) => StoryCardSchema.parse(card({ title, trait: `Trait ${i + 1}`, plot })));
    const req = ideasReq({ shown: before, note: "I like the second one, but set it at school" });
    const builds = three({ title: "The Snoring Cupboard", trait: "Trait 5", buildsOn: "Nine Umbrellas" });

    it("tells the writer which card is which, with its whole plot", () => {
      const text = storyIdeasPrompt(req);
      for (const part of ["Set 1, card 2: The Snoring Shed (Trait 2).", "Set 2, card 2: Nine Umbrellas (Trait 5).", "one of your three builds on it, with a new title", '"The second one" is card 2 of set 2, the last three they read']) expect(text, part).toContain(part);
      expect(plot.length).toBeGreaterThan(300);
      expect(text.split(plot)).toHaveLength(7);
      // With no note there is nothing to build on.
      expect(storyIdeasPrompt({ ...req, note: null })).not.toMatch(/exception/);
    });

    it("lets one card keep that card's trait, under a new title", async () => {
      const { story, sent } = scripted(builds);
      const { value } = await story.suggestStories(req);
      expect(sent).toHaveLength(1);
      expect(value.cards[0]).toMatchObject({ title: "The Snoring Cupboard", trait: "Trait 5" });
      expect(value.cards[0]).not.toHaveProperty("buildsOn");
    });

    it("still sends back the old title, any other trait, and a second card that builds on one", () => {
      const problems = (cards: ReturnType<typeof three>["cards"], over: Partial<StoryIdeasRequest> = {}) => ideaProblems(cards, { ...req, ...over }).join(" ");
      expect(problems(builds.cards)).toBe("");
      expect(problems(three({ title: "Nine Umbrellas", trait: "Trait 5", buildsOn: "Nine Umbrellas" }).cards)).toMatch(/already taken\. Give it a new one/);
      expect(problems(three({ title: "The Snoring Cupboard", trait: "Trait 4", buildsOn: "Nine Umbrellas" }).cards)).toMatch(/The trait Trait 4 is already taken/);
      expect(problems([...builds.cards.slice(0, 2), card({ title: "A Drum at School", trait: "Trait 6", buildsOn: "The Quiet Drum" })])).toMatch(/^Card 3 .*The trait Trait 6 is already taken/);
      expect(problems(builds.cards, { note: null })).toMatch(/The trait Trait 5 is already taken/);
      expect(problems(builds.cards, { used: { ...used, traits: ["Trait 5"] } })).toMatch(/The trait Trait 5 is already taken/);
    });
  });
});

/* ---------- Outlines ---------- */

const chosen = StoryCardSchema.parse(card());
const planReq = (over: Partial<StoryPlanRequest> = {}): StoryPlanRequest => ({ idea, voice: "big-hearted", feel: "cozy", card: chosen, used, ...over });

/** A scripted call with the ceiling a job runs under, and what it spent in all, by the meter every paid call goes through. */
const metered = async <T>(capUsd: number, run: () => Promise<T>) => withCostCeiling("test", capUsd, async () => ({ res: await run().catch((err: unknown) => err as Error), spent: spentUnderCeiling() }));

/** What the writer would have answered to get this story file. */
function answerFor(theme: ThemeConfig, over: Partial<OutlineAnswer> = {}): OutlineAnswer {
  const s = theme.starters![0];
  const parts = theme.familyParts!;
  return {
    pages: s.plan!.pages.map((line, i) => ({ page: i + 1, line })),
    troublePage: s.openingPages! - 1,
    decidingPage: s.openingPages!,
    samples: s.plan!.samples,
    notes: s.plan!.notes,
    idea: s.idea,
    pitch: theme.pitch,
    setting: theme.setting,
    supportingCast: theme.supportingCast,
    storyBeats: theme.storyBeats,
    contentRules: theme.contentRules,
    powerIdeas: theme.powerIdeas!,
    familyParts: { grownUp: parts.grownUp!, youngerChild: parts.youngerChild!, olderChild: parts.olderChild!, withoutGrownUp: parts.withoutGrownUp! },
    genre: theme.genre!,
    ageRange: theme.ageRange,
    palette: theme.artDirection.palette,
    mood: theme.artDirection.mood,
    check: ["Is one failed try enough?"],
    ...over,
  };
}
const good = answerFor(mockPlanStory(planReq()).theme);
const withLine = (page: number, line: string): OutlineAnswer => ({ ...good, pages: good.pages.map((p) => (p.page === page ? { page, line } : p)) });
const withSample = (page: number, text: string): OutlineAnswer => ({ ...good, samples: good.samples.map((s) => (s.page === page ? { page, text } : s)) });

describe("the real writer's first outline", () => {
  it("is a complete story file that keeps every house rule, with code deciding what code decides", async () => {
    // Whatever else the writer says about itself is ignored.
    const { story, sent } = scripted({
      ...good,
      pages: [...good.pages].reverse(),
      id: "my-own-id",
      name: "Another Name",
      title: "Another Title",
      voice: "classic",
      trait: "Courage",
      defaultStyle: "crayon",
      artDirection: { defaultStyle: "crayon" },
      licensed: true,
      hidden: true,
      houseOrder: 1,
      length: 12,
      openingPages: 3,
    });
    const { value } = await story.planStory(planReq());
    const theme = ThemeConfigSchema.parse(value.theme);
    expect(theme).toEqual(value.theme);
    expect(storyProblems(theme, loadBuiltInThemeFiles())).toEqual([]);
    expect(theme).toMatchObject({ id: "the-door-behind-the-ivy", name: "The Door Behind the Ivy", licensed: false, artDirection: { defaultStyle: HOUSE_STYLE } });
    expect(theme.starters).toHaveLength(1);
    expect(theme.starters![0]).toMatchObject({ id: "the-door-behind-the-ivy", title: chosen.title, summary: chosen.summary, trait: "Noticing", whimsy: 2, voice: "big-hearted", openingPages: 8 });
    for (const key of ["hidden", "houseOrder"]) expect(theme).not.toHaveProperty(key);
    expect(theme.starters![0]).not.toHaveProperty("length");
    // In order, whatever order they came in.
    expect(theme.starters![0].plan!.pages).toEqual(good.pages.map((p) => p.line));
    expect(value).toMatchObject({ changed: null, changedPages: [], changedSamples: [], check: ["Is one failed try enough?"] });
    StoryVersionSchema.parse({ kind: "outline", note: null, ...value, at: new Date().toISOString() });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ maxTokens: 32_000, effort: "medium", system: OUTLINE_SYSTEM_PROMPT });
  });

  it("tidies small slips itself instead of paying for another answer", async () => {
    const answer = withLine(3, "{child} waves \u2014 twice. {grownup} waves too.");
    const { story, sent } = scripted({ ...answer, palette: ["2F3B5C", " e8e2c8 ", "#C9A23A", "6B7F5E"], storyBeats: [...good.storyBeats.slice(1), `the longest walk up the hill of all the walks, ${"on and on ".repeat(12)}`] });
    const { value } = await story.planStory(planReq());
    expect(sent).toHaveLength(1);
    expect(value.theme.starters![0].plan!.pages[2]).toBe("The child waves, twice. A grown-up waves too.");
    expect(value.theme.storyBeats.at(-1)).toBe("the longest walk up the hill of all the walks");
    expect(value.theme.artDirection.palette).toEqual(["#2F3B5C", "#e8e2c8", "#C9A23A", "#6B7F5E"]);
  });

  const wrong: Array<[string, OutlineAnswer, RegExp]> = [
    ["a missing page", { ...good, pages: good.pages.filter((p) => p.page !== 12) }, /Missing: page 12/],
    ["a page written twice", { ...good, pages: [...good.pages, { page: 4, line: "The child waits." }] }, /exactly 20 lines/],
    ["a family word in a page line", withLine(6, "The child's sister plays one note."), /"sister" names a family member/],
    ["a family word in a rule", { ...good, contentRules: [...good.contentRules, "Dad is always near"] }, /"Dad" names a family member/],
    ["a stand-in name in a sample", withSample(9, "Theo looked behind the gate. There was a hen."), /Theo is only a stand-in/],
    ["a stand-in name in a family part", { ...good, familyParts: { ...good.familyParts, grownUp: "Mama comes along with a flashlight." } }, /Mama is only a stand-in/],
    ["another name in braces", withSample(9, "{sibling} looked at the hen, and {child} did too."), /Only \{child\} and \{grownup\} can be filled in/],
    ["no sample of the last page", { ...good, samples: [...good.samples.slice(0, 2), { page: 15, text: "The light winked." }] }, /page 1, one page in between, and page 20/],
    ["a sample past the last page", { ...good, samples: [good.samples[0], good.samples[2], { page: 22, text: "The light winked." }] }, /page 1, one page in between, and page 20/],
    ["the same page sampled twice", { ...good, samples: [good.samples[0], good.samples[2], { page: 20, text: "The light winked." }] }, /page 1, one page in between, and page 20/],
    ["two samples", { ...good, samples: [good.samples[0], good.samples[2]] }, /exactly 3 samples/],
    ["a sample over the voice's words", withSample(9, "word ".repeat(41)), /Page 9 has 41 words; keep it to 40/],
    ["a decision before the trouble", { ...good, troublePage: 8 }, /trouble comes on page 8 and the child decides on page 8/],
    ["a decision that comes too late", { ...good, troublePage: 8, decidingPage: 9 }, /to a page from 2 to 8/],
    ["another story's character", { ...good, supportingCast: [{ name: "grumbold", role: "the neighbor", look: "a very tall man in a green coat" }] }, /grumbold is already a character in another story/],
    ["a protected name", withLine(9, "A big bird sits on the back fence."), /The words "Big Bird" are also a trademarked name \(Sesame Street\).*The line: "A big bird sits on the back fence\."/],
    ["a mother of the child's own", withLine(9, "Behind the first gate is the child's mother."), /"mother" names a family member in "Behind the first gate/],
    ["a word no book can have in a page line", withLine(9, "A grown-up levels it with a knife."), /The word "knife" can never be in a book, so say it another way in "A grown-up levels it with a knife\."/],
    ["a word no book can have in a rule", { ...good, contentRules: [...good.contentRules, "Only a grown-up uses the oven or a knife"] }, /"knife" can never be in a book.*"Only a grown-up uses the oven or a knife"/],
    ["a word no book can have in a note", { ...good, notes: [...good.notes, "Page 9: somebody shouts \"Water guns!\""] }, /"gun" can never be in a book/],
    ["a color that isn't one", { ...good, palette: ["#2F3B5C", "blue"] }, /palette\.1: Use a 6-digit hex color/],
    ["an empty family part", { ...good, familyParts: { ...good.familyParts, olderChild: "" } }, /familyParts\.olderChild|no family part for an older child/],
    ["a page line that is too long", withLine(9, "The child looks. ".repeat(13)), /page 9's line: Too big/],
    ["five notes", { ...good, notes: ["One note.", "Two notes.", "Three notes.", "Four notes.", "Five notes."] }, /There is room for 4 notes, and these are 5\. Join two of them into one, and never drop the one that keeps the secret/],
  ];
  it.each(wrong)("is sent back for %s", async (_what, bad, expected) => {
    const { story, sent } = scripted(bad, good);
    const { value } = await story.planStory(planReq());
    expect(sent).toHaveLength(2);
    expect(sent[1].content).toMatch(expected);
    expect(sent[0].content).not.toMatch(expected);
    expect(storyProblems(value.theme)).toEqual([]);
  });

  it("gets one more try, and no more, for a last page that ends on it or a sample that names the trait", async () => {
    const soft = { ...good, samples: [good.samples[0], { page: 9, text: "{child} was good at noticing. There was a hen." }, { page: 20, text: "{child} looked up at the hill. \"There it is,\" said {grownup}. That was it." }] };
    const { story, sent } = scripted(soft, soft);
    const { value } = await story.planStory(planReq());
    expect(sent).toHaveLength(2);
    expect(sent[1].content).toMatch(/sample for page 20 ends on the word "it"/);
    expect(sent[1].content).toMatch(/sample for page 9 names the story's trait \(Noticing\)/);
    expect(value.theme.starters![0].plan!.samples[1].text).toContain("noticing");
    // Whatever is still there after that is hers to look at.
    expect(value.check).toEqual([expect.stringMatching(/The sample for page 9 names the trait \(Noticing\)/), expect.stringMatching(/ends on the word "it"\. Check that a child knows what it is/), "Is one failed try enough?"]);
  });

  it("is not thrown away for a sample a word too long: one more try, then it is hers to check", async () => {
    const long = withSample(20, `${"word ".repeat(40)}end.`);
    const { story, sent } = scripted(long, long);
    const { value } = await story.planStory(planReq());
    expect(sent).toHaveLength(2);
    expect(sent[1].content).toMatch(/The samples: Page 20 has 41 words; keep it to 40/);
    expect(value.theme.starters![0].plan!.samples[2].text).toMatch(/end\.$/);
    expect(value.check[0]).toMatch(/The sample for page 20 is longer than this voice's pages are/);
  });

  it("is asked once for a note that keeps the secret, unless it says there is none", async () => {
    const none = { ...good, notes: ["The two gates and the wrong path count as one failed try."] };
    const { story, sent } = scripted(none, none);
    const { value } = await story.planStory(planReq());
    expect(sent).toHaveLength(2);
    expect(sent[1].content).toMatch(/No note says what must not be told early and on which page it is learned/);
    expect(value.check[0]).toMatch(/No note says what must not be told early/);
    const said = scripted({ ...none, check: ["There is no secret in this story."] });
    const plain = await said.story.planStory(planReq());
    expect(said.sent).toHaveLength(1);
    expect(plain.value.check).toEqual(["There is no secret in this story."]);
    // The notes of the mock and of the approved moon outline both keep one.
    expect(outlineNotes(planReq(), good)).toEqual([]);
  });

  it("is shown its last answer when it is sent back, to mend only what was wrong with it", async () => {
    const bad = withLine(9, "The child's sister opens the gate.");
    const { story, sent } = scripted(bad, new Bad("cut off"), good);
    await story.planStory(planReq());
    expect(sent[0].content).not.toMatch(/YOUR LAST ANSWER/);
    for (const { content } of sent.slice(1)) {
      expect(content).toContain(`YOUR LAST ANSWER: ${JSON.stringify(bad)}`);
      expect(content).toMatch(/Mend this in it, and nothing else:[\s\S]*"sister" names a family member[\s\S]*Every other word stays as it is/);
    }
    // The try in between was cut off: that is said too, and the answer to mend is still the one before it.
    expect(sent[2].content).toMatch(/cut off because it was too long/);
    // An answer that ran away isn't sent back whole: the call would cost more than it is priced for.
    const runaway = { ...bad, idea: "on and on ".repeat(6000) };
    const again = scripted(runaway, good);
    await again.story.planStory(planReq());
    expect(again.sent[1].content).toMatch(/Your previous answer had these problems/);
    expect(again.sent[1].content).not.toContain("on and on on and on");
  });

  describe("keeps the first answer that broke no hard rule", () => {
    // It only ends on "it", which is worth one more try.
    const fine = withSample(20, "{child} looked at the last cracker, smiled and ate it.");
    const broken = withLine(9, "The child's sister opens the gate.");
    const after: Array<[string, unknown[], number, number]> = [
      ["when the tries after it break one", [broken, broken], 3, 100],
      ["when the next try never comes back", [new Bad("no connection")], 1, 100],
      ["when the next try is refused", [new Bad("refused")], 2, 100],
      ["when the tries after it are cut off", [new Bad("cut off"), new Bad("cut off")], 3, 100],
      ["when its cost ceiling stops the next try", [good], 1, 0.000001],
      ["when the ceiling stops the try after the next", [broken, good], 2, costs(1) + 0.000001],
    ];
    it.each(after)("%s, with what every try cost", async (_what, rest, paid, cap) => {
      const { story } = scripted(fine, ...rest);
      const { res, spent } = await metered(cap, () => story.planStory(planReq()));
      if (res instanceof Error) throw res;
      expect(res.value.theme.starters![0].plan!.samples[2].text).toMatch(/ate it\.$/);
      expect(res.value.check[0]).toMatch(/ends on the word "it"/);
      const all = costs(...Array.from({ length: paid }, (_, i) => i + 1));
      expect(res.usage.costUsd).toBeCloseTo(all, 6);
      expect(res.usage.costUsd).toBeCloseTo(spent, 6);
      expect(res.usage.attempts).toBe(paid);
    });

    it("and still fails, owing every try, when no answer was good enough", async () => {
      const after: Array<[unknown[], number, number, unknown]> = [
        [[broken, broken, broken], 3, 100, Error],
        [[broken, new Bad("refused")], 2, 100, RefusalError],
        [[broken, new Bad("no connection")], 1, 100, Error],
        [[broken, fine], 1, 0.000001, CostCeilingError],
      ];
      for (const [answers, paid, cap, kind] of after) {
        const { story } = scripted(...answers);
        const { res, spent } = await metered(cap, () => story.planStory(planReq()));
        expect(res).toBeInstanceOf(kind as ErrorConstructor);
        expect(costOf(res)?.costUsd).toBeCloseTo(costs(...Array.from({ length: paid }, (_, i) => i + 1)), 6);
        expect(costOf(res)?.costUsd).toBeCloseTo(spent, 6);
      }
    });

    it("for ideas and for a round of changes too", async () => {
      const two = three({ bigFriend: true });
      const ideas = scripted(two, new Bad("no connection"));
      const cards = await ideas.story.suggestStories(ideasReq());
      expect(cards.value.cards).toHaveLength(3);
      expect(cards.usage.costUsd).toBeCloseTo(costs(1), 6);
      const itGoat = change({ pages: [goat], samples: [{ page: 20, text: "They all looked at it." }] });
      const round = scripted(itGoat, change({}), change({}));
      const changed = await round.story.planStory(changeReq());
      expect(changed.value.changedPages).toEqual([9]);
      expect(changed.usage.costUsd).toBeCloseTo(costs(1, 2, 3), 6);
    });
  });

  it("points out a card whose trait or title another story has taken since, because no answer could mend that", async () => {
    const { story, sent } = scripted(good);
    const { value } = await story.planStory(planReq({ used: { titles: ["The door behind the ivy"], traits: ["noticing"], characters: [] } }));
    expect(sent).toHaveLength(1);
    expect(value.check.join(" ")).toMatch(/already has the trait Noticing.*already has this title.*Is one failed try enough/);
  });

  it("holds the approved moon outline to be fine, so the checks don't fight the kind of story the owner wants", () => {
    const moon = ThemeConfigSchema.parse(JSON.parse(fs.readFileSync("workshop/story-maker/phase-1/telling-the-moon-planned.json", "utf8")));
    const s = moon.starters![0];
    const req = planReq({ card: { ...chosen, title: s.title, summary: s.summary!, trait: s.trait! }, used: { titles: [], traits: [], characters: [] } });
    expect(outlineProblems(req, answerFor(moon))).toEqual([]);
    expect(outlineNotes(req, answerFor(moon))).toEqual([]);
  });

  it("is asked for with the idea, the card and every rule the owner corrected by hand", () => {
    const text = `${OUTLINE_SYSTEM_PROMPT}\n${storyPlanPrompt(planReq())}`;
    for (const part of [idea, chosen.title, chosen.plot, chosen.fun, "Grumbold; Pip", "exactly 20 pages"]) expect(text, part).toContain(part);
    const rules: RegExp[] = [
      /Page lines say "the child" and "a grown-up"/,
      /avoid "he", "she", "his" and "her" for the child/,
      /what happens without one/,
      /food, water, animals, heat, roads, heights, the dark or a child alone/,
      /Never sarcastic about anyone's feelings/,
      /say it with tenderness/,
      /what must not be told early and on which page it is learned/,
      /Do not give a reason for everything/,
      /Leave some things for the pictures/,
      /seen early, plainly, on its own page/,
      /Each opening page brings one new thing/,
      /The trouble comes before the child decides/,
      /its own small joke or turn/,
      /Never end on a vague "it"/,
      /The last page echoes the first/,
      /one failed try may be several small looks/,
      /which small one can go for little ones/,
      /contentRules hold safety and tone only/,
      /A relative belongs in familyParts, never in a page line/,
      /never name a real author/,
      /At most 40 words/,
    ];
    for (const rule of rules) expect(text).toMatch(rule);
    // A book with no grown-up from the family has a safe one outdoors too.
    expect(text).toMatch(/withoutGrownUp:.*indoors, a voice from a doorway or a pair of hands; outdoors, a grown-up a few steps behind or close by, seen from the back\. Never named, and never a parent/);
    expect(text).toMatch(/On a journey, one of the story's own characters \(a guide, a ranger\) may be that grown-up, who never solves the problem/);
    expect(text).toMatch(/No family for the child, in any word: no mother, father, parent/);
    expect(text).toMatch(/An animal in the story may have its own mother or father.*"the mother duck".*never "Mama"/);
    expect(text).toMatch(/with nothing to find out, say in check: "There is no secret in this story\."/);
    // The voice's guide has names from other books in its examples.
    expect(text).toMatch(/names and lines in its examples belong to other books: use none of them/);
  });

  it("keeps the stakes of the card, whatever feel the story began with", () => {
    const tide = { ...chosen, title: "Before the Tide Comes In", plot: "The child's boat has drifted to the far rocks, and the tide comes back before dark. The long kelp rope from page three turns out to reach. The child gets the boat home as the first wave arrives." };
    for (const feel of ["cozy", "adventure", "surprise"] as const) {
      const text = `${OUTLINE_SYSTEM_PROMPT}\n${storyPlanPrompt(planReq({ feel, card: tide, cardNote: "More adventurous, and funnier." }))}`;
      expect(text).toMatch(/THE STAKES: keep the ones the card has\. If it has no mission and no clock, add neither\. If it has them/);
      expect(text).toMatch(/is only the tone of the telling/);
      expect(text).toContain('THE NOTE that asked for this card: "More adventurous, and funnier."\nWhere it disagrees with the feel, follow the note.');
      expect(text).not.toMatch(/never gets a mission|This is a cozy story|It has a mission|No mission/);
    }
    for (const cardNote of [undefined, null, ""]) expect(storyPlanPrompt(planReq({ cardNote }))).not.toMatch(/THE NOTE/);
    // A round of changes keeps what the story has, and the feel it began with has no say in it.
    const round = storyChangePrompt(changeReq());
    expect(round).toMatch(/Keep the stakes the story has, unless the note asks for others/);
    expect(round).not.toMatch(/THE FEEL|cozy story|never gets a mission/);
  });
});

/* ---------- Rounds of changes ---------- */

const current = mockPlanStory(planReq()).theme;
const plan = current.starters![0].plan!;
const nothing: ChangeAnswer = {
  outOfReach: false, pages: [], samples: [], troublePage: 0, decidingPage: 0, notes: [], title: "", summary: "", idea: "", pitch: "", setting: "", supportingCast: [], storyBeats: [], contentRules: [], powerIdeas: "",
  familyParts: { grownUp: "", youngerChild: "", olderChild: "", withoutGrownUp: "" }, palette: [], mood: "", changed: "", check: [],
};
const change = (over: Partial<ChangeAnswer>): ChangeAnswer => ({ ...nothing, changed: "It is a goat now.", ...over });
const changeReq = (theme: ThemeConfig = current, note = "Make the hen a goat", earlierNotes: string[] = []) => ({ ...planReq(), change: { current: theme, note, earlierNotes } });
const goat = { page: 9, line: "They look behind the first gate. There is a very surprised goat." };
/** The same story with the starter, its plan or the theme edited by hand. */
const edited = (theme: Partial<ThemeConfig>, starter: object = {}, plans: object = {}): ThemeConfig => ({ ...current, ...theme, starters: [{ ...current.starters![0], ...starter, plan: { ...plan, ...plans } }, ...(theme.starters ?? []).slice(1)] });

describe("a round of changes", () => {
  it("changes the one page it was asked for, and not a letter of anything else", async () => {
    // A long dash and a double space typed by hand stay too: nobody asked about them.
    const typed = edited({ pitch: "A hill  at night \u2013 and one small light on it." });
    const before = JSON.stringify(typed);
    const { story, sent } = scripted(change({ pages: [goat], samples: [{ page: 9, text: "Behind the first gate, there was a goat. The goat was very surprised. So was {child}." }], check: ["Is a goat funnier than a hen?"] }));
    const { value } = await story.planStory(changeReq(typed));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ maxTokens: 32_000, effort: "medium", system: OUTLINE_SYSTEM_PROMPT });
    expect(value).toMatchObject({ changed: "It is a goat now.", changedPages: [9], changedSamples: [9], check: ["Is a goat funnier than a hen?"] });
    const after = value.theme.starters![0].plan!;
    expect(after.pages[8]).toBe(goat.line);
    // Put the old words back, and it is the very same file again.
    after.pages[8] = plan.pages[8];
    after.samples[1] = plan.samples[1];
    expect(JSON.stringify(value.theme)).toBe(before);
    expect(JSON.stringify(typed)).toBe(before);
    StoryVersionSchema.parse({ kind: "change", note: "x", ...value, at: new Date().toISOString() });
  });

  it("marks only what really differs, and says when a page's sample was left behind", async () => {
    const { story } = scripted(change({ pages: [goat, { page: 10, line: ` ${plan.pages[9]} ` }], samples: [plan.samples[0]] }));
    const { value } = await story.planStory(changeReq());
    expect(value.changedPages).toEqual([9]);
    expect(value.changedSamples).toEqual([]);
    expect(value.check).toEqual(["Page 9 changed and its sample page did not. Read the two together."]);
  });

  it("is sent back when nothing changed", async () => {
    const { story, sent } = scripted(change({}), change({ pages: [{ page: 9, line: plan.pages[8] }] }), change({ pages: [goat] }));
    const { value } = await story.planStory(changeReq());
    expect(sent).toHaveLength(3);
    expect(sent[1].content).toMatch(/Nothing changed/);
    expect(sent[2].content).toMatch(/Nothing changed/);
    expect(value.changedPages).toEqual([9]);
  });

  it("never touches what code decides, whatever the answer says", async () => {
    const { story } = scripted({ ...change({ pages: [goat] }), id: "x-y", voice: "classic", trait: "Courage", whimsy: 5, defaultStyle: "crayon", length: 12, licensed: true, houseOrder: 1 });
    const { theme } = (await story.planStory(changeReq())).value;
    expect(theme).toEqual({ ...current, starters: [{ ...current.starters![0], plan: { ...plan, pages: plan.pages.with(8, goat.line) } }] });
  });

  const wrong: Array<[string, Partial<ChangeAnswer>, RegExp]> = [
    ["a family word", { pages: [{ page: 9, line: "The child's big brother finds a goat." }] }, /"brother" names a family member/],
    ["a stand-in name from the admin's screen", { pages: [{ page: 9, line: "Theo finds a goat." }] }, /Theo is only a stand-in/],
    ["a protected name", { setting: "A quiet village where Pikachu lives." }, /"Pikachu" are also a trademarked name.*The line: "A quiet village where Pikachu lives\."/],
    ["a word no book can have", { familyParts: { ...nothing.familyParts, grownUp: "Cuts the pie with a big knife." } }, /"knife" can never be in a book.*"Cuts the pie with a big knife\."/],
    ["a page that isn't there", { pages: [{ page: 21, line: "The child sleeps." }] }, /Only pages 1 to 20 exist/],
    ["an empty page", { pages: [{ page: 9, line: " " }, { page: 10, line: "The child waits." }] }, /Every page keeps a line: write one for page 9/],
    ["the same page twice", { pages: [goat, { ...goat, line: "The child waits." }] }, /Return each page once/],
    ["a fourth sample", { samples: [{ page: 9, text: "A hen." }, { page: 12, text: "A bucket." }] }, /already 3 samples, for pages 1, 9, 20/],
    ["a sample over the voice's words", { samples: [{ page: 9, text: "word ".repeat(41) }] }, /Page 9 has 41 words/],
    ["another story's character", { supportingCast: [{ number: 2, name: "Pip", role: "a goat", look: "a small white goat" }] }, /Pip is already a character/],
    ["another story's title", { title: "Telling the Moon" }, /already called Telling the Moon/],
    ["a fifth note", { notes: [3, 4, 5].map((number) => ({ number, line: `Note number ${number}.` })) }, /There is room for 4 notes, and these are 5\. Join two/],
    ["a decision with no trouble before it", { decidingPage: 7, pages: [goat] }, /which page the trouble comes/],
    ["no word on what changed", { pages: [goat], changed: "" }, /Say in one sentence what changed/],
  ];
  it.each(wrong)("is sent back for %s", async (_what, bad, expected) => {
    const { story, sent } = scripted(change(bad), change({ pages: [goat] }));
    await story.planStory(changeReq());
    expect(sent).toHaveLength(2);
    expect(sent[1].content).toMatch(expected);
    expect(sent[0].content).not.toMatch(expected);
  });

  it("can change every other part the note needs, one item at a time", () => {
    const a = change({
      notes: [{ number: 2, line: "" }, { number: 3, line: "Keep word for word: \"Good night, goat.\"" }],
      storyBeats: [{ number: 4, line: "one gate and a goat" }],
      supportingCast: [{ number: 1, name: current.supportingCast[0].name, role: "", look: "a small old gardener in a yellow coat" }, { number: 2, name: "Clementina", role: "a goat", look: "a small white goat with one brown ear" }],
      familyParts: { ...nothing.familyParts, olderChild: "Tells the goat its name, and holds the bucket." },
      mood: "early morning light",
      troublePage: 6,
      decidingPage: 7,
    });
    expect(changeProblems({ used }, current, a)).toEqual([]);
    const { theme, changedPages } = mergeChange(current, a);
    ThemeConfigSchema.parse(theme);
    expect(changedPages).toEqual([]);
    expect(theme.starters![0].plan!.notes).toEqual([plan.notes[0], "Keep word for word: \"Good night, goat.\""]);
    expect(theme.storyBeats).toEqual(current.storyBeats.with(3, "one gate and a goat"));
    expect(theme.supportingCast).toEqual([{ ...current.supportingCast[0], look: "a small old gardener in a yellow coat" }, expect.objectContaining({ name: "Clementina" })]);
    expect(theme.familyParts).toEqual({ ...current.familyParts, olderChild: "Tells the goat its name, and holds the bucket." });
    expect(theme.artDirection).toEqual({ ...current.artDirection, mood: "early morning light" });
    expect(theme.starters![0].openingPages).toBe(7);
  });

  it("can move the sample in between to another page, and keeps the first and last", () => {
    const { theme, changedSamples, problems } = mergeChange(current, change({ samples: [{ page: 13, text: "Nobody said anything for a while." }] }));
    expect(problems).toEqual([]);
    expect(theme.starters![0].plan!.samples).toEqual([plan.samples[0], { page: 13, text: "Nobody said anything for a while." }, plan.samples[2]]);
    expect(changedSamples).toEqual([13]);
  });

  it("gives a new title to the story and to a theme that goes by it, and says so", async () => {
    const answer = change({ title: "the goat, at the gate" });
    const { story } = scripted(answer, answer);
    const { value } = await story.planStory(changeReq(current, "Give it a title with a goat in it"));
    expect(value.theme).toMatchObject({ id: current.id, name: "The goat at the gate" });
    expect(value.theme.starters![0]).toMatchObject({ id: current.starters![0].id, title: "The goat at the gate", summary: chosen.summary });
    expect(value.alsoChanged).toEqual([`The title changed: "${chosen.title}" is now "The goat at the gate".`]);
    expect(value.check).toEqual([]);
    // A name the admin gave the theme by hand stays.
    expect(mergeChange(edited({ name: "My goat book" }), answer).theme.name).toBe("My goat book");
  });

  describe("says everything else it moved, found by comparing the two stories", () => {
    it("when a goat arrives and a rule, the secret and a character go without a word", async () => {
      const answer = change({
        pages: [goat],
        samples: [{ page: 9, text: "Behind the first gate, there was a goat. So was {child}." }],
        contentRules: [{ number: 2, line: "" }],
        notes: [{ number: 1, line: "" }],
        supportingCast: [{ number: 1, name: "Captain Wick", role: "the keeper of the boats", look: "a tall sailor in a yellow hat" }],
        setting: "A noisy harbour full of boats, at the edge of the morning.",
        familyParts: { ...nothing.familyParts, grownUp: "Carries the lunch, and hums the whole way." },
        troublePage: 6,
        decidingPage: 7,
        changed: "Page 9 has a goat now.",
      });
      const { story, sent } = scripted(answer, answer);
      const { value } = await story.planStory(changeReq());
      const said = value.alsoChanged.join("\n");
      for (const line of [
        'A story rule was taken out: "the child never goes out alone in the evening".',
        `A note was taken out: "${plan.notes[0]}"`,
        `The character ${current.supportingCast[0].name} was taken out (the gardener on the hill).`,
        'The character Captain Wick is new: "the keeper of the boats".',
        "The child decides on page 7 now, not page 8.",
      ]) expect(value.alsoChanged, line).toContain(line);
      expect(said).toMatch(/The setting changed: ".*village.*" is now ".*harbour.*"\./);
      expect(said).toMatch(/The family part for a grown-up changed: "Comes along.*" is now "Carries the lunch, and hums the whole way"\./);
      expect(value.alsoChanged).toHaveLength(7);
      // The secret was asked for once more, and it is hers to check now that it is gone.
      expect(sent).toHaveLength(2);
      expect(sent[1].content).toMatch(/The note that keeps the secret is gone: "Never say who lights the lantern before page 17\."/);
      expect(value.check[0]).toMatch(/The note that kept the secret was taken out/);
      StoryVersionSchema.parse({ kind: "change", note: "x", ...value, at: new Date().toISOString() });
    });

    /** One change to every part an answer can touch, and the line it must leave. */
    const parts: Array<[keyof ChangeAnswer, Partial<ChangeAnswer>, RegExp]> = [
      ["title", { title: "The Goat at the Gate" }, /^The title changed: "The Door Behind the Ivy" is now "The Goat at the Gate"\.$/],
      ["summary", { summary: chosen.summary.replace("very small door", "goat") }, /^The summary on the story card changed: "very small door" is now "goat"\.$/],
      ["idea", { idea: `${current.starters![0].idea} The goat stays.` }, /^The idea has new words: "The goat stays"\.$/],
      ["pitch", { pitch: current.pitch.replace(" very small", "") }, /^The pitch lost these words: "very small"\.$/],
      ["setting", { setting: current.setting.replace("round hill", "steep hill") }, /^The setting changed: "round" is now "steep"\.$/],
      ["powerIdeas", { powerIdeas: "The child's favorite snack can be what the goat eats." }, /^The special-talent idea changed: /],
      ["mood", { mood: "early morning light, a round green hill, gentle comedy" }, /^The mood of the pictures changed: "soft evening" is now "early morning"\.$/],
      ["palette", { palette: ["#2F3B5C", "ffffff"] }, /^The colors changed: "#2F3B5C, #E8E2C8, #C9A23A, #6B7F5E" is now "#2F3B5C, #ffffff"\.$/],
      ["notes", { notes: [{ number: 3, line: "Keep the goat's name out of it." }] }, /^A note is new: "Keep the goat's name out of it\."$/],
      ["contentRules", { contentRules: [{ number: 1, line: "the dark is cozy, and always a little funny" }] }, /^A story rule changed: "the dark is cozy, never frightening" is now "the dark is cozy, and always a little funny"\.$/],
      ["storyBeats", { storyBeats: [{ number: 5, line: "" }] }, /^A story beat was taken out: "one small wink"\.$/],
      ["supportingCast", { supportingCast: [{ number: 1, ...current.supportingCast[0], look: "a small old gardener in a yellow coat and round spectacles" }] }, /^How Old Tansy Ivy looks changed: "patched green" is now "yellow"\.$/],
      ["familyParts", { familyParts: { ...nothing.familyParts, olderChild: "Reads the signs on the gates, and holds the goat." } }, /^The family part for an older child changed: "bucket" is now "goat"\.$/],
      ["decidingPage", { troublePage: 5, decidingPage: 6 }, /^The child decides on page 6 now, not page 8\.$/],
    ];
    it.each(parts)("%s", async (_field, over, expected) => {
      const { story } = scripted(change(over), change(over));
      const { value } = await story.planStory(changeReq());
      expect(value.alsoChanged).toEqual([expect.stringMatching(expected)]);
      expect(value.changedPages).toEqual([]);
    });

    it("covers every field an answer has, apart from the marked pages and what the answer says about itself", () => {
      const marked = ["pages", "samples", "troublePage", "outOfReach", "changed", "check"];
      expect(parts.map(([field]) => field).sort()).toEqual(Object.keys(ChangeAnswerSchema.shape).filter((k) => !marked.includes(k)).sort());
    });

    it("tells a character under a new name from somebody else, and a new part from a changed one", () => {
      const cast = [{ ...current.supportingCast[0], name: "Clementina" }];
      expect(alsoChanged(current, { ...current, supportingCast: cast })).toEqual([`The character ${current.supportingCast[0].name} is now called Clementina.`]);
      expect(alsoChanged({ ...current, familyParts: undefined }, { ...current, familyParts: { grownUp: "Carries the lunch." } })).toEqual(['The family part for a grown-up is new: "Carries the lunch."']);
      expect(alsoChanged(current, { ...current, contentRules: [...current.contentRules].reverse() })).toEqual(["A story rule moved to another place in the list."]);
      expect(alsoChanged(current, structuredClone(current))).toEqual([]);
    });

    it("always fits in a stored version, however much moved", () => {
      const fill = (n: number, i: number) => `${i} ${`w${i}x `.repeat(n)}`.slice(0, n - 1) + ".";
      const full = (from: number): ThemeConfig => ({
        ...edited({}, { title: fill(60, from), summary: fill(200, from), idea: fill(600, from), openingPages: from }, { notes: [1, 2, 3, 4].map((i) => fill(160, from * 100 + i)) }),
        pitch: fill(400, from), setting: fill(400, from), powerIdeas: fill(300, from),
        contentRules: Array.from({ length: 12 }, (_, i) => fill(160, from * 100 + i)),
        storyBeats: Array.from({ length: 12 }, (_, i) => fill(80, from * 100 + i)),
        supportingCast: Array.from({ length: 6 }, (_, i) => ({ name: fill(60, from * 100 + i), role: fill(80, from * 100 + i), look: fill(240, from * 100 + i) })),
        familyParts: { grownUp: fill(220, from), youngerChild: fill(220, from), olderChild: fill(220, from), withoutGrownUp: fill(220, from) },
      });
      const lines = alsoChanged(full(2), full(3));
      expect(lines).toHaveLength(40);
      expect(lines.at(-1)).toMatch(/^And \d+ more\./);
      StoryVersionSchema.parse({ kind: "change", note: "x", changed: "x", alsoChanged: lines, theme: current, at: "now" });
    });
  });

  describe('for "give it one more page"', () => {
    // Pages 10 and 11 become one, everything after them moves up, and the end has two pages.
    const roomy = [...plan.pages.slice(0, 9), "They look behind the second gate. There is a bucket, and the path splits in two.", ...plan.pages.slice(11, 19), plan.pages[19], "The child and the lantern say good night."];
    const lines = roomy.flatMap((line, i) => (line === plan.pages[i] ? [] : [{ page: i + 1, line }]));

    it("keeps 20 pages, and moves what belongs to a line along with it", () => {
      const at13 = edited({}, {}, { samples: [plan.samples[0], { page: 13, text: "Nobody said anything for a while." }, plan.samples[2]], notes: [plan.notes[0], "Pages 9 to 13 are one search. Page 4 is a joke."] });
      const a = change({ pages: lines, samples: [{ page: 20, text: "\"Good night,\" said {child}. The lantern winked." }] });
      expect(changeProblems({ used }, at13, a)).toEqual([]);
      const { theme, changedSamples } = mergeChange(at13, a);
      const after = theme.starters![0].plan!;
      expect(after.pages).toEqual(roomy);
      expect(after.pages).toHaveLength(20);
      expect(after.samples.map((s) => s.page)).toEqual([1, 12, 20]);
      expect(after.samples[1].text).toBe("Nobody said anything for a while.");
      expect(changedSamples).toEqual([12, 20]);
      expect(after.notes).toEqual(["Never say who lights the lantern before page 16.", "Pages 9 to 12 are one search. Page 4 is a joke."]);
      expect(theme.starters![0].openingPages).toBe(8);
      expect(changeNotes(at13, a)).toEqual([]);
      // What the answer says itself comes first.
      const own = mergeChange(at13, { ...a, samples: [{ page: 11, text: "" }], notes: [{ number: 1, line: "Secret until page 15: who lights the lantern." }] }).theme.starters![0].plan!;
      expect(own.samples.map((s) => [s.page, s.text])).toEqual([[1, plan.samples[0].text], [11, "Nobody said anything for a while."], [20, plan.samples[2].text]]);
      expect(own.notes[0]).toBe("Secret until page 15: who lights the lantern.");
    });

    it("moves a run of pages in a note as one, whatever changed places inside it", () => {
      const note = (line: string) => edited({}, {}, { notes: [line] });
      const swapped = (order: Record<number, number>) => change({ pages: Object.entries(order).map(([to, from]) => ({ page: Number(to), line: plan.pages[from - 1] })) });
      const notesAfter = (line: string, order: Record<number, number>) => {
        const { theme, check } = mergeChange(note(line), swapped(order));
        return [theme.starters![0].plan!.notes[0], ...check];
      };
      const search = "Pages 9 to 13 are one search and count as one failed try.";
      // The last look comes first, or two looks change places: it is still the same five pages.
      expect(notesAfter(search, { 9: 13, 10: 9, 11: 10, 12: 11, 13: 12 })).toEqual([search]);
      expect(notesAfter(search, { 9: 10, 10: 9 })).toEqual([search]);
      expect(notesAfter(search, { 12: 13, 13: 12 })).toEqual([search]);
      // The whole run a page earlier, written with a hyphen too.
      const earlier = { 8: 9, 9: 10, 10: 11, 11: 12, 12: 13, 13: 8 };
      expect(notesAfter("Pages 9-13 are one search, and page 8 comes before them.", earlier)).toEqual(["Pages 8-12 are one search, and page 13 comes before them."]);
      // One of them goes to the end of the book: no two numbers say it, so the admin is asked to look.
      expect(notesAfter(search, { 11: 18, 18: 11 })).toEqual([search, "Some pages moved. Read the note about pages 9 to 13 again."]);
      expect(changeOf(note(search), { ...swapped({ 11: 18, 18: 11 }), changed: "Page 11 is later now." }).check).toContain("Some pages moved. Read the note about pages 9 to 13 again.");
    });

    it("moves the page where the child decides too, and never past page 8", () => {
      const shift = (from: number, to: number) => {
        const pages = [...plan.pages];
        const [line] = pages.splice(from - 1, 1, );
        pages.splice(to - 1, 0, line);
        return pages.flatMap((l, i) => (l === plan.pages[i] ? [] : [{ page: i + 1, line: l }]));
      };
      // Page 2 goes to page 12, so page 8 is page 7 now.
      const earlier = change({ pages: shift(2, 12) });
      expect(changeProblems({ used }, current, earlier)).toEqual([]);
      expect(mergeChange(current, earlier).theme.starters![0].openingPages).toBe(7);
      // Page 12 goes to page 2, so page 8 is page 9 now: too late.
      expect(changeProblems({ used }, current, change({ pages: shift(12, 2) }))).toEqual(["The child decides on page 9. Bring that to a page from 2 to 8, and set decidingPage to it."]);
    });
  });

  it("can put the story card right when a change has made it untrue", () => {
    const a = change({ pages: [goat], summary: "There is a very small goat behind the garden wall, and your child hears it knocking.", pitch: "The child hears a goat knocking on a very small door." });
    expect(changeProblems({ used }, current, a)).toEqual([]);
    expect(mergeChange(current, a).theme).toMatchObject({ pitch: "The child hears a goat knocking on a very small door.", starters: [{ summary: "There is a very small goat behind the garden wall, and your child hears it knocking.", title: chosen.title }] });
  });

  it("lets a character who is truly called Theo stay in a story edited by hand, and never makes up one", () => {
    const bear = { name: "Theo", role: "a sleepy bear", look: "a round brown bear in a blue scarf" };
    const hand = { ...current, supportingCast: [bear] };
    expect(changeProblems({ used }, hand, change({ pages: [{ page: 9, line: "Theo snores behind the first gate." }] }))).toEqual([]);
    expect(changeProblems({ used }, current, change({ supportingCast: [{ number: 2, ...bear }] })).join()).toMatch(/Theo is only a stand-in/);
  });

  it("only asks again about a sample it wrote itself", () => {
    const old = edited({}, {}, { samples: [plan.samples[0], { page: 20, text: "And that was it." }] });
    expect(changeNotes(old, change({ pages: [goat] }))).toEqual([]);
    expect(changeNotes(old, change({ samples: [{ page: 20, text: "They all looked at it." }] })).join()).toMatch(/ends on the word "it"/);
    // One a word too long is asked about once as well, and nothing more.
    expect(changeProblems({ used }, current, change({ samples: [{ page: 9, text: "word ".repeat(41) }] }))).toEqual([]);
    expect(changeNotes(current, change({ samples: [{ page: 9, text: "word ".repeat(41) }] })).join()).toMatch(/Page 9 has 41 words/);
  });

  describe("to a story edited by hand", () => {
    it("works with fewer samples, no notes, other starters, missing family parts and faults of its own", async () => {
      const extra = { id: "extra", title: "Extra", idea: "Another idea the admin added by hand." };
      // A sample over the voice's words, and a line with a long dash, both typed by the admin.
      const long = { page: 9, text: "word ".repeat(45) };
      const dashed = "The child waits \u2013 and waits.";
      const pages = plan.pages.with(2, "Mama guesses a king, and Theo guesses a bear.").with(3, dashed);
      const hand: ThemeConfig = { ...edited({ artDirection: { ...current.artDirection, defaultStyle: "crayon" } }, {}, { samples: [long], notes: [], pages }) };
      delete hand.familyParts;
      delete hand.powerIdeas;
      delete hand.starters![0].summary;
      hand.starters!.push(extra);
      const { story, sent } = scripted(change({ pages: [goat, { page: 4, line: dashed }], samples: [{ page: 20, text: "Good night, goat." }] }));
      const { value } = await story.planStory(changeReq(hand));
      // The old faults are the admin's own: the writer isn't asked, again and again, to mend them.
      expect(sent).toHaveLength(1);
      expect(sent[0].content).toContain("Mama guesses a king");
      const { theme } = value;
      expect(theme.starters![1]).toEqual(extra);
      expect(theme.starters![0].plan!.pages).toEqual(pages.with(8, goat.line));
      expect(value.changedPages).toEqual([9]);
      expect(theme.starters![0].plan!.samples).toEqual([long, { page: 20, text: "Good night, goat." }]);
      expect(theme.artDirection.defaultStyle).toBe("crayon");
      // Nothing it never had turns up, not even empty.
      expect(Object.keys(theme)).toEqual(Object.keys(hand));
      expect(Object.keys(theme.starters![0])).toEqual(Object.keys(hand.starters![0]));
      ThemeConfigSchema.parse(theme);
      // A new fault of the same kind is still sent back.
      expect(changeProblems({ used }, hand, change({ pages: [{ page: 4, line: "Mama guesses a goat." }] })).join(" ")).toMatch(/Mama guesses a goat/);
    });

    it("works with a plan of another length", () => {
      const twelve = edited({}, { openingPages: undefined }, { pages: plan.pages.slice(0, 12), samples: [] });
      expect(changeProblems({ used }, twelve, change({ pages: [{ page: 12, line: "The child sleeps." }] }))).toEqual([]);
      expect(changeProblems({ used }, twelve, change({ pages: [{ page: 13, line: "The child sleeps." }] })).join()).toMatch(/Only pages 1 to 12 exist/);
      expect(storyChangePrompt(changeReq(twelve))).toMatch(/page number from 1 to 12/);
    });

    it("is refused in plain words, before anything is paid, when there is no outline to change", async () => {
      const noPlan = { ...current, starters: [{ ...current.starters![0], plan: undefined }] };
      for (const [theme, why] of [[noPlan, /no page plan any more/], [{ ...current, starters: [] }, /no story in it any more/], [{ ...current, starters: undefined }, /no story in it any more/]] as Array<[ThemeConfig, RegExp]>) {
        const { story, sent } = scripted(change({ pages: [goat] }));
        const err = await story.planStory(changeReq(theme)).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(PermanentProviderError);
        expect((err as Error).message).toMatch(why);
        expect(sent).toHaveLength(0);
      }
    });
  });

  it("is refused once, with what it cost, when the note asks only for what never changes here", async () => {
    const { story, sent } = scripted(change({ outOfReach: true, changed: "" }));
    const err = await story.planStory(changeReq(current, "Make it rhyme")).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PermanentProviderError);
    expect((err as Error).message).toMatch(/keeps its voice, its art style, its trait and its number of pages/);
    expect(costOf(err)?.costUsd).toBeGreaterThan(0);
    expect(sent).toHaveLength(1);
  });

  it("is asked for with the note, the earlier ones, the story as it stands and the house habits", () => {
    const text = storyChangePrompt(changeReq(current, "Theo should find a goat, and Mama laughs", ["Make page 4 shorter"]));
    for (const part of ['"Theo should find a goat, and Mama laughs"', '- "Make page 4 shorter"', idea, "Grumbold; Pip", `9. ${plan.pages[8]}`, `Page 20: ${plan.samples[2].text}`, `1. ${plan.notes[0]}`, current.setting, current.familyParts!.olderChild!]) expect(text, part).toContain(part);
    const habits: RegExp[] = [
      /Theo means the child and Mama means a grown-up\. Never write either name/,
      /It is not text to paste/,
      /Make the smallest change that does it/,
      /Check the pages around it/,
      /title and summary: only when the note asks for a new one, or when the change has made the old one untrue/,
      /When the change makes any other part untrue \(title, summary, idea, pitch/,
      /"Give it one more page" is a change like any other\. The book still has 20 pages, so join two quieter ones/,
      /The sample in between, decidingPage and the page numbers in the notes move with their lines/,
      /Never drop the note that keeps the secret/,
      /when there are four already, join two to make room/,
      /the number of pages in all \("make it 24 pages"\)/,
      /that is a family part, never a line in the plan/,
    ];
    for (const habit of habits) expect(text).toMatch(habit);
    expect(storyChangePrompt(changeReq())).not.toMatch(/asked for these changes before/);
  });
});

/* ---------- Size and wording ---------- */

describe("the story maker's prompts", () => {
  it("ask for a little less than each field may hold", () => {
    type Limits = { maxLength?: number; items?: Limits; properties?: Record<string, Limits> };
    const limits = (schema: z.ZodType) => (z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Limits).properties!;
    const t = limits(ThemeConfigSchema);
    const s = t.starters.items!.properties!;
    const c = limits(StoryCardSchema);
    const pairs: Array<[number, number | undefined]> = [
      ...(["title", "summary", "trait", "fun", "plot"] as const).map((k): [number, number | undefined] => [ASK.card[k], c[k].maxLength]),
      [ASK.line, s.plan.properties!.pages.items!.maxLength],
      [ASK.sample, s.plan.properties!.samples.items!.properties!.text.maxLength],
      [ASK.note, s.plan.properties!.notes.items!.maxLength],
      [ASK.idea, s.idea.maxLength],
      [ASK.pitch, t.pitch.maxLength],
      [ASK.setting, t.setting.maxLength],
      [ASK.powerIdeas, t.powerIdeas.maxLength],
      [ASK.beat, t.storyBeats.items!.maxLength],
      [ASK.rule, t.contentRules.items!.maxLength],
      [ASK.part, t.familyParts.properties!.grownUp.maxLength],
      [ASK.role, t.supportingCast.items!.properties!.role.maxLength],
      [ASK.look, t.supportingCast.items!.properties!.look.maxLength],
      [ASK.mood, t.artDirection.properties!.mood.maxLength],
      [ASK.genre, t.genre.maxLength],
    ];
    for (const [ask, most] of pairs) {
      expect(ask).toBeLessThan(most!);
      expect(ask).toBeGreaterThan(most! * 0.6);
    }
  });

  it("stay inside the input the cost ceiling is priced for, with everything as long as it can be", () => {
    // About 4 characters to a token in plain English.
    const tokens = (...texts: string[]) => texts.join("").length / 4;
    const fill = (n: number) => "a long word ".repeat(Math.ceil(n / 12)).slice(0, n - 1) + ".";
    const everyone: UsedInStories = { titles: Array.from({ length: 30 }, () => fill(35)), traits: Array.from({ length: 30 }, () => fill(14)), characters: Array.from({ length: 60 }, () => fill(14)) };
    const big: StoryCard = { title: fill(60), summary: fill(200), trait: fill(24), whimsy: 5, fun: fill(160), plot: fill(800) };
    const ideas = ideasReq({ idea: fill(IDEA_MAX), note: fill(NOTE_MAX), shown: Array.from({ length: 6 }, () => big), used: everyone });
    expect(tokens(STORY_IDEAS_SYSTEM_PROMPT, storyIdeasPrompt(ideas))).toBeLessThan(INPUT_TOKENS.suggestStories);
    const longest: ThemeConfig = {
      ...edited({}, { idea: fill(600) }, { pages: Array.from({ length: 24 }, () => fill(200)), samples: [1, 9, 20].map((page) => ({ page, text: fill(400) })), notes: Array.from({ length: 4 }, () => fill(160)) }),
      pitch: fill(400), setting: fill(400), powerIdeas: fill(300),
      supportingCast: Array.from({ length: 6 }, () => ({ name: fill(60), role: fill(80), look: fill(240) })),
      storyBeats: Array.from({ length: 12 }, () => fill(80)),
      contentRules: Array.from({ length: 12 }, () => fill(160)),
      familyParts: { grownUp: fill(220), youngerChild: fill(220), olderChild: fill(220), withoutGrownUp: fill(220) },
    };
    const req = { ...planReq({ idea: fill(IDEA_MAX), used: everyone, card: big }), change: { current: longest, note: fill(NOTE_MAX), earlierNotes: Array.from({ length: 30 }, () => fill(NOTE_MAX)) } };
    expect(tokens(OUTLINE_SYSTEM_PROMPT, storyPlanPrompt(req))).toBeLessThan(INPUT_TOKENS.planStory);
    expect(tokens(OUTLINE_SYSTEM_PROMPT, storyChangePrompt(req))).toBeLessThan(INPUT_TOKENS.planStory);
    // A new try carries the last answer too when there is room for it. There always is for an outline, the longest there can be included.
    const { plan: longPlan } = longest.starters![0];
    const outline = answerFor({ ...longest, starters: [{ ...longest.starters![0], openingPages: 8, plan: { ...longPlan!, pages: longPlan!.pages.slice(0, 20) } }] });
    for (const prompt of [storyPlanPrompt(req, ["x"], outline), storyChangePrompt(req, ["x"], outline)]) {
      expect(prompt).toContain("YOUR LAST ANSWER");
      expect(tokens(OUTLINE_SYSTEM_PROMPT, prompt)).toBeLessThanOrEqual(INPUT_TOKENS.planStory);
    }
    // For ideas there is with everything as it usually is, and with everything as long as it can be the answer stays home.
    const answer = (c: StoryCard) => ({ cards: [1, 2, 3].map(() => ({ ...c, angle: fill(150), bigFriend: false, buildsOn: "" })) });
    const usual = StoryCardSchema.parse(card());
    const usually = { ...ideas, idea: fill(400), note: fill(150), shown: Array.from({ length: 6 }, () => ({ ...usual, plot: fill(600) })) };
    expect(storyIdeasPrompt(usually, ["x"], answer({ ...usual, plot: fill(600) }))).toContain("YOUR LAST ANSWER");
    const full = storyIdeasPrompt(ideas, ["x"], answer(big));
    expect(full).toMatch(/Your previous answer had these problems/);
    expect(tokens(STORY_IDEAS_SYSTEM_PROMPT, full)).toBeLessThan(INPUT_TOKENS.suggestStories);
    expect(MAX_TOKENS).toMatchObject({ suggestStories: 8_000, planStory: 32_000 });
    expect(INPUT_TOKENS).toMatchObject({ suggestStories: 6_000, planStory: 15_000 });
  });

  it("name the words a gentle story might reach for that would keep it from being saved", () => {
    for (const word of NEVER) expect(alwaysBlockedIn(word)).toEqual([word]);
    for (const text of [STORY_IDEAS_SYSTEM_PROMPT, OUTLINE_SYSTEM_PROMPT]) expect(text).toContain(`No book can have the words ${NEVER.join(", ")}`);
  });

  it("have no long dashes, since the writer copies what it reads", () => {
    for (const text of [STORY_IDEAS_SYSTEM_PROMPT, OUTLINE_SYSTEM_PROMPT, storyIdeasPrompt(ideasReq()), storyPlanPrompt(planReq()), storyChangePrompt(changeReq())]) expect(text).not.toMatch(/[\u2013\u2014]/);
  });

  it("give a story a short name from its title, whatever the title holds", () => {
    expect(titleSlug("Zoë's Très Long Night")).toBe("zoes-tres-long-night");
    expect(titleSlug("月")).toBe("story");
    expect(titleSlug(`${"a".repeat(49)} b`)).toBe("a".repeat(49));
  });
});
