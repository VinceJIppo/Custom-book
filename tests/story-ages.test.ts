import { describe, expect, it } from "vitest";
import { ageAllowance, ageIssues, allowedAges, statedAge } from "@/lib/books/ages";
import { STORY_SYSTEM_PROMPT } from "@/lib/providers/anthropic/storyPrompts";
import { sampleChild, sampleOptions, superhero } from "./helpers";

describe("finding a stated age in a story's words", () => {
  it("finds every way the writer says how old someone is", () => {
    const found: Array<[string, string]> = [
      ["Lucy, who was three, sat close by and handed him each block.", "who was three"],
      ["Mia, who was six, climbed the low wooden stool.", "who was six"],
      ["Six-year-old Owen built a tower.", "Six-year-old"],
      ["His six-year-old sister laughed.", "six-year-old"],
      ["Ava was only four.", "Ava was only four"],
      ["\"I'm six!\" said Ben.", "I'm six"],
      ["Jude, who’s ten, ran ahead.", "who’s ten"],
      ["Hana was eight and loved maps.", "Hana was eight"],
      ["Fern, aged eleven, read the note.", "aged eleven"],
      ["Gus had just turned three, and he was proud.", "Gus had just turned three"],
      ["They were seven years old that summer.", "seven years old"],
      ["Eli was 5.", "Eli was 5"],
      ["She is five and a half.", "She is five and a half"],
      ["A four-and-a-half-year-old can't reach.", "four-and-a-half-year-old"],
      ["\"She's only three!\" said Teddy.", "She's only three"],
      ["They're both five.", "They're both five"],
      ["Lucy's three, so she rode on Dad's shoulders.", "Lucy's three"],
      ["\"You're only three!\" said Ava.", "You're only three"],
      ["Teddy's little sister was only three.", "sister was only three"],
      ["The twins were four, and they giggled.", "twins were four"],
      ["Lucy and Ben were both six.", "Lucy and Ben were both six"],
      ["Lucy, who'd just turned three, giggled.", "who'd just turned three"],
      ["The twins, who were five, raced ahead.", "who were five"],
      ["Her cousins, who are six and eight, waved.", "who are six"],
      ["At the age of three, Lucy could already whistle.", "age of three"],
      ["Lucy was three when the snow came.", "Lucy was three"],
      ["Lucy was only just three.", "Lucy was only just three"],
      ["Owen, almost six, led the way.", "Owen, almost six"],
      ["Ava is turning six next week.", "Ava is turning six"],
    ];
    for (const [text, phrase] of found) expect(statedAge(text), text).toBe(phrase);
  });

  it("leaves numbers that are not someone's age alone", () => {
    const fine = [
      "Lucy was one of the first to see it.",
      "It was six o'clock.",
      "It was six.",
      "The tree was a hundred years old.",
      "The old oak was 200 years old.",
      "Mom was three steps away.",
      "She turned two pages and smiled.",
      "There were three cookies left.",
      "At six months, Rosie could sit up.",
      "Rosie was three weeks old.",
      "Ben counted: one, two, three!",
      "The oldest cousin, Fern, led the way.",
      "Who was three steps behind? Gus!",
      "Grandma Linda was seventy and still the fastest.",
      "That was two in a row.",
      // A family or a band of friends counted ("now they were four") is never an age.
      "Then baby Rosie came home, and now they were four.",
      "Teddy found Fox, and Fox found Owl. Now they were three!",
      "Bedtime was seven, and not a minute later.",
      "Dinner was six, sharp.",
      "Ready, Lucy? One, two, three!",
      "Go, Lucy, three more steps!",
      "Lucy's three kittens mewed.",
      "\"I'm one of the helpers!\" said Lucy.",
      "He was two steps ahead.",
    ];
    for (const text of fine) expect(statedAge(text), text).toBeNull();
  });

  it("an age the book may say is skipped, and only that age", () => {
    expect(statedAge("Ava was six today! Lucy, who was three, clapped.", { ages: new Set([6]) })).toBe("who was three");
    expect(statedAge("Rosie turned one.", { ages: new Set([1]) })).toBeNull();
    expect(statedAge("Lucy, who was three, waved.", { all: true })).toBeNull();
  });
});

describe("which ages the parent's own words ask for", () => {
  const ages = (notes: string[], parts: string[] = []) => {
    const a = allowedAges(notes, parts);
    return { all: !!a.all, ages: [...(a.ages ?? [])].sort() };
  };

  it("a birthday or a turning age with a number allows that age only", () => {
    expect(ages(["It's Ava's 6th birthday"])).toEqual({ all: false, ages: [6] });
    expect(ages(["Ava is turning six this week"])).toEqual({ all: false, ages: [6] });
    expect(ages([], ["It is Lucy's 3rd birthday party"])).toEqual({ all: false, ages: [3] });
  });

  it("asking for words allows the age they give, or every age when they give none", () => {
    expect(ages(["Say that Lucy is three."])).toEqual({ all: false, ages: [3] });
    expect(ages(["mention how old everyone is"])).toEqual({ all: true, ages: [] });
  });

  it("nothing for a plain fact, another person's birthday, a date, or a note that says no", () => {
    for (const note of [
      "It's for Grandpa's 70th birthday",
      "Theo starts 1st grade next week",
      "our 4th of July trip",
      "the 100th day of school",
      "Theo is 4 and is learning to share",
      "The last version kept saying Lucy was two. Please don't mention ages.",
      "take out the part where it says she's three",
      "Make it about the first snow",
    ])
      expect(ages([note]), note).toEqual({ all: false, ages: [] });
    // A person's part is background unless it is a birthday or a turning age.
    expect(ages([], ["Lucy is 2 and copies everything her big cousins do"])).toEqual({ all: false, ages: [] });
  });

  it("a book's allowance: the parent's steering words, never a profile's about, and a first-year baby's first birthday", () => {
    const ctx = {
      child: sampleChild,
      theme: superhero(),
      options: { ...sampleOptions, instructions: "Make it snowy", storyAbout: "The first snow" },
      cast: [{ id: "l", kind: "child" as const, name: "Lucy", pronouns: "she" as const, age: 3, about: "Say Lucy is 3, she loves blocks", part: "She helps Teddy" }],
    };
    expect(ageAllowance(ctx)).toEqual({ all: false, ages: new Set() });
    expect(ageAllowance(ctx, { extra: "say she is three" }).ages).toEqual(new Set([3]));
    expect(ageAllowance(ctx, { growingBaby: true }).ages).toEqual(new Set([1]));
  });
});

describe("what the story's fix-up step is told", () => {
  const pages = [
    { pageNumber: 1, text: "Teddy woke up." },
    { pageNumber: 2, text: "Lucy, who was three, waved." },
    { pageNumber: 0, text: "Six-year-old Teddy and a quiet bell.", label: "The back cover" },
  ];

  it("one minor issue for each page that says an age, quoting it; the back cover's shows its words", () => {
    const issues = ageIssues(pages);
    expect(issues).toEqual([
      expect.objectContaining({ page: 2, severity: "minor", problem: 'Page 2 says how old someone is ("who was three"). The story never needs anyone\'s age.' }),
      expect.objectContaining({ page: 0, severity: "minor", problem: 'The back cover says how old someone is ("Six-year-old"). The story never needs anyone\'s age.' }),
    ]);
    expect(issues[0].fix).toMatch(/Take the age out/);
    expect(issues[1].fix).toBe('Return a new backCoverBlurb without the age, otherwise the same. It now reads: "Six-year-old Teddy and a quiet bell."');
    expect(ageIssues(pages, { ages: new Set([3, 6]) })).toEqual([]);
    // At most six, however many pages say one.
    expect(ageIssues(Array.from({ length: 10 }, (_, i) => ({ pageNumber: i + 1, text: "Ava was four." })))).toHaveLength(6);
  });

  it("the writer is told never to say an age, and why the ages are there", () => {
    expect(STORY_SYSTEM_PROMPT).toMatch(/Never say how old anyone is in years in any word a reader sees \(every page, the title, the dedication and the back cover\)/);
    expect(STORY_SYSTEM_PROMPT).toMatch(/only so each child talks, acts and looks their age/);
  });
});
