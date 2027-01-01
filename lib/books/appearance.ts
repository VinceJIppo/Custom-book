import type { Book } from "@prisma/client";
import { db } from "../db";
import { CharacterBibleSchema, petBibleText, type CharacterBible, type CharacterGuide, type Outline } from "../schemas/story";
import type { StoryContext } from "../providers/story/types";
import { hairLengthText, heroIsGrownUp, heroIsPet, heroSpecies, isGrandparent } from "../schemas/child";
import { babyGrows, babyRides, playsBaby } from "../schemas/theme";
import { coStarCall, heroCallName } from "./familyNames";
import { withFixedLooks } from "./fixedPictures";

/** A character sheet's fixed traits in one plain line, saying "no glasses" when there are none. */
export function appearanceText(b: CharacterBible): string {
  const glasses = !b.glasses || /^(none|no|n\/a)\.?$/i.test(b.glasses.trim()) ? "no glasses" : `glasses: ${b.glasses}`;
  return [`hair: ${b.hair}`, `eyes: ${b.eyes}`, `skin tone: ${b.skinTone}`, glasses, `outfit: ${b.signatureOutfit}`, b.otherDetails].filter(Boolean).join("; ");
}

async function bibleOf(sheetId: string | null | undefined) {
  if (!sheetId) return null;
  const sheet = await db.characterSheet.findUnique({ where: { id: sheetId }, select: { bible: true } });
  const parsed = sheet?.bible ? CharacterBibleSchema.safeParse(sheet.bible) : null;
  return parsed?.success ? parsed.data : null;
}

/** How the hero and the real people in the cast look, from their approved character sheets. */
export async function loadAppearance(book: Pick<Book, "characterSheetId">, ctx: StoryContext): Promise<StoryContext["appearance"]> {
  const hero = await bibleOf(book.characterSheetId);
  const people: Record<string, string> = {};
  for (const m of ctx.cast ?? []) {
    const b = await bibleOf(m.characterSheetId);
    // A pet's sheet notes are its coat, nose and markings. A chosen hair length always wins over what a photo or description suggests.
    const text = [b ? (m.kind === "pet" ? petBibleText(b) : appearanceText(b)) : m.look, hairLengthText(m.hairLength)].filter(Boolean).join("; ");
    if (text) people[m.nickname || m.name] = text;
  }
  // A pet star's sheet notes are its coat and markings, as for a pet in the cast; with no sheet, the family's words.
  if (heroIsPet(ctx.child)) return { hero: hero ? petBibleText(hero) : (ctx.child.look ?? undefined), people };
  // A grandparent star: the sheet (or the family's words) and a chosen hair length, as for a grown-up in the cast.
  if (heroIsGrownUp(ctx.child)) return { hero: [hero ? appearanceText(hero) : ctx.child.look, hairLengthText(ctx.child.hairLength)].filter(Boolean).join("; ") || undefined, people };
  return { hero: hero ? appearanceText(hero) : undefined, people };
}

/** The story context with appearances filled in, for every story step. */
export async function storyContextWithLooks(book: Pick<Book, "characterSheetId">, ctx: StoryContext): Promise<StoryContext> {
  return { ...ctx, appearance: await loadAppearance(book, ctx) };
}

/** Words that start many names but don't identify anyone ("Old Willa", "The Puffer Twins", "Mayor Fumbleflop"). */
const NAME_FILLERS = new Set(["the", "old", "little", "big", "young", "mr", "mrs", "ms", "miss", "sir", "lady", "lord", "dame", "uncle", "aunt", "auntie", "grandma", "grandpa", "professor", "doctor", "dr", "mayor", "captain", "king", "queen", "prince", "princess", "baby", "mama", "papa", "mister", "madam"]);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The words that identify a character: the full name, plus each distinctive word of it. */
export function nameKeys(name: string): string[] {
  const full = name.toLowerCase().trim();
  const words = full.split(/[^\p{L}'-]+/u).filter((w) => w.length >= 3 && !NAME_FILLERS.has(w));
  return [...new Set([full, ...words])];
}

/**
 * True when the text mentions this character by name. With others (the other characters' names),
 * a word they share no longer counts: "Big Cup" and "Half Cup" share "cup", so only the full
 * names tell them apart.
 */
export function mentions(text: string, name: string, others: string[] = []) {
  const hay = text.toLowerCase();
  const full = name.toLowerCase().trim();
  const shared = new Set(others.filter((o) => o.toLowerCase().trim() !== full).flatMap((o) => nameKeys(o)));
  return nameKeys(name).some((k) =>
    k === full || !shared.has(k)
      ? new RegExp(`(^|[^\\p{L}])${escapeRe(k)}($|[^\\p{L}])`, "u").test(hay)
      : // A shared word still names the whole group: "the Cup Family", "the cups".
        new RegExp(`(^|[^\\p{L}])${escapeRe(k)}(s|\\s+family)($|[^\\p{L}])`, "u").test(hay),
  );
}

/** The guide entries for characters named in a scene. */
export function guideFor(outline: Pick<Outline, "characters"> | null, names: string[], text = ""): CharacterGuide[] {
  const all = outline?.characters ?? [];
  const hay = `${names.join(" ")} ${text}`;
  const everyone = all.map((c) => c.name);
  return all.filter((c) => mentions(hay, c.name, everyone));
}

/** A newborn's kind in the character guide, whatever the story plan wrote. */
export const NEWBORN_SPECIES = "a newborn baby (always held or lying down)";
/** The same, in a story with a drive in it (lib/schemas/theme.ts babyRides). */
export const RIDING_NEWBORN_SPECIES = "a newborn baby (always held or lying down, or in a car, buckled in a rear-facing baby car seat)";
/** A newborn hero in a story that follows the first year (lib/schemas/theme.ts babyGrows). */
export const GROWING_BABY_SPECIES = "a baby in the first year (held while tiny; sits up or crawls only as the story says; never walks)";

/** How an older star looks in such a story (playsBaby), whatever the plan wrote from how they look today. */
export const BABY_AGAIN_LOOK = "a baby, with the hair color, eye color and skin tone of the character sheet, short soft hair and simple baby clothes, no glasses";

/**
 * A look kept within `max` characters, cut after the last whole clause ("; " or ", ") that fits, else
 * after the last whole word, so a long description (a described dog's) never ends mid-word.
 */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const clause = Math.max(head.lastIndexOf("; "), head.lastIndexOf(", "));
  if (clause >= max / 2) return head.slice(0, clause);
  const word = head.lastIndexOf(" ");
  return word > 0 ? head.slice(0, word) : head;
}

/**
 * The full character guide: what the story plan listed, plus anyone it left out
 * who has a known kind: the family's pets in the cast, the theme's own characters
 * (from their descriptions) and the child's pet. So every animal in the book has a
 * stated kind. A cast pet's kind and a newborn's (the hero or a baby in the cast)
 * are locked: they replace whatever kind the plan gave them.
 */
export function completeGuide(characters: CharacterGuide[], ctx: Pick<StoryContext, "theme" | "child" | "options"> & Partial<Pick<StoryContext, "cast" | "appearance">>): CharacterGuide[] {
  const out = [...characters];
  const everyone = [...characters.map((c) => c.name), ...ctx.theme.supportingCast.map((c) => c.name)];
  // Two entries are the same character when they share a word no third character has: the plan's
  // "Mrs Okafor" is the theme's "Mrs. Okafor", but "Half Cup" is not "Big Cup" when "Third Cup" exists.
  const same = (a: string, b: string) => a.toLowerCase().trim() === b.toLowerCase().trim();
  const find = (name: string) =>
    out.findIndex((c) => {
      const others = everyone.filter((o) => !same(o, c.name) && !same(o, name));
      return mentions(c.name, name, others) || mentions(name, c.name, others);
    });
  const has = (name: string) => find(name) >= 0;
  const grand = heroIsGrownUp(ctx.child);
  /**
   * Sets the kind of the entry for this person (keeping the plan's look), or adds the entry. The plan
   * may list them by their nickname or by their first name ("Rosie" or "Rosalind"), so both are tried.
   */
  const kidNames = grand ? (ctx.cast ?? []).filter((k) => k.kind === "child").flatMap((k) => [k.name, k.nickname]).filter((n): n is string => !!n?.trim()) : [];
  const lock = (names: Array<string | null | undefined>, species: string, look: string, grownUpLock = false, lookToo = false) => {
    const known = names.filter((n): n is string => !!n?.trim());
    if (!known.length) return;
    // A grandparent's book may hold a grandkid named after a grandparent (Rose and Grandma Rose): an exact
    // name wins there, and a grown-up never takes a grandkid's own entry.
    const kidEntry = (i: number) => grownUpLock && i >= 0 && kidNames.some((n) => same(out[i].name, n));
    const exact = grand ? known.map((n) => out.findIndex((c, i) => same(c.name, n) && !kidEntry(i))).find((x) => x >= 0) : undefined;
    const i = exact ?? known.map(find).find((x) => x >= 0 && !kidEntry(x)) ?? -1;
    if (i >= 0) out[i] = { ...out[i], species, ...(lookToo ? { look } : {}) };
    else out.push({ name: known[0], species, look: clip(look, 300) });
  };
  const tiny = babyRides(ctx) ? RIDING_NEWBORN_SPECIES : NEWBORN_SPECIES;
  if (ctx.child.newborn) lock([ctx.child.nickname, ctx.child.firstName], babyGrows(ctx) ? GROWING_BABY_SPECIES : tiny, ctx.appearance?.hero ?? "as on the character sheet");
  // Older now, and the baby of this story: the pictures take only their colors from how they look today.
  else if (playsBaby(ctx)) lock([ctx.child.nickname, ctx.child.firstName], GROWING_BABY_SPECIES, BABY_AGAIN_LOOK, false, true);
  // A pet star is locked to its kind of animal on every page, as a pet in the cast is.
  else if (heroIsPet(ctx.child)) lock([ctx.child.nickname, ctx.child.firstName], `a ${heroSpecies(ctx.child)} (always this same kind of animal)`.slice(0, 120), ctx.appearance?.hero ?? "the same colors, size and markings on every page");
  // A grandparent star (and each grandparent who stars with them) is a grown-up on every page.
  if (grand) lock([heroCallName(ctx.child), ctx.child.nickname, ctx.child.firstName], grownUpKind(ctx.child.pronouns), ctx.appearance?.hero ?? "as on the character sheet", true);
  for (const m of ctx.cast ?? []) {
    const look = ctx.appearance?.people?.[m.nickname || m.name] ?? m.look;
    // A cast pet comes before the child's typed pet below, so the same animal is never listed twice.
    if (m.kind === "pet") lock([m.nickname, m.name], `a ${m.species || "pet"} (always this same kind of animal)`.slice(0, 120), look ?? "the same colors, size and markings on every page");
    else if (m.kind === "child" && m.newborn) lock([m.nickname, m.name], tiny, look ?? "a tiny newborn baby in a soft sleepsuit");
    else if (grand && m.kind === "grownup" && isGrandparent(m)) lock([coStarCall(m, ctx.cast ?? []), m.nickname, m.name], grownUpKind(m.pronouns), look ?? "as on the character sheet", true);
    // Every grandkid keeps their own look and age on every page they are drawn, named in the words or not.
    // The plan may list them by nickname or name; a grown-up's entry ("Grandma Rose") is never theirs.
    else if (grand && m.kind === "child" && !out.some((c) => !/grown-up/.test(c.species) && [m.nickname, m.name].some((n) => !!n && (same(c.name, n) || mentions(c.name, n, everyone)))))
      out.push({ name: m.nickname || m.name, species: `a child${m.age ? ` aged ${m.age}` : ""}`, look: clip(look ?? "as on the character sheet", 300) });
  }
  for (const c of ctx.theme.supportingCast) {
    if (has(c.name)) continue;
    // A theme description starts with what they are: "a tall grey goose with ..." -> "a tall grey goose".
    const species = c.look.split(/,| with | wearing | in a | who /i)[0].trim() || c.role;
    out.push({ name: c.name, species: species.slice(0, 120), look: c.look.slice(0, 300) });
  }
  const pet = ctx.child.petName;
  if (ctx.options.includePet && pet && !has(pet)) {
    out.push({ name: pet, species: `${ctx.child.petType ? `a ${ctx.child.petType}` : "the family pet"} (always this same kind of animal)`, look: "the same colors, size and markings on every page" });
  }
  return withFixedLooks(out, ctx.theme).slice(0, 20);
}

/** "a grandmother (a grown-up woman)": a grandparent's kind in the character guide. */
const grownUpKind = (pronouns: string) => (pronouns === "she" ? "a grandmother (a grown-up woman)" : pronouns === "he" ? "a grandfather (a grown-up man)" : "a grandparent (a grown-up)");

/**
 * Writes each named character's kind into a scene's character list
 * ("Old Willa" becomes "Old Willa (a tall grey goose)"), so the picture
 * instructions themselves say what every animal is.
 */
export function withSpecies<T extends { characters: string[] }>(scene: T, guide: CharacterGuide[]): T {
  return {
    ...scene,
    characters: scene.characters.map((entry) => {
      const g = guide.find((c) => mentions(entry, c.name, guide.map((x) => x.name)));
      if (!g) return entry;
      const kindWord = g.species.toLowerCase().split(/\s+/).filter((w) => w.length > 2).pop() ?? "";
      return kindWord && entry.toLowerCase().includes(kindWord) ? entry : `${entry} (${g.species})`;
    }),
  };
}

/** One line per character, for image prompts and the picture check. */
export function guideLines(guide: CharacterGuide[]): string[] {
  return guide.map((c) => `${c.name} is ${c.species} on every page (never any other kind of animal or creature): ${c.look}`);
}
