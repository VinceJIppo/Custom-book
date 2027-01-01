/**
 * Stories whose words their maker approved as they are (ApprovedWordsSchema in lib/schemas/theme.ts): a book
 * keeps them word for word, with the family's own names filled in. New words are written only for what the
 * words can't know: a dream the parent asked for, something else they typed, or a family the lines don't fit.
 * Pure: the writer (lib/providers/anthropic/story.ts) and the offline one (lib/providers/story/mock.ts) share it.
 */
import type { StoryContext } from "../providers/story/types";
import { canStarInPetStory, isGrandparent, type CastMemberSnapshot } from "../schemas/child";
import type { ApprovedWords, StoryStarter } from "../schemas/theme";
import { familyWord, grownUpCall, heroCallName } from "./familyNames";

export interface DreamPage {
  page: number;
  /** What the parent asked for, in their own words. */
  dream: string;
  /** The approved words this page has when nobody asks for a dream: the place on the road, and who speaks. */
  model: string;
}

export interface BookWords {
  /** Every page, with the names filled in and the lines a child or a pet adds. */
  pages: Array<{ pageNumber: number; text: string }>;
  /** The pages that need new words, one for each dream the approved words don't already tell. */
  dreams: DreamPage[];
  /** The page that names every dream, when any is new. Only its first sentence changes: `rest` stays word for word. */
  list: { page: number; rest: string } | null;
  /** What the approved words don't cover, in plain words for the writer. Any page may change for these, and only for these. */
  requests: string[];
  /** What a child or a pet adds at the end of a page, put back when the page is written new. */
  added: Record<number, string>;
  title: string;
  dedication: string;
  backCoverBlurb: string;
  maxWords: number;
  /** One grown-up, who drives: what the baby does on the way can only be heard. */
  alone: boolean;
}

type Named = { name: string; pronouns: string };

const PRONOUNS: Record<string, Record<string, string>> = {
  she: { he: "she", his: "her", theirs: "hers", was: "was" },
  he: { he: "he", his: "his", theirs: "his", was: "was" },
  they: { he: "they", his: "their", theirs: "theirs", was: "were" },
};

const count = (text: string) => text.split(/\s+/).filter(Boolean).length;
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "Oliver", "Oliver and June", "Oliver, June and Max". */
const listed = (names: string[]) => (names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/** Fills {driver}, {driver.he}, {driver.his}, {driver.theirs} and {driver.was} for each person, with a capital at the start of a sentence. */
function fillPeople(text: string, people: Record<string, Named>): string {
  return text.replace(/\{([a-z]+)(?:\.(he|his|theirs|was))?\}/g, (tag, who: string, form: string | undefined, at: number) => {
    const person = people[who];
    if (!person) return tag;
    const word = form ? (PRONOUNS[person.pronouns] ?? PRONOUNS.they)[form] : person.name;
    return /(^|[.!?]["\u201d]?\s+|^["\u201c]|\s["\u201c])$/.test(text.slice(0, at)) ? capital(word) : word;
  });
}

/** The story's approved words, when this book's length is theirs. */
function wordsOf(ctx: StoryContext): { starter: StoryStarter; words: ApprovedWords } | null {
  const starter = ctx.options.starterId ? ctx.theme.starters?.find((s) => s.id === ctx.options.starterId) : undefined;
  return starter?.words && starter.words.two.pages.length === ctx.options.length ? { starter, words: starter.words } : null;
}

/** True when the story's narrator talks to the star as "you", for a page rewritten on its own. */
export const talksToTheStar = (ctx: StoryContext): boolean => !!wordsOf(ctx);

const isMom = (m: CastMemberSnapshot) => !isGrandparent(m) && /^(?:mom|mum|mam|mother|ma\b)/i.test((m.relationship ?? "").trim().normalize("NFD").replace(/\p{M}/gu, ""));

/**
 * Who rides beside the baby and who drives, from the grown-ups in the book: the parents before anyone else.
 * A mom rides beside the baby, because she may have just given birth; otherwise it goes by the order they were picked.
 */
export function whoIsInTheCar(cast: CastMemberSnapshot[]): { beside: CastMemberSnapshot | null; driver: CastMemberSnapshot | null; others: CastMemberSnapshot[] } {
  // Parents, then step, foster and adoptive parents, then everyone else. In a tie, the order they were picked.
  const rank = (m: CastMemberSnapshot) => {
    if (isGrandparent(m)) return 2;
    const said = (m.relationship ?? "").trim().normalize("NFD").replace(/\p{M}/gu, "");
    const isParent = (word: string) => familyWord(word)?.kind === "parent";
    return isParent(said) ? 0 : isParent(said.replace(/^(?:step|foster|adoptive|bonus)[\s-]*/i, "")) ? 1 : 2;
  };
  const [first = null, second = null, ...others] = cast.filter((m) => m.kind === "grownup").sort((a, b) => rank(a) - rank(b));
  return second && !isMom(first!) && isMom(second) ? { beside: second, driver: first, others } : { beside: first, driver: second, others };
}

/** Which page each dream goes on: a page that already tells it, else the page closest to it, else the first one free. */
function placeDreams(dreams: string[], places: ApprovedWords["dreams"]): Array<{ page: number; dream: string; told: boolean }> {
  if (!places) return [];
  // Nothing more than the story's own guess ("A baker", "to be an astronaut"). "A doctor who loves baking" is a dream of its own.
  const only = (dream: string, words: string[]) => words.some((w) => new RegExp(`^(?:(?:an?|the|to|be|being|become|becoming|go|going|fly|flying)\\s+)*${w}[.!]*$`, "iu").test(dream));
  const says = (dream: string, words: string[]) => words.some((w) => new RegExp(`(?<![\\p{L}])${w}(?![\\p{L}])`, "iu").test(dream));
  const wanted = dreams.map((d) => d.trim()).filter(Boolean).filter((d, i, all) => all.findIndex((x) => x.toLowerCase() === d.toLowerCase()) === i).slice(0, places.pages.length);
  const taken = new Map<number, { dream: string; told: boolean }>();
  const put = (dream: string, pages: typeof places.pages, told: boolean) => {
    const free = pages.find((p) => !taken.has(p.page));
    if (free) taken.set(free.page, { dream, told });
    return !!free;
  };
  // Three rounds, so a dream the story already tells always keeps its own page.
  const second = wanted.filter((d) => !put(d, places.pages.filter((p) => only(d, p.same)), true));
  const third = second.filter((d) => !put(d, places.pages.filter((p) => says(d, [...p.same, ...p.near])), false));
  for (const d of third) put(d, places.pages, false);
  return [...taken].map(([page, d]) => ({ page, ...d })).sort((a, b) => a.page - b.page);
}

/** This book's words, or null for a story that has none of its own (nearly all of them: the writer writes those). */
export function approvedWords(ctx: StoryContext): BookWords | null {
  const found = wordsOf(ctx);
  if (!found) return null;
  const { words } = found;
  const cast = ctx.cast ?? [];
  const { beside, driver, others } = whoIsInTheCar(cast);
  const named = (m: CastMemberSnapshot | null): Named => (m ? { name: grownUpCall(m, cast), pronouns: m.pronouns } : { name: "a grown-up", pronouns: "they" });
  const child: Named = { name: heroCallName(ctx.child), pronouns: ctx.child.pronouns };
  const version = driver ? words.two : words.one;

  // Children old enough to say a line, and pets. A baby twin or a one-year-old needs words of their own.
  const kids = cast.filter((m) => m.kind === "child");
  const talkers = kids.filter((m) => !m.newborn && (m.age ?? 5) >= 2).map((m) => m.nickname || m.name);
  const tooLittle = kids.filter((m) => m.newborn || (m.age ?? 5) < 2);
  const pets = [
    ...cast.filter((m) => m.kind === "pet").map((m) => ({ name: m.nickname || m.name, sniffs: canStarInPetStory(m.species) })),
    ...(ctx.options.includePet && ctx.child.petName ? [{ name: ctx.child.petName, sniffs: canStarInPetStory(ctx.child.petType) }] : []),
  ];
  const people = {
    child,
    beside: named(beside),
    driver: named(driver ?? beside),
    grownup: named(beside),
    kids: { name: listed(talkers), pronouns: "they" },
    pets: { name: listed(pets.map((p) => p.name)), pronouns: "they" },
    others: { name: listed(others.map((m) => grownUpCall(m, cast))), pronouns: others.length === 1 ? others[0].pronouns : "they" },
  };
  const fill = (text: string) => fillPeople(text, people);
  const added: Record<number, string> = {};
  const add = (lines: Array<{ page: number; text: string }>) => lines.forEach((l) => (added[l.page] = `${added[l.page] ?? ""} ${fill(l.text)}`));
  if (talkers.length) add(version.child);
  if (pets.length) add(pets.every((p) => p.sniffs) ? words.pet.sniffs : words.pet.watches);
  if (others.length) add(others.length === 1 ? words.others.one : words.others.many);

  const approved = version.pages.map(fill);
  const pages = approved.map((text, i) => ({ pageNumber: i + 1, text: `${text}${added[i + 1] ?? ""}` }));
  const dreams = placeDreams(ctx.options.dreams ?? [], words.dreams)
    .filter((d) => !d.told)
    .map(({ page, dream }) => ({ page, dream, model: approved[page - 1] }));
  const listPage = words.dreams?.listPage;
  const list = dreams.length && listPage ? { page: listPage, rest: pages[listPage - 1].text.replace(/^[^.!?]*[.!?]\s*/, "") } : null;

  const { options } = ctx;
  const requests = [
    options.instructions && `The parent asked: ${JSON.stringify(options.instructions)}`,
    options.storyAbout && `The parent said what the story is about: ${JSON.stringify(options.storyAbout)}`,
    options.storyFeedback && `The parent read an earlier version and asked: ${JSON.stringify(options.storyFeedback.note)}`,
    ...cast.map((m) => m.part && `The part the parent gave ${m.kind === "grownup" ? grownUpCall(m, cast) : m.nickname || m.name}: ${JSON.stringify(m.part)}`),
    ...tooLittle.map((m) => `${m.nickname || m.name} is ${m.newborn ? "a newborn too, coming home the same day" : "too little to say a line"}: give ${m.nickname || m.name} a small moment of their own on one or two pages.`),
    options.includeFriend && ctx.child.friends[0] && `${ctx.child.friends[0]} is in the story too: give them a small moment on one page.`,
  ].filter((x): x is string => !!x);
  return { pages, dreams, list, requests, added, title: fill(words.title), dedication: fill(words.dedication), backCoverBlurb: fill(words.blurb), maxWords: words.maxWords, alone: !driver };
}

/** True when these words are ready to print: nothing in them has to be written new. */
export const nothingToWrite = (w: BookWords): boolean => !w.dreams.length && !w.requests.length;

/** The approved words with what the writer sent back: its new pages in, and everything it wasn't asked to touch as it was. */
export function withWritten(w: BookWords, written: Array<{ pageNumber: number; text: string }>): BookWords["pages"] {
  const open = openPages(w);
  const fresh = new Map(written.filter((p) => open === "any" || open.includes(p.pageNumber)).map((p) => [p.pageNumber, p.text.trim()]));
  const dreamPages = new Set(w.dreams.map((d) => d.page));
  return w.pages.map((p) => {
    const text = fresh.get(p.pageNumber);
    if (!text) return p;
    // A child's or a pet's own line goes back on the end of a dream's page, unless it is there already, or the family asked for something the writer may have changed it for.
    const line = open !== "any" && dreamPages.has(p.pageNumber) ? (w.added[p.pageNumber] ?? "") : "";
    return { pageNumber: p.pageNumber, text: line && !text.includes(line.trim()) ? `${text}${line}` : text };
  });
}

/** The same for a book's first pages, made before it is bought (lib/books/preview.ts): no other page is wanted yet. */
export function withOpeningWords<P extends { pageNumber: number; text: string }>(w: BookWords, pages: P[]): P[] {
  const text = new Map(withWritten(w, pages).map((p) => [p.pageNumber, p.text]));
  return pages.map((p) => ({ ...p, text: text.get(p.pageNumber) ?? p.text }));
}

/** The pages the writer may change: every one when the parent asked for something of their own, else only the dreams and the page that names them. */
export function openPages(w: BookWords): number[] | "any" {
  return w.requests.length ? "any" : [...w.dreams.map((d) => d.page), ...(w.list ? [w.list.page] : [])];
}

/** What is wrong with the pages the writer sent back: `must` can't be printed, `should` is worth one more go. */
export function writtenProblems(w: BookWords, written: Array<{ pageNumber: number; text: string }>): { must: string[]; should: string[] } {
  const got = new Map(written.map((p) => [p.pageNumber, p.text.trim()]));
  const open = openPages(w);
  const missing = [...w.dreams.map((d) => d.page), ...(w.list ? [w.list.page] : [])].filter((p) => !got.get(p));
  const extra = open === "any" ? [] : written.map((p) => p.pageNumber).filter((p) => !open.includes(p));
  const list = w.list && open !== "any" ? got.get(w.list.page) : undefined;
  return {
    must: [
      ...(missing.length ? [`Page ${missing.join(" and page ")} is missing: write every page you were asked for.`] : []),
      // Without a request of the parent's own, the page that names the dreams keeps everything after its first sentence.
      ...(list && !list.endsWith(w.list!.rest) ? [`Page ${w.list!.page} must end with exactly these words: ${w.list!.rest}`] : []),
    ],
    should: [
      // Left as they are whatever comes back (withWritten); said so the time goes into the pages that were asked for.
      ...(extra.length ? [`You changed page ${extra.join(" and page ")}, which is approved as it is. Return only the pages you were asked for.`] : []),
      ...w.dreams.filter((d) => got.get(d.page) && !/\bmaybe\b/i.test(got.get(d.page)!)).map((d) => `Page ${d.page} is a guess, so it needs its "Maybe".`),
      // The page that names the dreams has a fixed ending, and an approved page may already run longer.
      ...written.filter((p) => p.pageNumber !== w.list?.page && count(p.text) > Math.max(w.maxWords, count(w.pages[p.pageNumber - 1]?.text ?? ""))).map((p) => `Page ${p.pageNumber} is too long: at most ${w.maxWords} words.`),
    ],
  };
}
