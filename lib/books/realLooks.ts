/**
 * How the real people in a book look in its pictures when their drawing has changed since the book
 * was made (a switch to someone's current drawing, lib/books/currentDrawing.ts). The book's words,
 * scenes, plans and character guide were all written from the drawing it was made with, so a
 * person drawn again (no longer pregnant, a new haircut) could still be drawn the old way. For each
 * such person, every picture now gets:
 * - their character-guide entry rebuilt from their current drawing's details (fixGuide), and
 * - what their earlier drawing had that the current one doesn't (retired), with the rule to leave it
 *   out even where the page's scene, plan, story or words mention it (lib/providers/image/prompt.ts).
 * People whose drawing is the one the book was made with are left exactly as they were.
 */
import type { Book, CharacterSheet } from "@prisma/client";
import { db } from "../db";
import { CharacterBibleSchema, petBibleText, type CharacterBible, type CharacterGuide } from "../schemas/story";
import { hairLengthText, heroIsGrownUp, heroIsPet, isGrandparent, type CastMemberSnapshot } from "../schemas/child";
import { storyContextFor } from "./context";
import { appearanceText, clip, mentions } from "./appearance";
import { callThemFor, coStarCall, heroCallName } from "./familyNames";

/** Someone in a book: its star, or a member of its cast. */
export type LookWho = { star: boolean; member: CastMemberSnapshot | null };

/** Their look for the book's character guide, from their drawing's details, as a new book writes it (lib/books/appearance.ts). */
export function lookFor(who: LookWho, ctx: ReturnType<typeof storyContextFor>, bible: CharacterBible | null): string {
  const pet = who.star ? heroIsPet(ctx.child) : who.member?.kind === "pet";
  const hair = who.star ? (heroIsGrownUp(ctx.child) ? hairLengthText(ctx.child.hairLength) : "") : pet ? "" : hairLengthText(who.member?.hairLength);
  const text = bible ? (pet ? petBibleText(bible) : appearanceText(bible)) : "as on the character sheet";
  return clip([text, hair].filter(Boolean).join("; "), 300);
}

/** The names the book may list this person under in its character guide, the one the words use first. */
export function guideNames(who: LookWho, ctx: ReturnType<typeof storyContextFor>): string[] {
  const cast = ctx.cast ?? [];
  const m = who.member;
  const names = who.star
    ? [heroCallName(ctx.child), ctx.child.nickname, ctx.child.firstName]
    : m
      ? [m.kind === "grownup" ? (heroIsGrownUp(ctx.child) && isGrandparent(m) ? coStarCall(m, cast) : callThemFor(m, cast)) : null, m.nickname, m.name]
      : [];
  return [...new Set(names.filter((n): n is string => !!n?.trim()))];
}

/**
 * The book's raw character guide with this person's look rewritten. Their entry is the one listed under
 * exactly one of their names (a name nobody else goes by first, so Dad's entry is "Dad" even when his
 * son is named after him), else the one that mentions one of them; never an entry that is exactly
 * someone else's name (Grandma Rose's entry is never her granddaughter Rose's) and never a grown-up's
 * entry for a child. Unchanged when the guide doesn't list them.
 */
export function guideWithLook(characters: unknown, names: string[], othersNames: string[], look: string, child: boolean): unknown {
  if (!Array.isArray(characters)) return characters;
  const list = characters as Array<{ name?: unknown; species?: unknown; look?: unknown }>;
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const nameOf = (c: { name?: unknown }) => (typeof c.name === "string" ? c.name : "");
  const everyone = list.map(nameOf);
  const shared = (n: string) => othersNames.some((o) => same(n, o));
  const kidBlocked = (c: { species?: unknown }) => child && typeof c.species === "string" && /grown-up/.test(c.species);
  const someoneElses = (c: { name?: unknown }) => othersNames.some((o) => same(nameOf(c), o));
  // Exactly a name only they go by; else exactly the name the words call them, even when someone else
  // shares it (a son "Sam" is "Sam", while Dad, also Sam, is "Dad").
  const exact = [...names.filter((n) => !shared(n)), ...(names[0] && shared(names[0]) ? [names[0]] : [])];
  let i = -1;
  for (const n of exact) {
    i = list.findIndex((c) => same(nameOf(c), n) && !kidBlocked(c));
    if (i >= 0) break;
  }
  // Else an entry that mentions a name of theirs ("Little Sam"): one only they go by, or the one the words call them.
  if (i < 0) i = list.findIndex((c) => !someoneElses(c) && !kidBlocked(c) && names.some((n, k) => (k === 0 || !shared(n)) && mentions(nameOf(c), n, everyone)));
  if (i < 0) return characters;
  return list.map((c, j) => (j === i ? { ...c, look } : c));
}


const bibleOf = (s: Pick<CharacterSheet, "bible"> | null | undefined): CharacterBible | null => {
  const parsed = s?.bible ? CharacterBibleSchema.safeParse(s.bible) : null;
  return parsed?.success ? parsed.data : null;
};

/** The details, in the order a drawing's details are read, with how each is said (otherDetails as it is). */
const FIELDS: Array<[keyof CharacterBible, string]> = [
  ["hair", "hair"],
  ["eyes", "eyes"],
  ["skinTone", "skin tone"],
  ["faceShape", "face"],
  ["glasses", "glasses"],
  ["freckles", "freckles"],
  ["signatureOutfit", "outfit"],
  ["otherDetails", ""],
];

/**
 * What an earlier drawing's details had that the current ones don't: each detail that changed, as the
 * earlier drawing had it ("visibly pregnant with a round belly; outfit: a maternity dress"). Empty
 * details and "none" are never listed. Empty when nothing changed.
 */
export function retiredDetails(was: CharacterBible, now: CharacterBible | null): string {
  const norm = (s: string | undefined) => (s ?? "").trim().toLowerCase().replace(/[.\s]+$/, "");
  const blank = (s: string | undefined) => !norm(s) || /^(none|no|n\/a|no glasses|no freckles|none visible)$/.test(norm(s));
  const parts = FIELDS.filter(([k]) => !blank(was[k]) && norm(was[k]) !== norm(now?.[k])).map(([k, label]) => {
    const v = was[k]!.trim().replace(/\.+$/, "");
    return label ? `${label}: ${v}` : v;
  });
  return clip(parts.join("; "), 400);
}

type LooksBook = Pick<Book, "style" | "createdAt" | "characterSheetId" | "childId" | "castSnapshot" | "childSnapshot" | "themeSnapshot" | "options">;

/**
 * For each person in the book whose drawing is no longer the one the book was made with (the newest
 * one of theirs approved by then, of the same kind): what the earlier drawing had (retired, by
 * person id), and a way to rebuild their guide entries from their current drawing (fixGuide).
 */
export async function bookLooks(book: LooksBook): Promise<{
  retired: Record<string, string>;
  /** The drawing the book was made with, by person id, for everyone whose drawing has changed since. */
  earlier: Record<string, string>;
  fixGuide: <G extends Pick<CharacterGuide, "name">>(guide: G[]) => G[];
}> {
  let ctx: ReturnType<typeof storyContextFor>;
  try {
    ctx = storyContextFor(book);
  } catch {
    return { retired: {}, earlier: {}, fixGuide: (g) => g };
  }
  const people = [
    { id: book.childId, sheetId: book.characterSheetId, star: true, member: null as CastMemberSnapshot | null },
    ...(ctx.cast ?? []).map((m) => ({ id: m.id, sheetId: m.characterSheetId ?? null, star: false, member: m as CastMemberSnapshot | null })),
  ];
  const ids = people.map((p) => p.sheetId).filter((x): x is string => !!x);
  const sheets = ids.length ? await db.characterSheet.findMany({ where: { id: { in: ids } } }) : [];
  // Everyone's drawings approved by the time the book was made, newest first, in one query: each
  // person's own filter (their kind of drawing) is applied below.
  const drawn = people.filter((p) => sheets.some((s) => s.id === p.sheetId));
  const before = drawn.length ? await db.characterSheet.findMany({ where: { childId: { in: drawn.map((p) => p.id) }, style: book.style, approvedAt: { lte: book.createdAt } }, orderBy: { approvedAt: "desc" } }) : [];
  const retired: Record<string, string> = {};
  const earlier: Record<string, string> = {};
  const changed: Array<{ p: (typeof people)[number]; look: string }> = [];
  for (const p of people) {
    const sheet = sheets.find((s) => s.id === p.sheetId);
    if (!sheet) continue;
    // The drawing the book was made with: the newest of theirs (of the same kind) approved by the time it was made.
    const was = before.find((s) => s.childId === p.id && s.newborn === sheet.newborn) ?? null;
    if (was?.id === sheet.id) continue;
    if (was) earlier[p.id] = was.id;
    const now = bibleOf(sheet);
    changed.push({ p, look: lookFor(p, ctx, now) });
    const old = bibleOf(was);
    if (old) {
      const r = retiredDetails(old, now);
      if (r) retired[p.id] = r;
    }
  }
  const fixGuide = <G extends Pick<CharacterGuide, "name">>(guide: G[]): G[] =>
    changed.reduce((g, { p, look }) => {
      const others = people.filter((o) => o !== p).flatMap((o) => guideNames(o, ctx));
      const child = p.star ? !heroIsGrownUp(ctx.child) && !heroIsPet(ctx.child) : p.member?.kind === "child";
      return guideWithLook(g, guideNames(p, ctx), others, look, child) as G[];
    }, guide);
  return { retired, earlier, fixGuide };
}
