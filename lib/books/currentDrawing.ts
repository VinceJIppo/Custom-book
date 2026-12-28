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
 *
 * Redrawing someone takes more pictures than the changes that come with a book, so every bought book also
 * comes with one such switch that uses none of them (Book.switchUsed). Later ones count like any other change.
 */
import { screenUrl } from "../images/screen";
import type { CharacterSheet, Prisma } from "@prisma/client";
import { db } from "../db";
import { changesProblem, countChanges, isBookPaid, switchIncluded } from "./paid";
import { enqueue } from "../jobs/queue";
import { LOCK_BUSY, SITE_BUSY, withMoneyLock, withSiteLock } from "../spending/lock";
import { bookSpentSoFar, redrawsUsd } from "../spending/hold";
import { freeBudgetProblem } from "../cost/siteBudget";
import { CharacterBibleSchema, SceneSchema, type CharacterBible, type Scene } from "../schemas/story";
import { heroIsGrownUp, heroIsPet, type CastMemberSnapshot } from "../schemas/child";
import { castInScene, heroInPicture } from "../jobs/handlers/illustrate";
import { storyContextFor } from "./context";
import { hasName, heroCallName } from "./familyNames";
import { bookLooks, guideNames, guideWithLook, lookFor } from "./realLooks";
import { freshScene } from "./state";
import { underBudget } from "./pages";
import { castSizeOf } from "./redraw";

/** A book can switch drawings while its story is read and once its pictures are finished. */
const SWITCHABLE = new Set(["story_review", "ready"]);

/** Jobs that mean a picture of the book is being drawn (or planned) right now. */
const PICTURE_JOBS = ["page.illustrate", "page.edit", "page.revise", "book.cover", "book.set", "book.artdirect", "book.check", "book.batch", "book.batch.poll", "book.finalize"];

/** What the book uses for this person now: a drawing, a drawing since deleted, or words (no drawing). */
export type OldDrawing = "drawing" | "deleted" | "words";

export interface NewerDrawing {
  /**
   * newer: a newer drawing than the one the book uses. refresh: the book already uses their current
   * drawing, but pictures of them were redrawn before earlier-drawing details were left out (a switch
   * made before that fix), so some may still show their earlier look (retired).
   */
  kind: "newer" | "refresh";
  /** refresh: what their earlier drawing had. */
  retired?: string;
  /** The person's profile id. */
  personId: string;
  /** Their name on their own page ("Karla"). */
  name: string;
  /** The book's star (else someone in its cast). */
  star: boolean;
  /** The drawing the book uses now, or null when they were described in words. */
  oldSheetId: string | null;
  oldImageKey: string | null;
  old: OldDrawing;
  /** Their current approved drawing. */
  sheetId: string;
  imageKey: string;
  /** False while the current drawing's details are still being written: it can't be used yet. */
  ready: boolean;
  /** The story page numbers they are drawn on (only in a finished book: they are redrawn). */
  pages: number[];
  /** They are on the cover of a finished book (it is redrawn too). */
  cover: boolean;
  /** How many of the book's picture changes redrawing them uses (lib/books/paid.ts). */
  changes: number;
  /** About what the new pictures cost (0 when nothing needs drawing). */
  estimateUsd: number;
}

export type SwitchResult = { ok: true; pictures: number } | { ok: false; message: string };

type BookRow = Prisma.BookGetPayload<{ include: { pages: true } }>;
type Who = { personId: string; name: string; star: boolean; sheetId: string | null; newborn: boolean; member: CastMemberSnapshot | null };

const selectedKey = (s: Pick<CharacterSheet, "imageKeys" | "selectedIndex"> | null | undefined) =>
  s && s.selectedIndex != null ? ((s.imageKeys as string[])[s.selectedIndex] ?? null) : null;

const bibleOf = (s: Pick<CharacterSheet, "bible"> | null | undefined): CharacterBible | null => {
  const parsed = s?.bible ? CharacterBibleSchema.safeParse(s.bible) : null;
  return parsed?.success ? parsed.data : null;
};

/** Everyone in the book who is drawn from a character: the star, then the cast. */
function peopleOf(book: BookRow) {
  const ctx = storyContextFor(book);
  const star: Who = { personId: book.childId, name: ctx.child.nickname || ctx.child.firstName, star: true, sheetId: book.characterSheetId, newborn: !!ctx.child.newborn, member: null };
  const cast: Who[] = (ctx.cast ?? []).map((m) => ({ personId: m.id, name: m.nickname || m.name, star: false, sheetId: m.characterSheetId ?? null, newborn: !!m.newborn, member: m }));
  return { ctx, people: [star, ...cast] };
}

function sceneOf(raw: unknown): Scene | null {
  const parsed = SceneSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * What a page's picture was last asked to show beyond its scene: the notes of the edits since its last
 * full redraw, and that redraw's own note (a parent's "add Aunt Karla waving"). Each history entry is
 * the page as it was before a change, named after that change, so the newest entry names the change
 * that made the picture shown now.
 */
async function pictureNotes(pageIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!pageIds.length) return out;
  const versions = await db.pageVersion.findMany({ where: { pageId: { in: pageIds } }, select: { pageId: true, version: true, note: true }, orderBy: { version: "desc" } });
  const done = new Set<string>();
  // A restored picture is the one of that earlier version: its own changes are the ones before it.
  const below = new Map<string, number>();
  // A note that takes someone out ("take Aunt Karla out of this picture") never puts them in.
  const takesOut = /\b(?:remove|take\b.*\bout|leave\b.*\bout|without|delete|erase|get rid of|no longer|not in)\b/i;
  for (const v of versions) {
    if (done.has(v.pageId)) continue;
    const limit = below.get(v.pageId);
    if (limit != null && v.version >= limit) continue;
    const note = v.note ?? "";
    const add = (text: string) => {
      if (!takesOut.test(text)) out.set(v.pageId, [out.get(v.pageId), text].filter(Boolean).join(" "));
    };
    const restored = /^Restored version (\d+)/.exec(note);
    if (restored) below.set(v.pageId, Number(restored[1]));
    else if (note.startsWith("Edit: ")) add(note.slice(6));
    else if (note.startsWith("Redraw: ")) {
      add(note.slice(8));
      done.add(v.pageId);
    } else if (note.startsWith("Continuity fix: ")) {
      add(note.slice(16));
      done.add(v.pageId);
    } else if (/^(Redraw|Whole book redraw)/.test(note)) done.add(v.pageId);
    // Anything else (new words, a new layout) leaves the picture as it was.
  }
  return out;
}

/**
 * The story pages (by number) and whether the cover show this person, the way their pictures are
 * drawn: the star when the scene lists them (or lists nobody, or the whole family in a grandparent's
 * book); anyone else when castInScene finds them, never on a page whose plan puts them away. On a page
 * with a plan only the scene counts (its characters are everyone present), elsewhere the words too.
 */
type Drawn = { pages: Array<{ id: string; storyNumber: number; painted: boolean }>; cover: boolean };
const NOWHERE: Drawn = { pages: [], cover: false };
/** How many picture changes redrawing them uses. A page that never got its picture isn't being changed: drawing it is part of making the book. */
const changesIn = (d: Drawn) => d.pages.filter((p) => p.painted).length + (d.cover ? 1 : 0);

async function whereDrawn(book: BookRow, ctx: ReturnType<typeof storyContextFor>, who: Who, others: string[] = []): Promise<Drawn> {
  const heroName = heroCallName(ctx.child);
  // A plan's "away" names only them: a name someone else shares (Dad and his son are both Sam) counts
  // only when it is what the words call them.
  const all = guideNames(who, ctx);
  const shared = (n: string) => others.some((o) => o.trim().toLowerCase() === n.trim().toLowerCase());
  const names = all.filter((n, i) => i === 0 || !shared(n));
  const grand = heroIsGrownUp(ctx.child);
  const shows = (scene: Scene, words?: string, asked?: string) => {
    if (who.star) {
      const listed = heroInPicture(ctx, scene, heroName) || scene.characters.length === 0 || (grand && scene.characters.some((c) => /\b(whole family|everyone|everybody|all of them)\b/i.test(c)));
      return listed || (!!asked && [heroName, ctx.child.firstName].some((n) => hasName(asked, n)));
    }
    if ((scene.plan?.away ?? []).some((a) => names.some((n) => hasName(a, n)))) return false;
    const withPlan = (scene.plan?.lines.length ?? 0) > 0;
    return castInScene(ctx, scene, heroName, { words: withPlan ? undefined : words, asked }).some((f) => f.m.id === who.personId);
  };
  const story = book.pages.filter((p) => p.kind === "story" && p.storyNumber != null);
  const notes = await pictureNotes(story.map((p) => p.id));
  const pages: Drawn["pages"] = [];
  for (const p of story) {
    let scene: Scene | null = null;
    try {
      scene = freshScene(p, book);
    } catch {
      scene = null;
    }
    if (scene && shows(scene, p.text, notes.get(p.id))) pages.push({ id: p.id, storyNumber: p.storyNumber!, painted: !!p.imageKey });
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
  const [old, approved, looks] = await Promise.all([
    db.characterSheet.findMany({ where: { id: { in: people.map((p) => p.sheetId).filter((x): x is string => !!x) } } }),
    // Everyone's approved drawings in the book's style, newest first, in one query: each person's own
    // filter (the kind of drawing they had in this book) is applied below.
    db.characterSheet.findMany({ where: { childId: { in: people.map((p) => p.personId) }, child: { userId }, style: book.style, status: "approved", selectedIndex: { not: null } }, orderBy: { approvedAt: "desc" } }),
    // A finished book switched before earlier-drawing details were left out: offer to redraw those pictures once.
    book.status === "ready" ? bookLooks(book) : null,
  ]);
  const out: NewerDrawing[] = [];
  const redrawn = ((book.outline as { lookRedrawn?: Record<string, string> } | null)?.lookRedrawn ?? {}) as Record<string, string>;
  for (const p of people) {
    const was = old.find((s) => s.id === p.sheetId) ?? null;
    // A drawing of who they were in this book: a newborn's own drawings, or the ones from photos.
    const newborn = was?.newborn ?? p.newborn;
    const current = approved.find((s) => s.childId === p.personId && s.newborn === newborn) ?? null;
    const imageKey = selectedKey(current);
    if (!current || !imageKey) continue;
    const others = people.filter((o) => o.personId !== p.personId).flatMap((o) => guideNames(o, ctx));
    if (current.id === p.sheetId) {
      const retired = looks?.retired[p.personId];
      if (!retired || redrawn[p.personId] === current.id) continue;
      const drawn = await whereDrawn(book, ctx, p, others);
      const pictures = drawn.pages.length + (drawn.cover ? 1 : 0);
      if (!pictures) continue;
      const earlier = looks?.earlier[p.personId] ? await db.characterSheet.findUnique({ where: { id: looks.earlier[p.personId] } }) : null;
      out.push({
        kind: "refresh",
        retired,
        personId: p.personId,
        name: p.name,
        star: p.star,
        oldSheetId: earlier?.id ?? null,
        oldImageKey: selectedKey(earlier),
        old: selectedKey(earlier) ? "drawing" : "deleted",
        sheetId: current.id,
        imageKey,
        ready: current.bibleStatus !== "pending",
        pages: drawn.pages.map((x) => x.storyNumber),
        cover: drawn.cover,
        changes: changesIn(drawn),
        estimateUsd: Math.round(redrawsUsd(pictures, castSizeOf(book)) * 100) / 100,
      });
      continue;
    }
    const drawn = book.status === "ready" ? await whereDrawn(book, ctx, p, others) : NOWHERE;
    const pictures = drawn.pages.length + (drawn.cover ? 1 : 0);
    const oldImageKey = selectedKey(was);
    out.push({
      kind: "newer",
      personId: p.personId,
      name: p.name,
      star: p.star,
      oldSheetId: p.sheetId,
      oldImageKey,
      old: !p.sheetId ? "words" : was?.status === "deleted" || !oldImageKey ? "deleted" : "drawing",
      sheetId: current.id,
      imageKey,
      // A failed description still lets the drawing be used: the picture follows the drawing itself.
      ready: current.bibleStatus !== "pending",
      pages: drawn.pages.map((x) => x.storyNumber),
      cover: drawn.cover,
      changes: changesIn(drawn),
      estimateUsd: Math.round(redrawsUsd(pictures, castSizeOf(book)) * 100) / 100,
    });
  }
  return out;
}

/** The people in this book who have a newer drawing than the one the book uses (empty for anyone else's book). */
export async function newerDrawings(userId: string, bookId: string): Promise<NewerDrawing[]> {
  const book = await loadBook(userId, bookId);
  return book ? newerFor(userId, book) : [];
}

/**
 * The same, with a viewable link to each drawing (the old one may be gone if it was deleted). Pass
 * the book itself when the page has just read it for this account (getBookForUser), so it isn't
 * read again.
 */
export async function newerDrawingsToShow(userId: string, book: string | BookRow) {
  const found = typeof book === "string" ? await newerDrawings(userId, book) : await newerFor(userId, book);
  const link = (key: string | null) => (key ? screenUrl(key).catch(() => null) : Promise.resolve(null));
  return Promise.all(found.map(async (d) => ({ ...d, oldUrl: await link(d.oldImageKey), newUrl: await link(d.imageKey) })));
}

export { guideWithLook } from "./realLooks";

/** Switches this book to the person's current drawing (see the top of this file). */
export async function switchToCurrentDrawing(userId: string, bookId: string, personId: string): Promise<SwitchResult> {
  // One money decision at a time for this account (lib/spending/lock.ts): a finished book's switch pays for pictures.
  return withMoneyLock(userId, { ok: false, message: LOCK_BUSY } as SwitchResult, () => switchLocked(userId, bookId, personId));
}

async function switchLocked(userId: string, bookId: string, personId: string): Promise<SwitchResult> {
  const book = await loadBook(userId, bookId);
  if (!book) return { ok: false, message: "Book not found." };
  if (!SWITCHABLE.has(book.status)) return { ok: false, message: "You can switch drawings once the pictures are finished." };
  const finished = book.status === "ready";
  // A picture being drawn (or a page still waiting for one) would finish with the old drawing, or keep
  // the book from ever being ready again.
  if (finished) {
    const busy = await db.generationJob.count({ where: { bookId, type: { in: PICTURE_JOBS }, status: { in: ["queued", "running"] } } });
    const waiting = book.pages.some((p) => p.kind === "story" && p.imageStatus === "pending");
    if (busy || waiting) return { ok: false, message: "A picture in this book is being drawn right now. Try again when it's done." };
  }
  const offer = (await newerFor(userId, book)).find((d) => d.personId === personId);
  if (!offer) return { ok: false, message: "This book already uses that drawing. Refresh the page to see it." };
  if (!offer.ready) return { ok: false, message: `${offer.name}'s new drawing is still being finished. Try again in a minute.` };
  const { ctx, people } = peopleOf(book);
  const who = people.find((p) => p.personId === personId)!;
  const others = people.filter((p) => p.personId !== personId).flatMap((p) => guideNames(p, ctx));
  const drawn = finished ? await whereDrawn(book, ctx, who, others) : NOWHERE;
  const pictures = drawn.pages.length + (drawn.cover ? 1 : 0);
  const changes = changesIn(drawn);
  const usd = redrawsUsd(pictures, castSizeOf(book));
  let included = false;
  if (pictures > 0) {
    const owner = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
    included = changes > 0 && switchIncluded(owner.email, book);
    const money = (await underBudget(userId, usd, book.id)) ?? (included ? null : await changesProblem(owner.email, book.id, "picture", changes));
    if (money) return { ok: false, message: money };
  }
  const sheet = await db.characterSheet.findUniqueOrThrow({ where: { id: offer.sheetId } });
  const look = lookFor(who, ctx, bibleOf(sheet));
  const outline = (book.outline ?? {}) as Record<string, unknown>;
  const nextOutline: Record<string, unknown> = {
    ...outline,
    characters: guideWithLook(outline.characters, guideNames(who, ctx), others, look, !who.star ? who.member?.kind === "child" : !heroIsGrownUp(ctx.child) && !heroIsPet(ctx.child)),
    // The book waits for a new cover only while it still shows the one it had (lib/jobs/handlers/finalize.ts),
    // and the progress says whose drawing the new pictures use (lib/books/progress.ts).
    ...(pictures > 0 ? { drawingSwitch: { at: new Date().toISOString(), personId, sheetId: sheet.id, name: offer.name, oldCover: drawn.cover ? book.coverImageKey : null } } : {}),
    // Their pictures are drawn from this drawing now, leaving out what an earlier one had: no refresh to offer.
    lookRedrawn: { ...((outline.lookRedrawn as Record<string, string> | undefined) ?? {}), [personId]: sheet.id },
  };
  const cast = (Array.isArray(book.castSnapshot) ? book.castSnapshot : []) as Array<Record<string, unknown>>;
  // The picture calls the star what the words do ("Grandma Rose"), and anyone else by their name.
  const callName = who.star ? heroCallName(ctx.child) : offer.name;
  const pet = who.member?.kind === "pet" || (who.star && heroIsPet(ctx.child));
  const note = `${callName} in this picture must look exactly as ${callName}'s character sheet shows: the same face, ${pet ? "coat, colors and markings" : "hair and skin tone"}.`;
  const history = `Redraw with ${offer.name}'s current drawing`;

  const save = async (): Promise<SwitchResult> => {
    // What the book may still cost from here: what it has spent plus the new pictures (the hold, lib/spending/hold.ts).
    const estimatedCostUsd = pictures > 0 ? (await bookSpentSoFar(book.id)) + usd : undefined;
    const done = await db.$transaction(async (tx) => {
      // Only from the book as it was read above: a second press, or a change made meanwhile, does nothing.
      const saved = await tx.book.updateMany({
        where: { id: book.id, status: book.status, updatedAt: book.updatedAt },
        data: {
          ...(who.star ? { characterSheetId: sheet.id } : { castSnapshot: cast.map((m) => (m.id === personId ? { ...m, characterSheetId: sheet.id } : m)) as unknown as Prisma.InputJsonValue }),
          outline: nextOutline as Prisma.InputJsonValue,
          // "generating" shows the pictures' progress; the last new picture sets the book back to ready.
          ...(pictures > 0 ? { status: "generating", estimatedCostUsd } : {}),
          ...(included ? { switchUsed: true } : {}),
        },
      });
      if (saved.count !== 1) return false;
      if (!pictures) return true;
      if (!included) await countChanges(tx, book.id, "picture", changes);
      const uses = (painted: boolean) => (included ? { included: painted } : { counted: painted });
      if (drawn.pages.length) await tx.page.updateMany({ where: { id: { in: drawn.pages.map((p) => p.id) } }, data: { imageStatus: "pending" } });
      // Earlier tries at these pictures that failed are replaced, so "Try again" never draws both.
      const replaced: Prisma.GenerationJobWhereInput[] = [{ type: { in: ["page.illustrate", "page.edit"] }, pageId: { in: drawn.pages.map((p) => p.id) } }];
      if (drawn.cover) replaced.push({ type: "book.cover" });
      await tx.generationJob.updateMany({ where: { bookId: book.id, status: "failed", OR: replaced }, data: { status: "cancelled" } });
      for (const p of drawn.pages) await enqueue("page.illustrate", { pageId: p.id, note, redraw: true, history, ...uses(p.painted) }, { userId, bookId: book.id, pageId: p.id }, tx);
      if (drawn.cover) await enqueue("book.cover", { note, redraw: true, ...uses(true) }, { userId, bookId: book.id }, tx);
      return true;
    });
    return done ? { ok: true, pictures } : { ok: false, message: "This book just changed. Refresh the page and try again." };
  };
  if (!pictures) return save();
  // The free accounts' budget again, together with the save that sets the money aside (see withSiteLock).
  const user = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, email: true } });
  return withSiteLock(async (): Promise<SwitchResult> => {
    const free = (await isBookPaid(book.id)) ? null : await freeBudgetProblem(user, usd);
    if (free) return { ok: false, message: free };
    return save();
  }, { busy: { ok: false, message: SITE_BUSY } });
}
