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
import { STAND_IN, STORY_MAKER_PAGES, StoryCardSchema, type StoryCard, type StoryVoice } from "../schemas/storyMaker";
import { FAMILY_WORDS, storyProblems } from "../schemas/storyRules";
import { cleanDashes, cleanHeading, cleanStoryText, proseProblems } from "../schemas/storyText";
import { HOUSE_STYLE, STORY_BEAT_MAX, ThemeConfigSchema, type FamilyParts, type StoryPlan, type ThemeConfig } from "../schemas/theme";
import { findProtectedNames } from "../safety/protectedNames";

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

/** Three ideas. Each also says how it takes the admin's idea and whether a creature carries it, so three alike are caught. */
export const IdeasWireSchema = z.object({
  cards: z.array(z.object({ angle: z.string(), title: z.string(), summary: z.string(), trait: z.string(), whimsy: z.number().int(), fun: z.string(), plot: z.string(), bigFriend: z.boolean() })),
});
type IdeasWire = z.infer<typeof IdeasWireSchema>;
type IdeaCard = StoryCard & { bigFriend: boolean };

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

const quote = (s: string) => `"${s.length > 90 ? `${s.slice(0, 87).trimEnd()}...` : s}"`;
const STAND_INS = new RegExp(`\\b(${Object.values(STAND_IN).join("|")})\\b`);

/** The page's stand-in names, and braces no book can fill in. */
function standInProblems(texts: string[]): string[] {
  return texts.flatMap((t) => {
    const name = STAND_INS.exec(t)?.[0];
    return [
      ...(name ? [`${name} is only a stand-in on the admin's screen, never in the story. Say "the child" or "a grown-up", or {child} and {grownup} in a sample, in ${quote(t)}.`] : []),
      ...(/[{}]/.test(t.replace(/\{(child|grownup)\}/g, "")) ? [`Only {child} and {grownup} can be filled in. Take out any other braces in ${quote(t)}.`] : []),
    ];
  });
}

const protectedProblems = (texts: string[]) => [...new Set(texts.flatMap((t) => findProtectedNames(t).map((h) => h.name)))].map((name) => `Remove ${name}: use only original characters and places.`);

/** What the story file's own limits refuse, with each field named the way the writer knows it. */
function limitProblems(theme: ThemeConfig): string[] {
  const parsed = ThemeConfigSchema.safeParse(theme);
  if (parsed.success) return [];
  const samples = theme.starters?.[0]?.plan?.samples ?? [];
  return parsed.error.issues.map((i) => {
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

/** Everything code can see is wrong with a story file. */
function faults(theme: ThemeConfig): string[] {
  const texts = textsOf(theme);
  return [...new Set([...limitProblems(theme), ...storyProblems(theme), ...standInProblems(texts), ...protectedProblems(texts)])];
}

/** The faults the writer brought in, without the ones that were there before (it can't mend those). */
const newFaults = (theme: ThemeConfig, before: ThemeConfig) => {
  const known = new Set(faults(before));
  return faults(theme).filter((f) => !known.has(f));
};

/** A character's name another story already has. */
const takenNames = (names: string[], used: string[]) => names.filter((n) => oneOf(n, used)).map((n) => `${n} is already a character in another story. Give this one a new name everywhere.`);

function decidingProblems(troublePage: number, decidingPage: number): string[] {
  if (decidingPage < DECIDES.first || decidingPage > DECIDES.last) return [`The child decides on page ${decidingPage}. Bring that to a page from ${DECIDES.first} to ${DECIDES.last}, and set decidingPage to it.`];
  if (troublePage < 1) return ["Say on which page the trouble comes too (troublePage)."];
  if (troublePage >= decidingPage) return [`The trouble comes on page ${troublePage} and the child decides on page ${decidingPage}. The trouble comes first, on an earlier page: the child decides because of it.`];
  return [];
}

/** Faults worth one more try and no more (softCheck in client.ts). `pages`: the samples this answer wrote. */
function softFaults(theme: ThemeConfig, pages: number[]): string[] {
  const { trait, plan } = theme.starters![0];
  const last = plan!.pages.length;
  return plan!.samples
    .filter((s) => pages.includes(s.page))
    .flatMap((s) => [
      ...(s.page === last && /\bit["'\u2019\u201d.!?\s]*$/i.test(s.text) ? [`The sample for page ${last} ends on the word "it", and nothing tells a child what "it" is. End the book on something particular.`] : []),
      ...(trait && new RegExp(`\\b${trait.replace(/[^\p{L}\p{N}]+/gu, "\\W+")}\\b`, "iu").test(s.text) ? [`The sample for page ${s.page} names the story's trait (${trait}). Show it in what happens, and never say the word.`] : []),
    ]);
}

/* ---------- Three ideas ---------- */

/** A card as it is shown: a clean title and trait, and no long dashes. The limits stay strict (StoryCardSchema). */
export const IdeasAnswerSchema = z.preprocess((raw) => {
  const cards = (raw as IdeasWire | null)?.cards;
  if (!Array.isArray(cards)) return raw;
  const tidy = (v: unknown, clean: (s: string) => string) => (typeof v === "string" ? clean(v) : v);
  return { cards: cards.map((c) => ({ ...c, title: tidy(c?.title, cleanHeading), trait: tidy(c?.trait, cleanHeading), summary: tidy(c?.summary, oneLine), fun: tidy(c?.fun, oneLine), plot: tidy(c?.plot, oneLine) })) };
}, z.object({ cards: z.array(StoryCardSchema.extend({ bigFriend: z.boolean() })).length(3) }));

/** The cards as the app keeps them, without what the writer only told us. */
export const cardsOf = (a: { cards: IdeaCard[] }): StoryCard[] => a.cards.map((c) => StoryCardSchema.parse(c));

const nameCard = (c: StoryCard, i: number) => `Card ${i + 1} (${c.title})`;

export function ideaProblems(cards: IdeaCard[], req: Pick<StoryIdeasRequest, "shown" | "used" | "voice">): string[] {
  const titles = [...req.used.titles, ...req.shown.map((c) => c.title)];
  const traits = [...req.used.traits, ...req.shown.map((c) => c.trait)];
  return cards.flatMap((c, i) => {
    const earlier = cards.slice(0, i);
    const texts = [c.title, c.summary, c.trait, c.fun, c.plot];
    const family = texts.map((t) => FAMILY_WORDS.exec(t)?.[0]).find(Boolean);
    return [
      // The card's own house rules: what storyProblems says of a story with nothing else in it.
      ...storyProblems(codeSet(c, req.voice)).filter((p) => !/names a family member/.test(p)),
      ...(family ? [`"${family}" names a family member. Say "a grown-up", "a younger child" or "an older child".`] : []),
      ...(oneOf(c.title, titles) ? ["This title is already taken. Write a different story with its own title."] : []),
      ...(oneOf(c.title, earlier.map((x) => x.title)) ? ["Two cards have the same title."] : []),
      ...(oneOf(c.trait, traits) ? [`The trait ${c.trait} is already taken. Give the story another strength, and let the child show it.`] : []),
      ...(oneOf(c.trait, earlier.map((x) => x.trait)) ? [`Two cards have the trait ${c.trait}. Every card has its own.`] : []),
      ...standInProblems(texts),
      ...protectedProblems(texts),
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
    artDirection: { ...ours.artDirection, palette: a.palette.map((c) => c.trim()), mood: inWords(a.mood) },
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
    ...proseProblems(samples.map((s) => ({ pageNumber: s.page, text: s.text })), req.voice, "4-6"),
  ];
}

export function outlineNotes(req: Pick<StoryPlanRequest, "card" | "voice">, a: OutlineAnswer): string[] {
  return softFaults(outlineTheme(req, a), a.samples.map((s) => s.page));
}

export function outlineOf(req: Pick<StoryPlanRequest, "card" | "voice" | "used">, a: OutlineAnswer): PlannedStory {
  // The card's title and trait can't change here, so one that another story has taken since is only pointed out.
  const taken = [
    ...(oneOf(req.card.trait, req.used.traits) ? [`Another story already has the trait ${req.card.trait}. This one needs its own before parents can pick it.`] : []),
    ...(oneOf(req.card.title, req.used.titles) ? ["Another story already has this title. Ask for a new one before parents can pick it."] : []),
  ];
  return { theme: outlineTheme(req, a), changed: null, changedPages: [], changedSamples: [], alsoChanged: [], check: checks(taken, a.check) };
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

function editSamples(plan: StoryPlan, answered: ChangeAnswer["samples"], problems: string[]): StoryPlan["samples"] {
  const n = plan.pages.length;
  const wanted = new Map(answered.map((s) => [s.page, s.text]));
  if (wanted.size !== answered.length) problems.push("Return each sample once.");
  const outside = [...wanted.keys()].filter((p) => p < 1 || p > n);
  if (outside.length) problems.push(`Only pages 1 to ${n} exist (you returned a sample for page ${outside.join(", ")}).`);
  const samples = plan.samples.map((s) => ({ ...s, text: keepOr(s.text, wanted.get(s.page) ?? "", sampleText) }));
  const added = [...wanted].filter(([page]) => !plan.samples.some((s) => s.page === page));
  for (const [page, text] of added) {
    const sample = { page, text: sampleText(text) };
    // The first and last page are always sampled; the one in between may move to another page.
    const middle = samples.filter((s) => s.page !== 1 && s.page !== n && !wanted.has(s.page));
    if (samples.length < SAMPLES) samples.push(sample);
    else if (page !== 1 && page !== n && middle.length === 1) samples[samples.indexOf(middle[0])] = sample;
    else problems.push(`There are already ${SAMPLES} samples, for pages ${plan.samples.map((s) => s.page).join(", ")}. Change one of those instead.`);
  }
  return added.length ? samples.sort((x, y) => x.page - y.page) : samples;
}

/** The answer put onto the story as it stands. Whatever it leaves out, or only repeats, is the very same as before. */
export function mergeChange(current: ThemeConfig, a: ChangeAnswer): { theme: ThemeConfig; changedPages: number[]; changedSamples: number[]; problems: string[] } {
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

  const samples = editSamples(plan, a.samples, problems);
  const notes = editLines(plan.notes, a.notes, "notes", oneLine, problems);

  const starter = { ...story, title: keepOr(story.title, a.title, cleanHeading), idea: keepOr(story.idea, a.idea, inWords), plan: { ...plan, pages, samples, notes } };
  if (a.summary.trim()) starter.summary = keepOr(story.summary, a.summary, oneLine);
  if (a.decidingPage && a.decidingPage !== story.openingPages) {
    problems.push(...decidingProblems(a.troublePage, a.decidingPage));
    starter.openingPages = a.decidingPage;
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
    artDirection: { ...current.artDirection, mood: keepOr(current.artDirection.mood, a.mood, inWords), palette: a.palette.length ? a.palette.map((c) => c.trim()) : current.artDirection.palette },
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
  };
}

const sameStory = (x: ThemeConfig, y: ThemeConfig) => JSON.stringify(x) === JSON.stringify(y);

/** True when the note only asks for what never changes here, and so nothing was changed. */
export function outOfReach(current: ThemeConfig, a: ChangeAnswer): boolean {
  return a.outOfReach && sameStory(mergeChange(current, a).theme, current);
}

export function changeProblems(req: Pick<StoryPlanRequest, "used">, current: ThemeConfig, a: ChangeAnswer): string[] {
  const { theme, changedSamples, problems } = mergeChange(current, a);
  if (problems.length) return problems;
  if (sameStory(theme, current)) return a.outOfReach ? [] : ["Nothing changed: every line you returned is the same as before. Make the change the note asks for, and return the lines it changes."];
  const [was, now] = [current.starters![0], theme.starters![0]];
  return [
    ...newFaults(theme, current),
    ...takenNames(theme.supportingCast.map((c) => c.name).filter((name) => !oneOf(name, current.supportingCast.map((c) => c.name))), req.used.characters),
    ...(now.title !== was.title && oneOf(now.title, req.used.titles) ? [`Another story is already called ${now.title}. Choose another title.`] : []),
    ...proseProblems(now.plan!.samples.filter((s) => changedSamples.includes(s.page)).map((s) => ({ pageNumber: s.page, text: s.text })), now.voice, "4-6"),
    ...(a.changed.trim() ? [] : ["Say in one sentence what changed."]),
  ];
}

export function changeNotes(current: ThemeConfig, a: ChangeAnswer): string[] {
  const { theme, changedSamples } = mergeChange(current, a);
  return softFaults(theme, changedSamples);
}

export function changeOf(current: ThemeConfig, a: ChangeAnswer): PlannedStory {
  const { theme, changedPages, changedSamples } = mergeChange(current, a);
  const [was, now] = [current.starters![0], theme.starters![0]];
  // What the marks beside the pages don't show.
  const own = [
    ...(now.title !== was.title ? [`The title is new: ${now.title}.`] : []),
    ...(now.summary !== was.summary ? ["The summary on the story card is new. Read it again."] : []),
    ...now.plan!.samples.filter((s) => changedPages.includes(s.page) && !changedSamples.includes(s.page)).map((s) => `Page ${s.page} changed and its sample page did not. Read the two together.`),
  ];
  return { theme, changed: note(300).parse(oneLine(a.changed)), changedPages, changedSamples, alsoChanged: [], check: checks(own, a.check) };
}
