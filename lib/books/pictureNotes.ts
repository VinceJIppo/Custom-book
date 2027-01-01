import { db } from "../db";

/**
 * What a page's picture was asked to show beyond its scene, newest first: the notes of the changes since its last
 * full redraw, and that redraw's own. Each history entry is the page as it was before a change, named after that
 * change, so the newest entry names the change that made the picture shown now. now: the picture each page has; with
 * it, a change that failed and left the picture as it was doesn't count.
 */
export async function pictureNotes(pageIds: string[], now?: Map<string, string | null>): Promise<Map<string, Array<{ text: string; by: "parent" | "check" }>>> {
  const out = new Map<string, Array<{ text: string; by: "parent" | "check" }>>();
  if (!pageIds.length) return out;
  const versions = await db.pageVersion.findMany({ where: { pageId: { in: pageIds } }, select: { pageId: true, version: true, note: true, imageKey: true }, orderBy: { version: "desc" } });
  const done = new Set<string>();
  // A restored picture is the one of that earlier version: its own changes are the ones before it.
  const below = new Map<string, number>();
  const after = new Map(now);
  for (const v of versions) {
    if (done.has(v.pageId)) continue;
    const failed = !!now && after.get(v.pageId) === v.imageKey;
    // Also for the ones left out below: the last of them is the version put back, with its picture.
    after.set(v.pageId, v.imageKey);
    const limit = below.get(v.pageId);
    if (limit != null && v.version >= limit) continue;
    const note = v.note ?? "";
    const add = (text: string, by: "parent" | "check" = "parent") => out.set(v.pageId, [...(out.get(v.pageId) ?? []), { text, by }]);
    const restored = /^Restored version (\d+)/.exec(note);
    if (restored) below.set(v.pageId, Number(restored[1]));
    else if (failed) continue;
    else if (note.startsWith("Edit: ")) add(note.slice(6));
    else if (note.startsWith("Redraw: ")) {
      add(note.slice(8));
      done.add(v.pageId);
    } else if (note.startsWith("Continuity fix: ")) {
      add(note.slice(16), "check");
      done.add(v.pageId);
    } else if (/^(Redraw|Whole book redraw)/.test(note)) done.add(v.pageId);
    // Anything else (new words, a new layout) leaves the picture as it was.
  }
  return out;
}

/** A note that takes someone out: "take Aunt Karla out of this picture". */
export const TAKES_OUT = /\b(?:remove|take\b.*\bout|leave\b.*\bout|without|delete|erase|get rid of|no longer|not in)\b/i;

/** What the parent asked for in the picture a page has now, in the order they asked, each as a sentence. */
export async function parentAsked(page: { id: string; imageKey: string | null }): Promise<string[]> {
  const notes = (await pictureNotes([page.id], new Map([[page.id, page.imageKey]]))).get(page.id) ?? [];
  return notes.filter((n) => n.by === "parent").map((n) => (/[.!?]$/.test(n.text.trim()) ? n.text.trim() : `${n.text.trim()}.`)).reverse();
}
