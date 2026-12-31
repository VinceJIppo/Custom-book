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
const ORDINAL_WORDS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth"];
/** An age a child might have, in words or digits (1 to 18): never "a hundred-year-old tree". */
const N = `(?:${NUMBER_WORDS.join("|")}|1[0-8]|[1-9])`;
/** A birthday's number: "sixth", "6th" (1 to 18). */
const NTH = `(?:${ORDINAL_WORDS.join("|")}|(?:1[0-8]|[1-9])(?:st|nd|rd|th))`;
const APOS = `['’]`;
const S = "[ \\t\\u00a0]+";
const SOFT = `(?:(?:just|only|almost|nearly|now|already|barely|still)${S}){0,2}`;
const HALF = `(?:(?:${S}|-)and(?:${S}|-)a(?:${S}|-)half)?`;
/**
 * What may follow a bare age at the end of its clause: punctuation, a dash, the end of a verse line,
 * or a word that ends the clause ("who was three," "Lucy was six when...", "turned four in May").
 */
const CLAUSE_END = `(?![\\p{L}\\d])(?=[ \\t]*(?:\\r?\\n|[,.;:!?)"”’—–]|-(?!\\p{L})|$|(?:and|but|now|today|tomorrow|yesterday|this|so|then|when|that|before|last|next|in|on)\\b))`;
/** Capitalized words that start a sentence but are never a person ("It was six.", "Bedtime was seven."). */
const NOT_A_PERSON = `(?!(?:It|That|This|There|These|Those|What|Which|Here|Who|Where|When|Now|Then|Everything|Nothing|Something|Number|Page|Step|Score|Day|Night|Today|Tonight|Dinner|Lunch|Breakfast|Supper|Tea|Snack|School|Class|Recess|Practice|Kickoff|Kick-off|\\p{L}*time)\\b)`;
/** A capitalized name ("Lucy", "O'Brien", "Mary-Jane"), never a possessive ("Lucy's") or a sentence-start word that is not a person. */
const NAME = `${NOT_A_PERSON}\\p{Lu}\\p{L}*(?:[-'’]\\p{Lu}\\p{L}*)?`;
/** Lowercase words for a child ("his brother", "the twins"). */
const KIN = `(?:sister|brother|cousin|twin|baby|sisters|brothers|cousins|twins|kids|children)`;

/** Phrases that say someone's age in years. */
const AGE_PATTERNS: RegExp[] = [
  // "six-year-old", "six years old", "6 year old", "a four-and-a-half-year-old"
  new RegExp(`(?<![\\p{L}\\d-])${N}(?:[- ]and[- ]a[- ]half)?[- ]years?[- ]olds?(?![\\p{L}])`, "iu"),
  // "aged six", "at age six", "at the age of three", "Being only three, ..."
  new RegExp(`(?<![\\p{L}])(?:aged|age(?:${S}of)?)${S}${N}(?![\\p{L}\\d-])`, "iu"),
  new RegExp(`(?<![\\p{L}])being${S}${SOFT}${N}${HALF},`, "iu"),
  // "Lucy's third birthday", "her 6th birthday"
  new RegExp(`(?:${NAME}${APOS}s|(?<![\\p{L}])(?:[Hh]is|[Hh]er|[Tt]heir|[Mm]y|[Yy]our))${S}${NTH}${S}birthday\\b`, "u"),
  // "who was three,", "who's only six", "who were five", "who are six and eight"
  new RegExp(`(?<![\\p{L}])who(?:${S}(?:is|was|are|were)|${APOS}s|${APOS}re)${S}${SOFT}${N}${HALF}${CLAUSE_END}`, "iu"),
  // "she was only four.", "She's three!", "you're only three", "I'm six!", "They're both five", "Lucy was six when",
  // "Lucy's three, so", "his brother was six and", "The twins were four,"
  new RegExp(
    `(?<![\\p{L}])(?:(?:[Hh]e|[Ss]he|[Yy]ou)(?:${S}(?:is|was|are|were)|${APOS}s|${APOS}re)|I(?:${S}am|${APOS}m)|[Tt]hey(?:${S}(?:are|were)|${APOS}re)${S}both|${NAME},?(?:${S}(?:is|was)|${APOS}s)|(?:${NAME}${S}and${S}${NAME}|[Tt]hey)${S}(?:are|were)${S}both|${KIN}${S}(?:is|was|are|were))${S}${SOFT}${N}${HALF}${CLAUSE_END}`,
    "u",
  ),
  // "turned six", "who'd just turned three", "is turning six next week": with a person before it
  new RegExp(`(?<![\\p{L}])(?:[Hh]e|[Ss]he|[Tt]hey|I|[Ww]ho|${NAME})(?:${APOS}d|${S}(?:had|has|is|was|were))?(?:${S}just)?${S}turn(?:ed|s|ing)${S}${N}${CLAUSE_END}`, "u"),
  // "Owen, almost six, ...", "The twins, both four, ..." (only with a word like almost, just or both:
  // "Ben, five, and Lucy, three" may be counting)
  new RegExp(`(?:${NAME}|${KIN}),${S}(?:just|only|almost|nearly|barely|both)${S}${N}${HALF}(?=\\s*,|${S}and\\b)`, "u"),
];

/** The age a phrase says, as a number (null when it has none): "three", "3", "third", "3rd". */
function ageIn(phrase: string): number | null {
  const nth = new RegExp(`(?<![\\p{L}\\d])(${NTH})(?![\\p{L}\\d])`, "iu").exec(phrase);
  if (nth) {
    const w = nth[1].toLowerCase();
    const i = ORDINAL_WORDS.indexOf(w);
    return i >= 0 ? i + 1 : parseInt(w, 10);
  }
  const m = new RegExp(`(?<![\\p{L}\\d])(${N})(?![\\p{L}\\d])`, "iu").exec(phrase);
  if (!m) return null;
  const w = m[1].toLowerCase();
  const i = NUMBER_WORDS.indexOf(w);
  return i >= 0 ? i + 1 : Number(w);
}

/** Every phrase in this text that says someone's age in years, with its age, in order. */
function allStatedAges(text: string): Array<{ phrase: string; age: number | null; at: number }> {
  const out: Array<{ phrase: string; age: number | null; at: number }> = [];
  for (const re of AGE_PATTERNS) for (const m of text.matchAll(new RegExp(re.source, `${re.flags}g`))) out.push({ phrase: m[0].trim(), age: ageIn(m[0]), at: m.index });
  return out.sort((a, b) => a.at - b.at);
}

/** The ages a book's words may say: every age, or only these. */
export interface AgeAllowance {
  all?: boolean;
  ages?: Set<number>;
}

/** The first phrase in this text that says someone's age in years (and an age the allowance doesn't cover), or null. */
export function statedAge(text: string, allow: AgeAllowance = {}): string | null {
  if (allow.all) return null;
  return allStatedAges(text).find((a) => a.age == null || !allow.ages?.has(a.age))?.phrase ?? null;
}

/**
 * The first age phrase in a page's new words that its old words didn't already have (a parent may
 * have asked for that one earlier), or null. When the parent's note asks to take an age out, every
 * age in the new words counts.
 */
export function newStatedAge(newText: string, oldText: string, allow: AgeAllowance = {}, removing = false): string | null {
  if (allow.all) return null;
  const before = removing ? [] : allStatedAges(oldText).map((a) => a.phrase.toLowerCase());
  return allStatedAges(newText).find((a) => (a.age == null || !allow.ages?.has(a.age)) && !before.includes(a.phrase.toLowerCase()))?.phrase ?? null;
}

/** A note that asks to take an age out ("take out Lucy's age", "don't say how old she is"). */
export function removesAge(note: string): boolean {
  return /\b(?:age|ages|how old|years? old|year-old)\b/i.test(note) && NEGATED.test(note);
}

const NEGATED = /\b(?:don['’]?t|do not|doesn['’]?t|never|no|not|stop|remove|take out|take\b.*\bout|leave out|cut|delete|drop|without|instead of)\b/i;
/** A sentence that asks for words: "Say...", "Please mention that...", "Make it say...", "Add that...". */
const ASKS = /^\W*(?:(?:please|also|and|can you|could you)\s+)*(?:make\s+(?:sure\s+)?(?:it|the story|you)\s+)?(?:say|mention|tell|include|write|add|state)\b(?!:)/i;
/** Every age asked for with no number: "mention how old everyone is", "include the kids' ages". */
const ALL_AGES = /\bhow old\b|\b(?:everyone|everybody|their|his|her|each child|the (?:kids|children|grandkids|cousins))['’]?s?\s+ages?\b/i;
const BIRTHDAY = new RegExp(`(?<![\\p{L}\\d])(${NTH}|${N})${S}birthday\\b`, "giu");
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
  // Sentence by sentence, and clause by clause: "It's Theo's 5th birthday! No scary monsters please"
  // keeps the birthday, and "Say Lucy is three, not two" keeps three.
  const sentences = (text: string) => text.split(/(?<=[.!?;])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
  const clauses = (sentence: string) => sentence.split(/,|\s+but\s+|\s+-\s+|—|–/).map((x) => x.trim()).filter(Boolean);
  for (const note of [...notes, ...parts])
    for (const sentence of sentences(note))
      for (const clause of clauses(sentence)) {
        if (NEGATED.test(clause)) continue;
        numbers(clause, BIRTHDAY);
        numbers(clause, TURNING);
      }
  for (const note of notes)
    for (const sentence of sentences(note)) {
      if (!ASKS.test(sentence)) continue;
      const wanted = clauses(sentence).filter((c) => !NEGATED.test(c));
      const said = wanted.flatMap((c) => allStatedAges(c).map((a) => a.age)).filter((n): n is number => n != null);
      for (const n of said) ages.add(n);
      if (!said.length && wanted.some((c) => ALL_AGES.test(c))) all = true;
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
  const notes = [o.instructions, o.storyAbout, ...(o.dreams ?? []), o.storyFeedback?.note, opts.extra].filter((x): x is string => !!x?.trim());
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
      // The whole back cover (up to 500 characters): the fix-up step sees it nowhere else.
      fix: cover
        ? `Return a new backCoverBlurb without the age, otherwise the same. It now reads: "${p.text}"`
        : "Take the age out and keep the sentence reading smoothly (just the name, or what they do that shows how big or little they are). Never say how old anyone is in years.",
      severity: "minor",
    });
    if (issues.length === 6) break;
  }
  return issues;
}

/** One line for a soft retry about an age a page's new words added (see newStatedAge). */
export function ageNote(label: string, phrase: string): string {
  return `${label} says how old someone is ("${phrase}"). The story never needs anyone's age. Take the age out and keep the sentence reading smoothly (just the name, or what they do that shows how big or little they are). Never say how old anyone is in years.`;
}

/** ageIssues as one line each, for a soft retry. */
export function ageNotes(pages: AgeText[], allow: AgeAllowance = {}): string[] {
  return ageIssues(pages, allow).map((i) => `${i.problem} ${i.fix}`);
}
