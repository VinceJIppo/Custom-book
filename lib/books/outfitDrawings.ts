import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { deleteWithScreenCopy } from "../images/screen";
import { errorMessage, log } from "../log";
import { getStorage } from "../storage";
import { referencesOf, type References } from "./references";

/**
 * Someone's drawing is being deleted: the drawings of them in other clothes that books made from it
 * (lib/jobs/handlers/set.ts) go too, whoever the book is about. Finished pages keep their pictures. Call it once
 * more after the drawing is marked deleted: for one a book kept in between (none is kept after that), and for
 * one whose file couldn't be deleted the first time.
 */
export async function dropOutfitDrawings(userId: string, sheetIds: string[]): Promise<number> {
  const from = new Set(sheetIds);
  let files = 0;
  for (const { id } of from.size ? await db.book.findMany({ where: { userId }, select: { id: true } }) : []) {
    // One book at a time: a book's plan is big, and few have any.
    const book = await db.book.findUnique({ where: { id }, select: { outline: true } });
    const gone: string[] = [];
    for (const { key } of book ? referencesOf(book).outfits.filter((o) => from.has(o.from)) : []) {
      try {
        await getStorage().delete(key);
        await deleteWithScreenCopy(key);
        gone.push(key);
      } catch (err) {
        log.warn("A drawing of someone in other clothes couldn't be deleted", { book: id, err: errorMessage(err) });
      }
    }
    if (!gone.length) continue;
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

/** The pictures of a book are planned again: the drawings its pages copied are made again for the new plans, and the old ones go. */
export async function dropReferences(old: References): Promise<void> {
  for (const { key } of [...old.places, ...old.outfits, ...old.people]) await deleteWithScreenCopy(key);
}
