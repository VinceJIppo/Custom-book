import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { approvedWords, nothingToWrite, whoIsInTheCar, withWritten, writtenProblems } from "@/lib/books/approvedWords";
import { AnthropicStoryProvider } from "@/lib/providers/anthropic/story";
import { completeGuide, RIDING_NEWBORN_SPECIES } from "@/lib/books/appearance";
import { approvedPlan, approvedWordsPrompt, artDirectionPrompt, describeContext, openingPrompt, revisePrompt } from "@/lib/providers/anthropic/storyPrompts";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import type { StoryContext } from "@/lib/providers/story/types";
import { OpeningSchema } from "@/lib/schemas/opening";
import { keepPlan } from "@/lib/books/opening";
import type { CastMemberSnapshot } from "@/lib/schemas/child";
import { DEFAULT_STORY_LENGTH } from "@/lib/schemas/book";
import { ApprovedWordsSchema, babyRides, ThemeConfigSchema } from "@/lib/schemas/theme";
import { SAMPLE_SCENES } from "@/lib/themeSamples";
import { loadBuiltInThemeFiles } from "@/lib/themes";

const theme = loadBuiltInThemeFiles().find((t) => t.id === "littlest-hat")!;
const words = theme.starters![0].words!;
const mama: CastMemberSnapshot = { id: "m", kind: "grownup", name: "Jess", nickname: "Mama", relationship: "Mom", pronouns: "she" };
const daddy: CastMemberSnapshot = { id: "d", kind: "grownup", name: "Sam", nickname: "Daddy", relationship: "Dad", pronouns: "he" };
const oliver: CastMemberSnapshot = { id: "o", kind: "child", name: "Oliver", age: 4, pronouns: "he" };
const june: CastMemberSnapshot = { id: "j", kind: "child", name: "June", age: 6, pronouns: "she" };
const biscuit: CastMemberSnapshot = { id: "b", kind: "pet", name: "Biscuit", species: "dog", pronouns: "he" };
const grandma: CastMemberSnapshot = { id: "g", kind: "grownup", name: "Ann", nickname: "Nana", relationship: "Grandma", pronouns: "she" };

const ctxFor = (cast: CastMemberSnapshot[], options: Partial<StoryContext["options"]> = {}): StoryContext => ({
  child: { id: "r", firstName: "Rosie", age: 0, newborn: true, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] },
  theme,
  cast,
  options: { length: 20, readingLevel: "2-4", style: "painted-whimsy", trimSize: "square-8.5", includePet: false, includeFriend: false, voice: "big-hearted", starterId: "littlest-hat", ...options },
});
const page = (ctx: StoryContext, n: number) => approvedWords(ctx)!.pages[n - 1].text;

/** The story exactly as its owner approved it, with the stand-in family it was written with. */
const APPROVED = [
  `Before you came home, Daddy put up a long row of hooks by the front door. He hung up Mama's hat, and then his own. "That's a lot of hooks," said Mama.`,
  `Then came the day to bring you home. It was a chilly one, and Mama pulled a little green hat down over your ears. It was no bigger than a teacup.`,
  `Daddy buckled you into your car seat. He checked the buckles, and then he checked them again. Mama climbed in the back, right beside you.`,
  `Daddy drove you home very, very slowly. A bus went past you. A bicycle went past you. Then a duck went past you, and the duck was walking.`,
  `At the first red light, you gave a great big yawn with a tiny squeak at the end. "Did you hear that?" whispered Mama. "Maybe you'll be a singer, in a hat that sparkles."`,
  `At the second red light, you sneezed. "Maybe you'll be a baker," said Daddy, "in a big puffy hat, with flour all over the kitchen."`,
  `Past the park, you smacked your lips, twice. "Maybe you'll grow strawberries," said Mama, "enough for the whole street."`,
  `At the stop sign, you let out a long, long sigh. "Maybe you'll be a writer," said Daddy, "and put that duck in a book."`,
  `On the bridge, one tiny hand popped out and waved at the river. "Maybe you'll be a sea captain," said Mama, "and say good morning to the whales."`,
  `On the way up the hill, you opened one eye and looked at the sky. "Maybe you'll go all the way to the moon," said Mama. "You'll call us when you get there," said Daddy.`,
  `From the top of the hill, they could see the river and the train tracks and about a hundred things they wanted to show you. You had gone back to sleep.`,
  `At the bottom of the hill, you woke up and cried. It was a small cry at first. Then it was not small at all, and Daddy pulled over.`,
  `Daddy sang the only song he could think of, which was about a bus. Mama helped with the parts he forgot. You cried right through it. You were brand new at this, and so were they.`,
  `Mama held out one finger. Your whole hand went around it and held on tight. And then it was quiet.`,
  `Mama left her finger right where it was, over the train tracks and down your own street and all the way home. The duck was already there, sitting on the step.`,
  `Daddy carried you through the front door for the very first time, right past the long row of hooks.`,
  `Inside it was warm, and Mama lifted off your little green hat.`,
  `There was no singer under it, and no baker, and no strawberries, and no writer, and no captain, and nobody back from the moon. "So who is this?" whispered Mama.`,
  `Daddy knew that one. "This is Rosie," he said.`,
  `Daddy hung your little green hat on the hook next to his. There was still a whole row of empty hooks, and no hurry at all.`,
];

describe("a story whose words are approved as they are", () => {
  it("gives them back word for word, in whatever order the grown-ups were picked", () => {
    for (const cast of [[mama, daddy], [daddy, mama]]) {
      const w = approvedWords(ctxFor(cast))!;
      expect(w.pages.map((p) => p.text)).toEqual(APPROVED);
      expect(w.pages.map((p) => p.pageNumber)).toEqual(APPROVED.map((_, i) => i + 1));
      expect(nothingToWrite(w)).toBe(true);
      expect(w.title).toBe("Rosie and the Littlest Hat");
    }
  });

  it("asks who it is on a right-hand page, so the name waits for the page to turn", () => {
    // Three pages come before the story's first, so its odd pages are on the left.
    expect(page(ctxFor([mama, daddy]), 18)).toMatch(/"So who is this\?" whispered Mama\.$/);
    expect(page(ctxFor([mama, daddy]), 19)).toMatch(/^Daddy knew that one\. "This is Rosie," he said\.$/);
    expect(page(ctxFor([mama]), 19)).toBe(`Mama knew that one. "This is Rosie," she said.`);
  });

  it("leaves no name, brace or pronoun unfilled for any family", () => {
    const wren: CastMemberSnapshot = { id: "w", kind: "grownup", name: "Wren", nickname: "Baba", relationship: "Dad", pronouns: "they" };
    const families = [[mama], [daddy], [wren], [mama, daddy], [mama, { ...mama, id: "m2", nickname: "Mommy" }], [daddy, wren], [grandma], [mama, grandma], [mama, daddy, grandma, oliver, biscuit], [mama, oliver, june, biscuit]];
    for (const cast of families) {
      const w = approvedWords(ctxFor(cast))!;
      const all = [...w.pages.map((p) => p.text), w.title, w.dedication, w.backCoverBlurb].join("\n");
      expect(all).not.toMatch(/[{}\u2013\u2014]/);
      // Every sentence starts with a capital, a filled-in pronoun included.
      expect(all).not.toMatch(/(^|\.["\u201d]? |[!?] )[a-z]/m);
      // The child's name is said once, near the end.
      expect(w.pages.filter((p) => p.text.includes("Rosie")).map((p) => p.pageNumber)).toEqual([19]);
      for (const p of w.pages) expect(p.text.split(/\s+/).length, p.text).toBeLessThanOrEqual(45);
    }
    expect(approvedWords(ctxFor([wren]))!.pages[12].text).toContain("You were brand new at this, and so were they.");
    expect(approvedWords(ctxFor([mama]))!.pages[12].text).toContain("You were brand new at this, and so was she.");
  });

  it("puts a mom beside the baby and never behind the wheel when someone else can drive, and parents in the car before anyone else", () => {
    expect(whoIsInTheCar([daddy, mama])).toMatchObject({ beside: mama, driver: daddy, others: [] });
    expect(whoIsInTheCar([grandma, daddy, mama])).toMatchObject({ beside: mama, driver: daddy, others: [grandma] });
    expect(whoIsInTheCar([grandma, daddy])).toMatchObject({ beside: daddy, driver: grandma });
    expect(whoIsInTheCar([daddy])).toMatchObject({ beside: daddy, driver: null });
    // Step parents and parents in other languages are parents too, and a grandpa called Papa is not one.
    const other = (relationship: string, id: string): CastMemberSnapshot => ({ id, kind: "grownup", name: id, relationship, pronouns: "he" });
    const [stepdad, papa, pop] = [other("Stepdad", "Jake"), other("Pap\u00e1", "Luis"), other("Papa (Mom's dad)", "Al")];
    expect(whoIsInTheCar([grandma, mama, stepdad])).toMatchObject({ beside: mama, driver: stepdad, others: [grandma] });
    expect(whoIsInTheCar([grandma, mama, papa])).toMatchObject({ beside: mama, driver: papa, others: [grandma] });
    expect(whoIsInTheCar([pop, mama, daddy])).toMatchObject({ beside: mama, driver: daddy, others: [pop] });
    expect(whoIsInTheCar([stepdad, mama, daddy])).toMatchObject({ beside: mama, driver: daddy, others: [stepdad] });
    // Nana waits on the step with the duck.
    expect(page(ctxFor([mama, daddy, grandma]), 15)).toMatch(/The duck was already there, sitting on the step\. So was Nana\.$/);
  });

  it("with one grown-up, stops the car before anyone climbs in beside the baby, and nobody else is there", () => {
    const text = approvedWords(ctxFor([mama]))!.pages.map((p) => p.text);
    expect(text[11]).toContain("Mama pulled over.");
    expect(text[12]).toMatch(/^Mama climbed in the back, right beside you\./);
    expect(text[14]).toBe("You held on to that finger until you were fast asleep. Mama drove the rest of the way even slower. The duck was already there, sitting on the step.");
    expect(text.join(" ")).not.toMatch(/\bthey\b|call us|Daddy/);
  });

  it("gives a brother or sister the same guess every time, and a dog two sniffs of the hat", () => {
    const ctx = ctxFor([mama, daddy, oliver, biscuit]);
    expect(page(ctx, 3)).toBe(`${APPROVED[2]} Oliver sat on your other side.`);
    for (const n of [5, 6, 9]) expect(page(ctx, n)).toBe(`${APPROVED[n - 1]} "A dinosaur," said Oliver.`);
    expect(page(ctx, 17)).toBe(`${APPROVED[16]} Biscuit sniffed it twice.`);
    expect(page(ctx, 19)).toBe(`${APPROVED[18]} "Could still be a dinosaur," said Oliver.`);
    expect(page(ctxFor([mama, oliver, june]), 5)).toMatch(/"A dinosaur," said Oliver and June\.$/);
    expect(page(ctxFor([mama, { ...biscuit, name: "Bubbles", species: "fish" }]), 17)).toMatch(/Bubbles saw it first\.$/);
    // Everything else is as it was approved, and nothing has to be written.
    expect(nothingToWrite(approvedWords(ctx)!)).toBe(true);
    for (const n of [7, 8, 10]) expect(page(ctx, n)).toBe(APPROVED[n - 1]);
  });

  it("asks for new words only when the approved ones don't fit: the parent's own request, or a baby twin", () => {
    expect(approvedWords(ctxFor([mama], { instructions: "Our car is a red pickup." }))!.requests).toEqual(['The parent asked: "Our car is a red pickup."']);
    expect(approvedWords(ctxFor([{ ...mama, part: "Sings all the way" }]))!.requests).toEqual(['The part the parent gave Mama: "Sings all the way"']);
    expect(approvedWords(ctxFor([mama, { id: "t", kind: "child", name: "Ned", newborn: true, pronouns: "he" }]))!.requests[0]).toMatch(/^Ned is a newborn too/);
    expect(approvedWords(ctxFor([mama, { id: "t", kind: "child", name: "Bo", age: 1, pronouns: "he" }]))!.requests[0]).toMatch(/^Bo is too little to say a line/);
  });

  it("is only for its own story at its own length", () => {
    expect(approvedWords(ctxFor([mama], { length: 16 }))).toBeNull();
    expect(approvedWords(ctxFor([mama], { starterId: undefined }))).toBeNull();
  });
});

describe("the family's dreams", () => {
  const dreams = (list: string[], cast = [mama, daddy]) => approvedWords(ctxFor(cast, { dreams: list }))!;
  const placed = (list: string[]) => dreams(list).dreams.map((d) => [d.page, d.dream]);

  it("get a page each, the closest guess first, then the first one free", () => {
    expect(placed(["A vet"])).toEqual([[5, "A vet"]]);
    expect(placed(["A gardener", "writing books"])).toEqual([[7, "A gardener"], [8, "writing books"]]);
    expect(placed(["A vet", "A chef"])).toEqual([[5, "A vet"], [6, "A chef"]]);
    expect(placed(["Saving the ocean", "Playing the piano", "kind", "a pilot"])).toEqual([[5, "Playing the piano"], [6, "kind"], [9, "Saving the ocean"], [10, "a pilot"]]);
    // The same thing twice is one dream, and there are only six pages for them.
    expect(placed(["a vet", "A Vet", "kind", "brave", "funny", "tall", "calm", "silly"])).toEqual([[5, "a vet"], [6, "kind"], [7, "brave"], [8, "funny"], [9, "tall"], [10, "calm"]]);
  });

  it("a dream the story already tells keeps its approved page, and nothing is written for it", () => {
    for (const list of [["A baker"], ["an astronaut", "singer"], ["Sea captain"], ["To be a baker!"], ["Going to the moon"], ["A writer"]]) {
      const w = dreams(list);
      expect(w.pages.map((p) => p.text)).toEqual(APPROVED);
      expect(nothingToWrite(w)).toBe(true);
    }
    // The page it keeps is never given to another dream.
    expect(placed(["a chef", "a baker"])).toEqual([[5, "a chef"]]);
    // A fuller dream is never dropped for the word inside it: it takes that page over, so nothing is guessed twice.
    expect(placed(["A doctor who loves baking"])).toEqual([[6, "A doctor who loves baking"]]);
    expect(placed(["A singer and a doctor"])).toEqual([[5, "A singer and a doctor"]]);
    expect(placed(["Loved to the moon and back"])).toEqual([[10, "Loved to the moon and back"]]);
    expect(placed(["Owning a bakery", "A captain"])).toEqual([[6, "Owning a bakery"], [9, "A captain"]]);
    // A word inside another word is not that dream.
    expect(placed(["Overseas adventures"])).toEqual([[5, "Overseas adventures"]]);
  });

  it("change only their own pages and the page that names them, whatever the writer sends back", () => {
    const w = dreams(["A vet", "A teacher"], [mama, daddy, oliver]);
    expect(w.list).toEqual({ page: 18, rest: `"So who is this?" whispered Mama.` });
    const vet = `At the first red light, you made a noise like a very small goat. "Maybe you'll be a vet," whispered Mama, "and know what every animal is trying to say."`;
    const written = [
      { pageNumber: 5, text: vet },
      { pageNumber: 6, text: `At the second red light, you frowned. "Maybe you'll be a teacher," said Daddy, and he sat up straighter. "A dinosaur," said Oliver.` },
      { pageNumber: 11, text: "A page nobody asked for." },
      { pageNumber: 18, text: `There was no vet under it, and no teacher, and no strawberries, and no writer, and no captain, and nobody back from the moon. ${w.list!.rest}` },
    ];
    const pages = withWritten(w, written).map((p) => p.text);
    // The brother's line goes back on, once.
    expect(pages[4]).toBe(`${vet} "A dinosaur," said Oliver.`);
    expect(pages[5]).toBe(written[1].text);
    expect(pages[10]).toBe(APPROVED[10]);
    expect(pages[17]).toBe(written[3].text);
    expect(pages.filter((t, i) => t !== w.pages[i].text)).toHaveLength(3);
    expect(writtenProblems(w, written)).toEqual({ must: [], should: ["You changed page 11, which is approved as it is. Return only the pages you were asked for."] });
  });

  it("never put a brother's dinosaur back when the family asked for something else, and say so to the writer", () => {
    const ctx = ctxFor([mama, daddy, { ...oliver, part: "Guesses a fire truck every time, never a dinosaur" }], { dreams: ["A vet"] });
    const w = approvedWords(ctx)!;
    const text = `At the first red light, you squeaked. "Maybe you'll be a vet," whispered Mama. "A fire truck," said Oliver.`;
    expect(withWritten(w, [{ pageNumber: 5, text }])[4].text).toBe(text);
    const prompt = approvedWordsPrompt(ctx, w);
    expect(prompt).toContain("Keep the line another child or a pet has at the end of that page, unless what the family asked for below changes it.");
    expect(prompt).toContain("except where what the family asked for below changes them");
  });

  it("let the page that names them run over, when six long dreams need it", () => {
    const w = dreams(["A vet"]);
    const list = `There was ${"nobody saving a seat for the new kid, and ".repeat(5)}nobody back from the moon. ${w.list!.rest}`;
    expect(list.split(" ").length).toBeGreaterThan(w.maxWords);
    expect(writtenProblems(w, [{ pageNumber: 5, text: `You squeaked. "Maybe you'll be a vet," whispered Mama.` }, { pageNumber: 18, text: list }])).toEqual({ must: [], should: [] });
  });

  it("send back a page that is missing, too long, no guess, or that changes the ending", () => {
    const w = dreams(["A vet"]);
    expect(writtenProblems(w, []).must).toEqual(["Page 5 and page 18 is missing: write every page you were asked for."]);
    const bad = writtenProblems(w, [
      { pageNumber: 5, text: `You will be a vet. ${"Very ".repeat(45)}` },
      { pageNumber: 18, text: "There was no vet under it. It was Rosie, and she was perfect." },
    ]);
    expect(bad.must[0]).toMatch(/^Page 18 must end with exactly these words: "So who is this\?"/);
    expect(bad.should).toEqual(['Page 5 is a guess, so it needs its "Maybe".', "Page 5 is too long: at most 40 words."]);
  });
});

describe("what the writer is asked", () => {
  const usage = { provider: "anthropic", costUsd: 0.05 };
  const provider = () => {
    const p = new AnthropicStoryProvider({ apiKey: "test", model: "test" } as never);
    const generate = vi.fn();
    (p as unknown as { claude: { generate: typeof generate } }).claude = { generate };
    return { p, generate };
  };
  afterEach(() => vi.restoreAllMocks());
  let outline: Parameters<AnthropicStoryProvider["writeManuscript"]>[0];
  beforeEach(async () => void (outline = (await new MockStoryProvider().generateOutline(ctxFor([mama, daddy]))).value));

  it("nothing at all when the words are ready: no writing, no reading, no editing, no cost", async () => {
    const { p, generate } = provider();
    const save = vi.fn();
    const r = await p.writeManuscript(outline, ctxFor([mama, daddy]), { save });
    expect(generate).not.toHaveBeenCalled();
    expect(r.value.pages.map((x) => x.text)).toEqual(APPROVED);
    expect(r.value.dedication).toBe("For Rosie, who can be anything at all, and is already somebody.");
    expect(r.usage.costUsd).toBe(0);
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ stage: "done" }));
    // The parent's own dedication always wins.
    expect((await p.writeManuscript(outline, ctxFor([mama], { dedication: "For our girl" }))).value.dedication).toBe("For our girl");
  });

  it("one short request for a family's own dreams, and a retry picks up the finished words without paying again", async () => {
    const { p, generate } = provider();
    const ctx = ctxFor([mama, daddy], { dreams: ["A vet"] });
    const rest = approvedWords(ctx)!.list!.rest;
    generate.mockResolvedValue({ value: { pages: [{ pageNumber: 5, text: `At the first red light, you squeaked. "Maybe you'll be a vet," whispered Mama.` }, { pageNumber: 18, text: `There was no vet under it. ${rest}` }], dedication: "", backCoverBlurb: "" }, usage });
    const r = await p.writeManuscript(outline, ctx);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(r.usage.costUsd).toBeCloseTo(0.05);
    expect(r.value.pages[4].text).toContain("a vet");
    expect(r.value.pages.filter((x, i) => x.text !== APPROVED[i])).toHaveLength(2);
    const again = await p.writeManuscript(outline, ctx, { resume: { stage: "done", pages: r.value.pages, dedication: r.value.dedication, backCoverBlurb: r.value.backCoverBlurb, editorNotes: [] } });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(again.value.pages).toEqual(r.value.pages);
  });

  it("says which pages to write, what to keep, and how a dream goes", () => {
    const ctx = ctxFor([mama, daddy, oliver], { dreams: ["A vet", "kind"] });
    const text = approvedWordsPrompt(ctx, approvedWords(ctx)!);
    expect(text).toContain('- Page 5: "A vet". In place of: At the first red light,');
    expect(text).toContain('- Page 6: "kind". In place of: At the second red light,');
    expect(text).toContain("It is a guess, never a promise or a plan.");
    expect(text).toContain("Page 18: rewrite only its first sentence");
    expect(text).toContain("it is added afterwards");
    expect(text).not.toMatch(/[\u2013\u2014]/);
    expect(text).not.toContain("This family needs something");
    // A parent alone is driving: only what can be heard sets off a guess.
    const solo = ctxFor([mama, oliver], { dreams: ["A vet"] });
    expect(approvedWordsPrompt(solo, approvedWords(solo)!)).toContain("one that can be heard from the front seat");
    expect(text).not.toContain("heard from the front seat");
    const asked = ctxFor([mama], { instructions: "Our car is red" });
    expect(approvedWordsPrompt(asked, approvedWords(asked)!)).toContain('- The parent asked: "Our car is red"');
    expect(JSON.parse(describeContext(ctx)).dreamsTheFamilyAskedFor).toEqual(["A vet", "kind"]);
    expect(describeContext(ctxFor([mama]))).not.toContain("dreamsTheFamilyAskedFor");
  });

  it("plans the book from the words, keeps them in every step, and talks to the baby on a page changed later", () => {
    const ctx = ctxFor([mama, daddy], { dreams: ["A vet"] });
    for (const step of ["plan", "opening", "write", "edit", "rewrite", "parent"] as const) {
      const block = approvedPlan(ctx, step);
      expect(block, step).toContain("APPROVED WORDS");
      expect(block, step).toContain(APPROVED[13]);
      expect(block, step).toContain(`Page 5 (this family's own dream, "A vet"`);
    }
    expect(approvedPlan(ctx, "plan")).toContain('The title is exactly "Rosie and the Littlest Hat".');
    expect(revisePrompt("Old words", null, "Make it funnier", ctx)).toContain('talks straight to Rosie as "you"');
  });

  it("uses the same words offline", async () => {
    const mock = new MockStoryProvider();
    expect((await mock.writeManuscript(outline, ctxFor([mama, daddy]))).value.pages.map((p) => p.text)).toEqual(APPROVED);
    const own = (await mock.writeManuscript(outline, ctxFor([mama, daddy], { dreams: ["A vet"] }))).value.pages.map((p) => p.text);
    expect(own[4]).toContain("A vet");
    expect(own[17]).toMatch(/A vet.*"So who is this\?" whispered Mama\.$/);
    expect(own[18]).toBe(APPROVED[18]);
  });
});

describe("its cover and first pages, made before the book is bought", () => {
  const scene = (action: string) => ({ action, characters: ["Rosie (baby)", "Daddy (grown-up)"], setting: "the hall", mood: "warm", framing: "medium", mustShow: ["a row of hooks"], continuity: "", place: "hall" });
  /** What the writer might send back: its own title, and its own words on both pages. */
  const sent = {
    plan: "Daddy puts up hooks and the family brings Rosie home very slowly, guessing who she might be one day.",
    title: "Rosie Comes Home",
    promises: ["The hat is green."],
    characters: [{ name: "Rosie", species: "a newborn baby", look: "a tiny baby in a green hat" }],
    world: "A chilly, bright morning in a small town.",
    places: [{ id: "hall", name: "the hall", indoor: true, layout: "The red door on the left and a long row of hooks beside it.", spots: [] }],
    coverScene: scene("Daddy holds Rosie by the hooks"),
    pages: [
      { pageNumber: 1, text: "Dad hung some hooks for you.", summary: "Daddy hangs hooks.", scene: scene("Daddy hangs up a hat"), layout: "imageTop", textZone: "bottom" },
      { pageNumber: 2, text: "Mama put a yellow hat on you, brand new.", summary: "The little hat goes on.", scene: scene("Mama pulls the hat down"), layout: "fullBleed", textZone: "bottom" },
    ],
  };
  const opened = async (ctx: StoryContext) => {
    const p = new AnthropicStoryProvider({ apiKey: "test", model: "test" } as never);
    let asked = "";
    let notes: string[] = [];
    (p as unknown as { claude: unknown }).claude = {
      generate: async (o: { build: () => string; softCheck: (x: unknown) => string[] }) => {
        asked = o.build();
        const value = OpeningSchema.parse(sent);
        notes = o.softCheck(value);
        return { value, usage: { provider: "anthropic", costUsd: 0.05 } };
      },
    };
    return { opening: (await p.writeOpening(ctx)).value, asked, notes, p };
  };

  it("keep the approved words, whatever the writer sends back, and so does the rest of the book", async () => {
    const ctx = ctxFor([mama, daddy], { dreams: ["A vet"] });
    const { opening, asked, notes } = await opened(ctx);
    expect(opening.pages.map((p) => p.text)).toEqual(APPROVED.slice(0, 2));
    expect(notes).toEqual([]);
    expect(asked).toContain("APPROVED WORDS");
    expect(asked).toContain("Pages 1 and 2 are exactly the words above, and so is the title");
    // Bought: the words are the same ones, with the family's own dream still to write.
    const p = new AnthropicStoryProvider({ apiKey: "test", model: "test" } as never);
    const rest = approvedWords(ctx)!.list!.rest;
    const generate = vi.fn().mockResolvedValue({ value: { pages: [{ pageNumber: 5, text: `At the first red light, you squeaked. "Maybe you'll be a vet," whispered Mama.` }, { pageNumber: 15, text: `There was no vet under it. ${rest}` }], dedication: "", backCoverBlurb: "" }, usage: { provider: "anthropic", costUsd: 0.05 } });
    (p as unknown as { claude: unknown }).claude = { generate };
    const outline = keepPlan((await new MockStoryProvider().generateOutline(ctx)).value, opening);
    const whole = (await p.writeManuscript(outline, { ...ctx, opening })).value.pages.map((x) => x.text);
    expect(whole.filter((t, i) => t !== APPROVED[i])).toHaveLength(2);
  });

  it("change only for what a family asked for, and stay as the family saw them in the whole book", async () => {
    const ctx = ctxFor([mama, daddy], { instructions: "The hat is yellow, not green" });
    const { opening, asked } = await opened(ctx);
    expect(asked).toContain('- The parent asked: "The hat is yellow, not green"');
    expect(opening.pages[1].text).toBe("Mama put a yellow hat on you, brand new.");
    const p = new AnthropicStoryProvider({ apiKey: "test", model: "test" } as never);
    let told = "";
    const generate = vi.fn(async (o: { build: () => string }) => {
      told = o.build();
      return { value: { pages: [{ pageNumber: 2, text: "Another page two altogether." }, { pageNumber: 14, text: "Inside it was warm, and Mama lifted off your little yellow hat." }], dedication: "", backCoverBlurb: "" }, usage: { provider: "anthropic", costUsd: 0.05 } };
    });
    (p as unknown as { claude: unknown }).claude = { generate };
    const outline = keepPlan((await new MockStoryProvider().generateOutline(ctx)).value, opening);
    const whole = (await p.writeManuscript(outline, { ...ctx, opening })).value.pages.map((x) => x.text);
    expect(told).toContain("Mama put a yellow hat on you, brand new.");
    expect(whole[1]).toBe("Mama put a yellow hat on you, brand new.");
    expect(whole[13]).toContain("yellow hat");
  });

  it("are asked for like any other opening, with nothing of the usual advice on how a story starts", () => {
    const text = openingPrompt(ctxFor([mama, daddy]));
    expect(text).toContain("Pages 1 and 2 hold what is approved for them above");
    expect(text).not.toContain("Page 1 opens on");
    expect(text).not.toMatch(/[\u2013\u2014]/);
    expect(approvedPlan(ctxFor([mama, daddy]), "opening")).not.toMatch(/[{}]/);
  });
});

describe("the pictures", () => {
  const request = (rides: boolean) => ({ childName: "Rosie", heroNewborn: true, heroRides: rides || undefined, style: "painted-whimsy", scene: { action: "Rosie yawns", characters: ["Rosie"], setting: "", mood: "", framing: "", mustShow: [], continuity: "", place: "" }, text: "", layout: "fullBleed", textZone: "top", palette: [], cast: [], supportingCast: [], refs: [] }) as unknown as Parameters<typeof buildIllustrationPrompt>[0];

  it("may buckle the baby into a car seat in this story, and never in another", () => {
    expect(babyRides(ctxFor([mama]))).toBe(true);
    expect(babyRides({ child: { newborn: true }, theme: loadBuiltInThemeFiles().find((t) => t.id === "welcome-little-one")! })).toBe(false);
    expect(buildIllustrationPrompt(request(true))).toContain("rear-facing baby car seat");
    expect(buildIllustrationPrompt(request(false))).not.toContain("car seat");
  });

  it("buckle a baby twin in too, everywhere the pictures are told where the babies are", async () => {
    const ned: CastMemberSnapshot = { id: "n", kind: "child", name: "Ned", newborn: true, pronouns: "he" };
    const ctx = ctxFor([mama, daddy, ned]);
    const outline = (await new MockStoryProvider().generateOutline(ctx)).value;
    const art = artDirectionPrompt(ctx, outline, [{ pageNumber: 1, text: "A line." }]);
    expect(art).toContain("each baby is buckled in a baby car seat of their own");
    expect(artDirectionPrompt(ctxFor([mama]), outline, [{ pageNumber: 1, text: "A line." }])).toContain("Rosie is buckled in a baby car seat on the back seat");
    const picture = (rides: boolean) => buildIllustrationPrompt({ ...request(rides), cast: [{ name: "Ned", kind: "child", newborn: true, label: "a baby" }] } as unknown as Parameters<typeof buildIllustrationPrompt>[0]);
    expect(picture(true).match(/rear-facing baby car seat/g)).toHaveLength(2);
    expect(picture(false)).not.toContain("car seat");
    expect(JSON.parse(describeContext(ctx)).otherPeopleInTheStory[2].theirPartInThisStory).toMatch(/buckled in a baby car seat of their own\.$/);
    // The character guide no longer says "always held or lying down" beside it.
    const guide = completeGuide([], ctx);
    for (const name of ["Rosie", "Ned"]) expect(guide.find((c) => c.name === name)!.species).toBe(RIDING_NEWBORN_SPECIES);
    expect(RIDING_NEWBORN_SPECIES.length).toBeLessThanOrEqual(120);
  });

  it("on its card and in its world are painted out of the car, where a sample's baby is always in someone's arms", () => {
    const { world, card } = SAMPLE_SCENES["littlest-hat"];
    for (const scene of [...world, card]) {
      expect(scene).toMatch(/holds h(is|er) (tiny|sleeping) newborn/);
      expect(scene).not.toMatch(/\b(car|drive|driving|seat)\b/);
    }
  });

  it("keep the baby safe and small in every daydream", () => {
    const rules = theme.contentRules.join(" ");
    expect(rules).toMatch(/facing backward/);
    expect(rules).toMatch(/never a helmet, a mask, a feather or loose parts/);
    expect(rules).toMatch(/stays a tiny newborn in every daydream/);
    expect(rules).toMatch(/car is parked at the curb/);
    expect(rules).toMatch(/nothing about a hospital, birth, illness/);
    // The rules name pages, so they move with the words: the crying, the finger, the hat coming off and the duck.
    const on = (n: number) => words.two.pages[n - 1];
    expect(rules).toMatch(/on pages 12 to 14 the car is parked/);
    expect([on(12), on(13), on(14)].join(" ")).toMatch(/pulled over.*sang the only song.*held out one finger/);
    expect(rules).toMatch(/comes off on page 17; on page 20 it hangs on a hook/);
    expect(on(17)).toContain("lifted off your little green hat");
    expect(on(20)).toContain("on the hook");
    expect(rules).toMatch(/the duck on pages 4 and 15/);
    for (const n of [4, 15]) expect(on(n)).toContain("duck");
  });
});

describe("a story file with approved words", () => {
  it("needs as many pages with one grown-up as with two, and as many as the story is long", () => {
    // The usual length, which fills a hardcover: with no length of its own, a new book is made with it.
    expect(theme.starters![0].length).toBeUndefined();
    expect(words.two.pages).toHaveLength(DEFAULT_STORY_LENGTH);
    expect(ApprovedWordsSchema.safeParse({ ...words, one: { ...words.one, pages: words.one.pages.slice(0, 19) } }).success).toBe(false);
    expect(ThemeConfigSchema.safeParse(theme).success).toBe(true);
  });
});
