/**
 * Handing a story to parents: the finished file a saved story becomes (themes/<id>.json), and what is still
 * wrong with its names and wording. Nothing here publishes anything: the file starts hidden, and the story joins
 * the parents' list once the story gate has passed it, with the steps in README.md ("Add a story made in the
 * story maker").
 * Pure: no database and no provider imports.
 */
import { titleSlug } from "./books/storyMerge";
import { storyProblems } from "./schemas/storyRules";
import type { ThemeConfig } from "./schemas/theme";
import { onlyStory } from "./storyEdit";

/** The order of the fields in the files in themes/. The database gives them back in an order of its own. */
const FIELDS = {
  theme: ["id", "name", "genre", "ageRange", "pitch", "setting", "supportingCast", "storyBeats", "powerIdeas", "artDirection", "contentRules", "familyParts", "starters", "fixedPictures", "hidden", "newbornGrows", "familyDog", "forNewborns", "needsGrownUp", "carRide", "forPets", "forGrandparents", "maxCast", "journey", "licensed"],
  character: ["name", "role", "look"],
  art: ["defaultStyle", "palette", "mood"],
  familyParts: ["partner", "grownUp", "youngerChild", "olderChild", "withoutGrownUp"],
  starter: ["id", "title", "summary", "trait", "whimsy", "voice", "idea", "openingPages", "length", "tries", "plan", "hardPages", "words"],
  plan: ["pages", "samples", "notes", "mustSay"],
  sample: ["page", "text"],
  mustSay: ["page", "any", "when"],
  hardPage: ["page", "ask", "show"],
  fixedPicture: ["id", "kind", "name", "file", "look", "indoor", "pages", "spots"],
} as const;

/** The same object with its fields in this order. One the order doesn't name is kept, after the rest. */
function ordered<T extends object>(value: T, fields: readonly string[]): T {
  const all = Object.entries(value).filter(([, v]) => v !== undefined);
  const place = ([field]: [string, unknown]) => (fields.includes(field) ? fields.indexOf(field) : fields.length);
  return Object.fromEntries(all.sort((a, b) => place(a) - place(b))) as T;
}

function inFileOrder(config: ThemeConfig): ThemeConfig {
  return ordered(
    {
      ...config,
      supportingCast: config.supportingCast.map((c) => ordered(c, FIELDS.character)),
      artDirection: ordered(config.artDirection, FIELDS.art),
      familyParts: config.familyParts && ordered(config.familyParts, FIELDS.familyParts),
      starters: config.starters?.map((s) => ordered({ ...s, plan: s.plan && ordered({ ...s.plan, samples: s.plan.samples.map((x) => ordered(x, FIELDS.sample)), mustSay: s.plan.mustSay?.map((x) => ordered(x, FIELDS.mustSay)) }, FIELDS.plan), hardPages: s.hardPages?.map((x) => ordered(x, FIELDS.hardPage)) }, FIELDS.starter)),
      fixedPictures: config.fixedPictures?.map((x) => ordered({ ...x, spots: x.spots?.map((s) => ordered(s, ["id", "at"])) }, FIELDS.fixedPicture)),
    },
    FIELDS.theme,
  );
}

/** A short name from the story's title that no built-in theme, and no story in one, has yet. */
function newShortName(title: string, builtIn: ThemeConfig[]): string {
  const taken = new Set(builtIn.flatMap((t) => [t.id, ...(t.starters ?? []).map((s) => s.id)]));
  const base = titleSlug(title);
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
  return name;
}

export interface FinishedStory {
  /** The file's name in the app: themes/<id>.json. */
  path: string;
  /** Everything in the file. */
  text: string;
  /** House rules the story still breaks. The editor has a box for every one of them. */
  left: string[];
  /** House rules only the saved story breaks: the file already puts them right (a copy's short name), and no box does. */
  settled: string[];
}

/**
 * A saved story as its finished file, checked against the stories parents can pick today. The file is the
 * story exactly as it was saved, except for what the app decides: a short name of its own (for the theme and
 * its story), never licensed, hidden until the story gate has passed it, and no place in the parents' list (the
 * README's steps give it one).
 * Null for a theme without exactly one ready-made story. `builtIn`: every built-in theme, the hidden ones too.
 */
export function finishedStory(config: ThemeConfig, builtIn: ThemeConfig[]): FinishedStory | null {
  const story = onlyStory(config);
  if (!story) return null;
  const id = newShortName(story.title, builtIn);
  const file: ThemeConfig = { ...config, id, starters: [{ ...story, id }], hidden: true, licensed: false };
  delete file.houseOrder;
  const listed = builtIn.filter((t) => t.houseOrder !== undefined && !t.hidden);
  // The same sentence can come up twice (two characters another story has): shown once.
  const left = [...new Set(storyProblems(file, listed))];
  const settled = [...new Set(storyProblems(config, listed))].filter((p) => !left.includes(p));
  return { path: `themes/${id}.json`, text: `${JSON.stringify(inFileOrder(file), null, 2)}\n`, left, settled };
}
