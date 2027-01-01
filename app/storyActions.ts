"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { askForChange, deleteStory, moreIdeas, planFromCard, saveStory, startStory, tryStoryAgain } from "@/lib/storyMaker";
import type { StoryFeel, StoryVoice } from "@/lib/schemas/storyMaker";
import { readPick } from "@/lib/storyPage";
import { themeAdmin } from "@/lib/themeAdmin";
import { answerWithin, TAKING_LONGER } from "@/lib/visitorWait";

/**
 * The story maker's buttons (/themes/stories), one action for each thing that changes a story. Admins
 * only: anyone else gets "not found" before the form is read. The service (lib/storyMaker.ts) checks
 * everything else, and what it refuses comes back as `message`, next to the form with every word still
 * in it. The writing itself runs in the background, but the word check doesn't, so each one answers
 * within the page's limit.
 */
export interface StoryFormState {
  message?: string;
}

const LATE = { ok: false as const, message: TAKING_LONGER };

const words = (fd: FormData, name: string) => String(fd.get(name) ?? "");
/** A version's place in the list. Anything but a number is no place, never the first one. */
const place = (fd: FormData, name: string) => (/^\d+$/.test(words(fd, name)) ? Number(words(fd, name)) : -1);
/** What the page showed when it was drawn (seenOf). A form without it can't tell, so it never counts as up to date. */
const seen = (fd: FormData) => words(fd, "seen");
const storyPage = (projectId: string) => `/themes/stories/${projectId}`;

export async function startStoryAction(_prev: StoryFormState | null, fd: FormData): Promise<StoryFormState> {
  const user = await themeAdmin();
  // The service says so in plain words when the voice or the feel isn't one of its own.
  const input = { idea: words(fd, "idea"), voice: words(fd, "voice") as StoryVoice, feel: words(fd, "feel") as StoryFeel };
  const res = await answerWithin("A new story", () => startStory(user.id, input), LATE);
  if (!res.ok) return { message: res.message };
  revalidatePath("/themes");
  redirect(storyPage(res.projectId));
}

export async function moreIdeasAction(_prev: StoryFormState | null, fd: FormData): Promise<StoryFormState> {
  const user = await themeAdmin();
  const res = await answerWithin("New story ideas", () => moreIdeas(user.id, words(fd, "projectId"), words(fd, "note")), LATE);
  if (!res.ok) return { message: res.message };
  // Back to the cards, also for a story that has an outline already.
  redirect(`${storyPage(res.projectId)}?ideas=1`);
}

export async function planFromCardAction(_prev: StoryFormState | null, fd: FormData): Promise<StoryFormState> {
  const user = await themeAdmin();
  const pick = readPick(fd.get("pick"));
  if (!pick) return { message: "Pick one of the ideas first." };
  const res = await answerWithin("A story outline", () => planFromCard(user.id, words(fd, "projectId"), pick), LATE);
  if (!res.ok) return { message: res.message };
  redirect(storyPage(res.projectId));
}

export async function askForChangeAction(_prev: StoryFormState | null, fd: FormData): Promise<StoryFormState> {
  const user = await themeAdmin();
  const res = await answerWithin("A story change", () => askForChange(user.id, words(fd, "projectId"), { version: place(fd, "version"), note: words(fd, "note"), seen: seen(fd) }), LATE);
  if (!res.ok) return { message: res.message };
  // Without ?v=, so the page shows the new version when it comes, also after a change to an earlier one.
  // Until then, and when the change fails, that address shows the version it was asked of (firstShown).
  redirect(storyPage(res.projectId));
}

export async function saveStoryAction(_prev: StoryFormState | null, fd: FormData): Promise<StoryFormState> {
  const user = await themeAdmin();
  const res = await answerWithin("A story save", () => saveStory(user.id, words(fd, "projectId"), place(fd, "version"), seen(fd)), LATE);
  if (!res.ok) return { message: res.message };
  revalidatePath("/themes");
  revalidatePath(`/themes/${res.themeId}`);
  if (words(fd, "then") === "ask") {
    // Saved again only for its new changes: the same page, drawn again, with the box to ask in.
    revalidatePath(storyPage(res.projectId));
    return {};
  }
  // Another story from the same idea has left this one's versions (saveStory).
  if (res.projectId !== words(fd, "projectId")) revalidatePath(storyPage(words(fd, "projectId")));
  redirect(`/themes/${res.themeId}?saved=1`);
}

export async function tryStoryAgainAction(_prev: StoryFormState | null, fd: FormData): Promise<StoryFormState> {
  const user = await themeAdmin();
  const res = await answerWithin("Trying a story again", () => tryStoryAgain(user.id, words(fd, "projectId")), LATE);
  if (!res.ok) return { message: res.message };
  // The same page, drawn again: now it says what is under way.
  revalidatePath(storyPage(res.projectId));
  return {};
}

export async function deleteStoryAction(_prev: StoryFormState | null, fd: FormData): Promise<StoryFormState> {
  const user = await themeAdmin();
  const res = await answerWithin<{ ok: boolean; message?: string }>("Deleting a story", () => deleteStory(user.id, words(fd, "projectId")), LATE);
  if (!res.ok) return { message: res.message };
  revalidatePath("/themes");
  redirect("/themes?deleted=story");
}
