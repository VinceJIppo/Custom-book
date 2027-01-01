/**
 * Words that are never fine in a children's book, whatever is around them. The free first pass of every
 * word check (lib/providers/moderation/mock.ts), and what the story maker looks for in an outline before
 * the admin sees it: a story with one of these can't be saved.
 */
export const ALWAYS_BLOCKED = [
  "murder", "gore", "corpse", "kill", "gun", "rifle", "pistol", "knife", "stab",
  "drug", "drunk", "vodka", "cigarette", "vape", "nude", "sexy", "sex",
  "damn", "hell", "crap",
];

/** The words of a list that a text holds, whole words only, in any letter case (and with an s). */
export function wordsIn(text: string, list: readonly string[]): string[] {
  const lower = ` ${text.toLowerCase().replace(/[^a-z\s']/g, " ")} `;
  return list.filter((w) => lower.includes(` ${w} `) || lower.includes(` ${w}s `));
}

export const alwaysBlockedIn = (text: string) => wordsIn(text, ALWAYS_BLOCKED);

/** For an admin's own story: which word is the trouble, and what to do. Null when there is none. */
export function blockedWordMessage(text: string): string | null {
  const [word] = alwaysBlockedIn(text);
  return word ? `StoryStar never uses the word "${word}" in a book. Say it another way.` : null;
}
