/**
 * The story sections of the theme editor (Story, Family parts and Page plan), shown for a theme with one
 * ready-made story: what their boxes are called, and what the form they send means. Nothing is checked
 * here but the page plan's own shape: saveCustomTheme (lib/customThemes.ts) puts the answers onto the stored
 * theme and checks them.
 * Pure: no database and no provider imports, so the form, its action and the service share it.
 */
import { DEFAULT_STORY_LENGTH } from "./schemas/book";
import { THEME_CAST_MAX, type FamilyParts, type StoryPlan, type ThemeConfig } from "./schemas/theme";
import type { BoxProblem } from "./themeBoxes";

export type Starter = NonNullable<ThemeConfig["starters"]>[number];

/** The theme's one ready-made story. Undefined when it has none, or several: the editor has no boxes for those. */
export function onlyStory(config: Pick<ThemeConfig, "starters">): Starter | undefined {
  return config.starters?.length === 1 ? config.starters[0] : undefined;
}

/** Pages in every book of this story, so lines in its page plan. */
export const storyPages = (starter: Pick<Starter, "length">): number => starter.length ?? DEFAULT_STORY_LENGTH;

/** The form's hidden box naming the sections it shows. One it doesn't name is left alone, however its boxes look. */
export const SECTIONS_FIELD = "storySections";
export const ALL_SECTIONS = "story familyParts plan";

/** Every part a family member can play, in the order the editor shows them. */
export const FAMILY_PARTS = ["grownUp", "partner", "youngerChild", "olderChild", "withoutGrownUp"] as const satisfies ReadonlyArray<keyof FamilyParts>;
export const FAMILY_PART_LABELS: Record<keyof FamilyParts, string> = {
  grownUp: "A grown-up",
  partner: "The other grandparent",
  youngerChild: "A younger child",
  olderChild: "An older child",
  withoutGrownUp: "A book with no grown-up",
};

/** Sample pages a plan may have (StoryPlanSchema). The editor has a row for each. */
export const SAMPLE_ROWS = 3;

/** What the story sections send, one key for each section the form showed. An empty box is undefined: that field comes off the story. */
export interface StoryEdit {
  story?: { title: string; idea: string; summary?: string; trait?: string; whimsy?: number; voice?: string; openingPages?: number };
  familyParts?: Partial<Record<keyof FamilyParts, string>>;
  plan?: StoryPlan;
}

/** A box's words. A browser sends every new line as two characters (CR LF): kept as one, as they were typed. */
const words = (v: FormDataEntryValue | null) => String(v ?? "").replace(/\r\n?/g, "\n").trim();
const some = (v: FormDataEntryValue | null) => words(v) || undefined;
const number = (v: FormDataEntryValue | null) => (words(v) ? Number(words(v)) : undefined);
const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ");

/** {Child}, {grown-up} and the like, as the writer's prompts fill them in ({child} and {grownup}). */
export const tags = (s: string) => s.replace(/\{\s*child\s*\}/gi, "{child}").replace(/\{\s*grown[\s-]?up\s*\}/gi, "{grownup}");

/**
 * The number in front of a planned line: "1. ", "2) ", "Page 3: ", or a number with nothing after it.
 * Only that: "7:30 in the morning", "10-foot waves" and "3... 2... 1..." are words of the story.
 */
const LINE_NUMBER = /^(?:page\s+)?\d{1,2}\s*(?:\)?[.):](?![\d.])|[-\u2013\u2014](?=\s)|$)\s*/i;

/** The planned pages in the box, one for each line with words on it, without their numbers. */
export function planLines(text: string): string[] {
  return text
    .split(/\r\n?|\n/)
    .map((l) => tags(l.trim().replace(LINE_NUMBER, "").trim()))
    .filter(Boolean);
}

/** A page plan as its box shows it: numbered, so a long line that wraps on a phone still reads as one page. */
export const planText = (plan: StoryPlan | undefined): string => (plan?.pages ?? []).map((l, i) => `${i + 1}. ${oneLine(l)}`).join("\n");

/** A plan's notes as their box shows them, one on each line. */
export const notesText = (plan: StoryPlan | undefined): string => (plan?.notes ?? []).map(oneLine).join("\n");

/** What an editor's form says about the story: only the sections it showed, and only the family parts it had a box for. */
export function storyEditFrom(fd: FormData): StoryEdit {
  const shown = new Set(String(fd.get(SECTIONS_FIELD) ?? "").split(" "));
  const edit: StoryEdit = {};
  if (shown.has("story")) {
    edit.story = {
      title: words(fd.get("storyTitle")),
      idea: words(fd.get("storyIdea")),
      summary: some(fd.get("storySummary")),
      trait: some(fd.get("storyTrait")),
      whimsy: number(fd.get("storyWhimsy")),
      voice: some(fd.get("storyVoice")),
      openingPages: number(fd.get("storyOpeningPages")),
    };
  }
  if (shown.has("familyParts")) edit.familyParts = Object.fromEntries(FAMILY_PARTS.filter((k) => fd.has(`part_${k}`)).map((k) => [k, some(fd.get(`part_${k}`))]));
  if (shown.has("plan")) {
    edit.plan = {
      pages: planLines(String(fd.get("planPages") ?? "")),
      // A row with no words is no sample, whatever page it names. Words with no page are refused (planProblems).
      samples: Array.from({ length: SAMPLE_ROWS }, (_, i) => ({ page: number(fd.get(`sample${i}page`)) ?? 0, text: tags(words(fd.get(`sample${i}text`))) })).filter((s) => s.text),
      notes: tags(words(fd.get("planNotes")))
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
    };
  }
  return edit;
}

/**
 * What is wrong with a posted page plan (nothing, when nothing is): a line for every page of the story, and
 * every sample on one of those pages. A plan with nothing in it is no plan, and fine.
 */
export function planProblems(plan: StoryPlan, pages: number): BoxProblem[] {
  const out: BoxProblem[] = [];
  const n = plan.pages.length;
  if (!n && !plan.samples.length && !plan.notes.length) return out;
  if (n !== pages) out.push({ at: "starters.0.plan.pages", text: `This has ${n} ${n === 1 ? "line" : "lines"} and needs ${pages}, one for each page.${n ? "" : " Add them, or empty the sample pages and notes too."}` });
  plan.samples.forEach((s, i) => {
    if (!Number.isInteger(s.page) || s.page < 1 || s.page > pages) out.push({ at: `starters.0.plan.samples.${i}.page`, text: `This needs its page number, from 1 to ${pages}.` });
  });
  return out;
}

/** The form's hidden box that says which theme its boxes were filled from. */
export const FILLED_FROM_FIELD = "filledFrom";

/** The rows of the form with something in them. The service only counts those, so its third may stand further down. */
const filledRows = (fd: FormData, rows: number, boxes: (row: number) => string[]) => Array.from({ length: rows }, (_, i) => i).filter((i) => boxes(i).some((name) => words(fd.get(name))));

/** The service's errors by the rows of the form: a character or a sample is counted without the empty rows above it. */
export function errorsByRow(errors: Record<string, string>, fd: FormData): Record<string, string> {
  const rows: Record<string, number[]> = {
    supportingCast: filledRows(fd, THEME_CAST_MAX, (i) => [`cast${i}name`, `cast${i}role`, `cast${i}look`]),
    "starters.0.plan.samples": filledRows(fd, SAMPLE_ROWS, (i) => [`sample${i}text`]),
  };
  const place = (at: string) => at.replace(/^(supportingCast|starters\.0\.plan\.samples)\.(\d+)/, (_, list: string, i: string) => `${list}.${rows[list][Number(i)] ?? i}`);
  return Object.fromEntries(Object.entries(errors).map(([at, text]) => [place(at), text]));
}

/**
 * Where "Ask for changes" on a saved theme leads: the outline of the version the theme was saved from, not
 * the newest one, which may be a change the admin turned down.
 */
export const outlineHref = ({ projectId, version }: { projectId: string; version: number | null }): string => `/themes/stories/${projectId}${version === null ? "" : `?v=${version}`}`;
