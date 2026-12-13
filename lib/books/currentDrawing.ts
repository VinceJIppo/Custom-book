/**
 * "Use Karla's current drawing". A book keeps the drawing each person had when it was made
 * (Book.characterSheetId for the star, castSnapshot[].characterSheetId for everyone else), so a person
 * drawn again later still looks the old way in it. When someone in a book has a newer approved drawing
 * in the book's style (of who they were in the book: a newborn's drawing and one from photos never
 * stand in for each other), the book's page offers to switch.
 *
 * Switching saves the new drawing in the book and rewrites that person's look in the book's character
 * guide. While the story is still being read (story_review) that is all: the pictures aren't drawn
 * yet, so it costs nothing. In a finished book it also redraws only the pages they are in, and the
 * cover if they are on it (page.illustrate and book.cover with `redraw`): each page's old picture goes
 * into its history and can be restored, the words never change, and the book shows the normal picture
 * progress until the new pictures are done (lib/jobs/handlers/finalize.ts).
 */
import type { CharacterSheet, Prisma } from "@prisma/client";
import { db } from "../db";
import { enqueue } from "../jobs/queue";
import { getStorage } from "../storage";
import { LOCK_BUSY, withMoneyLock } from "../credits/lock";
import { jobEstimate } from "../credits/hold";
import { CharacterBibleSchema, SceneSchema, petBibleText, type CharacterBible, type Scene } from "../schemas/story";
import { hairLengthText, heroIsGrownUp, heroIsPet, isGrandparent, type CastMemberSnapshot } from "../schemas/child";
import { castInScene, heroInPicture } from "../jobs/handlers/illustrate";
import { storyContextFor } from "./context";
import { appearanceText, clip, mentions } from "./appearance";
import { callThemFor, coStarCall, heroCallName } from "./familyNames";
import { freshScene } from "./state";
import { underBudget } from "./pages";

/** A book can switch drawings while its story is read and once its pictures are finished. */
const SWITCHABLE = new Set(["story_review", "ready"]);

/** Jobs that mean a picture of the book is being drawn (or planned) right now. */
const PICTURE_JOBS = ["page.illustrate", "page.edit", "page.revise", "book.cover", "book.set", "book.artdirect", "book.check", "book.batch", "book.batch.poll", "book.finalize"];

export interface NewerDrawing {
  /** The person's profile id. */
  personId: string;
  /** Their name on their own page ("Karla"). */
  name: string;
  /** The book's star (else someone in its cast). */
  star: boolean;
  /** The drawing the book uses now, or null when they were described in words. */
  oldSheetId: string | null;
  oldImageKey: string | null;
  /** Their current approved drawing. */
  sheetId: string;
  imageKey: string;
  /** False while the current drawing's details are still being written: it can't be used yet. */
  ready: boolean;
  /** The story page numbers they are drawn on (only in a finished book: they are redrawn). */
  pages: number[];
  /** They are on the cover of a finished book (it is redrawn too). */
  cover: boolean;
  /** About what the new pictures cost in credits (0 when nothing needs drawing). */
  estimateUsd: number;
}

export type SwitchResult = { ok: true; pictures: number } | { ok: false; message: string };

type BookRow = Prisma.BookGetPayload<{ include: { pages: true } }>;

const selectedKey = (s: Pick<CharacterSheet, "imageKeys" | "selectedIndex"> | null | undefined) =>
  s && s.selectedIndex != null ? ((s.imageKeys as string[])[s.selectedIndex] ?? null) : null;

const bibleOf = (s: Pick<CharacterSheet, "bible"> | null | undefined): CharacterBible | null => {
  const parsed = s?.bible ? CharacterBibleSchema.safeParse(s.bible) : null;
  return parsed?.success ? parsed.data : null;
};

/** Everyone in the book who is drawn from a character: the star, then the cast. */
function peopleOf(book: BookRow) {
  const ctx = storyContextFor(book);
  const star = { personId: book.childId, name: ctx.child.nickname || ctx.child.firstName, star: true, sheetId: book.characterSheetId, newborn: !!ctx.child.newborn, member: null as CastMemberSnapshot | null };
  const cast = (ctx.cast ?? []).map((m) => ({ personId: m.id, name: m.nickname || m.name, star: false, sheetId: m.characterSheetId ?? null, newborn: !!m.newborn, member: m as CastMemberSnapshot | null }));
  return { ctx, people: [star, ...cast] };
}

function sceneOf(raw: unknown): Scene | null {
  const parsed = SceneSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** The pages (by story number) and whether the cover show this person, as their pictures are drawn. */
function whereDrawn(book: BookRow, ctx: ReturnType<typeof storyContextFor>, who: { star: boolean; personId: string }) {
  const heroName = heroCallName(ctx.child);
  const shows = (scene: Scene, words?: string) => (who.star ? heroInPicture(ctx, scene, heroName) : castInScene(ctx, scene, heroName, { words }).some((f) => f.m.id === who.personId));
  const pages: Array<{ id: string; storyNumber: number }> = [];
  for (const p of book.pages) {
    if (p.kind !== "story" || p.storyNumber == null) continue;
    let scene: Scene | null = null;
    try {
      scene = freshScene(p, book);
    } catch {
      scene = null;
    }
    if (scene && shows(scene, p.text)) pages.push({ id: p.id, storyNumber: p.storyNumber });
  }
  const coverScene = sceneOf((book.outline as { coverScene?: unknown } | null)?.coverScene);
  const cover = !!book.coverImageKey && !!coverScene && shows(coverScene);
  return { pages, cover };
}

async function loadBook(userId: string, bookId: string): Promise<BookRow | null> {
  return db.book.findFirst({ where: { id: bookId, userId }, include: { pages: { orderBy: { index: "asc" } } } });
}

async function newerFor(userId: string, book: BookRow): Promise<NewerDrawing[]> {
  if (!SWITCHABLE.has(book.status)) return [];
  const { ctx, people } = peopleOf(book);
  const old = await db.characterSheet.findMany({ where: { id: { in: people.map((p) => p.sheetId).filter((x): x is string => !!x) } } });
  const out: NewerDrawing[] = [];
  for (const p of people) {
    const was = old.find((s) => s.id === p.sheetId) ?? null;
    // A drawing of who they were in this book: a newborn's own drawings, or the ones from photos.
    const current = await db.characterSheet.findFirst({
      where: { childId: p.personId, child: { userId }, style: book.style, status: "approved", newborn: was?.newborn ?? p.newborn, selectedIndex: { not: null } },
      orderBy: { approvedAt: "desc" },
    });
    const imageKey = selectedKey(current);
    if (!current || !imageKey || current.id === p.sheetId) continue;
    const drawn = book.status === "ready" ? whereDrawn(book, ctx, p) : { pages: [], cover: false };
    const pictures = drawn.pages.length + (drawn.cover ? 1 : 0);
    out.push({
      personId: p.personId,
      name: p.name,
      star: p.star,
      oldSheetId: p.sheetId,
      oldImageKey: selectedKey(was),
      sheetId: current.id,
      imageKey,
      // A failed description still lets the drawing be used: the picture follows the drawing itself.
      ready: current.bibleStatus !== "pending",
      pages: drawn.pages.map((x) => x.storyNumber),
      cover: drawn.cover,
      estimateUsd: Math.round(pictures * jobEstimate("page.illustrate") * 100) / 100,
    });
  }
  return out;
}

/** The people in this book who have a newer drawing than the one the book uses (empty for anyone else's book). */
export async function newerDrawings(userId: string, bookId: string): Promise<NewerDrawing[]> {
  const book = await loadBook(userId, bookId);
  return book ? newerFor(userId, book) : [];
}

/** The same, with a viewable link to each drawing (the old one may be gone if it was deleted). */
export async function newerDrawingsToShow(userId: string, bookId: string) {
  const found = await newerDrawings(userId, bookId);
  const storage = getStorage();
  const link = (key: string | null) => (key ? storage.signedUrl(key).catch(() => null) : Promise.resolve(null));
  return Promise.all(found.map(async (d) => ({ ...d, oldUrl: await link(d.oldImageKey), newUrl: await link(d.imageKey) })));
}

/** Their look for the book's character guide, from their drawing's details, as a new book writes it (lib/books/appearance.ts). */
function lookFor(who: { star: boolean; member: CastMemberSnapshot | null }, ctx: ReturnType<typeof storyContextFor>, bible: CharacterBible | null): string {
  const pet = who.star ? heroIsPet(ctx.child) : who.member?.kind === "pet";
  const hair = who.star ? (heroIsGrownUp(ctx.child) ? hairLengthText(ctx.child.hairLength) : "") : pet ? "" : hairLengthText(who.member?.hairLength);
  const text = bible ? (pet ? petBibleText(bible) : appearanceText(bible)) : "as on the character sheet";
  return clip([text, hair].filter(Boolean).join("; "), 300);
}

/** The names the book may list this person under in its character guide. */
function guideNames(who: { star: boolean; member: CastMemberSnapshot | null }, ctx: ReturnType<typeof storyContextFor>): string[] {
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
 * exactly one of their names, else the one that mentions one of them, never an entry that is exactly
 * someone else's name (Grandma Rose's entry is never her granddaughter Rose's) and never a grown-up's
 * entry for a child. Unchanged when the guide doesn't list them.
 */
export function guideWithLook(characters: unknown, names: string[], othersNames: string[], look: string, child: boolean): unknown {
  if (!Array.isArray(characters)) return characters;
  const list = characters as Array<{ name?: unknown; species?: unknown; look?: unknown }>;
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const nameOf = (c: { name?: unknown }) => (typeof c.name === "string" ? c.name : "");
  const everyone = list.map(nameOf);
  const notTheirs = (c: { name?: unknown; species?: unknown }) =>
    othersNames.some((o) => same(nameOf(c), o) && !names.some((n) => same(n, o))) || (child && typeof c.species === "string" && /grown-up/.test(c.species));
  let i = list.findIndex((c) => !notTheirs(c) && names.some((n) => same(nameOf(c), n)));
  if (i < 0) i = list.findIndex((c) => !notTheirs(c) && names.some((n) => mentions(nameOf(c), n, everyone)));
  if (i < 0) return characters;
  return list.map((c, j) => (j === i ? { ...c, look } : c));
}

/** Switches this book to the person's current drawing (see the top of this file). */
export async function switchToCurrentDrawing(userId: string, bookId: string, personId: string): Promise<SwitchResult> {
  // One money decision at a time for this account (lib/credits/lock.ts): a finished book's switch pays for pictures.
  return withMoneyLock(userId, { ok: false, message: LOCK_BUSY } as SwitchResult, () => switchLocked(userId, bookId, personId));
}

async function switchLocked(userId: string, bookId: string, personId: string): Promise<SwitchResult> {
  const book = await loadBook(userId, bookId);
  if (!book) return { ok: false, message: "Book not found." };
  if (!SWITCHABLE.has(book.status)) return { ok: false, message: "You can switch drawings once the pictures are finished." };
  const offer = (await newerFor(userId, book)).find((d) => d.personId === personId);
  if (!offer) return { ok: false, message: "This book already uses that drawing. Refresh the page to see it." };
  if (!offer.ready) return { ok: false, message: `${offer.name}'s new drawing is still being finished. Try again in a minute.` };
  const finished = book.status === "ready";
  const { ctx, people } = peopleOf(book);
  const who = people.find((p) => p.personId === personId)!;
  const drawn = finished ? whereDrawn(book, ctx, who) : { pages: [], cover: false };
  const pictures = drawn.pages.length + (drawn.cover ? 1 : 0);
  if (pictures > 0) {
    const busy = await db.generationJob.count({ where: { bookId, type: { in: PICTURE_JOBS }, status: { in: ["queued", "running"] } } });
    if (busy) return { ok: false, message: "A picture in this book is being drawn right now. Try again when it's done." };
    const money = await underBudget(userId, pictures * jobEstimate("page.illustrate"));
    if (money) return { ok: false, message: money };
  }
  const sheet = await db.characterSheet.findUniqueOrThrow({ where: { id: offer.sheetId } });
  const look = lookFor(who, ctx, bibleOf(sheet));
  const others = people.filter((p) => p.personId !== personId).flatMap((p) => guideNames(p, ctx));
  const outline = (book.outline ?? {}) as Record<string, unknown>;
  const nextOutline: Record<string, unknown> = {
    ...outline,
    characters: guideWithLook(outline.characters, guideNames(who, ctx), others, look, !who.star ? who.member?.kind === "child" : !heroIsGrownUp(ctx.child) && !heroIsPet(ctx.child)),
    // The book waits for a new cover only while it still shows the one it had (lib/jobs/handlers/finalize.ts).
    ...(pictures > 0 ? { drawingSwitch: { at: new Date().toISOString(), personId, sheetId: sheet.id, oldCover: drawn.cover ? book.coverImageKey : null } } : {}),
  };
  const cast = (Array.isArray(book.castSnapshot) ? book.castSnapshot : []) as Array<Record<string, unknown>>;
  const note = `Draw ${offer.name} exactly as ${offer.name}'s character sheet shows: the same face, ${who.member?.kind === "pet" || (who.star && heroIsPet(ctx.child)) ? "coat, colors and markings" : "hair and skin tone"}.`;
  const history = `Redraw with ${offer.name}'s current drawing`;

  const done = await db.$transaction(async (tx) => {
    // Only from the book as it was read above: a second press, or a change made meanwhile, does nothing.
    const saved = await tx.book.updateMany({
      where: { id: book.id, status: book.status, updatedAt: book.updatedAt },
      data: {
        ...(who.star ? { characterSheetId: sheet.id } : { castSnapshot: cast.map((m) => (m.id === personId ? { ...m, characterSheetId: sheet.id } : m)) as unknown as Prisma.InputJsonValue }),
        outline: nextOutline as Prisma.InputJsonValue,
        // "generating" shows the pictures' progress; the last new picture sets the book back to ready.
        ...(pictures > 0 ? { status: "generating" } : {}),
      },
    });
    if (saved.count !== 1) return false;
    if (!pictures) return true;
    if (drawn.pages.length) await tx.page.updateMany({ where: { id: { in: drawn.pages.map((p) => p.id) } }, data: { imageStatus: "pending" } });
    for (const p of drawn.pages) await enqueue("page.illustrate", { pageId: p.id, note, redraw: true, history }, { userId, bookId: book.id, pageId: p.id }, tx);
    if (drawn.cover) await enqueue("book.cover", { note, redraw: true }, { userId, bookId: book.id }, tx);
    return true;
  });
  if (!done) return { ok: false, message: "This book just changed. Refresh the page and try again." };
  return { ok: true, pictures };
}
