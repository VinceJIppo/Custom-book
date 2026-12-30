import { describe, expect, it } from "vitest";
import { cleanDashes, cleanStoryText, quoteThoughts, verseProblems, verseShape } from "@/lib/schemas/storyText";

describe("long dashes are removed from printed words", () => {
  it.each([
    ["Zizzle bounced in—polka-dot paws, spiral tail—and sang,", "Zizzle bounced in, polka-dot paws, spiral tail, and sang,"],
    ["'A sock sneezed ah-ah-ah—?' 'CHOO!'", "'A sock sneezed ah-ah-ah...?' 'CHOO!'"],
    ["whoosh round the top—\nand they bumped", "whoosh round the top...\nand they bumped"],
    ["'No giggling! Very Serious Day!—that's what I said.", "'No giggling! Very Serious Day! that's what I said."],
    ["the long cord – plunk – went nowhere", "the long cord, plunk, went nowhere"],
    ["—And then the bell rang.", "And then the bell rang."],
    ["Spring-wheeled, loop-the-loop: hyphens stay.", "Spring-wheeled, loop-the-loop: hyphens stay."],
  ])("%s", (input, expected) => {
    expect(cleanDashes(input)).toBe(expected);
  });
});

describe("verse line limits", () => {
  it("apply only to rhyming verse for ages 2 to 6", () => {
    expect(verseShape("rhyming-mischief", "2-4")).toEqual({ maxWordsPerLine: 8, maxLines: 2, proseRule: expect.stringMatching(/^One short, simple sentence per page/) });
    expect(verseShape("rhyming-mischief", "4-6")).toEqual({ maxWordsPerLine: 10, maxLines: 4 });
    expect(verseShape("rhyming-mischief", "6-8")).toBeNull();
    expect(verseShape("classic", "4-6")).toBeNull();
    expect(verseShape(undefined, "4-6")).toBeNull();
  });
  it("names the page, line and limit", () => {
    const pages = [
      { pageNumber: 1, text: "Oliver woke in moon pajamas and gasped at the sight:\nhis bed on the ceiling, the whole town upside-down in the morning light!" },
      { pageNumber: 2, text: "One\nTwo\nThree\nFour\nFive" },
      { pageNumber: 3, text: "Short and bouncy,\nhappy and flouncy." },
    ];
    const p = verseProblems(pages, "rhyming-mischief", "4-6");
    expect(p).toContain("Page 2 has 5 lines; use at most 4.");
    expect(p.some((x) => x.startsWith("Page 1, line 2 has 13 words; keep every line to 10 words or fewer"))).toBe(true);
    expect(p.some((x) => x.startsWith("Page 1, line 1"))).toBe(false); // 10 words is fine
    expect(p.some((x) => x.startsWith("Page 3"))).toBe(false);
    expect(verseProblems(pages, "classic", "4-6")).toEqual([]);
  });
});

describe("book titles", () => {
  it("never keep a comma or a dash", async () => {
    const { cleanTitle } = await import("@/lib/schemas/storyText");
    expect(cleanTitle("Theo, Oliver and the Moon Picnic")).toBe("Theo Oliver and the Moon Picnic");
    expect(cleanTitle("Theo — and the Rainbow Seed")).toBe("Theo and the Rainbow Seed");
    expect(cleanTitle("Theo and the Rainbow Seed")).toBe("Theo and the Rainbow Seed");
  });

  it("headings (theme names) also drop a lone hyphen and start with a capital", async () => {
    const { cleanHeading } = await import("@/lib/schemas/storyText");
    expect(cleanHeading("pip, pop")).toBe("Pip pop");
    expect(cleanHeading("Pip - the Moon Garden")).toBe("Pip the Moon Garden");
    expect(cleanHeading("A -")).toBe("A");
    expect(cleanHeading("- Moon Garden")).toBe("Moon Garden");
    expect(cleanHeading("Moon-Glow Meadow")).toBe("Moon-Glow Meadow");
  });
});

describe("a character's thoughts in their own words are quoted like speech", () => {
  it("adds quotation marks to an unquoted thought", () => {
    expect(quoteThoughts("Out one way, back the other, he thought.")).toBe('"Out one way, back the other," he thought.');
    expect(quoteThoughts("Theo looked at the bend. Not yet, thought Theo. Then he smiled.")).toBe('Theo looked at the bend. "Not yet," thought Theo. Then he smiled.');
    expect(quoteThoughts("He looked up.\nToo high, she thought!")).toBe('He looked up.\n"Too high," she thought!');
  });
  it("leaves told thoughts and quoted thoughts alone", () => {
    for (const s of ["Back at the wall, Theo thought hard.", "Looking at the tree, Theo thought of the low wall at home.", "Theo thought about his sandcastles.", '"I can do it," Theo thought.', "Luma thought for a long time."]) {
      expect(quoteThoughts(s)).toBe(s);
    }
  });
  it("is part of the clean-up every page of story text gets", () => {
    expect(cleanStoryText("Up we go — up, Theo thought.")).toBe('"Up we go, up," Theo thought.');
  });
});
