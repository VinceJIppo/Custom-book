import { audienceText } from "@/lib/books/audience";
import { EDITOR_SYSTEM_PROMPT, STORY_JUDGE_VERSION, blindReadPrompt, blindReaderSystemPrompt, editorPrompt, editorSystemPrompt, setupPrompt } from "@/lib/providers/anthropic/storyPrompts";
import { describe, expect, it } from "vitest";
import { budgetProblems, budgetText, storyBudget } from "@/lib/books/budget";
import { applySetup, setupProblems } from "@/lib/books/setup";
import { approvedPlan, outlinePrompt, manuscriptPrompt, STORY_SYSTEM_PROMPT } from "@/lib/providers/anthropic/storyPrompts";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { AnthropicStoryProvider, helperProblems, madeUpCharacters } from "@/lib/providers/anthropic/story";
import type { StorySetup } from "@/lib/schemas/story";
import { sampleChild, sampleOptions, superhero } from "./helpers";

const ctx = { child: sampleChild, theme: superhero(), options: { ...sampleOptions, length: 12 as const, voice: "classic" as const } };

describe("named made-up characters", () => {
  const cast = [
    { id: "sib", kind: "child" as const, name: "Oliver", age: 3, pronouns: "he" as const, relationship: "sibling" },
    { id: "mom", kind: "grownup" as const, name: "Bina", nickname: "Mama", pronouns: "she" as const, relationship: "Mom" },
  ];
  const guide = (...names: string[]) => ({ characters: names.map((name) => ({ name, species: "someone", look: "as drawn" })) });

  it("counts only characters who are not the hero or a real person", () => {
    const toddler = { ...ctx, cast, options: { ...ctx.options, length: 16 as const, readingLevel: "2-4" as const } };
    expect(madeUpCharacters(guide("Teddy", "Oliver", "Mama (Bina)", "Luma", "Clementine", "Pipkin"), toddler)).toEqual(["Luma", "Clementine", "Pipkin"]);
    const problems = helperProblems(guide("Teddy", "Oliver", "Mama", "Luma", "Clementine", "Pipkin"), toddler);
    expect(problems[0]).toMatch(/names 3 made-up characters \(Luma, Clementine, Pipkin\), but the story budget allows at most 1/);
    expect(problems[0]).toMatch(/no cameos/);
    expect(helperProblems(guide("Teddy", "Mama", "Luma"), toddler)).toEqual([]);
    const older = { ...ctx, cast, options: { ...ctx.options, length: 16 as const, readingLevel: "4-6" as const } };
    expect(helperProblems(guide("Teddy", "Oliver", "Luma", "Pipkin"), older)).toEqual([]);
  });

  it("a real parent listed by what the words call them is not a made-up character", () => {
    const family = [
      { id: "mom", kind: "grownup" as const, name: "Rita", pronouns: "she" as const, relationship: "Mom" },
      { id: "dad", kind: "grownup" as const, name: "Sam", pronouns: "he" as const, relationship: "Dad" },
    ];
    expect(madeUpCharacters(guide("Teddy", "Mom", "Dad", "Luma"), { ...ctx, cast: family })).toEqual(["Luma"]);
  });
});

describe("story budget", () => {
  it("fits fewer characters and tries into shorter books", () => {
    expect(storyBudget(12)).toEqual({ helpers: 2, realParts: 2, attempts: [1, 1] });
    expect(storyBudget(24).attempts).toEqual([2, 3]);
    // Every new book is 20 pages: one or two tries, so a base story built on one try never needs a made-up second.
    expect(storyBudget(20)).toEqual({ helpers: 3, realParts: 3, attempts: [1, 2] });
    expect(budgetProblems(1, 20)).toEqual([]);
    expect(storyBudget(20, "6-8").attempts).toEqual([2, 2]);
    expect(storyBudget(20, "2-4").attempts).toEqual([1, 1]);
    expect(budgetProblems(1, 12)).toEqual([]);
    expect(budgetProblems(3, 12)[0]).toMatch(/Plan 1 failed try for a 12-page book \(you planned 3\)/);
    expect(budgetText(16)).toMatch(/Theme characters are optional/);
  });

  it("the planner writes a kid summary first, and the writer must show every sentence of it", async () => {
    expect(outlinePrompt(ctx)).toMatch(/kidSummary: first, the whole story in five to seven very short sentences/);
    expect(outlinePrompt(ctx)).toMatch(/STORY BUDGET for 12 pages/);
    const outline = { ...(await new MockStoryProvider().generateOutline(ctx)).value, kidSummary: ["Nell loves the ducks.", "But Dot is stuck."] };
    expect(manuscriptPrompt(ctx, outline)).toMatch(/Every sentence of kidSummary must happen clearly in the words/);
    expect(STORY_SYSTEM_PROMPT).toMatch(/Silly worlds still make sense/);
    expect(STORY_SYSTEM_PROMPT).toMatch(/What "makes sense" looks like/);
  });
});

describe("the setup agent re-plans every page", () => {
  it("uses its full page plan, so the opening and adventure aren't stitched together", async () => {
    const spine = (await new MockStoryProvider().generateOutline(ctx)).value;
    const beat = (n: number, summary: string) => ({ pageNumber: n, beat: `B${n}`, summary, causeFromPrevious: n > 1 ? "so" : "", characters: ["Teddy"], visualState: "" });
    const opening = [beat(1, "Teddy at home."), beat(2, "The bell stops."), beat(3, "Teddy decides to help.")];
    const pages = [...opening, ...Array.from({ length: 9 }, (_, i) => beat(i + 4, `Adventure ${i + 4}`))];
    const setup: StorySetup = { homeWorld: "Home above the bakery.", heroWant: "Loves the bell.", innerNeed: "", incitingIncident: "One day the bell stops.", whyItMatters: "No bell, no party.", whyTheHero: "Only Teddy knows the secret.", decision: "Teddy says he'll fix it.", journeyStartsOnPage: 4, plants: [], openingPages: opening, pages };
    expect(setupProblems(setup, 12)).toEqual([]);
    const merged = applySetup(spine, setup);
    expect(merged.pages.map((p) => p.summary)).toEqual(pages.map((p) => p.summary));
    // A full plan with a missing page, or an opening that differs from openingPages, is sent back.
    expect(setupProblems({ ...setup, pages: pages.slice(0, 11) }, 12).join(" ")).toMatch(/every page, 1 to 12/);
    expect(setupProblems({ ...setup, pages: [beat(1, "Something else."), ...pages.slice(1)] }, 12).join(" ")).toMatch(/must be the same as openingPages/);
  });
});

describe("age-aware stories", () => {
  it("toddler books are simpler and older books carry a second try", () => {
    expect(storyBudget(16, "2-4")).toEqual({ helpers: 1, realParts: 1, attempts: [1, 1] });
    expect(storyBudget(16, "4-6")).toEqual({ helpers: 2, realParts: 2, attempts: [1, 2] });
    expect(storyBudget(16, "6-8")).toEqual({ helpers: 2, realParts: 2, attempts: [2, 2] });
    expect(storyBudget(24, "6-8").attempts).toEqual([2, 3]);
    expect(budgetText(16, "2-4")).toMatch(/exactly 1 failed try/);
  });

  it("the checks imagine the book's own listener", () => {
    expect(editorSystemPrompt("2-4")).toMatch(/a three-year-old listener/);
    expect(editorSystemPrompt("2-4")).not.toMatch(/five-year-old/);
    expect(editorSystemPrompt("6-8")).toMatch(/Can a seven-year-old retell it/);
    expect(blindReaderSystemPrompt("6-8")).toMatch(/a bright seven-year-old's grown-up/);
    expect(editorSystemPrompt("4-6")).toBe(EDITOR_SYSTEM_PROMPT);
    expect(audienceText("2-4")).toMatch(/three-year-old/);
    expect(audienceText("2-4")).toMatch(/Repetition/);
  });
});

describe("the plan follows the story budget", () => {
  const at = (length: 12 | 16 | 20 | 24, readingLevel: "2-4" | "4-6" | "6-8") => ({ ...ctx, options: { ...ctx.options, length, readingLevel } });

  it("asks for the budget's own number of failed tries, never two or three", () => {
    expect(outlinePrompt(at(16, "2-4"))).toContain("attempts: exactly 1 try that fails (the story budget's number)");
    expect(outlinePrompt(at(16, "4-6"))).toContain("attempts: 1 or 2 tries that fail");
    expect(outlinePrompt(at(16, "6-8"))).toContain("attempts: exactly 2 tries that fail");
    expect(outlinePrompt(at(24, "4-6"))).toContain("attempts: 2 or 3 tries that fail");
    expect(outlinePrompt(at(16, "4-6"))).not.toMatch(/two or three tries/);
    expect(outlinePrompt(at(16, "4-6"))).toMatch(/Do not list the try that works/);
  });

  it("a story may set its own number of failed tries, and everything agrees on it; the youngest still get one", () => {
    const plan = { pages: Array.from({ length: 20 }, (_, i) => `The child does thing ${i + 1}.`), samples: [], notes: [] };
    for (const tries of [1, 2, 3]) {
      const theme = { ...superhero(), starters: [{ id: "seat", title: "The Seat", idea: "One try to be noticed, and then the seat is found where nobody looked.", tries, plan }] };
      for (const level of ["2-4", "4-6", "6-8"] as const) {
        const c = { ...at(20, level), theme, options: { ...at(20, level).options, starterId: "seat" } };
        const n = level === "2-4" ? 1 : tries;
        expect(storyBudget(20, level, tries).attempts, level).toEqual([n, n]);
        expect(budgetProblems(n, 20, level, tries)).toEqual([]);
        expect(budgetProblems(n + 1, 20, level, tries)).toHaveLength(1);
        expect(budgetText(20, level, tries)).toContain(`exactly ${n} failed ${n === 1 ? "try" : "tries"}`);
        const prompt = outlinePrompt(c);
        expect(prompt).toContain(`- exactly ${n} failed`);
        expect(prompt).toContain(`attempts: exactly ${n} `);
        expect(approvedPlan(c, "write")).toContain(`counts the failed tries: exactly ${n}.`);
        if (level === "6-8") expect(audienceText(level, tries)).toContain(["", "One try that fails", "Two tries that fail", "Three tries that fail"][tries]);
        if (level === "6-8" && tries === 1) expect(prompt).not.toMatch(/two tries/i);
      }
    }
    // Nothing else of the budget moves, and a story that says nothing has the age's number.
    expect(storyBudget(20, "6-8", 1)).toEqual({ ...storyBudget(20, "6-8"), attempts: [1, 1] });
    expect(audienceText("6-8", 2)).toBe(audienceText("6-8"));
  });

  it("the planner's answer is checked against the story's own number", async () => {
    const theme = { ...superhero(), starters: [{ id: "seat", title: "The Seat", idea: "One try to be noticed, and then the seat is found where nobody looked.", tries: 1 }] };
    const c = { ...at(20, "6-8"), theme, options: { ...at(20, "6-8").options, starterId: "seat" } };
    const mock = (await new MockStoryProvider().generateOutline(c)).value;
    const outline = { ...mock, worldRule: "Seats are saved by sitting.", problem: "No seat.", goal: "A seat.", kidSummary: ["A.b.c", "Two.", "Three.", "Four.", "Five."], attempts: [{ attempt: "Waves", whyItFails: "Nobody looks up" }], pages: mock.pages.map((p) => ({ ...p, causeFromPrevious: p.pageNumber > 1 ? "So" : "" })) };
    let calls = 0;
    const provider = new AnthropicStoryProvider({ model: "claude-sonnet-5-5", effort: "high", fallbacks: true, caller: async () => (calls++, { text: JSON.stringify(outline), stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 1, output_tokens: 1 } }) });
    await provider.generateOutline(c);
    expect(calls).toBe(1);
  });

  it("a chosen story idea gives way to the budget and the age guide", () => {
    const theme = { ...superhero(), starters: [{ id: "glow", title: "The Lost Glow", idea: "A jar of moonlight and a pep talk don't work. The hero notices the dew." }] };
    const prompt = outlinePrompt({ ...at(16, "2-4"), theme, options: { ...at(16, "2-4").options, starterId: "glow" } });
    expect(prompt).toContain('Story idea "The Lost Glow"');
    expect(prompt).toMatch(/The STORY BUDGET and WHO IT'S FOR below come first/);
    expect(prompt).toMatch(/for a three-year-old, keep one failed try/);
    // The budget and age guide really are below the idea.
    expect(prompt.indexOf("STORY BUDGET for 16 pages")).toBeGreaterThan(prompt.indexOf('Story idea "The Lost Glow"'));
    expect(prompt.indexOf("WHO IT'S FOR: this book is read aloud")).toBeGreaterThan(prompt.indexOf('Story idea "The Lost Glow"'));
  });

  it("the writer's rules point to the budget for how many tries fit", () => {
    expect(STORY_SYSTEM_PROMPT).not.toMatch(/Rule of three/);
    expect(STORY_SYSTEM_PROMPT).toMatch(/Try, fail, try again: .*the story budget says how many failed tries fit this book/);
  });

  it("the worked example has no relative nobody listed and plants its solution on page 1", () => {
    const family = /\b(mom|mommy|mum|mama|dad|daddy|papa|brother|sister|sibling|grandma|grandpa|grandmother|grandfather|granny|aunt|uncle)s?\b/i;
    const example = STORY_SYSTEM_PROMPT.slice(STORY_SYSTEM_PROMPT.indexOf('What "makes sense" looks like'));
    expect(example).not.toMatch(family);
    expect(example).toMatch(/Page 1: [^\n]*flat stones/);
    expect(example).toMatch(/no family member appears who wasn't given/);
    // The kid summary example is a pattern with blanks, so the example story is shown only once.
    const prompt = outlinePrompt(ctx);
    expect(prompt).not.toMatch(/Nell|Grandpa/);
    // The pattern uses every linking word it asks for, and one try sentence per failed try.
    expect(prompt).toContain("[Hero] loves [something]. But one day [problem], because [reason], so [hero] wants [goal].");
    expect(prompt).toContain('Write one "tries ..., but ..." sentence for each failed try in attempts.');
    // The helper says out loud why he can't help (a listener only hears the words).
    expect(example).toMatch(/Page 3: "My shell is far too heavy for rough water," said Moss\./);
    expect(example).toMatch(/her friend can't help and says why/);
  });
});

describe("the opening planner", () => {
  it("knows the budget and the listener, and has one clear rule for the later pages", async () => {
    const toddler = { ...ctx, options: { ...ctx.options, readingLevel: "2-4" as const } };
    const spine = (await new MockStoryProvider().generateOutline(toddler)).value;
    const prompt = setupPrompt(toddler, spine);
    expect(prompt).toMatch(/WHO IT'S FOR: this book is read aloud to a three-year-old/);
    expect(prompt).toMatch(/STORY BUDGET for 12 pages/);
    expect(prompt).toMatch(/exactly 1 failed try/);
    expect(prompt).toMatch(/Plan the opening: pages 1 to 3\. The adventure itself starts on page 4, so your page 3 must lead straight into the adventure's first beat\./);
    expect(prompt).toMatch(/move that action to page 4 or later/);
    expect(prompt).not.toMatch(/stay as planned|plan's intent/);
  });
});

describe("the editor and the first-time listener", () => {
  const pages = [{ pageNumber: 1, text: "Teddy loved the bell." }];
  const blind = { whatTheHeroWanted: "To ring the bell.", whatWentWrong: "It went quiet.", whyItWentWrong: "not said", tries: [], howItWasSolved: "A laugh.", howItEnded: "It rang.", confusing: [] };

  it("keeps major for plot gaps and grades other questions minor", async () => {
    const outline = (await new MockStoryProvider().generateOutline(ctx)).value;
    const prompt = editorPrompt(ctx, outline, pages, blind);
    expect(prompt).toMatch(/trust the listener/);
    expect(prompt).toMatch(/Any part of kidSummary they missed or got wrong is a "major" issue/);
    expect(prompt).toMatch(/any confusing moment that touches the problem, the tries or the solution/);
    expect(prompt).toMatch(/a question that doesn't change what happens, is "minor"/);
    expect(prompt).not.toMatch(/every confusing moment they list is a "major" issue/);
  });

  it("the listener is not pushed to find something confusing", () => {
    const prompt = blindReadPrompt(ctx, pages);
    expect(prompt).toMatch(/Leave the list empty when nothing is unclear\./);
    expect(prompt).not.toMatch(/only if nothing at all is unclear/);
  });

  it("names the judge wording, so a scorecard compared across this change says the ruler moved", () => {
    // scoreStory reuses these two prompts. Change STORY_JUDGE_VERSION whenever their wording changes.
    expect(STORY_JUDGE_VERSION).toMatch(/major only for plot gaps/);
    expect(STORY_JUDGE_VERSION).toMatch(/the editor sees the story's own rules/);
    expect(STORY_JUDGE_VERSION).toMatch(/what the child calls them/);
  });

  it("a family word is introduction enough for both judges", () => {
    expect(EDITOR_SYSTEM_PROMPT).toMatch(/named when first seen\? A real family member called what the child calls them \("Mom", "Grandma Rose"\) is named well: never ask for a first name to be added\./);
    expect(blindReaderSystemPrompt("4-6")).toMatch(/Mom, Dad, Grandma and other family words need no introduction\./);
  });

  it("lets a toddler book's join-in phrase come back on most pages", () => {
    expect(EDITOR_SYSTEM_PROMPT).toMatch(/does it come back only as often as WHO IT'S FOR allows \(a join-in phrase on most pages for toddlers; otherwise at most three times\)/);
    expect(EDITOR_SYSTEM_PROMPT).not.toMatch(/Is a refrain used at most three times/);
    expect(editorSystemPrompt("2-4")).toMatch(/a three-year-old listener/);
  });
});
