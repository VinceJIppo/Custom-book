/**
 * The worker's one-time catch-up passes for the copies made from pictures. The first is for screen
 * copies (lib/images/screen.ts): every page picture
 * (and every earlier version kept in a page's history), every cover and every character drawing that
 * has no copy yet gets one, one at a time. It runs in the worker, which runs at low priority, so the
 * website never does this work. New pictures get their copy when they are stored; this pass covers
 * pictures drawn before copies existed. The second gives every character drawing its face picture
 * (lib/images/face.ts) in the same way, and keeps its own place.
 *
 * It walks each table by id, a batch of rows at a time from the last id it saw. It never pages by
 * offset: on the small database that read and sorted the whole table again for every batch, and kept
 * every visitor's page waiting for minutes. How far it has got is kept in SiteState, so a restart
 * carries on from there, and once it has been through every table it records that it is done and
 * never walks them again. A new install runs it once, over nothing. A walk in which some copies
 * couldn't be made (storage was slow or down) is not done: the worker walks again an hour later,
 * at most MAX_WALKS times, so those pictures still get their copy.
 *
 * The worker shares a small machine with the website, so the pass works only while the worker has no
 * job running, and makes its copies in small batches with a rest after each.
 */
import { db } from "../db";
import { getStorage } from "../storage";
import { log, errorMessage } from "../log";
import { storeFaceCopy } from "./face";
import { hasFaceCopy, hasScreenCopy, storeScreenCopy } from "./screen";

/** Rows read in one query. */
export const ROWS_PER_QUERY = 200;
/** Copies made in one go before the pass rests. */
const COPIES_PER_BATCH = 5;
/** The rest after each batch, and how often a waiting pass looks again for a moment with no job running. */
const REST_MS = 10_000;
/** The SiteState row that keeps the pass's place, and that it has finished. */
export const SCREEN_COPIES_STATE = "screen-copies";
/** The same for the pass that makes the face pictures. */
export const FACE_COPIES_STATE = "face-copies";

/** The tables with pictures a screen shows, in the order the pass walks them. */
export const PICTURE_TABLES = ["page", "book", "characterSheet", "pageVersion"] as const;
type PictureTable = (typeof PICTURE_TABLES)[number];
/** Whole walks made while some copies fail. After the last, the pass counts itself done anyway. */
export const MAX_WALKS = 3;

/** One pass: which copies it makes, from which tables, and the SiteState row with its place. */
interface Pass {
  state: string;
  /** What the log calls its copies. */
  copies: string;
  tables: readonly PictureTable[];
  has: (key: string) => Promise<boolean>;
  store: (key: string, data: Buffer) => Promise<boolean>;
}
const SCREEN_PASS: Pass = { state: SCREEN_COPIES_STATE, copies: "screen copies", tables: PICTURE_TABLES, has: hasScreenCopy, store: storeScreenCopy };
const FACE_PASS: Pass = { state: FACE_COPIES_STATE, copies: "face pictures", tables: ["characterSheet"], has: hasFaceCopy, store: storeFaceCopy };

/** `walks`: whole walks already made, each with copies that failed. `failed`: copies that failed in this walk so far. */
type Progress = { done: true } | { done: false; table: PictureTable; after: string | null; walks: number; failed: number };
const start = (pass: Pass): Extract<Progress, { done: false }> => ({ done: false, table: pass.tables[0], after: null, walks: 0, failed: 0 });
const count = (n: unknown) => (typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : 0);

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** The next rows of one table after the id `after`, in id order, each with its picture keys. */
async function rowsAfter(table: PictureTable, after: string | null): Promise<Array<{ id: string; keys: string[] }>> {
  const from = after ? { id: { gt: after } } : {};
  const batch = { orderBy: { id: "asc" as const }, take: ROWS_PER_QUERY };
  if (table === "page") {
    const rows = await db.page.findMany({ where: { imageKey: { not: null }, ...from }, select: { id: true, imageKey: true }, ...batch });
    return rows.map((r) => ({ id: r.id, keys: r.imageKey ? [r.imageKey] : [] }));
  }
  if (table === "book") {
    const rows = await db.book.findMany({ where: { coverImageKey: { not: null }, ...from }, select: { id: true, coverImageKey: true }, ...batch });
    return rows.map((r) => ({ id: r.id, keys: r.coverImageKey ? [r.coverImageKey] : [] }));
  }
  if (table === "characterSheet") {
    const rows = await db.characterSheet.findMany({ where: { status: { in: ["draft", "approved"] }, ...from }, select: { id: true, imageKeys: true }, ...batch });
    return rows.map((r) => ({ id: r.id, keys: ((r.imageKeys as unknown[] | null) ?? []).filter((k): k is string => typeof k === "string") }));
  }
  const rows = await db.pageVersion.findMany({ where: { imageKey: { not: null }, ...from }, select: { id: true, imageKey: true }, ...batch });
  return rows.map((r) => ({ id: r.id, keys: r.imageKey ? [r.imageKey] : [] }));
}

/** Where the pass stands. Anything unreadable starts it again from the beginning. */
async function readProgress(pass: Pass): Promise<Progress> {
  const row = await db.siteState.findUnique({ where: { key: pass.state }, select: { value: true } });
  if (!row) return start(pass);
  try {
    const p = JSON.parse(row.value) as { done?: unknown; table?: unknown; after?: unknown; walks?: unknown; failed?: unknown };
    if (p.done === true) return { done: true };
    if (pass.tables.includes(p.table as PictureTable)) return { done: false, table: p.table as PictureTable, after: typeof p.after === "string" ? p.after : null, walks: count(p.walks), failed: count(p.failed) };
  } catch {
    // A value this version can't read: the walk starts again (making copies is safe to repeat).
  }
  return start(pass);
}

async function saveProgress(pass: Pass, p: Progress) {
  const value = JSON.stringify(p);
  await db.siteState.upsert({ where: { key: pass.state }, create: { key: pass.state, value }, update: { value } });
}

/** Whether the screen copy pass has been through every picture (and so never runs again). */
export async function screenCopiesDone(): Promise<boolean> {
  return (await readProgress(SCREEN_PASS)).done;
}

interface PassOptions {
  max?: number;
  stopping?: () => boolean;
  busy?: () => boolean;
  batch?: number;
  restMs?: number;
}
type PassResult = { made: number; looked: number; done: boolean };

/** Makes the screen copies older pictures are missing (see fillMissing). */
export const fillMissingScreenCopies = (opts: PassOptions = {}): Promise<PassResult> => fillMissing(SCREEN_PASS, opts);

/** Makes the face pictures older character drawings are missing (see fillMissing). */
export const fillMissingFaceCopies = (opts: PassOptions = {}): Promise<PassResult> => fillMissing(FACE_PASS, opts);

/** Both passes, one after the other, as the worker runs them. True when neither has anything left to do. */
export async function fillMissingCopies(opts: PassOptions = {}): Promise<boolean> {
  const screens = await fillMissingScreenCopies(opts);
  const faces = await fillMissingFaceCopies(opts);
  return screens.done && faces.done;
}

/**
 * Makes missing copies, carrying on from where the last pass stopped, until it has been through every
 * table (then `done` is true and later calls return at once) or `stopping()` is true, or it has made
 * `max` copies. With `busy`, it waits while that is true (the worker has a job running). After each
 * `batch` copies it rests for `restMs`. Returns how many it made and how many it looked at; `done` is
 * false after a walk in which some copies failed, until MAX_WALKS walks have been made.
 */
async function fillMissing(pass: Pass, opts: PassOptions): Promise<PassResult> {
  const max = opts.max ?? Infinity;
  const batch = Math.max(1, opts.batch ?? COPIES_PER_BATCH);
  const restMs = opts.restMs ?? REST_MS;
  const stopping = () => !!opts.stopping?.();
  let progress = await readProgress(pass);
  if (progress.done) return { made: 0, looked: 0, done: true };
  const walks = progress.walks;
  let failed = progress.failed;
  const seen = new Set<string>();
  let made = 0;
  let looked = 0;
  let tried = 0;

  /** One picture: false when the pass should stop now. */
  const fill = async (key: string): Promise<boolean> => {
    if (stopping() || made >= max) return false;
    if (seen.has(key) || key.endsWith(".svg")) return true;
    seen.add(key);
    // Nothing while a job runs: book pictures and print files come first.
    while (opts.busy?.() && !stopping()) await sleep(restMs);
    if (stopping()) return false;
    looked++;
    if (await pass.has(key)) return true;
    // A rest after each small batch, so the pass never holds the processor for long.
    if (tried && tried % batch === 0) {
      await sleep(restMs);
      while (opts.busy?.() && !stopping()) await sleep(restMs);
      if (stopping()) return false;
    }
    tried++;
    try {
      const obj = await getStorage().get(key);
      if (obj) {
        if (await pass.store(key, obj.data)) made++;
        // The store logs why (or the picture was deleted meanwhile, and the next walk skips it).
        else failed++;
      }
    } catch (err) {
      failed++;
      log.warn(`Couldn't make one of the missing ${pass.copies}`, { key, err: errorMessage(err) });
    }
    return true;
  };

  let finished = true;
  walk: for (let t = pass.tables.indexOf(progress.table); t < pass.tables.length; t++) {
    const table = pass.tables[t];
    let after: string | null = progress.table === table ? progress.after : null;
    for (;;) {
      if (stopping()) {
        finished = false;
        break walk;
      }
      const rows = await rowsAfter(table, after);
      for (const row of rows) {
        for (const key of row.keys) {
          if (!(await fill(key))) {
            // The place saved is the start of this batch: its rows are looked at again next time.
            finished = false;
            break walk;
          }
        }
      }
      if (rows.length) {
        after = rows[rows.length - 1].id;
        progress = { done: false, table, after, walks, failed };
        await saveProgress(pass, progress);
      }
      if (rows.length < ROWS_PER_QUERY) break;
    }
  }
  if (finished && failed && walks + 1 < MAX_WALKS) {
    // Those pictures would otherwise show at print size for good: the worker walks again later.
    // Pictures that already have their copy cost one look each.
    await saveProgress(pass, { ...start(pass), walks: walks + 1 });
    log.warn(`The catch-up for ${pass.copies} couldn't make some of them, so it goes through the pictures again later`, { made, looked, failed, walk: walks + 1 });
    return { made, looked, done: false };
  }
  if (finished) {
    await saveProgress(pass, { done: true });
    log.info(`The catch-up for ${pass.copies} has been through every picture, so it won't run again`, { made, looked, failed });
  } else if (made) log.info(`Made ${pass.copies} of older pictures`, { made, looked });
  return { made, looked, done: finished };
}
