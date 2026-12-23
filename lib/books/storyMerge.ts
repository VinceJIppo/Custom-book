/**
 * The story maker's answers, checked and put together in plain code (the admin page at /themes/stories).
 * The writer answers with ideas, a first outline or only what a note changes; everything the app decides
 * itself (the id, the title, the voice, the art style and so on) is set here, and every problem comes back
 * as a sentence the writer can act on. A round of changes is merged onto the story as it stands, so
 * whatever the answer leaves out stays exactly as it was.
 * Pure: no database and no provider imports beyond types.
 */
import { z } from "zod";
import type { PlannedStory, StoryIdeasRequest, StoryPlanRequest } from "../providers/story/types";
import { note, phrase } from "../schemas/story";
import { STORY_MAKER_PAGES, StoryCardSchema, type StoryCard, type StoryVoice } from "../schemas/storyMaker";
import { familyProblem, quoteLine, standInProblems, storyProblems } from "../schemas/storyRules";
import { cleanDashes, cleanHeading, cleanStoryText, proseProblems } from "../schemas/storyText";
import { HOUSE_STYLE, STORY_BEAT_MAX, ThemeConfigSchema, type FamilyParts, type StoryPlan, type ThemeConfig } from "../schemas/theme";
import { alwaysBlockedIn } from "../safety/blockedWords";
import { findProtectedNames, matchedWordsMessage } from "../safety/protectedNames";

/** The page where the child decides, as `openingPages` allows it. */
const DECIDES = { first: 2, last: 8 } as const;
/** Sample pages an outline has: the first page, the last and one in between. */
const SAMPLES = 3;
const CHECKS = 6;

/* ---------- What the writer answers with (the shape only: the checks below hold the limits) ---------- */

const PageLine = z.object({ page: z.number().int(), line: z.string() });
const SamplePage = z.object({ page: z.number().int(), text: z.string() });
const Character = z.object({ name: z.string(), role: z.string(), look: z.string() });
const FamilyPartsAnswer = z.object({ grownUp: z.string(), youngerChild: z.string(), olderChild: z.string(), withoutGrownUp: z.string() });
const FAMILY_PARTS = ["grownUp", "youngerChild", "olderChild", "withoutGrownUp"] as const;

export const OutlineAnswerSchema = z.object({
  pages: z.array(PageLine),
  /** The page where the trouble comes, and the later one where the child decides to do something about it. */
  troublePage: z.number().int(),
  decidingPage: z.number().int(),
  samples: z.array(SamplePage),
  notes: z.array(z.string()),
  idea: z.string(),
  pitch: z.string(),
  setting: z.string(),
  supportingCast: z.array(Character),
  storyBeats: z.array(z.string()),
  contentRules: z.array(z.string()),
  powerIdeas: z.string(),
  familyParts: FamilyPartsAnswer,
  genre: z.string(),
  ageRange: z.array(z.number().int()),
  palette: z.array(z.string()),
  mood: z.string(),
  check: z.array(z.string()),
});
export type OutlineAnswer = z.infer<typeof OutlineAnswerSchema>;

/** One item of a list, by its number: an empty line takes it out, and a number past the end adds one. */
const NumberedLine = z.object({ number: z.number().int(), line: z.string() });

/** A round of changes: only what changes. "", 0 and [] all mean "as it is". */
export const ChangeAnswerSchema = z.object({
  /** The note asks only for something that never changes here (the voice, the art style, the trait, the length). */
  outOfReach: z.boolean(),
  pages: z.array(PageLine),
  samples: z.array(SamplePage),
  troublePage: z.number().int(),
  decidingPage: z.number().int(),
  notes: z.array(NumberedLine),
  title: z.string(),
  summary: z.string(),
  idea: z.string(),
  pitch: z.string(),
  setting: z.string(),
  supportingCast: z.array(Character.extend({ number: z.number().int() })),
  storyBeats: z.array(NumberedLine),
  contentRules: z.array(NumberedLine),
  powerIdeas: z.string(),
  familyParts: FamilyPartsAnswer,
  palette: z.array(z.string()),
  mood: z.string(),
  changed: z.string(),
  check: z.array(z.string()),
});
export type ChangeAnswer = z.infer<typeof ChangeAnswerSchema>;

/**
 * Three ideas. Each also says how it takes the admin's idea and whether a creature carries it, so three alike
 * are caught, and which card shown before it builds on, when the note asked for that.
 */
export const IdeasWireSchema = z.object({
  cards: z.array(
    z.object({ angle: z.string(), title: z.string(), summary: z.string(), trait: z.string(), whimsy: z.number().int(), fun: z.string(), plot: z.string(), bigFriend: z.boolean(), buildsOn: z.string() }),
  ),
});
type IdeasWire = z.infer<typeof IdeasWireSchema>;
type IdeaCard = StoryCard & { bigFriend: boolean; buildsOn?: string };

/* ---------- Tidying ---------- */

/** One line of a plan: no long dashes, single-spaced. */
const oneLine = (s: string) => cleanDashes(s).replace(/\s+/g, " ").trim();

/** {child} and {grownup} are for sample pages (and lines a note keeps); everywhere else the plan says it in words. */
function inWords(s: string): string {
  return oneLine(s).replace(/\{(child|grownup)\}/g, (_tag, who: string, at: number, all: string) => {
    const words = who === "child" ? "the child" : "a grown-up";
    return /(^|[.!?]["\u201d]?\s+|["\u201c])$/.test(all.slice(0, at)) ? words.charAt(0).toUpperCase() + words.slice(1) : words;
  });
}

/** A beat a few words too long is cut to a whole phrase: it is never shown, so it isn't worth paying for another answer. */
const beat = (s: string) => phrase(STORY_BEAT_MAX).parse(inWords(s));
const sampleText = (s: string) => cleanStoryText(s).trim();
/** A color with the "#" it needs, which is all that is ever missing. */
const color = (s: string) => s.trim().replace(/^(?=[0-9a-f]{6}$)/i, "#");

/** What is there now, untouched, when the answer leaves it empty or only repeats it; else the new words, tidied. */
const keepOr = (now: string | undefined, next: string, clean: (s: string) => string) => (now !== undefined && (!next.trim() || next.trim() === now.trim()) ? now : clean(next));

/** Things for the admin to check, the app's own first. */
const checks = (own: string[], answered: string[]) => [...own, ...answered.map((c) => note(300).parse(oneLine(c))).filter(Boolean)].slice(0, CHECKS);

/** A short name for a story's files and links, from its title. */
export function titleSlug(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['\u2019]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 50)
    .replace(/^-+|-+$/g, "");
  return slug.length >= 2 ? slug : "story";
}

/** Two names or titles that a reader would call the same ("The Lost Kite" and "Lost kite"). */
const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/^(the|a|an) /, "");
const oneOf = (s: string, others: string[]) => others.some((o) => key(o) === key(s));

/* ---------- Checks that hold for any story ---------- */

/** Every piece of text in a value, one by one. */
function textsOf(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (v && typeof v === "object") return Object.values(v).flatMap(textsOf);
  return [];
}

/** Words that are also a trademarked name, each with the line it is in. */
const protectedProblems = (texts: string[]) => texts.flatMap((t) => findProtectedNames(t).map((hit) => `${matchedWordsMessage(hit)} The line: ${quoteLine(t, hit.matched)}`));

/** Words no book may have, whatever is around them. The word check on saving would refuse the whole story for one. */
const blockedProblems = (texts: string[]) => texts.flatMap((t) => alwaysBlockedIn(t).map((word) => `The word "${word}" can never be in a book, so say it another way in ${quoteLine(t, word)}.`));

/** What the story file's own limits refuse, with each field named the way the writer knows it. */
function limitProblems(theme: ThemeConfig): string[] {
  const parsed = ThemeConfigSchema.safeParse(theme);
  if (parsed.success) return [];
  const samples = theme.starters?.[0]?.plan?.samples ?? [];
  return parsed.error.issues.map((i) => {
    if (i.code === "too_big" && i.path.at(-1) === "notes") return `There is room for ${i.maximum} notes, and these are ${theme.starters![0].plan!.notes.length}. Join two of them into one, and never drop the one that keeps the secret.`;
    const field = i.path
      .map(String)
      .join(".")
      .replace(/^starters\.0\./, "")
      .replace(/^plan\./, "")
      .replace(/^artDirection\./, "")
      .replace(/^pages\.(\d+)$/, (_, n: string) => `page ${Number(n) + 1}'s line`)
      .replace(/^samples\.(\d+)\..*$/, (_, n: string) => `the sample for page ${samples[Number(n)]?.page}`)
      .replace(/^(notes|storyBeats|contentRules|supportingCast)\.(\d+)/, (_, list: string, n: string) => `${list} ${Number(n) + 1}`);
    return `${field}: ${i.message}`;
  });
}

/** Everything code can see is wrong with a story file. `characters`: the ones it had before, in case one is truly called what a stand-in is. */
function faults(theme: ThemeConfig, characters: string[]): string[] {
  const texts = textsOf(theme);
  return [...new Set([...limitProblems(theme), ...storyProblems(theme), ...standInProblems(texts, characters), ...blockedProblems(texts), ...protectedProblems(texts)])];
}

/** The faults the writer brought in, without the ones that were there before (it can't mend those). */
const newFaults = (theme: ThemeConfig, before: ThemeConfig) => {
  const characters = before.supportingCast.map((c) => c.name);
  const known = new Set(faults(before, characters));
  return faults(theme, characters).filter((f) => !known.has(f));
};

/** A character's name another story already has. */
const takenNames = (names: string[], used: string[]) => names.filter((n) => oneOf(n, used)).map((n) => `${n} is already a character in another story. Give this one a new name everywhere.`);

function decidingProblems(troublePage: number, decidingPage: number): string[] {
  if (decidingPage < DECIDES.first || decidingPage > DECIDES.last) return [`The child decides on page ${decidingPage}. Bring that to a page from ${DECIDES.first} to ${DECIDES.last}, and set decidingPage to it.`];
  if (troublePage < 1) return ["Say on which page the trouble comes too (troublePage)."];
  if (troublePage >= decidingPage) return [`The trouble comes on page ${troublePage} and the child decides on page ${decidingPage}. The trouble comes first, on an earlier page: the child decides because of it.`];
  return [];
}

/**
 * A fault worth one more try and no more (softCheck in client.ts): what the writer is asked to mend, and the
 * line under "Things to check" when it is still there after that.
 */
interface SoftFault {
  ask: string;
  check: string;
}

/** `pages`: the samples this answer wrote. */
function sampleFaults(theme: ThemeConfig, pages: number[]): SoftFault[] {
  const { trait, plan, voice } = theme.starters![0];
  const last = plan!.pages.length;
  return plan!.samples
    .filter((s) => pages.includes(s.page))
    .flatMap(({ page, text }) => [
      ...proseProblems([{ pageNumber: page, text }], voice, "4-6").map((p) => ({ ask: `The samples: ${p}`, check: `The sample for page ${page} is longer than this voice's pages are. Books follow its pace, so trim it if you can.` })),
      ...(page === last && /\bit["'\u2019\u201d.!?\s]*$/i.test(text)
        ? [{ ask: `The sample for page ${last} ends on the word "it". Check that a child knows what it is, or end the book on the thing itself.`, check: 'The last page ends on the word "it". Check that a child knows what it is.' }]
        : []),
      ...(trait && new RegExp(`\\b${trait.replace(/[^\p{L}\p{N}]+/gu, "\\W+")}\\b`, "iu").test(text)
        ? [{ ask: `The sample for page ${page} names the story's trait (${trait}). Show it in what happens, and never say the word.`, check: `The sample for page ${page} names the trait (${trait}). It is better shown than said.` }]
        : []),
    ]);
}

/** A note that keeps the secret: what must not be told early, and until which page. */
const keepsSecret = (note: string) => /\bpages? \d/i.test(note) && /\b(secret|until|till|before)\b/i.test(note);

/* ---------- Three ideas ---------- */

/** A card as it is shown: a clean title and trait, and no long dashes. The limits stay strict (StoryCardSchema). */
export const IdeasAnswerSchema = z.preprocess((raw) => {
  const cards = (raw as IdeasWire | null)?.cards;
  if (!Array.isArray(cards)) return raw;
  const tidy = (v: unknown, clean: (s: string) => string) => (typeof v === "string" ? clean(v) : v);
  return { cards: cards.map((c) => ({ ...c, title: tidy(c?.title, cleanHeading), trait: tidy(c?.trait, cleanHeading), summary: tidy(c?.summary, oneLine), fun: tidy(c?.fun, oneLine), plot: tidy(c?.plot, oneLine) })) };
}, z.object({ cards: z.array(StoryCardSchema.extend({ angle: z.string().default(""), bigFriend: z.boolean(), buildsOn: z.string().default("") })).length(3) }));

/** The cards as the app keeps them, without what the writer only told us. */
export const cardsOf = (a: { cards: IdeaCard[] }): StoryCard[] => a.cards.map((c) => StoryCardSchema.parse(c));

const nameCard = (c: StoryCard, i: number) => `Card ${i + 1} (${c.title})`;

export function ideaProblems(cards: IdeaCard[], req: Pick<StoryIdeasRequest, "shown" | "used" | "voice" | "note">): string[] {
  const titles = [...req.used.titles, ...req.shown.map((c) => c.title)];
  // "Like the second one, but at school": one card may then build on one shown before, and keep its trait.
  const shownAs = (c: IdeaCard) => (req.note && c.buildsOn?.trim() ? req.shown.find((s) => ` ${key(c.buildsOn!)} `.includes(` ${key(s.title)} `)) : undefined);
  const again = cards.findIndex(shownAs);
  return cards.flatMap((c, i) => {
    const earlier = cards.slice(0, i);
    const texts = [c.title, c.summary, c.trait, c.fun, c.plot];
    const traits = [...req.used.traits, ...req.shown.filter((s) => i !== again || s !== shownAs(c)).map((s) => s.trait)];
    return [
      // The card's own house rules: what storyProblems says of a story with nothing else in it, and the same for what only the writer reads.
      ...new Set([...storyProblems(codeSet(c, req.voice)), ...texts.flatMap((t) => familyProblem(t) ?? []), ...standInProblems(texts), ...blockedProblems(texts), ...protectedProblems(texts)]),
      ...(oneOf(c.title, titles) ? [i === again ? "This title is already taken. Give it a new one." : "This title is already taken. Write a different story with its own title."] : []),
      ...(oneOf(c.title, earlier.map((x) => x.title)) ? ["Two cards have the same title."] : []),
      ...(oneOf(c.trait, traits) ? [`The trait ${c.trait} is already taken. Give the story another strength, and let the child show it.`] : []),
      ...(oneOf(c.trait, earlier.map((x) => x.trait)) ? [`Two cards have the trait ${c.trait}. Every card has its own.`] : []),
    ].map((p) => `${nameCard(c, i)}: ${p}`);
  });
}

/** Weaker faults: one more try, and then the cards are shown. */
export function ideaNotes(cards: IdeaCard[], req: Pick<StoryIdeasRequest, "used">): string[] {
  const out = cards.flatMap((c, i) => {
    const borrowed = req.used.characters.find((name) => name.trim() && new RegExp(`\\b${name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\p{L})`, "u").test([c.title, c.summary, c.fun, c.plot].join(" ")));
    return [
      ...(/\byour (child|star)\b/i.test(c.summary) ? [] : [`${nameCard(c, i)}: a parent reads the summary, so it says "your child".`]),
      ...(borrowed ? [`${nameCard(c, i)}: ${borrowed} is a character in another story. Choose a new name.`] : []),
    ];
  });
  const friends = cards.filter((c) => c.bigFriend).map((c) => c.title);
  if (friends.length > 1) out.push(`${friends.join(" and ")} are carried by a big creature or an animal friend the writer didn't ask for. Only one of the three may be: write the others without one.`);
  if (cards.filter((c) => /brave|bravery|courage|fearless|daring/i.test(c.trait)).length > 1) out.push("More than one card is about being brave. Give all but one another strength.");
  return out;
}

/* ---------- A first outline ---------- */

/** The parts of a story that code decides, from the card and the voice, with plain filler for everything the writer adds. */
function codeSet(card: StoryCard, voice: StoryVoice): ThemeConfig {
  const title = cleanHeading(card.title);
  const id = titleSlug(title);
  const part = "Joins in on the way.";
  return {
    id,
    name: title,
    ageRange: [3, 8],
    pitch: "The child finds something out.",
    setting: "A quiet place close to home.",
    supportingCast: [],
    storyBeats: ["the start", "the trouble", "the answer", "the end"],
    artDirection: { defaultStyle: HOUSE_STYLE, palette: ["#2F3B5C", "#E8E2C8"], mood: "warm" },
    contentRules: [],
    starters: [{ id, title, idea: "The child finds something out.", summary: card.summary, trait: card.trait, whimsy: card.whimsy, voice }],
    familyParts: { grownUp: part, youngerChild: part, olderChild: part, withoutGrownUp: part },
    licensed: false,
  };
}

/** The complete story file: what the writer planned, under what code decides. */
function outlineTheme(req: Pick<StoryPlanRequest, "card" | "voice">, a: OutlineAnswer): ThemeConfig {
  const ours = codeSet(req.card, req.voice);
  const byPage = <T extends { page: number }>(items: T[]) => [...items].sort((x, y) => x.page - y.page);
  const plan: StoryPlan = {
    pages: byPage(a.pages).map((p) => inWords(p.line)),
    samples: byPage(a.samples).map((s) => ({ page: s.page, text: sampleText(s.text) })),
    notes: a.notes.map(oneLine).filter(Boolean),
  };
  return {
    ...ours,
    genre: inWords(a.genre),
    ageRange: a.ageRange as ThemeConfig["ageRange"],
    pitch: inWords(a.pitch),
    setting: inWords(a.setting),
    supportingCast: a.supportingCast.map((c) => ({ name: inWords(c.name), role: inWords(c.role), look: inWords(c.look) })),
    storyBeats: a.storyBeats.map(beat),
    powerIdeas: inWords(a.powerIdeas),
    artDirection: { ...ours.artDirection, palette: a.palette.map(color), mood: inWords(a.mood) },
    contentRules: a.contentRules.map(inWords),
    starters: [{ ...ours.starters![0], idea: inWords(a.idea), openingPages: a.decidingPage, plan }],
    familyParts: { grownUp: inWords(a.familyParts.grownUp), youngerChild: inWords(a.familyParts.youngerChild), olderChild: inWords(a.familyParts.olderChild), withoutGrownUp: inWords(a.familyParts.withoutGrownUp) },
  };
}

/** The page numbers an answer must have, each once. */
function numberProblems(pages: number[], n: number): string[] {
  const missing = Array.from({ length: n }, (_, i) => i + 1).filter((p) => !pages.includes(p));
  if (missing.length) return [`Write one line for every page, 1 to ${n}. Missing: page ${missing.join(", ")}.`];
  return pages.length === n ? [] : [`Write exactly ${n} lines, one for each page from 1 to ${n} (you wrote ${pages.length}).`];
}

export function outlineProblems(req: Pick<StoryPlanRequest, "card" | "voice" | "used">, a: OutlineAnswer): string[] {
  const n = STORY_MAKER_PAGES;
  const numbers = numberProblems(a.pages.map((p) => p.page), n);
  // Without every page in its place, nothing below can name a page.
  if (numbers.length) return numbers;
  const theme = outlineTheme(req, a);
  const { samples } = theme.starters![0].plan!;
  // In page order by now.
  const [first, middle, last] = samples.map((s) => s.page);
  return [
    ...(samples.length === SAMPLES && first === 1 && middle > 1 && middle < n && last === n ? [] : [`Write exactly ${SAMPLES} samples: page 1, one page in between, and page ${n}.`]),
    ...decidingProblems(a.troublePage, a.decidingPage),
    ...newFaults(theme, codeSet(req.card, req.voice)),
    ...takenNames(theme.supportingCast.map((c) => c.name), req.used.characters),
  ];
}

function softInOutline(theme: ThemeConfig, a: OutlineAnswer): SoftFault[] {
  const secret = theme.starters![0].plan!.notes.some(keepsSecret) || [...a.notes, ...a.check].some((x) => /\bno secret/i.test(x));
  return [
    ...sampleFaults(theme, a.samples.map((s) => s.page)),
    ...(secret
      ? []
      : [
          {
            ask: 'No note says what must not be told early and on which page it is learned. Write that note first ("Secret until page 16: never say or hint that..."). If this story has nothing to find out, say in check: "There is no secret in this story."',
            check: "No note says what must not be told early. If there is something to find out in this story, ask for one, with the page where it is learned.",
          },
        ]),
  ];
}

export const outlineNotes = (req: Pick<StoryPlanRequest, "card" | "voice">, a: OutlineAnswer): string[] => softInOutline(outlineTheme(req, a), a).map((f) => f.ask);

export function outlineOf(req: Pick<StoryPlanRequest, "card" | "voice" | "used">, a: OutlineAnswer): PlannedStory {
  // The card's title and trait can't change here, so one that another story has taken since is only pointed out.
  const taken = [
    ...(oneOf(req.card.trait, req.used.traits) ? [`Another story already has the trait ${req.card.trait}. This one needs its own before parents can pick it.`] : []),
    ...(oneOf(req.card.title, req.used.titles) ? ["Another story already has this title. Ask for a new one before parents can pick it."] : []),
  ];
  const theme = outlineTheme(req, a);
  return { theme, changed: null, changedPages: [], changedSamples: [], alsoChanged: [], check: checks([...taken, ...softInOutline(theme, a).map((f) => f.check)], a.check) };
}

/* ---------- A round of changes ---------- */

/** Why this story can't take a round of changes at all, in plain words, or null when it can. */
export function cannotChange(current: ThemeConfig): string | null {
  const story = current.starters?.[0];
  if (!story) return "This theme has no story in it any more, so there is no outline to change.";
  if (!story.plan) return "This story has no page plan any more, so there is nothing to change page by page. Open an earlier version of the outline and ask from there.";
  return null;
}

/** What the admin reads when a note asks only for something a round of changes never touches. */
export const OUT_OF_REACH = "We can't change that here. A story keeps its voice, its art style, its trait and its number of pages. Ask for something that happens in the story.";

/** A list with only the numbered items changed, taken out or added. */
function editList<T, E extends { number: number }>(now: T[], edits: E[], what: string, next: (e: E, was: T | undefined) => T | null, problems: string[]): T[] {
  const byNumber = new Map(edits.map((e) => [e.number, e]));
  if (byNumber.size !== edits.length) problems.push(`Return each of the ${what} once, by its number.`);
  if (edits.some((e) => e.number < 1)) problems.push(`The ${what} are numbered from 1.`);
  const kept = now.map((was, i) => (byNumber.has(i + 1) ? next(byNumber.get(i + 1)!, was) : was));
  const added = [...byNumber.values()].filter((e) => e.number > now.length).sort((x, y) => x.number - y.number).map((e) => next(e, undefined));
  return [...kept, ...added].filter((x): x is T => x !== null);
}

const editLines = (now: string[], edits: ChangeAnswer["notes"], what: string, clean: (s: string) => string, problems: string[]) =>
  editList(now, edits, what, (e, was) => (e.line.trim() ? keepOr(was, e.line, clean) : null), problems);

/**
 * Where each page went when a change moved its line along word for word (one page more here, two joined there),
 * by its old number. What belongs to the line goes with it: its sample, its number in a note, and the decision.
 */
function movedPages(before: string[], after: string[]): (page: number) => number {
  const [was, now] = [before.map(inWords), after.map(inWords)];
  return (page) => {
    const line = was[page - 1];
    const places = now.flatMap((l, i) => (l === line ? [i + 1] : []));
    return places.length === 1 ? places[0] : page;
  };
}

/** Page numbers in a note: "page 16", "pages 9 to 13", "pages 9-13 and 16". */
const PAGE_RUN = /\bpages? \d+(?:(?:(?:,|,? (?:to|and|or|through)) |-)\d+)*/gi;

/**
 * Where a run of pages is now, as its first and last page. The lines in it may have changed places among
 * themselves, and one may be gone or new. Null when they are apart: a line from outside the run is between them.
 */
function movedRun(before: string[], after: string[], from: number, to: number): [number, number] | null {
  const [was, now] = [before.map(inWords), after.map(inWords)];
  const isNew = (page: number) => !was.includes(now[page - 1]);
  const moved = movedPages(before, after);
  const inRun = (line: string) => was.slice(from - 1, to).includes(line);
  // A line written anew on its own page is still that page. One that isn't anywhere any more is gone.
  const places = Array.from({ length: to - from + 1 }, (_, i) => from + i).flatMap((page) => (now.includes(was[page - 1]) ? [moved(page)] : isNew(page) ? [page] : []));
  if (!places.length) return null;
  const [first, last] = [Math.min(...places), Math.max(...places)];
  for (let page = first; page <= last; page++) if (!isNew(page) && !inRun(now[page - 1])) return null;
  return [first, last];
}

/**
 * A note's page numbers, brought up to date ("Pages 9 to 13 are one search" is about all five pages, which
 * move together). When its pages are no longer side by side, no two numbers say it: the note stays as it
 * is, and `apart` holds the pages it names.
 */
function renumber(note: string, before: string[], after: string[]): { note: string; apart: string | null } {
  let apart: string | null = null;
  const moved = note.replace(PAGE_RUN, (run) =>
    run.replace(/(\d+)(?:( to | through |-)(\d+))?/g, (all, first: string, to: string | undefined, last: string | undefined) => {
      if (!to) return String(movedPages(before, after)(Number(first)));
      const [from, until] = [Number(first), Number(last)];
      if (from < 1 || from >= until || until > before.length) return all;
      const now = movedRun(before, after, from, until);
      if (!now) apart = `${from} to ${until}`;
      return now ? `${now[0]}${to}${now[1]}` : all;
    }),
  );
  return { note: moved, apart };
}

function editSamples(plan: StoryPlan, answered: ChangeAnswer["samples"], problems: string[]): StoryPlan["samples"] {
  const n = plan.pages.length;
  const wanted = new Map(answered.map((s) => [s.page, s.text]));
  if (wanted.size !== answered.length) problems.push("Return each sample once.");
  const outside = [...wanted.keys()].filter((p) => p < 1 || p > n);
  if (outside.length) problems.push(`Only pages 1 to ${n} exist (you returned a sample for page ${outside.join(", ")}).`);
  const samples = plan.samples.map((s) => ({ ...s, text: keepOr(s.text, wanted.get(s.page) ?? "", sampleText) }));
  const added = [...wanted].filter(([page]) => !plan.samples.some((s) => s.page === page));
  for (const [page, text] of added) {
    // The first and last page are always sampled; the one in between may move to another page, words and all.
    const middle = samples.filter((s) => s.page !== 1 && s.page !== n && !wanted.has(s.page));
    const sample = { page, text: keepOr(middle[0]?.text, text, sampleText) };
    if (samples.length < SAMPLES) samples.push(sample);
    else if (page !== 1 && page !== n && middle.length === 1) samples[samples.indexOf(middle[0])] = sample;
    else problems.push(`There are already ${SAMPLES} samples, for pages ${plan.samples.map((s) => s.page).join(", ")}. Change one of those instead.`);
  }
  return added.length ? samples.sort((x, y) => x.page - y.page) : samples;
}

/**
 * The answer put onto the story as it stands. Whatever it leaves out, or only repeats, is the very same as
 * before, except that what belongs to a line goes along with it to its new page (movedPages).
 */
export function mergeChange(current: ThemeConfig, a: ChangeAnswer): { theme: ThemeConfig; changedPages: number[]; changedSamples: number[]; problems: string[]; check: string[] } {
  const story = current.starters![0];
  const plan = story.plan!;
  const n = plan.pages.length;
  const problems: string[] = [];

  const lines = new Map(a.pages.map((p) => [p.page, p.line]));
  if (lines.size !== a.pages.length) problems.push("Return each page once.");
  const outside = [...lines.keys()].filter((p) => p < 1 || p > n);
  if (outside.length) problems.push(`Only pages 1 to ${n} exist (you returned ${outside.join(", ")}).`);
  const empty = [...lines].filter(([, line]) => !line.trim()).map(([page]) => page);
  if (empty.length) problems.push(`Every page keeps a line: write one for page ${empty.join(", ")}, or leave it out to keep it as it is.`);
  const pages = plan.pages.map((line, i) => keepOr(line, lines.get(i + 1) ?? "", inWords));

  const movedTo = movedPages(plan.pages, pages);
  const taken = [1, n, ...plan.samples.map((s) => s.page)];
  const sampled = plan.samples.map((s) => (s.page === 1 || s.page === n || taken.includes(movedTo(s.page)) ? s : { ...s, page: movedTo(s.page) }));
  const samples = editSamples({ ...plan, samples: sampled }, a.samples, problems);
  const kept = plan.notes.map((x) => renumber(x, plan.pages, pages));
  const check = kept.flatMap(({ apart }, i) => (apart && !a.notes.some((x) => x.number === i + 1) ? [`Some pages moved. Read the note about pages ${apart} again.`] : []));
  const notes = editLines(kept.map((x) => x.note), a.notes, "notes", oneLine, problems);

  const starter = { ...story, title: keepOr(story.title, a.title, cleanHeading), idea: keepOr(story.idea, a.idea, inWords), plan: { ...plan, pages, samples, notes } };
  if (a.summary.trim()) starter.summary = keepOr(story.summary, a.summary, oneLine);
  const decides = a.decidingPage || (story.openingPages && movedTo(story.openingPages));
  if (decides && decides !== story.openingPages) {
    // A decision that only moved along has its trouble before it already.
    problems.push(...decidingProblems(a.decidingPage ? a.troublePage : 1, decides));
    starter.openingPages = decides;
  }

  const theme: ThemeConfig = {
    ...current,
    // The theme goes by its story's title, unless the admin gave it a name of its own.
    name: current.name === story.title ? starter.title : current.name,
    pitch: keepOr(current.pitch, a.pitch, inWords),
    setting: keepOr(current.setting, a.setting, inWords),
    starters: [starter, ...current.starters!.slice(1)],
    supportingCast: editList(
      current.supportingCast,
      a.supportingCast,
      "characters",
      (e, was) => (e.name.trim() ? { ...was, name: keepOr(was?.name, e.name, inWords), role: keepOr(was?.role, e.role, inWords), look: keepOr(was?.look, e.look, inWords) } : null),
      problems,
    ),
    storyBeats: editLines(current.storyBeats, a.storyBeats, "storyBeats", beat, problems),
    contentRules: editLines(current.contentRules, a.contentRules, "contentRules", inWords, problems),
    artDirection: { ...current.artDirection, mood: keepOr(current.artDirection.mood, a.mood, inWords), palette: a.palette.length ? a.palette.map(color) : current.artDirection.palette },
  };
  // A field the theme never had is added only when the answer fills it in.
  if (a.powerIdeas.trim()) theme.powerIdeas = keepOr(current.powerIdeas, a.powerIdeas, inWords);
  const parts: FamilyParts = { ...current.familyParts };
  for (const k of FAMILY_PARTS) if (a.familyParts[k].trim()) parts[k] = keepOr(parts[k], a.familyParts[k], inWords);
  if (Object.keys(parts).length) theme.familyParts = parts;

  const sampleOn = new Map(plan.samples.map((s) => [s.page, s.text]));
  return {
    theme,
    changedPages: pages.flatMap((line, i) => (line === plan.pages[i] ? [] : [i + 1])),
    changedSamples: samples.filter((s) => sampleOn.get(s.page) !== s.text).map((s) => s.page),
    problems,
    check,
  };
}

const sameStory = (x: ThemeConfig, y: ThemeConfig) => JSON.stringify(x) === JSON.stringify(y);

/** True when the note only asks for what never changes here, and so nothing was changed. */
export function outOfReach(current: ThemeConfig, a: ChangeAnswer): boolean {
  return a.outOfReach && sameStory(mergeChange(current, a).theme, current);
}

export function changeProblems(req: Pick<StoryPlanRequest, "used">, current: ThemeConfig, a: ChangeAnswer): string[] {
  const { theme, problems } = mergeChange(current, a);
  if (problems.length) return problems;
  if (sameStory(theme, current)) return a.outOfReach ? [] : ["Nothing changed: every line you returned is the same as before. Make the change the note asks for, and return the lines it changes."];
  const [was, now] = [current.starters![0], theme.starters![0]];
  return [
    ...newFaults(theme, current),
    ...takenNames(theme.supportingCast.map((c) => c.name).filter((name) => !oneOf(name, current.supportingCast.map((c) => c.name))), req.used.characters),
    ...(now.title !== was.title && oneOf(now.title, req.used.titles) ? [`Another story is already called ${now.title}. Choose another title.`] : []),
    ...(a.changed.trim() ? [] : ["Say in one sentence what changed."]),
  ];
}

function softInChange(current: ThemeConfig, theme: ThemeConfig, changedSamples: number[]): SoftFault[] {
  const [was, now] = [current, theme].map((t) => t.starters![0].plan!.notes);
  const secret = was.find(keepsSecret);
  return [
    ...sampleFaults(theme, changedSamples),
    ...(secret && !now.some(keepsSecret)
      ? [
          {
            ask: `The note that keeps the secret is gone: ${quoteLine(secret)}. Put it back, with its page number brought up to date. When there are four notes already, join two of the others.`,
            check: "The note that kept the secret was taken out. If there is still something to find out, ask for it back.",
          },
        ]
      : []),
  ];
}

export function changeNotes(current: ThemeConfig, a: ChangeAnswer): string[] {
  const { theme, changedSamples } = mergeChange(current, a);
  return softInChange(current, theme, changedSamples).map((f) => f.ask);
}

export function changeOf(current: ThemeConfig, a: ChangeAnswer): PlannedStory {
  const { theme, changedPages, changedSamples, check } = mergeChange(current, a);
  const own = [
    ...check,
    ...theme.starters![0].plan!.samples.filter((s) => changedPages.includes(s.page) && !changedSamples.includes(s.page)).map((s) => `Page ${s.page} changed and its sample page did not. Read the two together.`),
    ...softInChange(current, theme, changedSamples).map((f) => f.check),
  ];
  return { theme, changed: note(300).parse(oneLine(a.changed)), changedPages, changedSamples, alsoChanged: alsoChanged(current, theme), check: checks(own, a.check) };
}

/* ---------- Everything a change moved besides the pages ---------- */

/** What StoryVersionSchema keeps of it. Each line may quote what was and what is. */
const ALSO = { lines: 40, chars: 400 } as const;
const short = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 3).trimEnd()}...` : s);
const quoted = (s: string) => `"${short(s, 320)}"`;
const sameList = (x: string[], y: string[]) => x.join("\n") === y.join("\n");
const isNow = (was: string, now: string) => `"${short(was, 160)}" is now "${short(now, 160)}"`;

/** One line on a piece of text, with only the words that are different, or nothing when none are. */
function textChange(what: string, was: string | undefined, now: string | undefined): string[] {
  if (was === now) return [];
  if (!was) return [`${what} is new: ${quoted(now!)}.`];
  if (!now) return [`${what} was taken out: ${quoted(was)}.`];
  const [x, y] = [was.split(" "), now.split(" ")];
  const most = Math.min(x.length, y.length);
  let start = 0;
  while (start < most && x[start] === y[start]) start++;
  let end = 0;
  while (end < most - start && x.at(-1 - end) === y.at(-1 - end)) end++;
  const [old, fresh] = [x, y].map((words) => words.slice(start, words.length - end).join(" ").replace(/[.,;:]+$/, ""));
  if (!old && !fresh) return [`${what} changed: ${isNow(was, now)}.`];
  if (!old) return [`${what} has new words: ${quoted(fresh)}.`];
  if (!fresh) return [`${what} lost these words: ${quoted(old)}.`];
  return [`${what} changed: ${isNow(old, fresh)}.`];
}

/** True when two lines are plainly the same one, reworded: half the words of the shorter are in the longer. */
function reworded(was: string, now: string): boolean {
  const [x, y] = [was, now].map((s) => new Set(key(s).split(" ")));
  return [...x].filter((w) => y.has(w)).length * 2 >= Math.min(x.size, y.size);
}

/** One line for each item of a list that was reworded, taken out or added. `one`: what an item is called ("A story rule"). */
function listChanges(one: string, was: string[], now: string[]): string[] {
  const fresh = now.filter((x) => !was.includes(x));
  const gone = was.filter((x) => !now.includes(x));
  const lines = gone.map((x) => {
    const at = fresh.findIndex((y) => reworded(x, y));
    return at < 0 ? `${one} was taken out: ${quoted(x)}.` : `${one} changed: ${isNow(x, fresh.splice(at, 1)[0])}.`;
  });
  if (!gone.length && !fresh.length && !sameList(was, now)) return [`${one} moved to another place in the list.`];
  return [...lines, ...fresh.map((x) => `${one} is new: ${quoted(x)}.`)];
}

function castChanges(was: ThemeConfig["supportingCast"], now: ThemeConfig["supportingCast"]): string[] {
  const fresh = now.filter((c) => !was.some((w) => w.name === c.name));
  const lines = was.flatMap((w) => {
    // The same name, or somebody new who looks just the same or does the same: the character under another name.
    const at = fresh.findIndex((c) => c.look === w.look || c.role === w.role);
    const c = now.find((x) => x.name === w.name) ?? (at < 0 ? undefined : fresh.splice(at, 1)[0]);
    if (!c) return [`The character ${w.name} was taken out (${w.role}).`];
    return [...(c.name === w.name ? [] : [`The character ${w.name} is now called ${c.name}.`]), ...textChange(`What ${c.name} is in the story`, w.role, c.role), ...textChange(`How ${c.name} looks`, w.look, c.look)];
  });
  return [...lines, ...fresh.map((c) => `The character ${c.name} is new: ${quoted(c.role)}.`)];
}

const PART_NAMES: Record<keyof FamilyParts, string> = { grownUp: "a grown-up", partner: "the other grandparent", youngerChild: "a younger child", olderChild: "an older child", withoutGrownUp: "a book with no grown-up" };

/**
 * Everything a round of changes moved besides the planned lines and samples, which the page marks: one plain
 * line each, with the words that were taken out. Found by comparing the two stories, never by asking the
 * writer, so nothing can go missing without a word.
 */
export function alsoChanged(before: ThemeConfig, after: ThemeConfig): string[] {
  const [was, now] = [before.starters![0], after.starters![0]];
  const lines = [
    ...(now.title === was.title ? [] : [`The title changed: ${isNow(was.title, now.title)}.`]),
    ...textChange("The summary on the story card", was.summary, now.summary),
    ...(now.openingPages === was.openingPages ? [] : [`The child decides on page ${now.openingPages} now${was.openingPages ? `, not page ${was.openingPages}` : ""}.`]),
    ...listChanges("A note", was.plan?.notes ?? [], now.plan?.notes ?? []),
    ...listChanges("A story rule", before.contentRules, after.contentRules),
    ...castChanges(before.supportingCast, after.supportingCast),
    ...(Object.keys(PART_NAMES) as Array<keyof FamilyParts>).flatMap((k) => textChange(`The family part for ${PART_NAMES[k]}`, before.familyParts?.[k], after.familyParts?.[k])),
    ...textChange("The setting", before.setting, after.setting),
    ...textChange("The idea", was.idea, now.idea),
    ...textChange("The pitch", before.pitch, after.pitch),
    ...listChanges("A story beat", before.storyBeats, after.storyBeats),
    ...textChange("The special-talent idea", before.powerIdeas, after.powerIdeas),
    ...textChange("The mood of the pictures", before.artDirection.mood, after.artDirection.mood),
    ...(sameList(before.artDirection.palette, after.artDirection.palette) ? [] : [`The colors changed: ${isNow(before.artDirection.palette.join(", "), after.artDirection.palette.join(", "))}.`]),
  ].map((l) => short(l.replace(/([.!?])"\.$/, '$1"'), ALSO.chars));
  return lines.length > ALSO.lines ? [...lines.slice(0, ALSO.lines - 1), `And ${lines.length - ALSO.lines + 1} more. Open the version before to compare them.`] : lines;
}
