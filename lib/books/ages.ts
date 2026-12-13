/**
 * A story's words never say how old anyone is in years ("Lucy, who was three", "six-year-old Owen",
 * "aged six"). The writer is told each child's age only so they talk, act and look their age; saying
 * it adds nothing to the story. The exceptions are ages the parent's own words ask for (a sixth
 * birthday, "she's turning six", "say that Lucy is three"), and a baby turning one in a story that
 * follows the baby's first year. Months and weeks are never counted ("at six months").
 *
 * ageIssues reports each page that does, for the editor's fix-up step (lib/providers/anthropic/story.ts),
 * and ageNotes says the same in one line each, for a soft retry.
 * Pure: no database and no provider imports.
 */
import type { EditorIssue } from "../schemas/story";
import type { StoryContext } from "../providers/story/types";

const NUMBER_WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen"];
/** An age a child might have, in words or digits (1 to 18): never "a hundred-year-old tree". */
const N = `(?:${NUMBER_WORDS.join("|")}|1[0-8]|[1-9])`;
const APOS = `['’]`;
const S = "[ \\t\\u00a0]+";
const SOFT = `(?:(?:just|only|almost|nearly|now|already|barely|still)${S}){0,2}`;
const HALF = `(?:${S}and${S}a${S}half)?`;
/** What may follow a bare age at the end of its clause ("who was three," "Lucy was six when..."). */
const CLAUSE_END = `(?![\\p{L}\\d-])(?=\\s*(?:[,.;:!?)"”’]|$|(?:and|but|now|today|tomorrow|this|so|then|when|that|before|last|next)\\b))`;
/** Capitalized words that start a sentence but are never a person ("It was six.", "Bedtime was seven."). */
const NOT_A_PERSON = `(?!(?:It|That|This|There|These|Those|What|Which|Here|Who|Where|When|Now|Then|Everything|Nothing|Something|Number|Page|Step|Score|Day|Night|Today|Tonight|Dinner|Lunch|Breakfast|Supper|Tea|Snack|School|Class|Recess|Practice|Kickoff|Kick-off|\\p{L}*time)\\b)`;
/** A capitalized name ("Lucy"), never a sentence-start word that is not a person. */
const NAME = `${NOT_A_PERSON}\\p{Lu}[\\p{L}'’-]*`;
/** Lowercase words for a child ("his brother", "the twins"). */
const KIN = `(?:sister|brother|cousin|twin|baby|sisters|brothers|cousins|twins|kids|children)`;

/** Phrases that say someone's age in years. */
const AGE_PATTERNS: RegExp[] = [
  // "six-year-old", "six years old", "6 year old", "a four-and-a-half-year-old"
  new RegExp(`(?<![\\p{L}\\d-])${N}(?:[- ]and[- ]a[- ]half)?[- ]years?[- ]olds?(?![\\p{L}])`, "iu"),
  // "aged six", "at age six", "at the age of three"
  new RegExp(`(?<![\\p{L}])(?:aged|age(?:${S}of)?)${S}${N}(?![\\p{L}\\d-])`, "iu"),
  // "who was three,", "who's only six", "who were five", "who are six and eight"
  new RegExp(`(?<![\\p{L}])who(?:${S}(?:is|was|are|were)|${APOS}s|${APOS}re)${S}${SOFT}${N}${HALF}${CLAUSE_END}`, "iu"),
  // "she was only four.", "She's three!", "you're only three", "I'm six!", "They're both five", "Lucy was six when",
  // "Lucy's three, so", "his brother was six and", "The twins were four,"
  new RegExp(
    `(?<![\\p{L}])(?:(?:[Hh]e|[Ss]he|[Yy]ou)(?:${S}(?:is|was|are|were)|${APOS}s|${APOS}re)|I(?:${S}am|${APOS}m)|[Tt]hey(?:${S}(?:are|were)|${APOS}re)${S}both|${NAME}(?:${S}(?:is|was)|${APOS}s)|(?:${NAME}${S}and${S}${NAME}|[Tt]hey)${S}(?:are|were)${S}both|${KIN}${S}(?:is|was|are|were))${S}${SOFT}${N}${HALF}${CLAUSE_END}`,
    "u",
  ),
  // "turned six", "who'd just turned three", "is turning six next week": with a person before it
  new RegExp(`(?<![\\p{L}])(?:[Hh]e|[Ss]he|[Tt]hey|I|[Ww]ho|${NAME})(?:${APOS}d|${S}(?:had|has|is|was|were))?(?:${S}just)?${S}turn(?:ed|s|ing)${S}${N}${CLAUSE_END}`, "u"),
  // "Owen, almost six, ..." (only with a word like almost or just: "Ben, five, and Lucy, three" may be counting)
  new RegExp(`${NAME},${S}(?:just|only|almost|nearly|barely)${S}${N}${HALF}(?=\\s*,|${S}and\\b)`, "u"),
];

/** The age a phrase says, as a number (null when it has none). */
function ageIn(phrase: string): number | null {
  const m = new RegExp(`(?<![\\p{L}\\d])(${N})(?![\\p{L}\\d])`, "iu").exec(phrase);
  if (!m) return null;
  const w = m[1].toLowerCase();
  const i = NUMBER_WORDS.indexOf(w);
  return i >= 0 ? i + 1 : Number(w);
}

/** The ages a book's words may say: every age, or only these. */
export interface AgeAllowance {
  all?: boolean;
  ages?: Set<number>;
}

/** The first phrase in this text that says someone's age in years (and an age the allowance doesn't cover), or null. */
export function statedAge(text: string, allow: AgeAllowance = {}): string | null {
  if (allow.all) return null;
  let first: { at: number; phrase: string } | null = null;
  for (const re of AGE_PATTERNS) {
    for (const m of text.matchAll(new RegExp(re.source, `${re.flags}g`))) {
      const n = ageIn(m[0]);
      if (n != null && allow.ages?.has(n)) continue;
      if (!first || m.index < first.at) first = { at: m.index, phrase: m[0].trim() };
      break;
    }
  }
  return first?.phrase ?? null;
}

const NEGATED = /\b(?:don['’]?t|do not|doesn['’]?t|never|no|not|stop|remove|take out|leave out|cut|delete|drop|without|instead of)\b/i;
const ASKS = /\b(?:say|says|saying|mention|mentions|tell|tells|include|write|add|show|note|call)\b/i;
const BIRTHDAY = new RegExp(`(?<![\\p{L}\\d])(${N})(?:st|nd|rd|th)?${S}birthday\\b`, "giu");
const TURNING = new RegExp(`\\bturn(?:s|ing|ed)?${S}(${N})(?![\\p{L}\\d])`, "giu");

/**
 * The ages the parent's own words ask the story to say. A birthday or a turning age with a number
 * ("her 6th birthday", "Theo is turning five") allows that age. A note that asks for words ("say that
 * Lucy is three", "mention how old everyone is") allows the age it gives, or every age when it gives
 * none. A note that says no ("please don't mention ages", "take out 'who was three'") allows nothing,
 * and so does a plain fact ("Theo is 4 and learning to share"). parts (each person's part in the
 * story) only ever count for a birthday or a turning age.
 */
export function allowedAges(notes: string[], parts: string[] = []): AgeAllowance {
  const ages = new Set<number>();
  let all = false;
  const numbers = (text: string, re: RegExp) => {
    for (const m of text.matchAll(re)) {
      const n = ageIn(m[1]);
      if (n != null) ages.add(n);
    }
  };
  for (const note of [...notes, ...parts]) {
    if (NEGATED.test(note)) continue;
    numbers(note, BIRTHDAY);
    numbers(note, TURNING);
  }
  for (const note of notes) {
    if (NEGATED.test(note) || !ASKS.test(note)) continue;
    const said = statedAge(note);
    const n = said ? ageIn(said) : null;
    if (n != null) ages.add(n);
    else if (/\bhow old\b|\bages?\b/i.test(note)) all = true;
  }
  return { all, ages };
}

/**
 * What this book's words may say about ages: the parent's own steering words (their instructions, what
 * the story is about, their feedback and a change they ask for now, plus each person's part, never a
 * profile's "about"), and a first birthday in a story that follows a baby's first year.
 */
export function ageAllowance(ctx: Pick<StoryContext, "options"> & Partial<Pick<StoryContext, "cast">>, opts: { extra?: string; growingBaby?: boolean } = {}): AgeAllowance {
  const o = ctx.options;
  const notes = [o.instructions, o.storyAbout, o.storyFeedback?.note, opts.extra].filter((x): x is string => !!x?.trim());
  const parts = (ctx.cast ?? []).map((m) => m.part).filter((x): x is string => !!x?.trim());
  const allow = allowedAges(notes, parts);
  if (opts.growingBaby) (allow.ages ??= new Set()).add(1);
  return allow;
}

/** Text to check: a story page, or (with a label) the back cover or a page's new words. */
export type AgeText = { pageNumber: number; text: string; label?: string };

/** Pages (and the back cover) whose words say how old someone is. One minor issue per page, at most 6. */
export function ageIssues(pages: AgeText[], allow: AgeAllowance = {}): EditorIssue[] {
  const issues: EditorIssue[] = [];
  for (const p of pages) {
    const phrase = p.text ? statedAge(p.text, allow) : null;
    if (!phrase) continue;
    const cover = p.label === "The back cover";
    issues.push({
      page: p.pageNumber,
      problem: `${p.label ?? `Page ${p.pageNumber}`} says how old someone is ("${phrase}"). The story never needs anyone's age.`,
      fix: cover
        ? `Return a new backCoverBlurb without the age, otherwise the same. It now reads: "${p.text.length > 230 ? `${p.text.slice(0, 227)}...` : p.text}"`
        : "Take the age out and keep the sentence reading smoothly (just the name, or what they do that shows how big or little they are). Never say how old anyone is in years.",
      severity: "minor",
    });
    if (issues.length === 6) break;
  }
  return issues;
}

/** ageIssues as one line each, for a soft retry. */
export function ageNotes(pages: AgeText[], allow: AgeAllowance = {}): string[] {
  return ageIssues(pages, allow).map((i) => `${i.problem} ${i.fix}`);
}
