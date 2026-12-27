import type { Prisma } from "@prisma/client";
import { db } from "../db";

/** Books that aren't whole yet: no cover, no story, or a page with no picture (its drawing failed on every try). */
export const NOT_WHOLE = { OR: [{ coverImageKey: null }, { pages: { none: { kind: "story" } } }, { pages: { some: { kind: "story", imageKey: null } } }] } satisfies Prisma.BookWhereInput;

/** Whether a book still misses a picture. A "ready" one can: its pictures failed, and "Try again" draws them. */
export async function picturesMissing(bookId: string): Promise<boolean> {
  return !!(await db.book.count({ where: { id: bookId, ...NOT_WHOLE } }));
}
