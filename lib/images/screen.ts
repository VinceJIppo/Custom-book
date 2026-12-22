/**
 * Screen copies of book pictures. A page's picture is stored at print size (a lossless PNG of about
 * 2600 pixels, often 10 MB), which a phone would otherwise download and decode for every page shown:
 * the edit page alone shows them all. Each picture gets a light copy for screens (1600 pixels on the
 * long edge, JPEG), stored next to it. Print files, PDFs and the picture checks always use the
 * original; only what a browser shows uses the copy.
 *
 * Copies are made by the worker (which runs at low priority, so the website stays responsive): when
 * a page, cover or character drawing is stored, and by a catch-up pass over older pictures
 * (lib/images/screenBackfill.ts). The website only looks a copy up; a picture without one yet is
 * shown at print size, as before.
 */
import sharp from "sharp";
import { getStorage } from "../storage";
import { log, errorMessage } from "../log";

/** Long edge of a screen copy: sharp on a big desktop flipbook spread, small enough for a phone. */
export const SCREEN_EDGE = 1600;

/** Where a picture's screen copy lives: next to it, with its own name ("...-v4.png" → "...-v4.screen.jpg"). */
export function screenKeyFor(key: string): string {
  return `${key.replace(/\.[a-z0-9]+$/i, "")}.screen.jpg`;
}

/** Where the small picture of a character's face lives: next to their drawing ("...-0.png" → "...-0.face.jpg", lib/images/face.ts). */
export function faceKeyFor(key: string): string {
  return `${key.replace(/\.[a-z0-9]+$/i, "")}.face.jpg`;
}

/** Whether a picture is a character drawing (keys.sheetImage in lib/storage): only those have a face picture. */
const isDrawing = (key: string) => key.includes("/sheets/");

/** The offline stand-in pictures (SVG) are already light: they never get a copy. */
const light = (key: string) => key.endsWith(".svg");

/** The screen copy of a picture: at most SCREEN_EDGE pixels, on white (pictures fade into white paper). */
export async function makeScreenCopy(data: Buffer): Promise<Buffer> {
  return sharp(data, { limitInputPixels: 100_000_000 })
    .rotate()
    .resize({ width: SCREEN_EDGE, height: SCREEN_EDGE, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 82, mozjpeg: true })
    .toBuffer();
}

// Copies known to exist (pictures never change under a key, so this never goes stale except when
// the picture is deleted, and then nothing links to it any more), and copies found missing a
// moment ago (asked again after a minute, by when the worker may have made them).
const known = new Set<string>();
const missing = new Map<string, number>();
const KNOWN_MAX = 20_000;
const MISSING_FOR_MS = 60_000;

function remember(copyKey: string) {
  if (known.size >= KNOWN_MAX) known.clear();
  known.add(copyKey);
  missing.delete(copyKey);
}

/**
 * Stores the screen copy of a picture just stored at `key` (best effort: the print file is what
 * matters). If the picture is deleted meanwhile, the copy is removed again, so none is left behind.
 */
export async function storeScreenCopy(key: string, data: Buffer): Promise<boolean> {
  return storeCopy(key, screenKeyFor(key), () => makeScreenCopy(data), "Couldn't make a screen copy of a picture: it is shown at print size until one is made");
}

/** Stores one kind of copy of the picture at `key` (see storeScreenCopy). `failed` is what the log says when it can't be made. */
export async function storeCopy(key: string, copyKey: string, make: () => Promise<Buffer>, failed: string): Promise<boolean> {
  if (light(key)) return false;
  const storage = getStorage();
  try {
    await storage.put(copyKey, await make(), "image/jpeg");
    if (!(await storage.exists(key))) {
      await storage.delete(copyKey).catch(() => undefined);
      return false;
    }
    remember(copyKey);
    return true;
  } catch (err) {
    log.warn(failed, { key, err: errorMessage(err) });
    return false;
  }
}

/** Deletes a picture and its copies: the one for screens, and a drawing's face picture (best effort). */
export async function deleteWithScreenCopy(key: string): Promise<void> {
  const storage = getStorage();
  await storage.delete(key).catch(() => undefined);
  for (const copyKey of isDrawing(key) ? [screenKeyFor(key), faceKeyFor(key)] : [screenKeyFor(key)]) {
    await storage.delete(copyKey).catch(() => undefined);
    known.delete(copyKey);
  }
}

/** Whether a picture has its screen copy (remembered once found). */
export async function hasScreenCopy(key: string): Promise<boolean> {
  return !light(key) && hasCopy(screenKeyFor(key));
}

/** Whether a character drawing has its face picture (remembered once found). */
export async function hasFaceCopy(key: string): Promise<boolean> {
  return !light(key) && hasCopy(faceKeyFor(key));
}

async function hasCopy(copyKey: string): Promise<boolean> {
  if (known.has(copyKey)) return true;
  const until = missing.get(copyKey);
  if (until && until > Date.now()) return false;
  if (await getStorage().exists(copyKey).catch(() => false)) {
    remember(copyKey);
    return true;
  }
  if (missing.size >= KNOWN_MAX) missing.clear();
  missing.set(copyKey, Date.now() + MISSING_FOR_MS);
  return false;
}

/**
 * How long a page waits to learn whether a picture has its copy. Past that it links the picture at
 * print size (slower for the phone, never wrong), and for PAUSE_MS no other picture is asked about,
 * so a page with many pictures waits once, not once each, while storage is slow. The check itself
 * carries on and remembers its answer for next time.
 */
export const CHECK_LIMIT_MS = 2000;
const PAUSE_MS = 60_000;
let pausedUntil = 0;

const TIMED_OUT = Symbol("timed out");

async function copyToShow(key: string, copyKey: string, limitMs: number): Promise<boolean> {
  if (light(key)) return false;
  if (known.has(copyKey)) return true;
  if (pausedUntil > Date.now()) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const found = await Promise.race([
    hasCopy(copyKey),
    new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), limitMs);
    }),
  ]).finally(() => clearTimeout(timer));
  if (found !== TIMED_OUT) return found;
  if (pausedUntil <= Date.now()) log.warn("Storage was slow to say whether a picture has its small copy (for screens, or of a face): the original pictures are shown for a minute", { key, limitMs });
  pausedUntil = Date.now() + PAUSE_MS;
  return false;
}

/** The link a browser should use for a picture: its screen copy when there is one (and storage says so in time), otherwise the picture itself. */
export async function screenUrl(key: string, ttlSeconds?: number, limitMs = CHECK_LIMIT_MS): Promise<string> {
  const storage = getStorage();
  return (await copyToShow(key, screenKeyFor(key), limitMs)) ? storage.signedUrl(screenKeyFor(key), ttlSeconds) : storage.signedUrl(key, ttlSeconds);
}

/** The link to a character's face picture, or null when their drawing has none yet (or storage doesn't say so in time). */
export async function faceUrl(key: string, ttlSeconds?: number, limitMs = CHECK_LIMIT_MS): Promise<string | null> {
  return (await copyToShow(key, faceKeyFor(key), limitMs)) ? getStorage().signedUrl(faceKeyFor(key), ttlSeconds) : null;
}

/** Forgets what this process knows about copies (tests). */
export function forgetScreenCopies() {
  known.clear();
  missing.clear();
  pausedUntil = 0;
}
