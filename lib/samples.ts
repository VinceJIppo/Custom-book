/**
 * The full sample books anyone can read before buying: one finished book per story, made with the app's own
 * pipeline and a made-up child (scripts/sample-books.ts), shipped as files in public/samples/<story>/.
 * A story with no sample yet simply has no link to one.
 */
import fs from "node:fs";
import path from "node:path";
import type { BookView } from "./books/viewTypes";
import { houseStories } from "./schemas/theme";
import { loadBuiltInThemeFiles } from "./themes";

const STORY_ID = /^[a-z0-9-]+$/;

/** Where a story's sample files are served from. */
export const samplePath = (storyId: string) => `/samples/${storyId}`;

const fileOf = (storyId: string) => path.join(process.cwd(), "public", "samples", storyId, "book.json");

export const hasSample = (storyId: string): boolean => STORY_ID.test(storyId) && fs.existsSync(fileOf(storyId));

/** The page where the whole sample is read, or null when the story has none yet. */
export const sampleHref = (storyId: string): string | null => (hasSample(storyId) ? `/examples/${storyId}` : null);

export interface SampleStory {
  id: string;
  title: string;
  href: string;
  cover: string;
}

/** Every story with a sample to read, in the order stories are offered. */
export function sampleStories(): SampleStory[] {
  const themes = loadBuiltInThemeFiles();
  return [...houseStories(themes), ...houseStories(themes, { newborn: true }), ...houseStories(themes, { pet: true }), ...houseStories(themes, { grandparent: true })]
    .map((s) => s.starter.id)
    .filter((id, i, all) => all.indexOf(id) === i && hasSample(id))
    .map((id) => {
      const b = sampleBook(id)!;
      return { id, title: b.title, href: `/examples/${id}`, cover: b.cover.imageUrl ?? "" };
    });
}

export function sampleBook(storyId: string): BookView | null {
  return hasSample(storyId) ? (JSON.parse(fs.readFileSync(fileOf(storyId), "utf8")) as BookView) : null;
}
