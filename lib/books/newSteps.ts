import { getConfig } from "../config";
import type { ThemeConfig } from "../schemas/theme";

/**
 * Whether a book of this story is written and painted with the steps of 2027: the last reading of the finished
 * words, the picture plan read against them, and every rule in the prompts and plans that came with those. Only a
 * story tested with them has hard pages in its file, so with STORY_STEPS "tested" every other story, and every
 * book that was started before, is made exactly as it was. Once five stories have passed every test with these
 * steps on, "all" gives them to every book.
 */
export const newSteps = (theme: Pick<ThemeConfig, "starters">): boolean => getConfig().STORY_STEPS === "all" || !!theme.starters?.some((s) => s.hardPages?.length);
