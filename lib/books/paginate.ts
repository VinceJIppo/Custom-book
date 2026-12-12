import { isRecto } from "../print/geometry";
import { CLOSING_LAYOUTS, paddingKinds, planPadding, type PageCountRules, type PaddingPlan } from "../print/padding";
import type { Layout } from "../schemas/story";
import { VIGNETTE_STYLES } from "../schemas/theme";

export interface LogicalPageRef {
  id: string;
  kind: string;
  layout: Layout;
}

export interface PhysicalPage {
  /** 1-based interior page number. Odd numbers are right-hand (recto) pages. */
  number: number;
  side: "recto" | "verso";
  /** The logical page this physical page shows, or null for padding pages. */
  pageId: string | null;
  layout: Layout;
  /** For spreads: which half of the two-page image this page shows. */
  half?: "left" | "right";
  /** Set when a requested layout could not be honored. */
  degradedFrom?: Layout;
}

export interface Pagination {
  pages: PhysicalPage[];
  padding: PaddingPlan;
  warnings: string[];
}

/** Pages before story page 1: belongs-to, dedication and title (see lib/jobs/handlers/story.ts). */
export const FRONT_MATTER_PAGES = 3;

/**
 * Story page numbers whose planned spread would start on a right-hand page, so
 * paginate below would cut it down to one page. Walks the pages the same way
 * paginate does: a spread that fits fills two pages and shifts every later page by one.
 */
export function misplacedSpreads(pages: Array<{ pageNumber: number; layout: string }>, frontPages = FRONT_MATTER_PAGES): number[] {
  const bad: number[] = [];
  let used = frontPages;
  for (const p of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const n = used + 1;
    if (p.layout === "spread" && isRecto(n)) bad.push(p.pageNumber);
    used += p.layout === "spread" && !isRecto(n) ? 2 : 1;
  }
  return bad;
}

/**
 * The layouts a book can print, applied to picture plans before they are saved (by every
 * story provider, so the rule never depends on which one made the plans). The vignette looks
 * print every page the same way, words above one small picture, so every page is fullBleed
 * with the words at the top. In the other looks a spread that would start on a right-hand
 * page becomes one full page, so its picture is drawn at the page's own shape and never cropped.
 */
export function settleLayouts<P extends { pageNumber: number; layout?: string; textZone?: string }>(pages: P[], style: string): P[] {
  if (VIGNETTE_STYLES.has(style)) return pages.map((p) => ({ ...p, layout: "fullBleed" as const, textZone: "top" as const }));
  const bad = new Set(misplacedSpreads(pages.map((p) => ({ pageNumber: p.pageNumber, layout: p.layout ?? "fullBleed" }))));
  return bad.size ? pages.map((p) => (bad.has(p.pageNumber) ? { ...p, layout: "fullBleed" as const } : p)) : pages;
}

/**
 * Turns the logical page list into physical interior pages. A spread takes two
 * facing pages and must start on a left-hand (verso) page; if it would start on
 * a right-hand page it is shown as a full-bleed page instead. Then the page count
 * is padded to the product's rules with designed pages at the back, and the book
 * closes with StoryStar's "Our story" page as its very last page (CLOSING_LAYOUTS).
 */
export function paginate(logical: LogicalPageRef[], rules: PageCountRules): Pagination {
  const pages: PhysicalPage[] = [];
  const warnings: string[] = [];
  for (const lp of logical) {
    const n = pages.length + 1;
    if (lp.layout === "spread") {
      if (!isRecto(n)) {
        pages.push({ number: n, side: "verso", pageId: lp.id, layout: "spread", half: "left" });
        pages.push({ number: n + 1, side: "recto", pageId: lp.id, layout: "spread", half: "right" });
        continue;
      }
      warnings.push(`A two-page spread would start on a right-hand page (page ${n}), so it is shown as a full-page picture.`);
      pages.push({ number: n, side: "recto", pageId: lp.id, layout: "fullBleed", degradedFrom: "spread" });
      continue;
    }
    pages.push({ number: n, side: isRecto(n) ? "recto" : "verso", pageId: lp.id, layout: lp.layout });
  }
  // The closing page counts as content when padding, so filler goes between The End and it.
  const padding = planPadding(pages.length + CLOSING_LAYOUTS.length, rules);
  for (const kind of [...paddingKinds(padding.padPages), ...CLOSING_LAYOUTS]) {
    const n = pages.length + 1;
    pages.push({ number: n, side: isRecto(n) ? "recto" : "verso", pageId: null, layout: kind });
  }
  return { pages, padding, warnings: [...warnings, ...padding.problems] };
}
