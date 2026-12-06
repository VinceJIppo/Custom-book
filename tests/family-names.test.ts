import { describe, expect, it } from "vitest";
import { callThemFor, familyNameIssues, familyNameNotes, familyWord, fixFamilyNames, namesReminder, namingRule, parentNotes, realPeopleInGuide } from "@/lib/books/familyNames";
import { planNames, stateProblems } from "@/lib/books/state";
import { STORY_SYSTEM_PROMPT, describeContext, editorPrompt, manuscriptPrompt, newbornHeroBlock, revisePrompt, spotlightName } from "@/lib/providers/anthropic/storyPrompts";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import type { CastMemberSnapshot } from "@/lib/schemas/child";
import type { Scene, SetSheet, StateStep } from "@/lib/schemas/story";
import type { StoryContext } from "@/lib/providers/story/types";
import { sampleChild, sampleOptions, superhero } from "./helpers";

/* Invented families only: Nell or Teddy is the hero, Jess or Rita is Mom, Sam is Dad. */
let ids = 0;
const grownUp = (name: string, relationship: string, more: Partial<CastMemberSnapshot> = {}): CastMemberSnapshot => ({
  id: `g${++ids}`,
  kind: "grownup",
  name,
  relationship,
  pronouns: /dad|pa|grandpa|uncle/i.test(relationship) ? "he" : "she",
  ...more,
});
const nell = { ...sampleChild, firstName: "Nell", nickname: undefined };
const who = (...cast: CastMemberSnapshot[]) => ({ child: nell, cast });
const calls = (...cast: CastMemberSnapshot[]) => cast.map((m) => callThemFor(m, cast));

describe("what the words call each real person", () => {
  it.each([
    [grownUp("Jess", "Mom"), "Mom"],
    [grownUp("Jess", "mom"), "Mom"],
    [grownUp("Jess", "Mother"), "Mom"],
    [grownUp("Bina", "Mom", { nickname: "Mama" }), "Mama"],
    [grownUp("Rose", "Grandma (Dad's mom)"), "Grandma Rose"],
    [grownUp("Lily", "Aunt"), "Aunt Lily"],
    [grownUp("Ann", "Great grandma"), "Great-Grandma Ann"],
    [grownUp("Grandpa", "Grandpa"), "Grandpa"],
    [grownUp("Nana", "Mom"), "Mom"],
    [grownUp("Nana", "Grandma"), "Nana"],
    [grownUp("Papa", "Grandpa"), "Papa"],
    [grownUp("Granny", "Grandma (Dad's mom)"), "Granny"],
    [grownUp("Pop", "Grandpa"), "Pop"],
    [grownUp("Mama", "Mom"), "Mama"],
    [grownUp("Auntie", "Aunt"), "Auntie"],
    [grownUp("Nan", "Aunt"), "Aunt Nan"],
    [grownUp("Jules", "Step-dad"), null],
    [grownUp("Lily", "Godmother"), null],
    [grownUp("Jim", "Pop"), null],
    [grownUp("Max", "Brother"), null],
  ])("%o is called %s", (m, expected) => {
    expect(callThemFor(m, [m])).toBe(expected);
  });

  it("tells two people apart only when they would share the very same word", () => {
    expect(calls(grownUp("Joe", "Papa"), grownUp("Sam", "Dad"))).toEqual(["Papa", "Dad"]);
    expect(calls(grownUp("Jess", "Mom"), grownUp("Kim", "Mom"))).toEqual(["Jess", "Kim"]);
    expect(calls(grownUp("Jo", "Grandma", { nickname: "Nana" }), grownUp("Rose", "Grandma", { nickname: "Nana" }))).toEqual(["Nana Jo", "Nana Rose"]);
    expect(calls(grownUp("Rita", "Mom", { nickname: "Mommy" }), grownUp("Sarah", "Mom", { nickname: "Mama" }))).toEqual(["Mommy", "Mama"]);
  });

  it("a Name that is itself what the child calls them is the whole name, with nothing to forbid", () => {
    const family = who(grownUp("Jess", "Mom"), grownUp("Nana", "Grandma"), grownUp("Papa", "Grandpa"));
    expect(namesReminder(family)).toBe('- Call everyone by these names only: Nell, Mom, Nana, Papa (never "Mom Jess"), unless the parent\'s notes ask for other words for someone.');
    const mama = { ...who(grownUp("Mama", "Mom")), options: sampleOptions };
    expect(namingRule(mama)).toBeNull();
    expect(familyNameIssues([{ pageNumber: 2, text: "Mama tucked Nell in." }], mama)).toEqual([]);
  });

  it("pets and children go by their own name", () => {
    const pet: CastMemberSnapshot = { id: "p1", kind: "pet", name: "Biscuit", species: "beagle", pronouns: "he" };
    const sister: CastMemberSnapshot = { id: "c1", kind: "child", name: "Ada", age: 7, pronouns: "she" };
    expect(calls(pet, sister)).toEqual(["Biscuit", "Ada"]);
    expect(familyWord("Grandma (Dad's mom)")).toEqual({ word: "Grandma", kind: "titled" });
    expect(familyWord("daddy")).toEqual({ word: "Daddy", kind: "parent", family: "father" });
  });
});

describe("the net: a parent word glued to that parent's own first name", () => {
  const jess = grownUp("Jess", "Mom");
  const sam = grownUp("Sam", "Dad");
  const family = who(jess, sam);
  const rita = who(grownUp("Rita", "Mom"), grownUp("Jules", "Dad"));
  const roseWill = who(grownUp("Rose", "Mom"), grownUp("Will", "Dad"));
  const twoMoms = who(grownUp("Jess", "Mom"), grownUp("Kim", "Mom"));
  const mama = who(grownUp("Bina", "Mom", { nickname: "Mama" }), grownUp("Sam", "Dad"));
  const mommyMama = who(grownUp("Rita", "Mom", { nickname: "Mommy" }), grownUp("Sarah", "Mom", { nickname: "Mama" }));
  const papa = who(grownUp("Joe", "Papa"), grownUp("Sam", "Dad"));

  it.each<[string, ReturnType<typeof who>, string, string]>([
    ["the reported sentence", family, "Mom Jess and Dad Sam brought home tiny Baby Nell in a soft cream blanket.", "Mom and Dad brought home tiny Baby Nell in a soft cream blanket."],
    ["a possessive", family, "Mom Jess's tea went cold.", "Mom's tea went cold."],
    ["a curly possessive", family, "Dad Sam’s hat flew off.", "Dad’s hat flew off."],
    ["a name in brackets", family, "Mom (Jess) waved.", "Mom waved."],
    ["another word for Mom", family, "Mommy Jess sang.", "Mom sang."],
    ["a lowercase word stays lowercase", family, "Then her mom Jess smiled.", "Then her mom smiled."],
    ["a closing quote", rita, "'Night, Mom Rita' said Dad.", "'Night, Mom' said Dad."],
    ["an s-name before a bare apostrophe", rita, "Dad Jules' hat blew away.", "Dad Jules' hat blew away."],
    ["a line break", family, "Mom\nJess waved.", "Mom\nJess waved."],
    ["a full stop", family, "Mom. Jess waved.", "Mom. Jess waved."],
    ["a longer name", family, "Mom Jess-Ann waved.", "Mom Jess-Ann waved."],
    ["a longer word", family, "Grandmom Jess waved.", "Grandmom Jess waved."],
    ["a step-parent", family, "Step-mom Jess waved.", "Step-mom Jess waved."],
    ["the other parent's name", family, "Mom Sam waved.", "Mom Sam waved."],
    ["a grandparent", family, "Grandma Rose waved.", "Grandma Rose waved."],
    ["an aunt", family, "Aunt Lily waved.", "Aunt Lily waved."],
    ["names that are words", roseWill, "Dad Will hugged him. Dad will help. Mom rose. Mom Rose laughed.", "Dad hugged him. Dad will help. Mom rose. Mom laughed."],
    ["two moms", twoMoms, "Mom Jess and Mom Kim waved.", "Mom Jess and Mom Kim waved."],
    ["a nickname", mama, "Mom Bina hugged Mama Bina.", "Mama hugged Mama."],
    ["a word that belongs to someone else", mommyMama, "Mama Rita and Mommy Rita", "Mama Rita and Mommy"],
    ["a dad and a grandpa called Papa", papa, "Papa Joe and Dad Sam and Daddy Sam", "Papa and Dad and Daddy Sam"],
  ])("%s", (_label, ctx, text, expected) => {
    const once = fixFamilyNames(text, ctx);
    expect(once).toBe(expected);
    expect(fixFamilyNames(once, ctx)).toBe(once);
  });

  it("never trims a name that is also a word from a title", () => {
    expect(fixFamilyNames("Dad Will Fix It", roseWill, [], { title: true })).toBe("Dad Will Fix It");
    expect(fixFamilyNames("Dad Sam Fixes It", family, [], { title: true })).toBe("Dad Fixes It");
  });

  it("never trims a name that reads as a verb in a title", () => {
    const chase = who(grownUp("Jess", "Mom"), grownUp("Chase", "Dad"));
    expect(fixFamilyNames("Nell and Dad Chase the Moon", chase, [], { title: true })).toBe("Nell and Dad Chase the Moon");
    expect(fixFamilyNames("Mom Grant a Wish", who(grownUp("Grant", "Mom")), [], { title: true })).toBe("Mom Grant a Wish");
    expect(fixFamilyNames("Nell and Dad Chase Save the Day", chase, [], { title: true })).toBe("Nell and Dad Save the Day");
    expect(fixFamilyNames("Nell and Mom Jess Save the Day", family, [], { title: true })).toBe("Nell and Mom Save the Day");
    expect(fixFamilyNames("Dad Sam and the Moon", family, [], { title: true })).toBe("Dad and the Moon");
  });

  it("takes a first name from a full name", () => {
    const smith = who(grownUp("Jess Smith", "Mom"), sam);
    expect(fixFamilyNames("Mom Jess and Dad Sam smiled. Mom Jess Smith waved.", smith)).toBe("Mom and Dad smiled. Mom waved.");
    expect(namingRule(smith)).toContain('never "Mom Jess", "Jess", "Dad Sam" or "Sam"');
  });

  it("leaves a name the hero or a pet goes by too", () => {
    const junior = { child: { ...nell, firstName: "Sam" }, cast: [jess, sam] };
    expect(fixFamilyNames("Mom told Dad Sam was asleep.", junior)).toBe("Mom told Dad Sam was asleep.");
    const dog: CastMemberSnapshot = { id: "p9", kind: "pet", name: "Max", species: "beagle", pronouns: "he" };
    expect(fixFamilyNames("Mom gave Dad Max's bowl.", who(jess, grownUp("Max", "Dad"), dog))).toBe("Mom gave Dad Max's bowl.");
  });

  it.each([
    ["We call her Mom Jess, not Mommy.", "Mom Jess smiled.", "Mom Jess smiled."],
    ["Don't call him Dad, call him Dad Sam.", "Dad Sam smiled.", "Dad Sam smiled."],
    ["Nell never calls her anything but Mom Jess.", "Mom Jess smiled.", "Mom Jess smiled."],
    ["Nell says Mom Jess at home.", "Mom Jess smiled.", "Mom Jess smiled."],
    ["Please don't say Mom Jess", "Mom Jess smiled.", "Mom smiled."],
    ["Stop calling them Mom Jess and Dad Sam.", "Mom Jess and Dad Sam smiled.", "Mom and Dad smiled."],
  ])("a parent's note %j", (note, text, expected) => {
    expect(fixFamilyNames(text, family, [note])).toBe(expected);
  });

  // The change panel and the whole-story notes quote the bad text to ask for it to go.
  it.each([
    'Change "Mom Jess" to just "Mom"',
    "Page 3 says Mom Jess and Dad Sam, it should just be Mom and Dad",
    "Mom Jess sounds wrong. Use Mom.",
    "Replace Dad Sam with Dad. Replace Mom Jess with Mom.",
    "Why does it say Mom Jess and Dad Sam?",
  ])("a note asking for the glued name to go: %j", (note) => {
    const ctx = { ...family, options: sampleOptions };
    expect(fixFamilyNames("Mom Jess and Dad Sam hugged Nell.", ctx, parentNotes(ctx, note))).toBe("Mom and Dad hugged Nell.");
    expect(familyNameIssues([{ pageNumber: 1, text: "Jess hugged Nell." }], ctx, parentNotes(ctx, note))).toHaveLength(1);
  });

  it("collects every note the parent wrote, and leaves out blanks", () => {
    const ctx = { options: { ...sampleOptions, instructions: "We call her Mom Jess.", storyAbout: " ", dedication: "For Nell" }, cast: [{ ...jess, about: "Loves gardening" }, sam] };
    expect(parentNotes(ctx, "make it sunny")).toEqual(["We call her Mom Jess.", "For Nell", "Loves gardening", "make it sunny"]);
  });
});

describe("a parent called by first name in the telling", () => {
  const rita = grownUp("Rita", "Mom");
  const sam = grownUp("Sam", "Dad");
  const ctx = { ...who(rita, sam), options: sampleOptions };
  const page = (pageNumber: number, text: string) => ({ pageNumber, text });

  it("is a minor issue on the first page it happens, with the words to use", () => {
    expect(familyNameIssues([page(1, "Mom waved."), page(2, "Rita set up the crib.")], ctx)).toEqual([
      { page: 2, problem: 'Page 2 calls Mom "Rita" in the telling.', fix: 'Call her only "Mom" there, never "Rita" or "Mom Rita".', severity: "minor" },
    ]);
    expect(familyNameNotes([page(2, "Rita hummed."), page(5, "Rita's tea.")], ctx)).toEqual(['Pages 2, 5 call Mom "Rita" in the telling. Call her only "Mom" there, never "Rita" or "Mom Rita".']);
    expect(familyNameNotes([page(0, "Sam laughed.")], ctx)).toEqual(['The new text calls Dad "Sam" in the telling. Call him only "Dad" there, never "Sam" or "Dad Sam".']);
  });

  it.each([
    ["speech in straight quotes", ctx, '"Rita, look!" said Dad.'],
    ["speech in curly quotes", ctx, "“Rita, look!” said Dad."],
    ["speech in single quotes", ctx, "'Rita, look!' said Dad."],
    ["speech in curly single quotes", ctx, "‘Rita, look!’ said Dad."],
    ["an apostrophe inside curly single quotes", ctx, "‘Look, it’s Rita!’ said Dad."],
    ["speech over a verse line break", ctx, '"Rita,\nlook!" said Dad.'],
    ["a hero named after Dad", { ...ctx, child: { ...nell, firstName: "Sam" } }, "Sam woke up early. Mom made Sam pancakes."],
    ["a pet with Mom's name", { ...who(grownUp("Ginger", "Mom"), { id: "p7", kind: "pet", name: "Ginger", species: "cat", pronouns: "she" }), options: sampleOptions }, "Ginger purred."],
    ["a theme character with Dad's name", { ...who(grownUp("Pip", "Dad")), theme: { ...superhero(), supportingCast: [{ name: "Pip", role: "a friend", look: "a small red fox" }] }, options: sampleOptions }, "Pip the fox ran."],
    ["a grandma who keeps her name", { ...who(grownUp("Rose", "Grandma"), grownUp("Ada", "Grandma")), options: sampleOptions }, "Rose baked bread and Ada sang."],
    ["a step-dad", { ...who(grownUp("Jules", "Step-dad")), options: sampleOptions }, "Jules waved."],
    ["two moms", { ...who(grownUp("Jess", "Mom"), grownUp("Kim", "Mom")), options: sampleOptions }, "Jess waved at Kim."],
    ["a name the parent's note uses", { ...ctx, options: { ...sampleOptions, instructions: "call her Rita" } }, "Rita set up the crib."],
    ["a name that is also a word", { ...who(grownUp("Rose", "Mom")), options: sampleOptions }, "Rose petals fell."],
  ])("not for %s", (_label, c, text) => {
    expect(familyNameIssues([page(3, text)], c, parentNotes(c))).toEqual([]);
  });

  it("a steering note names the parent only with the whole word", () => {
    const note = (instructions: string) => ({ ...ctx, options: { ...sampleOptions, instructions } });
    for (const [dad, words] of [["Sam", "Keep the same gentle bedtime feel."], ["Ed", "Show that Nell giggled a lot."], ["Dan", "End with a little dance."]]) {
      const c = { ...note(words), cast: [rita, grownUp(dad, "Dad")] };
      expect(familyNameIssues([page(1, `${dad} fixed the crib.`)], c, parentNotes(c))).toHaveLength(1);
    }
  });

  it("a full name is checked by its first word", () => {
    const smith = { ...who(grownUp("Jess Smith", "Mom")), options: sampleOptions };
    expect(familyNameNotes([page(1, "Jess smiled.")], smith)).toEqual(['Page 1 calls Mom "Jess" in the telling. Call her only "Mom" there, never "Jess" or "Mom Jess".']);
  });

  it("counts a glued name the net had to leave", () => {
    const jules = { ...who(grownUp("Jules", "Dad")), options: sampleOptions };
    const text = fixFamilyNames("Dad Jules' hat blew away.", jules);
    expect(familyNameNotes([page(4, text)], jules)).toEqual(['Page 4 calls Dad "Jules" in the telling. Call him only "Dad" there, never "Jules" or "Dad Jules".']);
  });
});

describe("the plan's character guide", () => {
  const look = { species: "a woman", look: "green coat" };
  const jess = grownUp("Jess", "Mom");
  const sam = grownUp("Sam", "Dad");

  it("names a real grown-up's entry by what the words call them, keeping its kind and look", () => {
    const guide = [{ name: "Mom Jess", ...look }, { name: "Dad (Sam)", species: "a man", look: "red cap" }, { name: "Nell", species: "a girl", look: "yellow boots" }];
    expect(realPeopleInGuide(guide, { cast: [jess, sam] })).toEqual([{ name: "Mom", ...look }, { name: "Dad", species: "a man", look: "red cap" }, { name: "Nell", species: "a girl", look: "yellow boots" }]);
    expect(realPeopleInGuide([{ name: "Jess", ...look }], { cast: [jess, sam] })).toEqual([{ name: "Mom", ...look }]);
  });

  it("never takes the entry of a hero, pet or child who shares a grown-up's first name", () => {
    const junior = realPeopleInGuide([{ name: "Sam", species: "a boy" }, { name: "Mom", ...look }, { name: "Dad Sam", species: "a man" }], { child: { ...nell, firstName: "Sam" }, cast: [jess, sam] });
    expect(junior).toEqual([{ name: "Sam", species: "a boy" }, { name: "Mom", ...look }, { name: "Dad", species: "a man" }]);
    const ava = realPeopleInGuide([{ name: "Ava", species: "a girl" }, { name: "Mom", ...look }], { child: { ...nell, firstName: "Ava" }, cast: [grownUp("Ava", "Mom")] });
    expect(ava).toEqual([{ name: "Ava", species: "a girl" }, { name: "Mom", ...look }]);
    const cat: CastMemberSnapshot = { id: "p8", kind: "pet", name: "Ginger", species: "cat", pronouns: "she" };
    expect(realPeopleInGuide([{ name: "Ginger", species: "an orange cat" }, { name: "Mom", ...look }], { child: nell, cast: [grownUp("Ginger", "Mom"), cat] })).toEqual([{ name: "Ginger", species: "an orange cat" }, { name: "Mom", ...look }]);
  });

  it("leaves theme characters and an entry that could be either of two moms", () => {
    const theme = { ...superhero(), supportingCast: [{ name: "Mama Goose", role: "a friend", look: "a white goose" }] };
    expect(realPeopleInGuide([{ name: "Mama Goose", ...look }], { cast: [jess, sam], theme })).toEqual([{ name: "Mama Goose", ...look }]);
    expect(realPeopleInGuide([{ name: "Mom", ...look }], { cast: [grownUp("Jess", "Mom"), grownUp("Kim", "Mom")] })).toEqual([{ name: "Mom", ...look }]);
  });
});

describe("the naming rule and reminder for the writer", () => {
  it("says each parent is only their word, and what never to write", () => {
    expect(namingRule(who(grownUp("Jess", "Mom"), grownUp("Sam", "Dad")))).toBe(
      'In every word a reader sees, Jess is only "Mom" and Sam is only "Dad" (the narrator may also say "Nell\'s mom" or "Nell\'s dad"): never "Mom Jess", "Jess", "Dad Sam" or "Sam". Follow the parent\'s notes if they ask for other words for someone.',
    );
    expect(namesReminder(who(grownUp("Jess", "Mom"), grownUp("Sam", "Dad")))).toBe(
      '- Call everyone by these names only: Nell, Mom, Dad (never "Mom Jess" or "Dad Sam"), unless the parent\'s notes ask for other words for someone.',
    );
  });

  it("never forbids a first name the hero goes by too", () => {
    const junior = who(grownUp("Jess", "Mom"), grownUp("Sam", "Dad"));
    expect(namingRule({ ...junior, child: { ...nell, firstName: "Sam" } })).toBe(
      'In every word a reader sees, Jess is only "Mom" and the grown-up Sam is only "Dad" (the narrator may also say "Sam\'s mom" or "Sam\'s dad"): never "Mom Jess", "Jess" or "Dad Sam". "Sam" on its own is always the other Sam in this book, never Dad. Follow the parent\'s notes if they ask for other words for someone.',
    );
  });

  it("says Nell's mom or dad only for a real parent, never for a grandparent called Papa or Mama", () => {
    expect(namingRule(who(grownUp("Jess", "Mom"), grownUp("Joe", "Grandpa", { nickname: "Papa" })))).toBe(
      'In every word a reader sees, Jess is only "Mom" and Joe is only "Papa" (the narrator may also say "Nell\'s mom"): never "Mom Jess", "Jess", "Papa Joe" or "Joe". Follow the parent\'s notes if they ask for other words for someone.',
    );
    expect(namingRule(who(grownUp("Joe", "Papa (Mom's dad)")))).not.toContain("narrator");
    expect(namingRule(who(grownUp("Ann", "Grandma", { nickname: "Mama" })))).not.toContain("narrator");
    expect(namingRule(who(grownUp("Bina", "Mom", { nickname: "Mama" })))).toContain('(the narrator may also say "Nell\'s mom")');
    expect(STORY_SYSTEM_PROMPT).toContain('what they are to the child as whoTheyAre gives it ("Nell\'s mom", "her grandpa")');
  });

  it("two moms go by their first names", () => {
    const twoMoms = who(grownUp("Jess", "Mom"), grownUp("Kim", "Mom"));
    expect(namingRule(twoMoms)).toBe('Nell has two moms here, so each goes by their first name (Jess, Kim); together they are "Nell\'s moms". Follow the parent\'s notes if they ask for other words for someone.');
    expect(namesReminder(twoMoms)).toBe("- Call everyone by these names only: Nell, Jess, Kim, unless the parent's notes ask for other words for someone.");
  });

  it("a title only one person has, and two people with the same nickname", () => {
    expect(namingRule(who(grownUp("Rose", "Grandma"), grownUp("Lily", "Aunt")))).toBe('"Grandma Rose" may be just "Grandma" after the first time. Follow the parent\'s notes if they ask for other words for someone.');
    expect(namingRule(who(grownUp("Jo", "Grandma", { nickname: "Nana" }), grownUp("Rose", "Grandma", { nickname: "Nana" })))).toBe(
      '"Nana Jo" and "Nana Rose" always keep their first names so the reader can tell them apart. Follow the parent\'s notes if they ask for other words for someone.',
    );
  });

  it("says nothing when there is nothing to say", () => {
    const pet: CastMemberSnapshot = { id: "p1", kind: "pet", name: "Biscuit", species: "beagle", pronouns: "he" };
    expect(namingRule(who(pet))).toBeNull();
    expect(namingRule(who(grownUp("Lily", "Aunt")))).toBeNull();
    expect(namesReminder(who())).toBe("");
    expect(namesReminder(who(grownUp("Jules", "Step-dad")))).toBe("");
  });
});

describe("the continuity plan sees one person in Mom and her first name", () => {
  const rita = grownUp("Rita", "Mom");
  const ctx = { child: sampleChild, theme: superhero(), options: sampleOptions, cast: [rita] };
  const guide = [{ name: "Mom", species: "a woman", look: "green coat" }];
  const scene = (): Scene => ({ action: "Mom stirs the soup", characters: ["Rita (Mom)"], setting: "the kitchen", mood: "warm", framing: "from the side", mustShow: ["the soup pot"], continuity: "", place: "kitchen" });
  const step = (page: number, spot: string): StateStep => ({ page, spot, facing: "", value: "", because: "soup" });
  const set = (subject: string): SetSheet => ({
    world: "a cozy yellow kitchen with a red rug",
    places: [{ id: "kitchen", name: "the kitchen", indoor: true, layout: "seen from the side, the stove on the left and the table on the right", spots: [{ id: "by-stove", at: "at the stove on the left" }, { id: "by-table", at: "at the table on the right" }] }],
    props: [],
    platePlace: "",
    states: [{ subject, aspect: "where", steps: [step(1, "by-stove"), step(2, "by-table")] }],
  });
  const pages = [{ pageNumber: 1, scene: scene() }, { pageNumber: 2, scene: scene() }];
  const words = [{ pageNumber: 1, text: "Mom stirs the soup." }, { pageNumber: 2, text: "Mom sets the soup on the table." }];

  it.each(["Rita", "Mom"])("with a where track for %s", (subject) => {
    const names = planNames(ctx, guide, set(subject));
    expect(names.people).toContain("Rita (Mom)");
    expect(stateProblems(set(subject), pages, words, names).filter((p) => /has no where/.test(p))).toEqual([]);
  });
});

describe("the prompts", () => {
  const rita = grownUp("Rita", "Mom");
  const sam = grownUp("Sam", "Dad");
  const ctx: StoryContext = { child: sampleChild, theme: superhero(), options: { ...sampleOptions, spotlightId: rita.id }, cast: [rita, sam] };

  it("the brief gives each person what the words call them, and their first name only for the notes", () => {
    const brief = JSON.parse(describeContext(ctx));
    expect(brief.otherPeopleInTheStory[0]).toMatchObject({ callThem: "Mom", firstName: "Rita" });
    expect(brief.otherPeopleInTheStory[0]).not.toHaveProperty("name");
    expect(brief.otherPeopleInTheStory[0]).not.toHaveProperty("whatTheChildCallsThem");
    expect(brief.child.callThem).toBe("Teddy");
    expect(brief.family.namesInTheWords).toContain('never "Mom Rita"');
    expect(brief.storyCentersOn).toBe("Mom");
    expect(spotlightName(ctx)).toBe("Mom");
  });

  it("a newborn hero is never Baby Nell", () => {
    const baby = { ...ctx, child: { ...nell, age: 0, newborn: true } };
    expect(newbornHeroBlock(baby)).toContain('never "Baby Nell" or "Little Nell"');
    expect(newbornHeroBlock({ ...baby, child: { ...baby.child, firstName: "Baby Bea" } })).not.toMatch(/never "Baby Baby Bea"/);
  });

  it("the manuscript ends with the names to use, and the one-page rewrite and editor never show the glued name", async () => {
    const outline = (await new MockStoryProvider().generateOutline(ctx)).value;
    expect(manuscriptPrompt(ctx, outline)).toContain('- Call everyone by these names only: Teddy, Mom, Dad (never "Mom Rita" or "Dad Sam")');
    const one = revisePrompt("Old line.", null, "make it funnier", ctx, { characters: [{ name: "Mom Rita", species: "a woman" }] });
    expect(one).toContain("Characters (keep each one's kind and the same names): Mom: a woman");
    expect(one).toContain('Rita is only "Mom"');
    const editor = editorPrompt(ctx, { ...outline, characters: [] }, [{ pageNumber: 1, text: "Mom waved at Teddy." }]);
    expect(editor).toContain("Mom (Teddy's mom), Dad (Teddy's dad)");
    expect(editor).toContain("never ask for a first name to be added");
    expect(editor).not.toContain("Rita");
  });

  it("the editor is never told to flag a titled name the list allows", async () => {
    const titled: StoryContext = { ...ctx, options: sampleOptions, cast: [grownUp("Lily", "Aunt"), grownUp("Rose", "Grandma")] };
    const outline = (await new MockStoryProvider().generateOutline(titled)).value;
    const editor = editorPrompt(titled, { ...outline, characters: [] }, [{ pageNumber: 1, text: "Aunt Lily waved at Teddy." }]);
    expect(editor).toContain("Aunt Lily (Teddy's aunt), Grandma Rose (Teddy's grandma)");
    expect(editor).toContain("flag as minor any page that puts a first name right after a family word, unless this list names them that way");
  });
});
