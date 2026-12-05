import type { ReadingLevel } from "./book";
import { VOICES, type VoiceId } from "./voices";

/**
 * Rules for the words that get printed in a book: line lengths for verse,
 * and no long dashes. Used to send drafts back and to clean final text.
 */

interface VerseShape {
  /** Most words allowed on one line of verse. */
  maxWordsPerLine: number;
  /** Most lines of verse on one page. */
  maxLines: number;
}

/** Verse limits per voice and reading level; null means prose (no line limits). */
const VERSE: Partial<Record<VoiceId, Partial<Record<ReadingLevel, VerseShape>>>> = {
  "rhyming-mischief": {
    "2-4": { maxWordsPerLine: 8, maxLines: 2 },
    "4-6": { maxWordsPerLine: 10, maxLines: 4 },
  },
};

export function verseShape(voice: VoiceId | undefined, level: ReadingLevel): VerseShape | null {
  return (voice && VERSE[voice]?.[level]) || null;
}

function words(line: string): number {
  return line.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;
}

/** Problems with verse length, phrased as instructions for a redraft. */
export function verseProblems(pages: Array<{ pageNumber: number; text: string }>, voice: VoiceId | undefined, level: ReadingLevel): string[] {
  const shape = verseShape(voice, level);
  if (!shape) return [];
  const problems: string[] = [];
  for (const p of pages) {
    const lines = p.text.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length > shape.maxLines) problems.push(`Page ${p.pageNumber} has ${lines.length} lines; use at most ${shape.maxLines}.`);
    lines.forEach((line, i) => {
      const n = words(line);
      if (n > shape.maxWordsPerLine) problems.push(`Page ${p.pageNumber}, line ${i + 1} has ${n} words; keep every line to ${shape.maxWordsPerLine} words or fewer: ${JSON.stringify(line)}`);
    });
  }
  return problems.slice(0, 12);
}

/** Problems with prose page length for voices that cap it, phrased as instructions for a redraft. */
export function proseProblems(pages: Array<{ pageNumber: number; text: string }>, voice: VoiceId | undefined, level: ReadingLevel): string[] {
  const cap = voice ? VOICES[voice]?.maxWordsPerPage?.[level] : undefined;
  if (!cap) return [];
  return pages
    .map((p) => ({ page: p.pageNumber, n: words(p.text) }))
    .filter((p) => p.n > cap)
    .map((p) => `Page ${p.page} has ${p.n} words; keep it to ${cap} words or fewer. Cut explaining and repeated details, never events.`)
    .slice(0, 12);
}

/**
 * Replaces long dashes (em and en dashes) with plain punctuation: a dash that
 * trails off before a question mark, quote or line end becomes "...", a dash
 * that starts a line is dropped, and any other dash becomes a comma.
 */
export function cleanDashes(text: string): string {
  const dash = "[\\u2014\\u2013]";
  return text
    .replace(new RegExp(`^[ \\t]*${dash}[ \\t]*`, "gm"), "")
    .replace(new RegExp(`[ \\t]*${dash}[ \\t]*(?=[?!'"\\u2019\\u201d]|$)`, "gm"), "...")
    .replace(new RegExp(`([!?.])[ \\t]*${dash}[ \\t]*`, "g"), "$1 ")
    .replace(new RegExp(`[ \\t]*${dash}[ \\t]*`, "g"), ", ")
    .replace(/,\s*([,.!?;:])/g, "$1")
    .replace(/[ \t]+$/gm, "");
}

// A character's own words, then who thought them: "Out one way, back the other, he thought."
const THOUGHT_AFTER = /(?<=^|[.!?]["\u201d\u2019)]?\s+)([^"\u201c\u201d.!?\n]+?),\s+(he|she|they|[A-Z][\p{L}'\u2019-]*)\s+(thought|wondered)(?=[.!?])/gu;
// The same with the order turned round: "Out one way, thought Theo."
const THOUGHT_INVERTED = /(?<=^|[.!?]["\u201d\u2019)]?\s+)([^"\u201c\u201d.!?\n]+?),\s+(thought|wondered)\s+(he|she|they|[A-Z][\p{L}'\u2019-]*)(?=[.!?])/gu;

/**
 * Puts a character's thought in their own words in quotation marks, like speech:
 *   Out one way, back the other, he thought.  ->  "Out one way, back the other," he thought.
 *   Out one way, thought Theo.                ->  "Out one way," thought Theo.
 * A thought told about ("Theo thought hard.", "Theo thought of the low wall.") is left alone, and
 * so is a sentence that already has quotation marks.
 */
export function quoteThoughts(text: string): string {
  return text.replace(THOUGHT_AFTER, '"$1," $2 $3').replace(THOUGHT_INVERTED, '"$1," $2 $3');
}

/** Story text as a reader sees it: no long dashes, and thoughts quoted like speech. */
export function cleanStoryText(text: string): string {
  return quoteThoughts(cleanDashes(text));
}

/** A book title: no dashes and no commas (the owner's rule for every title), single-spaced. */
export function cleanTitle(title: string): string {
  return cleanDashes(title).replace(/\s*,\s*/g, " ").replace(/\s{2,}/g, " ").trim();
}

/**
 * A title shown as a heading (a theme name): cleaned like a book title, a hyphen standing
 * alone between spaces is dropped like a dash (hyphens inside words stay), and it starts
 * with a capital letter.
 */
export function cleanHeading(title: string): string {
  const t = cleanTitle(title.replace(/(^|\s)-+(?=\s|$)/g, " "));
  return t.charAt(0).toUpperCase() + t.slice(1);
}
