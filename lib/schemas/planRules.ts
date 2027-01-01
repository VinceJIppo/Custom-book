/**
 * Does a story's file agree with itself? Free, and run by the story gate (scripts/story-gate.ts) and the tests
 * before any money is spent: a plan of the right length, every page number real, the words it can't do without
 * said in its own plan, and questions for its hard pages. Pure: no database and no provider imports.
 */
import type { StoryPlan, ThemeConfig } from "./theme";

/** Pages in a book of this story, when it doesn't say (DEFAULT_STORY_LENGTH). */
const PAGES = 20;

/** "draw" finds "draw", "draws" and "drawing"; "half cup" finds "Half Cups". */
export function says(text: string, word: string): boolean {
  const w = word.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}])${w}\\p{L}{0,4}(?![\\p{L}])`, "iu").test(text);
}

/** The words these pages had to say and don't, each as a plain sentence. */
export function notSaid(mustSay: StoryPlan["mustSay"], pages: Array<{ pageNumber: number; text: string }>): Array<{ page: number; problem: string }> {
  return (mustSay ?? []).flatMap((m) => {
    const where = pages.filter((p) => (m.when === "on" ? p.pageNumber === m.page : p.pageNumber <= m.page));
    if (where.some((p) => m.any.some((w) => says(p.text, w)))) return [];
    const words = m.any.map((w) => `"${w}"`).join(" or ");
    return [{ page: m.page, problem: m.when === "on" ? `Page ${m.page} must say ${words}, and it doesn't.` : `By page ${m.page} the words must have said ${words}, and they haven't: the story needs it later.` }];
  });
}

/** What in a story's file disagrees with the rest of it. */
export function planRuleProblems(config: ThemeConfig): string[] {
  const s = config.starters?.[0];
  if (!s) return ["There is no ready-made story yet."];
  const out: string[] = [];
  const length = s.length ?? PAGES;
  const { plan, words, hardPages } = s;
  if (!plan && !words) out.push("It has no page plan and no approved words, so every book would make the story up again.");
  if (plan && plan.pages.length !== length) out.push(`The plan has ${plan.pages.length} pages and the book has ${length}.`);
  if (words && words.two.pages.length !== length) out.push(`The approved words have ${words.two.pages.length} pages and the book has ${length}.`);
  if (plan) {
    for (const x of plan.samples) if (x.page > length) out.push(`A sample is for page ${x.page}, which the book doesn't have.`);
    // The plan's own lines must already say what the book has to: a line and its sample count together.
    const lines = plan.pages.map((text, i) => ({ pageNumber: i + 1, text: [text, ...plan.samples.filter((x) => x.page === i + 1).map((x) => x.text)].join(" ") }));
    for (const n of notSaid(plan.mustSay, lines)) out.push(`The plan itself: ${n.problem}`);
    if (!plan.mustSay?.length) out.push("The plan names no words the book can't do without (mustSay): at least what solves the problem, and the ending.");
  }
  if ((hardPages?.length ?? 0) < 2) out.push("It needs at least two hard pages, each with its yes or no questions.");
  const pages = (hardPages ?? []).map((h) => h.page);
  if (new Set(pages).size !== pages.length) out.push("A hard page is listed twice.");
  for (const n of pages) if (n > length) out.push(`Hard page ${n} is not in the book.`);
  for (const f of config.fixedPictures ?? []) {
    if (f.kind === "place" && !f.pages?.length) out.push(`The fixed picture of ${f.name} names no pages.`);
    for (const n of f.pages ?? []) if (n > length) out.push(`The fixed picture of ${f.name} is for page ${n}, which the book doesn't have.`);
  }
  const taken = (config.fixedPictures ?? []).filter((f) => f.kind === "place").flatMap((f) => f.pages ?? []);
  if (new Set(taken).size !== taken.length) out.push("Two fixed places want the same page.");
  for (const text of [...(plan ? [...plan.pages, ...plan.samples.map((x) => x.text), ...plan.notes] : []), ...(hardPages ?? []).flatMap((h) => [...h.ask, h.show ?? ""])]) if (/[\u2013\u2014]/.test(text)) out.push(`No long dashes: "${text.slice(0, 60)}"`);
  return out;
}
