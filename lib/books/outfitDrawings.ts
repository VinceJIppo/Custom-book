import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { deleteWithScreenCopy } from "../images/screen";
import { referencesOf } from "./references";

/**
 * Someone's drawing is being deleted: the drawings of them in other clothes that books made from it
 * (lib/jobs/handlers/set.ts) go too, whoever the book is about. Finished pages keep their pictures. Call it once
 * more after the drawing is marked deleted, for one a book kept in between; none is kept after that.
 */
export async function dropOutfitDrawings(userId: string, sheetIds: string[]): Promise<number> {
  const from = new Set(sheetIds);
  const theirs = (o: { from: string }) => from.has(o.from);
  let files = 0;
  for (const { id } of from.size ? await db.book.findMany({ where: { userId }, select: { id: true } }) : []) {
    // One book at a time: a book's plan is big, and few have any.
    const book = await db.book.findUnique({ where: { id }, select: { outline: true } });
    const gone = book ? referencesOf(book).outfits.filter(theirs).map((o) => o.key) : [];
    if (!gone.length) continue;
    for (const key of gone) await deleteWithScreenCopy(key);
    await db.$transaction(async (tx) => {
      const now = await tx.book.findUnique({ where: { id }, select: { outline: true } });
      if (!now) return;
      const references = referencesOf(now);
      references.outfits = references.outfits.filter((o) => !gone.includes(o.key));
      await tx.book.updateMany({ where: { id }, data: { outline: { ...((now.outline ?? {}) as object), references } as unknown as Prisma.InputJsonValue } });
    });
    files += gone.length;
  }
  return files;
}
