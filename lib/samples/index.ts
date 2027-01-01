/**
 * The full sample books anyone can read before buying: one finished book per story, starring made-up people
 * (people.ts), made by the site itself when an admin asks for it (make.ts) and public only once an admin
 * presses Publish (publish.ts). A story with no published sample simply has no link to one.
 */
import { readingSpeed } from "../books/readingSpeed";
import type { BookView } from "../books/viewTypes";
import { db } from "../db";
import { errorMessage, log } from "../log";
import { houseStories, type HouseStory, type ThemeConfig } from "../schemas/theme";
import { loadBuiltInThemeFiles } from "../themes";

export const STORY_ID = /^[a-z0-9-]{1,80}$/;

/** Counts the hidden stories in too. Only for the scripts that test a story before parents may see it, never for a page. */
export interface WithHidden {
  hidden?: boolean;
}

/** Every story in these themes that a parent can pick, in the order they are offered, each once. */
export function storiesIn<T extends ThemeConfig | { config: ThemeConfig; isBuiltIn?: boolean }>(themes: T[], { hidden }: WithHidden = {}): Array<HouseStory<T>> {
  const all = [{}, { newborn: true }, { pet: true }, { grandparent: true }].flatMap((who) => houseStories(themes, { ...who, hidden }));
  return all.filter((s, i) => all.findIndex((o) => o.starter.id === s.starter.id) === i);
}

export const allStories = (): Array<HouseStory<ThemeConfig>> => storiesIn(loadBuiltInThemeFiles());

export const storyOf = (storyId: string, opts: WithHidden = {}): HouseStory<ThemeConfig> | null => storiesIn(loadBuiltInThemeFiles(), opts).find((s) => s.starter.id === storyId) ?? null;

/** Where a published picture is served from (app/samples). */
export const samplePictureUrl = (storyId: string, version: string, file: string) => `/samples/${storyId}/${version}/${file}`;

interface Published {
  storyId: string;
  title: string;
  cover: string;
  version: string;
}

/** How long the list of published samples is reused: the homepage asks for it on every visit. */
const LIST_FOR_MS = 60_000;
/** How long a page waits for it. Past that (or when the database can't answer) the page shows no samples. */
const LIST_LIMIT_MS = 1500;

/** On globalThis because pages, actions and routes can each get their own copy of this module. */
const cache = ((globalThis as { __storystarSamples?: { list: Published[] | null; at: number; turn: number; reading: Promise<Published[]> | null } }).__storystarSamples ??= { list: null, at: 0, turn: 0, reading: null });

/** Forgets the list, so what was just published or taken down shows straight away. */
export function forgetSamples() {
  cache.list = null;
  cache.reading = null;
  cache.turn++;
}

async function readPublished(): Promise<Published[]> {
  const { turn } = cache;
  try {
    const list = await db.sampleBook.findMany({ select: { storyId: true, title: true, cover: true, version: true } });
    if (turn === cache.turn) Object.assign(cache, { list, at: Date.now() });
    return list;
  } catch (err) {
    log.warn("Couldn't read the published sample books", { err: errorMessage(err) });
    return [];
  }
}

/** Every published sample, without its pages. Never throws and never holds a page up for long. */
async function published(): Promise<Published[]> {
  if (cache.list && Date.now() - cache.at < LIST_FOR_MS) return cache.list;
  if (!cache.reading) {
    const reading = readPublished().finally(() => {
      if (cache.reading === reading) cache.reading = null;
    });
    cache.reading = reading;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Published[]>((resolve) => {
    timer = setTimeout(() => resolve([]), LIST_LIMIT_MS);
  });
  return Promise.race([cache.reading, late]).finally(() => clearTimeout(timer));
}

const hrefOf = (storyId: string) => `/examples/${storyId}`;

export const hasSample = async (storyId: string): Promise<boolean> => (await published()).some((s) => s.storyId === storyId);

/** The page where the whole sample is read, or null when the story has none. */
export const sampleHref = async (storyId: string): Promise<string | null> => ((await hasSample(storyId)) ? hrefOf(storyId) : null);

/** The same for every story with a sample, by story id. */
export const sampleHrefs = async (): Promise<Record<string, string>> => Object.fromEntries((await published()).map((s) => [s.storyId, hrefOf(s.storyId)]));

export interface SampleStory {
  id: string;
  title: string;
  href: string;
  cover: string;
}

/** Every story with a sample to read, in the order stories are offered. */
export async function sampleStories(): Promise<SampleStory[]> {
  const list = await published();
  if (!list.length) return [];
  return allStories().flatMap(({ starter: { id } }) => list.filter((s) => s.storyId === id).map((s) => ({ id, title: s.title, href: hrefOf(id), cover: samplePictureUrl(id, s.version, s.cover) })));
}

/** A story's published sample, as anyone reads it, or null. */
export async function sampleBook(storyId: string): Promise<BookView | null> {
  if (!STORY_ID.test(storyId)) return null;
  const [row, voiceSpeed] = await Promise.all([db.sampleBook.findUnique({ where: { storyId }, select: { view: true } }), readingSpeed()]);
  return row ? { ...(row.view as unknown as BookView), voiceSpeed } : null;
}

/** A version is never used twice, so its pictures can be kept by browsers for good. */
const VERSION = /^[a-z0-9]{8,40}$/;
const PICTURE = /^(cover|page-\d{2,3})\.webp$/;

export const samplePicturePrefix = (storyId: string, version: string) => `samples/${storyId}/${version}/`;

/** The storage key of a picture of a sample that is public now, or null for anything else. */
export async function publishedPictureKey(storyId: string, version: string, file: string): Promise<string | null> {
  if (!STORY_ID.test(storyId) || !VERSION.test(version) || !PICTURE.test(file)) return null;
  const listed = (await published()).some((s) => s.storyId === storyId && s.version === version);
  if (!listed && !(await db.sampleBook.count({ where: { storyId, version } }))) return null;
  return `${samplePicturePrefix(storyId, version)}${file}`;
}

/** Where an earlier version's picture is now that the sample was published again, or null. */
export async function newerPictureUrl(storyId: string, version: string, file: string): Promise<string | null> {
  if (!STORY_ID.test(storyId) || !VERSION.test(version) || !PICTURE.test(file)) return null;
  const row = await db.sampleBook.findUnique({ where: { storyId }, select: { version: true } });
  return row && row.version !== version ? samplePictureUrl(storyId, row.version, file) : null;
}
