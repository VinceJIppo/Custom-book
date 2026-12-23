/**
 * The house rules for a story parents can pick, as plain sentences about what still breaks them (empty
 * when nothing does). Used by the base-story tests, the story maker (before an outline is shown) and the
 * "Ready for parents" checklist. A theme can break these and still be saved and tested by an admin, so
 * they are never part of ThemeConfigSchema.
 * Pure: no database and no provider imports.
 */
import { HOUSE_STYLE, type ThemeConfig } from "./theme";

/** Words that would write a parent or sibling into the story itself: family members come only from the parent. */
export const FAMILY_WORDS = /\b(mom|mommy|mum|mama|dad|daddy|papa|brother|sister|sibling|grandma|grandpa|grandmother|grandfather|granny|aunt|uncle)s?\b/i;

/** The two voices the parents' stories are told in. */
export const HOUSE_VOICES = ["quiet-wisdom", "big-hearted"] as const;
export type HouseVoice = (typeof HOUSE_VOICES)[number];

/** What a story card never calls the child (BRAND.md: your star, or the child's name). */
const CUTE_NAMES = /your little one|kiddo|mini me/i;

/** Every line of the story itself that must not name a family member (their own parts may). */
export function storyLines(config: ThemeConfig): string[] {
  const s = config.starters?.[0];
  return [
    config.pitch,
    config.setting,
    ...config.storyBeats,
    config.powerIdeas ?? "",
    ...config.contentRules,
    ...(s ? [s.title, s.summary ?? "", s.idea, ...(s.plan ? [...s.plan.pages, ...s.plan.samples.map((x) => x.text), ...s.plan.notes] : [])] : []),
  ].filter(Boolean);
}

const quote = (line: string) => `"${line.length > 90 ? `${line.slice(0, 87).trimEnd()}...` : line}"`;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * What still breaks a house rule in this story. `others` are the other stories it is compared with
 * (the built-in ones, and an admin's own); the story itself is skipped if it is among them (same id).
 */
export function storyProblems(config: ThemeConfig, others: ThemeConfig[] = []): string[] {
  const out: string[] = [];
  const starters = config.starters ?? [];
  if (starters.length !== 1) out.push(starters.length ? `A story for parents has one ready-made story. This one has ${starters.length}.` : "There is no ready-made story yet.");
  if (config.artDirection.defaultStyle !== HOUSE_STYLE) out.push("The art style is not the one every StoryStar book uses.");
  if (/[,\u2013\u2014]/.test(config.name) || !/^\p{Lu}/u.test(config.name)) out.push("The name needs a capital first letter, and no comma or dash.");
  const s = starters[0];
  if (s) {
    if (/[,\u2013\u2014]/.test(s.title) || !/^\p{Lu}/u.test(s.title)) out.push("The title needs a capital first letter, and no comma or dash.");
    if (!s.summary) out.push("There is no summary for the story card.");
    if (!s.trait) out.push("There is no trait for the story card.");
    if (!s.whimsy) out.push("There is no make-believe level for the story card.");
    if (!s.voice || !(HOUSE_VOICES as readonly string[]).includes(s.voice)) out.push("The voice is not Quiet wisdom or Big-hearted adventures.");
  }
  for (const line of [config.name, s?.title ?? "", s?.summary ?? ""]) if (CUTE_NAMES.test(line)) out.push(`Say "your star" or "your child" instead in ${quote(line)}.`);
  for (const line of storyLines(config)) {
    const word = FAMILY_WORDS.exec(line)?.[0];
    if (word) out.push(`"${word}" names a family member in ${quote(line)}. Say "a grown-up" or "a younger child", and use the family parts.`);
  }
  const parts: Array<[string, string | undefined]> = [
    ["a grown-up", config.familyParts?.grownUp],
    ["a younger child", config.familyParts?.youngerChild],
    ["an older child", config.familyParts?.olderChild],
    ["a book with no grown-up", config.familyParts?.withoutGrownUp],
  ];
  for (const [who, part] of parts) if (!part) out.push(`There is no family part for ${who}.`);
  for (const o of others) {
    if (o.id === config.id) continue;
    const t = o.starters?.[0];
    if (s?.trait && t?.trait && same(s.trait, t.trait)) out.push(`${s.trait} is already used by ${t.title}.`);
    if (s && t && same(s.title, t.title)) out.push(`Another story is already called ${t.title}.`);
    if (s && o.starters?.some((x) => x.id === s.id)) out.push(`${o.name} already uses this story's short name (${s.id}).`);
    for (const c of config.supportingCast) if (o.supportingCast.some((x) => same(x.name, c.name))) out.push(`${o.name} already has a character called ${c.name}.`);
  }
  return out;
}
