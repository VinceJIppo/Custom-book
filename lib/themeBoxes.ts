/**
 * Every text of a theme with its place in it, and what the theme editor says about one: the outline page's
 * stand-in names turned back into the story's own words, and a problem named with the box and the line it is
 * in, under that box and beside the Save button. Used by saveCustomTheme and the word check (lib/customThemes.ts).
 * Pure: no database and no provider imports.
 */
import { fromStandIns, STAND_IN } from "./schemas/storyMaker";
import type { ThemeConfig } from "./schemas/theme";
import { FAMILY_PART_LABELS, FAMILY_PARTS, onlyStory, tags } from "./storyEdit";

// ---------------------------------------------------------------- every text of a theme

/** One text of a theme and its place in it, as the theme's own fields lead to it ("starters.0.plan.pages.8"). */
export interface PlacedText {
  at: string;
  text: string;
}

const listed = (at: string, lines: string[]): PlacedText[] => lines.map((text, i) => ({ at: `${at}.${i}`, text }));

/** Every text field of a theme but its story's own (storyTexts). */
export function themeTexts(c: ThemeConfig): PlacedText[] {
  return [
    { at: "name", text: c.name },
    { at: "pitch", text: c.pitch },
    { at: "setting", text: c.setting },
    { at: "powerIdeas", text: c.powerIdeas ?? "" },
    { at: "artDirection.mood", text: c.artDirection.mood },
    ...c.supportingCast.flatMap(({ name, role, look }, i) => Object.entries({ name, role, look }).map(([box, text]) => ({ at: `supportingCast.${i}.${box}`, text }))),
    ...listed("storyBeats", c.storyBeats),
    ...listed("contentRules", c.contentRules),
  ];
}

/** The story's own words: every ready-made story (its card, idea, page plan and hard pages), every family part and every shipped picture. */
export function storyTexts(c: ThemeConfig): PlacedText[] {
  return [
    ...(c.starters ?? []).flatMap(({ title, summary, trait, idea, plan, hardPages }, i) => [
      ...Object.entries({ title, summary, trait, idea }).map(([box, text]) => ({ at: `starters.${i}.${box}`, text: text ?? "" })),
      ...(plan
        ? [...listed(`starters.${i}.plan.pages`, plan.pages), ...plan.samples.map((s, n) => ({ at: `starters.${i}.plan.samples.${n}.text`, text: s.text })), ...listed(`starters.${i}.plan.notes`, plan.notes), ...(plan.mustSay ?? []).flatMap((m, n) => listed(`starters.${i}.plan.mustSay.${n}.any`, m.any))]
        : []),
      ...(hardPages ?? []).flatMap((h, n) => [...listed(`starters.${i}.hardPages.${n}.ask`, h.ask), { at: `starters.${i}.hardPages.${n}.show`, text: h.show ?? "" }]),
    ]),
    ...(c.fixedPictures ?? []).flatMap(({ name, look }, i) => Object.entries({ name, look }).map(([box, text]) => ({ at: `fixedPictures.${i}.${box}`, text }))),
    ...Object.entries(c.familyParts ?? {}).map(([who, text]) => ({ at: `familyParts.${who}`, text: text ?? "" })),
  ];
}

// ---------------------------------------------------------------- stand-in names

/** What each stand-in name on the outline page stands for. */
const STANDS_FOR: Record<string, string> = { [STAND_IN.child]: "the child", [STAND_IN.grownup]: "a grown-up" };
const STAND_INS = Object.keys(STANDS_FOR);
const named = (name: string) => new RegExp(`\\b${name}\\b`, "g");
/** Words in quotation marks. */
const QUOTED = /["\u201c][^"\u201c\u201d]*["\u201d]/g;

/**
 * A story in its own words: lines are easily copied from the outline page, where Theo and Mama stand in,
 * and neither name may reach a book. Both go back to "the child" and "a grown-up", or to {child} and
 * {grownup} where the words are the book's own (a sample, and what a note puts in quotation marks). A name
 * one of the story's characters has is that character's, and stays. The theme's own name stays too ("Test copy for
 * Theo"), unless it is the story's title, which it then follows; "Before parents see it" lists one that is left
 * (it is printed in every book). `turned`: the names turned back, by place.
 * A theme without exactly one story never had an outline page, and is left as it is.
 */
export function ownWords(config: ThemeConfig): { config: ThemeConfig; turned: Map<string, string[]> } {
  const turned = new Map<string, string[]>();
  if (!onlyStory(config)) return { config, turned };
  const isCharacter = (name: string) => config.supportingCast.some((c) => c.name.search(named(name)) >= 0);
  const theirs = STAND_INS.filter(isCharacter);
  // A character's name steps aside while the others are turned back (these signs are in nobody's text).
  const aside = (i: number) => String.fromCharCode(0xe000 + i);
  const back = (text: string, sample: boolean) => {
    const rest = theirs.reduce((t, name, i) => t.replace(named(name), aside(i)), text);
    return theirs.reduce((t, name, i) => t.replaceAll(aside(i), name), fromStandIns(rest, sample));
  };
  const out = structuredClone(config);
  for (const { at, text } of [...themeTexts(config), ...storyTexts(config)]) {
    if (at === "name" || /^supportingCast\.\d+\.name$/.test(at)) continue;
    const tagged = tags(text);
    const words = /\.samples\./.test(at) ? back(tagged, true) : back(/\.notes\./.test(at) ? tagged.replace(QUOTED, (q) => back(q, true)) : tagged, false);
    if (words === text) continue;
    if (words !== tagged) turned.set(at, STAND_INS.filter((name) => !theirs.includes(name) && text.search(named(name)) >= 0));
    const path = at.split(".");
    const box = path.pop()!;
    path.reduce((o, key) => o[key] as Record<string, unknown>, out as unknown as Record<string, unknown>)[box] = words;
  }
  if (config.name === config.starters![0].title) out.name = out.starters![0].title;
  return { config: out, turned };
}

const both = (list: string[]) => list.join(" and ");

/** What a save says about the names it turned back, or nothing when there were none. */
export function turnedBack(turned: Map<string, string[]>): string {
  const names = STAND_INS.filter((name) => [...turned.values()].some((found) => found.includes(name)));
  if (!names.length) return "";
  const [those, ones] = names.length > 1 ? ["Those names are", "the real ones"] : ["That name is", "the real one"];
  return ` We turned ${both(names.map((name) => `${name} back into "${STANDS_FOR[name]}"`))}. ${those} only for the outline page: each book uses ${ones}.`;
}

/** Why a text that fits as it was typed is too long once its names are turned back. */
export const becauseTurned = (names: string[] | undefined): string => (names?.length ? `, because ${both(names.map((name) => `${name} is saved as "${STANDS_FOR[name]}"`))}` : "");

/** Braces no book can fill in: only {child} and {grownup} have a name to put there. */
export function braceProblems(config: ThemeConfig): BoxProblem[] {
  if (!onlyStory(config)) return [];
  return [...themeTexts(config), ...storyTexts(config)]
    .filter(({ text }) => /[{}]/.test(text.replace(/\{(child|grownup)\}/g, "")))
    .map(({ at }) => ({ at, text: "This has curly brackets that no book can fill in. Only {child} and {grownup} work." }));
}

// ---------------------------------------------------------------- how a problem is said

/** Something wrong in a theme: its place (as in PlacedText), and a sentence that starts with "This" when it speaks of the box itself. */
export interface BoxProblem {
  at: string;
  text: string;
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The editor's boxes in the order they stand on the page: the part of the theme each one holds, and what it is called. */
const BOXES: ReadonlyArray<readonly [at: string, name: string]> = [
  ["name", "Name"],
  ["genre", "Genre"],
  ["pitch", "Pitch"],
  ["setting", "Setting"],
  ["ageRange", "Ages"],
  ["starters.0.title", "Story title"],
  ["starters.0.trait", "Story trait"],
  ["starters.0.summary", "Story summary"],
  ["starters.0.voice", "Story voice"],
  ["starters.0.whimsy", "Make-believe"],
  ["starters.0.idea", "Story idea"],
  ["starters.0.openingPages", "Pages before the adventure starts"],
  ...FAMILY_PARTS.map((who) => [`familyParts.${who}`, `Family parts, ${lowerFirst(FAMILY_PART_LABELS[who])}`] as const),
  ["starters.0.plan.pages", "Page plan"],
  ["starters.0.plan.samples", "Sample pages"],
  ["starters.0.plan.notes", "Page plan notes"],
  ["supportingCast", "Supporting cast"],
  ["storyBeats", "Story beats"],
  ["contentRules", "Story rules"],
  ["powerIdeas", "Special-talent idea"],
  ["artDirection.defaultStyle", "Default art style"],
  ["artDirection.mood", "Mood"],
  ["artDirection.palette", "Palette"],
];
const boxOf = (at: string) => BOXES.findIndex(([box]) => at === box || at.startsWith(`${box}.`));

/** The boxes of one row, from left to right: a character's, and a sample's. */
const ROW = ["name", "role", "look", "page", "text"];
/** How far down the page a place is. The ones with no box come last. */
function downThePage({ at }: BoxProblem): number {
  const [, row = "0", box = ""] = /\.(\d+)(?:\.(\w+))?$/.exec(at) ?? [];
  return (boxOf(at) < 0 ? BOXES.length : boxOf(at)) * 1000 + Number(row) * 10 + Math.max(0, ROW.indexOf(box));
}

/** Which line, page or character a place is, for a section that holds several. */
function lineOf(at: string, theme: Partial<Pick<ThemeConfig, "supportingCast" | "starters">>): string | undefined {
  const [, list, place, box] = /^(.+?)\.(\d+)(?:\.(name|role|look|text))?$/.exec(at) ?? [];
  const i = Number(place);
  if (!list) return undefined;
  if (list === "storyBeats" || list === "contentRules" || list.endsWith(".notes")) return `line ${i + 1}`;
  if (list.endsWith(".pages")) return `page ${i + 1}`;
  if (list.endsWith(".samples")) {
    const page = theme.starters?.[Number(list.split(".")[1])]?.plan?.samples[i]?.page;
    return page ? `page ${page}` : undefined;
  }
  if (list !== "supportingCast" || !box) return undefined;
  const c = theme.supportingCast?.[i];
  if (c?.name) return `${c.name}'s ${box}`;
  // No name to call the character by: whatever else was typed says which one it is.
  return `the ${box} of the character with the ${c?.role && box !== "role" ? `role "${c.role}"` : `look "${c?.look ?? ""}"`}`;
}

/** What each problem's own box says, by its place. `theme`: what was typed, so a character can be called by name. */
export function boxErrors(problems: BoxProblem[], theme: Parameters<typeof lineOf>[1]): Record<string, string> {
  return Object.fromEntries(
    problems.map(({ at, text }) => {
      const line = lineOf(at, theme);
      return [at, !line ? text : /^This\b/.test(text) ? text.replace("This", () => upperFirst(line)) : `${upperFirst(line)}: ${text}`];
    }),
  );
}

/** The first problem down the page with its section, as the message beside the Save button says it: "Page plan: it has 19 lines and needs 20, one for each page." */
export function firstProblem(problems: BoxProblem[], theme: Parameters<typeof lineOf>[1]): string {
  const [{ at, text }] = [...problems].sort((a, b) => downThePage(a) - downThePage(b));
  // Only a theme with several stories, hard pages or shipped pictures has words the editor shows no box for.
  const name = BOXES[boxOf(at)]?.[1] ?? (at.startsWith("fixedPictures") ? "Shipped pictures" : `Story ${Number(at.split(".")[1]) + 1}`);
  return `${[name, lineOf(at, theme)].filter(Boolean).join(", ")}: ${text.replace(/^This\b/, "it")}`;
}

/** How many boxes have something wrong. A box with one thing on each line is one box. */
export function boxCount(problems: BoxProblem[]): number {
  return new Set(problems.map(({ at }) => at.replace(/^(.*(?:\.pages|\.notes|storyBeats|contentRules|palette|ageRange))\.\d+$/, "$1"))).size;
}
