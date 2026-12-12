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
  return (await getStorage().exists(key).catch(() => false)) ? key : null;
}

/** Said when a character drawn from its chosen drawing is asked to draw again with nothing to change. */
export const SAY_WHAT_CHANGES = "Say what should change, or choose an outfit, then draw again.";
