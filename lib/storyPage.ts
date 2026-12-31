/**
 * What the story maker's screens say, which version they show, and which versions belong together
 * (/themes/stories and the list on /themes). Pure: no database, so the pages, the service and their
 * tests share it.
 */
import type { StoryCard, StoryListItem, StoryStepName, StoryVersion, StoryView } from "./schemas/storyMaker";
import type { ThemeConfig } from "./schemas/theme";
import { FAMILY_PART_LABELS, FAMILY_PARTS } from "./storyEdit";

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
  let edits = 0;
  return versions.map((v) => {
    if (v.kind === "outline") return `${NTH[outlines++] ?? "Another"} outline`;
    if (v.kind === "change") return `Change ${++changes}`;
    return ++edits === 1 ? "Edited by hand" : `Edited by hand ${edits}`;
  });
}

/** The version a story's own address shows: the newest, or the one a change under way (or one that failed) was asked of. */
export const firstShown = ({ versions, askedOf }: Pick<StoryView, "askedOf"> & { versions: unknown[] }): number => (askedOf !== null && askedOf < versions.length ? askedOf : versions.length - 1);

/** The version ?v= asks for (its place in the view's versions, as the service counts them). `usual` for anything else. */
export function shownVersion(versions: unknown[], v: unknown, usual = versions.length - 1): number {
  const place = typeof v === "string" && /^\d{1,4}$/.test(v) ? Number(v) : -1;
  return place >= 0 && place < versions.length ? place : usual;
}

/** What a page showed, as its forms send it back: how many versions, and when the newest came. Not the same any more means the story has moved on. */
export const seenOf = (versions: Array<Pick<StoryVersion, "at">>): string => `${versions.length} ${versions.at(-1)?.at ?? ""}`.trim();

type Lineage = Array<Pick<StoryVersion, "kind" | "from">>;

/** A version and the ones it was made from, itself first, back to its first outline. */
export function lineOf(versions: Lineage, at: number): number[] {
  const line = [at];
  for (let now = at; now > 0 && versions[now].kind !== "outline"; line.push(now)) {
    const { from } = versions[now];
    // One that doesn't say where it came from follows the version before it.
    now = from !== undefined && from >= 0 && from < now ? from : now - 1;
  }
  return line;
}

/** The first outline a version comes from. Two versions with the same one are the same story. */
export const firstOutline = (versions: Lineage, at: number): number => lineOf(versions, at).at(-1)!;

/** True when a version is another story than the saved one: saving it makes a theme of its own, and the saved one stays. */
export const isAnotherStory = ({ versions, theme, savedVersion }: { versions: Lineage; theme: unknown; savedVersion: number | null }, at: number): boolean =>
  !!theme && savedVersion !== null && firstOutline(versions, at) !== firstOutline(versions, savedVersion);

/** The latest hand edits of the same story that a version doesn't have, or null when it has them all. */
export function editsLeftOut(versions: Lineage, at: number): number | null {
  const line = lineOf(versions, at);
  const edits = versions.findLastIndex((v, i) => v.kind === "saved" && firstOutline(versions, i) === line.at(-1));
  return edits < 0 || line.includes(edits) ? null : edits;
}

/** Every piece of a story's text, with where a reader finds it: for saying where a word is. */
export function storyPlaces(theme: ThemeConfig): Array<{ where: string; text: string }> {
  const starters = theme.starters ?? [];
  return [
    { where: "in the title", text: [theme.name, ...starters.map((s) => s.title)].join("\n") },
    ...starters.flatMap((s) => [
      { where: "in the summary", text: s.summary ?? "" },
      { where: "in the trait", text: s.trait ?? "" },
      ...(s.plan?.pages ?? []).map((text, i) => ({ where: `on page ${i + 1}`, text })),
      ...(s.plan?.samples ?? []).map(({ page, text }) => ({ where: `in the sample for page ${page}`, text })),
      ...(s.plan?.notes ?? []).map((text) => ({ where: "in the notes for the writer", text })),
      { where: "in the story idea", text: s.idea },
    ]),
    ...theme.contentRules.map((text) => ({ where: "in the story rules", text })),
    ...FAMILY_PARTS.map((k) => ({ where: `in the family part for ${FAMILY_PART_LABELS[k].replace(/^[A-Z]/, (c) => c.toLowerCase())}`, text: theme.familyParts?.[k] ?? "" })),
    ...theme.supportingCast.flatMap((c) => [
      { where: "in a character's name", text: c.name },
      { where: `in what ${c.name} is like`, text: `${c.role}\n${c.look}` },
    ]),
    { where: "in the setting", text: theme.setting },
    { where: "in the mood of the pictures", text: theme.artDirection.mood },
    { where: "in the pitch", text: theme.pitch },
    ...theme.storyBeats.map((text) => ({ where: "in the story beats", text })),
    { where: "in the special-talent idea", text: theme.powerIdeas ?? "" },
  ];
}

/** A card's place as the form sends it, and back. Anything else is no pick. */
export const pickValue = (set: number, card: number) => `${set}-${card}`;
export function readPick(value: unknown): { set: number; card: number } | null {
  const m = typeof value === "string" ? /^(\d{1,3})-(\d{1,3})$/.exec(value) : null;
  return m && { set: Number(m[1]), card: Number(m[2]) };
}
