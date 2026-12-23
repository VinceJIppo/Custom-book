/** The admin story maker's service (shapes and limits: lib/schemas/storyMaker.ts). */
import type { StoryFeel, StoryListItem, StoryView, StoryVoice } from "./schemas/storyMaker";

export type StoryResult = { ok: true; projectId: string } | { ok: false; message: string };
export type SaveStoryResult = { ok: true; projectId: string; themeId: string } | { ok: false; message: string };

const notBuilt = (): never => {
  throw new Error("Not built yet");
};

/** Starts a story from an idea and queues its first three cards. */
export async function startStory(_userId: string, _input: { idea: string; voice: StoryVoice; feel: StoryFeel }): Promise<StoryResult> {
  return notBuilt();
}
/** Queues another set of three ideas, with an optional note ("more adventurous"). */
export async function moreIdeas(_userId: string, _projectId: string, _note?: string): Promise<StoryResult> {
  return notBuilt();
}
/** Queues the first outline of a card (set and card are places in ideaSets). */
export async function planFromCard(_userId: string, _projectId: string, _pick: { set: number; card: number }): Promise<StoryResult> {
  return notBuilt();
}
/** Queues a round of changes to a version (its place in the view's versions), in the admin's own words. */
export async function askForChange(_userId: string, _projectId: string, _input: { version: number; note: string }): Promise<StoryResult> {
  return notBuilt();
}
/** Saves a version as the admin's own theme (a new one, or the one it was saved as before). */
export async function saveStory(_userId: string, _projectId: string, _version: number): Promise<SaveStoryResult> {
  return notBuilt();
}
/** Puts a failed step back in the queue, with the same note. */
export async function tryStoryAgain(_userId: string, _projectId: string): Promise<StoryResult> {
  return notBuilt();
}
/** Deletes a story in progress. A saved theme stays. */
export async function deleteStory(_userId: string, _projectId: string): Promise<{ ok: boolean; message?: string }> {
  return notBuilt();
}
/** Everything a story's page shows, or null when it isn't this admin's. Reads only. */
export async function storyView(_userId: string, _projectId: string): Promise<StoryView | null> {
  return notBuilt();
}
/** The admin's stories, latest first, for the Themes page. */
export async function listStories(_userId: string): Promise<StoryListItem[]> {
  return notBuilt();
}
/** The story a saved theme came from, if it was made in the story maker. */
export async function storyForTheme(_userId: string, _themeId: string): Promise<{ projectId: string } | null> {
  return notBuilt();
}
