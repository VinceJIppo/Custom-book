import { db } from "../db";
import { getStorage } from "../storage";

/**
 * Photos are deleted once a character is chosen (the default), but the character can still be drawn
 * again: from the chosen drawing itself, which stands in for the photos. This is that drawing's storage
 * key, or null when there is no chosen character in this style or its picture is missing. Never a
 * newborn's: a newborn is always drawn from the parent's description.
 */
export async function chosenDrawingKey(childId: string, style: string): Promise<string | null> {
  const sheet = await db.characterSheet.findFirst({
    where: { childId, style, newborn: false, status: "approved" },
    orderBy: { approvedAt: "desc" },
    select: { imageKeys: true, selectedIndex: true },
  });
  const key = sheet && sheet.selectedIndex != null ? (sheet.imageKeys as string[])[sheet.selectedIndex] : undefined;
  if (!key) return null;
  // A storage error isn't a missing picture (the character page reads it the same way): the drawing job
  // then fails to load it with an error that is tried again, never "add a photo".
  return (await getStorage().exists(key).catch(() => true)) ? key : null;
}

/** The box beside "What should change?": a pet's is for a collar or bandana, everyone else's for an outfit. */
export const outfitWord = (pet: boolean) => (pet ? "a collar or bandana" : "an outfit");

/** Said when a character drawn from its chosen drawing is asked to draw again with nothing to change. */
export const sayWhatChanges = (pet: boolean) => `Say what should change, or choose ${outfitWord(pet)}, then draw again.`;
