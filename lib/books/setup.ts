/**
 * Story setup: the opening of the book, before the adventure starts.
 *
 * Picture book craft (editors and craft guides agree on the shape, if not the
 * exact page numbers):
 * - Open on the hero in their everyday world, showing what they love or want,
 *   so the reader cares before anything goes wrong.
 * - Then a "One day..." disruption with a cause a child can follow.
 * - Make it personal: why this matters to this hero, and why they (not a
 *   grown-up) have to act, with the easy fix ruled out.
 * - The hero chooses to go. The problem is clear by about a quarter of the way in
 *   (in a 32-page book, by pages 8 or 9 at the latest), so the opening is short
 *   but never skipped.
 */
import type { z } from "zod";
import type { Outline, OutlineBeatSchema, StorySetup } from "../schemas/story";

type OutlineBeat = z.infer<typeof OutlineBeatSchema>;

/** Pages given to the opening: about a quarter of the story, at least 2 (12 pages: 3; 16: 4; 24: 6). */
export function setupPageCount(storyPages: number): number {
  return Math.min(6, Math.max(2, Math.round(storyPages / 4)));
}

/**
 * Pages given to the opening of this book: the story's own slow opening when it asks for one
 * (never more than half the book), otherwise setupPageCount.
 */
export function openingPageCount(storyPages: number, storyOpening?: number | null): number {
  if (!storyOpening) return setupPageCount(storyPages);
  return Math.min(Math.floor(storyPages / 2), Math.max(2, storyOpening));
}

/** Plain-English problems with a setup plan (empty when it fits the book). */
export function setupProblems(setup: StorySetup, storyPages: number, openingPages = setupPageCount(storyPages)): string[] {
  const k = openingPages;
  const problems: string[] = [];
  if (setup.journeyStartsOnPage !== k + 1) problems.push(`journeyStartsOnPage must be ${k + 1}: the opening is pages 1 to ${k}.`);
  const nums = setup.openingPages.map((p) => p.pageNumber);
  const want = Array.from({ length: k }, (_, i) => i + 1);
  if (nums.join(",") !== want.join(",")) problems.push(`openingPages must be exactly pages ${want.join(", ")} in order (got ${nums.join(", ") || "none"}).`);
  const missing = setup.openingPages.filter((p) => p.pageNumber > 1 && !p.causeFromPrevious.trim()).map((p) => p.pageNumber);
  if (missing.length) problems.push(`Give causeFromPrevious for opening pages ${missing.join(", ")}.`);
  // The setup agent re-plans every page so the opening and the adventure fit together.
  if (setup.pages) {
    const all = setup.pages.map((p) => p.pageNumber);
    const every = Array.from({ length: storyPages }, (_, i) => i + 1);
    if (all.join(",") !== every.join(",")) problems.push(`pages must be every page, 1 to ${storyPages}, in order (got ${all.length}).`);
    const noLink = setup.pages.filter((p) => p.pageNumber > 1 && !p.causeFromPrevious.trim()).map((p) => p.pageNumber);
    if (noLink.length) problems.push(`Give causeFromPrevious for pages ${noLink.join(", ")}.`);
    const opening = setup.pages.slice(0, k).map((p) => `${p.pageNumber}:${p.summary}`).join("|");
    const planned = setup.openingPages.map((p) => `${p.pageNumber}:${p.summary}`).join("|");
    if (opening !== planned) problems.push(`pages 1 to ${k} must be the same as openingPages.`);
  }
  // The disruption shouldn't be on page 1: the reader meets the hero's world first.
  if (/^\s*one day/i.test(setup.openingPages[0]?.summary ?? "")) problems.push("Page 1 shows the hero's everyday world; save the \"One day...\" disruption for a later opening page.");
  return problems;
}

const wordsIn = (b: OutlineBeat) => new Set(`${b.beat} ${b.summary}`.toLowerCase().match(/\p{L}{4,}/gu) ?? []);

/** Where each page of the first plan went in the new one, or undefined when no page clearly tells the same moment. */
function movedTo(before: OutlineBeat[], after: OutlineBeat[]): (page: number) => number | undefined {
  return (page) => {
    const old = before.find((p) => p.pageNumber === page);
    if (!old) return undefined;
    const same = after.filter((p) => p.summary === old.summary);
    if (same.length) return (same.find((p) => p.pageNumber === page) ?? same[0]).pageNumber;
    const words = wordsIn(old);
    const close = after
      .map((p) => {
        const other = wordsIn(p);
        const shared = [...words].filter((w) => other.has(w)).length;
        return { page: p.pageNumber, alike: shared / Math.max(1, words.size + other.size - shared) };
      })
      .sort((a, b) => b.alike - a.alike);
    // Half the words, and clearly more than any other page: a guess would be as wrong as the old number.
    return close[0] && close[0].alike >= 0.5 && close[0].alike > (close[1]?.alike ?? 0) ? close[0].page : undefined;
  };
}

/**
 * The plan's page numbers for what is set up and what lasts, moved along with the pages they meant. The
 * later steps were told a thing is planted on page 2 when the new opening had put it on page 4. A number
 * nobody can place is left out, and the thing itself stays: the free checks go by it (lib/books/continuity.ts).
 */
function renumbered(outline: Outline, pages: OutlineBeat[]): Pick<Outline, "setups" | "continuity"> {
  const moved = movedTo(outline.pages, pages);
  const range = (from: number | undefined, to: number | undefined): [number?, number?] => {
    const a = from && moved(from);
    const b = to && moved(to);
    return a && b && a > b ? [] : [a, b];
  };
  return {
    setups: outline.setups.map(({ item, setUpOnPage, paysOffOnPage }) => {
      const [a, b] = range(setUpOnPage, paysOffOnPage);
      return { item, ...(a ? { setUpOnPage: a } : {}), ...(b ? { paysOffOnPage: b } : {}) };
    }),
    continuity: outline.continuity.map(({ fact, fromPage, toPage }) => {
      // From the first page, or to the last, means the same in any plan.
      const [a, b] = range(fromPage, toPage);
      const from = fromPage === 1 ? 1 : a;
      const to = toPage && toPage >= pages.length ? pages.length : b;
      return { fact, ...(from ? { fromPage: from } : {}), ...(to ? { toPage: to } : {}) };
    }),
  };
}

/**
 * The spine with the planned opening. When the setup agent re-planned every page
 * (newer plans), those pages replace the spine's; otherwise pages 1..k are
 * replaced and the rest kept. `renumber` false keeps the spine's own page numbers as they were (HOLD_TO_IDEA off).
 */
export function applySetup(outline: Outline, setup: StorySetup, renumber = true): Outline {
  const pages = withSetup(outline, setup);
  return { ...outline, ...(renumber ? renumbered(outline, pages) : {}), setup, pages };
}

function withSetup(outline: Outline, setup: StorySetup): OutlineBeat[] {
  if (setup.pages?.length === outline.pages.length) return setup.pages;
  const k = setup.openingPages.length;
  const later: OutlineBeat[] = outline.pages.filter((p) => p.pageNumber > k);
  // The first adventure page now follows from the hero's decision.
  const first = later[0];
  const linked = first ? [{ ...first, causeFromPrevious: first.causeFromPrevious || `Because ${setup.decision.charAt(0).toLowerCase()}${setup.decision.slice(1)}` }, ...later.slice(1)] : later;
  return [...setup.openingPages, ...linked];
}
