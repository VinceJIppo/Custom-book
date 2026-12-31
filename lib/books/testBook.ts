/**
 * Test books: an admin tries out one of their own stories on a real child (/books/new?story=), then reads
 * the story's planned line under each page while they review the words.
 * No database: the pages read the story and the book, and check for an admin, themselves.
 */
import type { Book } from "@prisma/client";
import { chosenStarter, fillPlanNames } from "../providers/anthropic/storyPrompts";
import type { StoryContext } from "../providers/story/types";
import type { HouseStory, ThemeConfig } from "../schemas/theme";
import { storyContextFor } from "./context";

/**
 * The one story a theme can be tested with, or null when it can't be: a test book needs exactly one
 * ready-made story, and one that a child stars in (not a newborn, a pet or a grandparent).
 */
export function testStoryOf<T extends { config: ThemeConfig }>(theme: T): HouseStory<T> | null {
  const { starters, forNewborns, forPets, forGrandparents } = theme.config;
  if (starters?.length !== 1 || forNewborns || forPets || forGrandparents) return null;
  return { theme, starter: starters[0] };
}

/**
 * Where the story behind a book is changed: the admin's own theme it was made from (`own`, read and checked by
 * the caller), or null when that theme isn't theirs, is gone, or the book wasn't written from its one story.
 */
export function storyHrefOf(book: Pick<Book, "options">, own: { id: string; config: ThemeConfig } | null): string | null {
  const { starterId } = book.options as { starterId?: string };
  return own && starterId && testStoryOf(own) ? `/themes/${own.id}` : null;
}

/**
 * The planned line of each story page, in page order, with the family's names as the writer saw them.
 * Null when the book's own frozen story has no page plan, or a plan with another number of pages (the
 * writer steps past such a plan too: approvedPlan in storyPrompts.ts). For admins only: the caller checks.
 */
export function plannedLines(book: Pick<Book, "childSnapshot" | "themeSnapshot" | "options" | "castSnapshot">, storyPages: number): string[] | null {
  let ctx: StoryContext;
  try {
    ctx = storyContextFor(book);
  } catch {
    // The lines are an extra: a book saved in an older shape still opens without them.
    return null;
  }
  const plan = chosenStarter(ctx)?.plan;
  return plan && plan.pages.length === storyPages ? plan.pages.map((line) => fillPlanNames(line, ctx)) : null;
}
