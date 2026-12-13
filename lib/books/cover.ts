/**
 * A parent changes a book's title and the words on its cover: the title (front cover, spine and
 * title page), the line under the title on the front cover ("starring ..." unless they write their
 * own) and the words on the back cover. Every piece is plain text laid over the pictures, so nothing
 * is redrawn; the print files are made again from the new words before the next order.
 */
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { checkNote } from "./pages";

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

/** A book title as the book prints it: one line, a capital first letter, never a comma (the brand's rule for titles). */
export function cleanTitle(raw: string): { title: string } | { problem: string } {
  const title = oneLine(raw);
  if (title.length < 2) return { problem: "Give the book a title." };
  if (title.length > TITLE_MAX) return { problem: `Keep the title under ${TITLE_MAX} characters so it fits on the cover.` };
  if (title.includes(",")) return { problem: "Book titles here never have a comma. Try \"and\" or a shorter title instead." };
  return { title: title.charAt(0).toUpperCase() + title.slice(1) };
}

export async function updateTitleAndCover(userId: string, bookId: string, input: { title: string; coverLine: string; backBlurb: string }): Promise<CoverTextResult> {
  const book = await db.book.findFirst({ where: { id: bookId, userId }, select: { id: true, title: true, coverLine: true, backBlurb: true, outline: true } });
  if (!book) return { ok: false, message: "Book not found." };
  if (!book.title) return { ok: false, message: "The story is still being written. Change the title once it's done." };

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

  // The same word and name checks as a page's words, on whatever is new.
  for (const field of ["title", "coverLine", "backBlurb"] as const) {
    const text = next[field];
    if (!changed[field] || !text) continue;
    const problem = await checkNote(text, userId);
    if (problem) return { ok: false, message: problem, field };
  }

  const outline = book.outline && typeof book.outline === "object" && !Array.isArray(book.outline) ? (book.outline as Record<string, unknown>) : null;
  await db.book.update({
    where: { id: book.id },
    data: {
      ...next,
      // The story's own plan keeps the same title, so later changes to the story use it.
      ...(changed.title && outline ? { outline: { ...outline, title: next.title } as Prisma.InputJsonValue } : {}),
      // A new title already makes new print files; new cover words need a new version to do the same.
      ...(changed.coverLine || changed.backBlurb ? { version: { increment: 1 } } : {}),
    },
  });
  return { ok: true, changed: true, saved };
}
