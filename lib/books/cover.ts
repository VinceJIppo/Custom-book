/**
 * A parent changes a book's title and the words on its cover: the title (front cover, spine and
 * title page), the line under the title on the front cover ("starring ..." unless they write their
 * own) and the words on the back cover. Every piece is plain text laid over the pictures, so nothing
 * is redrawn; the print files are made again from the new words before the next order.
 */
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { checkNote } from "./pages";
import { nameWaitingOrder } from "./paid";

export const TITLE_MAX = 80;
export const COVER_LINE_MAX = 80;
export const BLURB_MAX = 500;

export interface CoverText {
  title: string;
  coverLine: string;
  backBlurb: string;
}

export type CoverTextResult = { ok: true; changed: boolean; saved: CoverText } | { ok: false; message: string; field?: "title" | "coverLine" | "backBlurb" };

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** Commas in any script ("，", "、", "،", "‚" and the small forms), which titles never have. */
export const COMMAS = /[,\u060C\u201A\u3001\uFE10\uFE11\uFE50\uFE51\uFF0C\uFF64]/;

/** A book title as the book prints it: one line, a capital first letter, never a comma (the brand's rule for titles). */
export function cleanTitle(raw: string): { title: string } | { problem: string } {
  const title = oneLine(raw);
  if (title.length < 2) return { problem: "Give the book a title." };
  if (title.length > TITLE_MAX) return { problem: `Keep the title under ${TITLE_MAX} characters so it fits on the cover.` };
  if (COMMAS.test(title)) return { problem: "Book titles here never have a comma. Try \"and\" or a shorter title instead." };
  // The first letter is a capital, even after an opening quote ("'twas" becomes "'Twas").
  return { title: title.replace(/\p{L}/u, (c) => c.toUpperCase()) };
}

export async function updateTitleAndCover(userId: string, bookId: string, input: { title: string; coverLine: string; backBlurb: string }): Promise<CoverTextResult> {
  const book = await db.book.findFirst({ where: { id: bookId, userId }, select: { id: true, title: true, coverLine: true, backBlurb: true, childSnapshot: true, castSnapshot: true } });
  if (!book) return { ok: false, message: "Book not found." };
  // While the story is written (or written again) its jobs set the title and back cover themselves.
  if (!book.title || (await storyBeingWritten(book.id))) return { ok: false, message: STILL_WRITING };

  const t = cleanTitle(input.title);
  if ("problem" in t) return { ok: false, message: t.problem, field: "title" };
  const coverLine = oneLine(input.coverLine);
  if (coverLine.length > COVER_LINE_MAX) return { ok: false, message: `Keep the line under the title under ${COVER_LINE_MAX} characters.`, field: "coverLine" };
  const backBlurb = input.backBlurb.replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").trim();
  if (backBlurb.length < 10) return { ok: false, message: "Write a sentence or two for the back cover.", field: "backBlurb" };
  if (backBlurb.length > BLURB_MAX) return { ok: false, message: `Keep the back cover words under ${BLURB_MAX} characters so they fit.`, field: "backBlurb" };

  const next = { title: t.title, coverLine: coverLine || null, backBlurb };
  const changed = {
    title: next.title !== book.title,
    coverLine: (next.coverLine ?? "") !== (book.coverLine ?? ""),
    backBlurb: next.backBlurb !== (book.backBlurb ?? ""),
  };
  const saved = { title: next.title, coverLine: next.coverLine ?? "", backBlurb: next.backBlurb };
  if (!changed.title && !changed.coverLine && !changed.backBlurb) return { ok: true, changed: false, saved };

  // The same word and name checks as a page's words, on whatever is new. The book's own people
  // are never refused for their names (a real child can be called Moana).
  const names = peopleNames(book.childSnapshot, book.castSnapshot);
  for (const field of ["title", "coverLine", "backBlurb"] as const) {
    const text = next[field];
    if (!changed[field] || !text) continue;
    const problem = await checkNote(text, userId, names);
    if (problem) return { ok: false, message: problem, field };
  }

  // The checks above can take a while: the plan is read again just before writing, so nothing a
  // picture job saved to it in the meantime (the cover's fit, the set picture) is lost.
  const saved2 = await db.$transaction(async (tx) => {
    if (await storyBeingWritten(book.id, tx)) return false;
    const now = await tx.book.findUniqueOrThrow({ where: { id: book.id }, select: { outline: true } });
    const outline = now.outline && typeof now.outline === "object" && !Array.isArray(now.outline) ? (now.outline as Record<string, unknown>) : null;
    await tx.book.update({
      where: { id: book.id },
      data: {
        ...next,
        // The story's own plan keeps the same title, so later changes to the story use it.
        ...(changed.title && outline ? { outline: { ...outline, title: next.title } as Prisma.InputJsonValue } : {}),
        // A new title already makes new print files; new cover words need a new version to do the same.
        ...(changed.coverLine || changed.backBlurb ? { version: { increment: 1 } } : {}),
      },
    });
    if (changed.title) await nameWaitingOrder(tx, book.id, next.title);
    return true;
  });
  if (!saved2) return { ok: false, message: STILL_WRITING };
  return { ok: true, changed: true, saved };
}

const STILL_WRITING = "The story is still being written. Change the title once it's done.";

/** A story job (the plan or the pages) waiting or running for this book. */
async function storyBeingWritten(bookId: string, client: Pick<typeof db, "generationJob"> = db): Promise<boolean> {
  const n = await client.generationJob.count({ where: { bookId, type: { in: ["book.outline", "book.pages"] }, status: { in: ["queued", "running"] } } });
  return n > 0;
}

/** Every name and nickname of the book's people, as the book stored them. */
function peopleNames(child: unknown, cast: unknown): string[] {
  const out: string[] = [];
  const add = (v: unknown) => {
    if (typeof v === "string" && v.trim()) out.push(v.trim());
  };
  const take = (p: unknown) => {
    if (!p || typeof p !== "object") return;
    const r = p as Record<string, unknown>;
    for (const k of ["firstName", "name", "nickname", "petName"]) add(r[k]);
  };
  take(child);
  if (Array.isArray(cast)) cast.forEach(take);
  // Each word on its own too ("Ava Rose" allows "Ava").
  return [...new Set(out.flatMap((n) => [n, ...n.split(/\s+/)]))];
}
