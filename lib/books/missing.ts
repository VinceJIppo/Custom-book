import type { Prisma } from "@prisma/client";
import { db } from "../db";

/** Books that aren't whole yet: no cover, no story, or a page with no picture (its drawing failed on every try). */
export const NOT_WHOLE = { OR: [{ coverImageKey: null }, { pages: { none: { kind: "story" } } }, { pages: { some: { kind: "story", imageKey: null } } }] } satisfies Prisma.BookWhereInput;

/** Whether a book still misses a picture. A "ready" one can: its pictures failed, and "Try again" draws them. */
export async function picturesMissing(bookId: string): Promise<boolean> {
  return !!(await db.book.count({ where: { id: bookId, ...NOT_WHOLE } }));
}

/**
 * When the latest picture change somebody asked for failed for good, or null when none did (or it was tried
 * again since). The page or cover kept its earlier picture, and "Try again" on the book draws it after all.
 */
export async function changesFailedAt(bookId: string): Promise<Date | null> {
  const failed = await db.generationJob.findMany({ where: { bookId, status: "failed", type: { in: ["page.illustrate", "page.edit", "book.cover"] } }, orderBy: { finishedAt: "desc" }, select: { payload: true, finishedAt: true, updatedAt: true } });
  // The whole-book check's own redraws (`fix`) are extras nobody asked for (lib/jobs/runner.ts).
  const last = failed.find((j) => !(j.payload as { fix?: unknown } | null)?.fix);
  return last ? (last.finishedAt ?? last.updatedAt) : null;
}
