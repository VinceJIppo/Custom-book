/**
 * The worker's catch-up pass for screen copies (lib/images/screen.ts): every page picture (and every
 * earlier version kept in a page's history), every cover and every character drawing that has no
 * copy yet gets one, one at a time. It runs in the worker, which runs at low priority, so the
 * website never does this work. New pictures get their copy when they are stored; this pass covers
 * pictures drawn before copies existed and any copy that failed.
 *
 * The worker shares a small machine with the website, so the pass works only while the worker has no
 * job running, and makes its copies in small batches with a rest after each.
 */
import { db } from "../db";
import { getStorage } from "../storage";
import { log, errorMessage } from "../log";
import { hasScreenCopy, storeScreenCopy } from "./screen";

const BATCH = 200;
/** Copies made in one go before the pass rests. */
const COPIES_PER_BATCH = 5;
/** The rest after each batch, and how often a waiting pass looks again for a moment with no job running. */
const REST_MS = 10_000;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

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

/**
 * Makes up to `max` missing copies; returns how many it made and how many it looked at. With `busy`,
 * it waits while that is true (the worker has a job running). After each `batch` copies it rests
 * for `restMs`.
 */
export async function fillMissingScreenCopies(
  opts: { max?: number; stopping?: () => boolean; busy?: () => boolean; batch?: number; restMs?: number } = {},
): Promise<{ made: number; looked: number }> {
  const max = opts.max ?? 500;
  const batch = Math.max(1, opts.batch ?? COPIES_PER_BATCH);
  const restMs = opts.restMs ?? REST_MS;
  const stopping = () => !!opts.stopping?.();
  const seen = new Set<string>();
  let made = 0;
  let looked = 0;
  let tried = 0;
  for await (const key of pictureKeys()) {
    if (stopping() || made >= max) break;
    if (seen.has(key) || key.endsWith(".svg")) continue;
    seen.add(key);
    // Nothing while a job runs: book pictures and print files come first.
    while (opts.busy?.() && !stopping()) await sleep(restMs);
    if (stopping()) break;
    looked++;
    if (await hasScreenCopy(key)) continue;
    // A rest after each small batch, so the pass never holds the processor for long.
    if (tried && tried % batch === 0) {
      await sleep(restMs);
      while (opts.busy?.() && !stopping()) await sleep(restMs);
      if (stopping()) break;
    }
    tried++;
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
