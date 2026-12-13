/**
 * The worker's catch-up pass for screen copies (lib/images/screen.ts): every page picture (and every
 * earlier version kept in a page's history), every cover and every character drawing that has no
 * copy yet gets one, one at a time. It runs in the worker, which runs at low priority, so the
 * website never does this work. New pictures get their copy when they are stored; this pass covers
 * pictures drawn before copies existed and any copy that failed.
 */
import { db } from "../db";
import { getStorage } from "../storage";
import { log, errorMessage } from "../log";
import { hasScreenCopy, storeScreenCopy } from "./screen";

const BATCH = 200;

/** Every stored picture key that a screen shows, a batch at a time (newest first). */
async function* pictureKeys(): AsyncGenerator<string> {
  for (let skip = 0; ; skip += BATCH) {
    const pages = await db.page.findMany({ where: { imageKey: { not: null } }, select: { imageKey: true }, orderBy: { updatedAt: "desc" }, skip, take: BATCH });
    for (const p of pages) if (p.imageKey) yield p.imageKey;
    if (pages.length < BATCH) break;
  }
  for (let skip = 0; ; skip += BATCH) {
    const books = await db.book.findMany({ where: { coverImageKey: { not: null } }, select: { coverImageKey: true }, orderBy: { updatedAt: "desc" }, skip, take: BATCH });
    for (const b of books) if (b.coverImageKey) yield b.coverImageKey;
    if (books.length < BATCH) break;
  }
  for (let skip = 0; ; skip += BATCH) {
    const sheets = await db.characterSheet.findMany({ where: { status: { in: ["draft", "approved"] } }, select: { imageKeys: true }, orderBy: { createdAt: "desc" }, skip, take: BATCH });
    for (const s of sheets) for (const k of (s.imageKeys as string[] | null) ?? []) if (typeof k === "string") yield k;
    if (sheets.length < BATCH) break;
  }
  for (let skip = 0; ; skip += BATCH) {
    const versions = await db.pageVersion.findMany({ where: { imageKey: { not: null } }, select: { imageKey: true }, orderBy: { createdAt: "desc" }, skip, take: BATCH });
    for (const v of versions) if (v.imageKey) yield v.imageKey;
    if (versions.length < BATCH) break;
  }
}

/** Makes up to `max` missing copies; returns how many it made and how many it looked at. */
export async function fillMissingScreenCopies(opts: { max?: number; stopping?: () => boolean } = {}): Promise<{ made: number; looked: number }> {
  const max = opts.max ?? 500;
  const seen = new Set<string>();
  let made = 0;
  let looked = 0;
  for await (const key of pictureKeys()) {
    if (opts.stopping?.() || made >= max) break;
    if (seen.has(key) || key.endsWith(".svg")) continue;
    seen.add(key);
    looked++;
    if (await hasScreenCopy(key)) continue;
    try {
      const obj = await getStorage().get(key);
      if (obj && (await storeScreenCopy(key, obj.data))) made++;
    } catch (err) {
      log.warn("Couldn't make a missing screen copy", { key, err: errorMessage(err) });
    }
  }
  if (made) log.info("Made screen copies of older pictures", { made, looked });
  return { made, looked };
}
