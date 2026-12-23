/**
 * What the story maker's screens say, and which version they show (/themes/stories and the list on
 * /themes). Pure: no database, so the pages and their tests share it.
 */
import type { StoryCard, StoryListItem, StoryStepName, StoryVersion, StoryView } from "./schemas/storyMaker";

/** The step under way, in plain words. */
export const STORY_STEP_LABELS: Record<StoryStepName, string> = {
  ideas: "Writing three ideas",
  outline: "Writing your outline",
  change: "Making your change",
};
export const stepLabel = (step: StoryStepName | null) => (step ? STORY_STEP_LABELS[step] : "Working on your story");

/** Where a story on the Themes page's list is. One with nothing in it yet (its first ideas never came) needs another try too. */
export function storyStatus({ state, step, has, themeId }: Pick<StoryListItem, "state" | "step" | "has" | "themeId">): string {
  if (state === "working") return stepLabel(step);
  if (state === "failed" || !has) return "Needs another try";
  if (themeId) return "Saved as a theme";
  return has === "outline" ? "Outline ready" : "Pick an idea";
}

/** A card as the page shows it. The plot is for the outline writer, so it never leaves the server. */
export type ShownCard = Omit<StoryCard, "plot">;
export type ShownIdeaSet = { note: string | null; cards: ShownCard[] };
export type StoryScreen = Omit<StoryView, "ideaSets"> & { ideaSets: ShownIdeaSet[] };

const shownCard = ({ title, summary, trait, whimsy, fun }: StoryCard): ShownCard => ({ title, summary, trait, whimsy, fun });

/** Everything the story's page is given: the view, without the cards' plots. */
export const storyScreen = (view: StoryView): StoryScreen => ({ ...view, ideaSets: view.ideaSets.map(({ note, cards }) => ({ note, cards: cards.map(shownCard) })) });

const NTH = ["First", "Second", "Third"];

/** What each version is called in the list. Changes count through the whole story, so no two have the same name. */
export function versionLabels(versions: Array<Pick<StoryVersion, "kind">>): string[] {
  let outlines = 0;
  let changes = 0;
  return versions.map((v) => {
    if (v.kind === "outline") return `${NTH[outlines++] ?? "Another"} outline`;
    return v.kind === "change" ? `Change ${++changes}` : "Edited by hand";
  });
}

/** The version ?v= asks for (its place in the view's versions, as the service counts them). The newest for anything else. */
export function shownVersion(versions: unknown[], v: unknown): number {
  const place = typeof v === "string" && /^\d{1,4}$/.test(v) ? Number(v) : -1;
  return place >= 0 && place < versions.length ? place : versions.length - 1;
}

/** A card's place as the form sends it, and back. Anything else is no pick. */
export const pickValue = (set: number, card: number) => `${set}-${card}`;
export function readPick(value: unknown): { set: number; card: number } | null {
  const m = typeof value === "string" ? /^(\d{1,3})-(\d{1,3})$/.exec(value) : null;
  return m && { set: Number(m[1]), card: Number(m[2]) };
}
