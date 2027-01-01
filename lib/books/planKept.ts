/**
 * Do the finished words keep the story's page plan? Free, and only for a plan that names the words it can't do
 * without (StoryPlan.mustSay): what solves the problem is named by the page that plants it, and the ending says
 * its key word. Pure: no database and no provider imports.
 */
import { notSaid } from "../schemas/planRules";
import type { EditorIssue } from "../schemas/story";
import type { StoryPlan } from "../schemas/theme";

/**
 * What the words had to say and don't, as serious problems for the editor's list. `settled`: how many first
 * pages are finished and can't change (the family read them before buying, lib/books/opening.ts). What they
 * should have brought in may still come on the first page after them, and nothing is asked of them.
 */
export function planKept(mustSay: StoryPlan["mustSay"], pages: Array<{ pageNumber: number; text: string }>, settled = 0): EditorIssue[] {
  const askable = (mustSay ?? []).flatMap((m) => (m.page > settled ? [m] : m.when === "by" ? [{ ...m, page: settled + 1 }] : []));
  return askable.flatMap((m) =>
    notSaid([m], pages).map(({ page, problem }) => {
      const words = m.any.map((w) => `"${w}"`).join(" or ");
      return { page, problem: problem.slice(0, 400), fix: `Say ${words} on page ${page}, in a plain sentence about what already happens there. Give no reason for it and no hint that it matters.`.slice(0, 400), severity: "major" as const };
    }),
  );
}
