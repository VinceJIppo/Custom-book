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

// Keys whose copy is known to exist (pictures never change under a key, so this never goes stale
// except when the picture is deleted, and then nothing links to it any more), and keys found
// without one a moment ago (asked again after a minute, by when the worker may have made it).
const known = new Set<string>();
const missing = new Map<string, number>();
const KNOWN_MAX = 20_000;
const MISSING_FOR_MS = 60_000;

function remember(key: string) {
  if (known.size >= KNOWN_MAX) known.clear();
  known.add(key);
  missing.delete(key);
}

/**
 * Stores the screen copy of a picture just stored at `key` (best effort: the print file is what
 * matters). If the picture is deleted meanwhile, the copy is removed again, so none is left behind.
 */
export async function storeScreenCopy(key: string, data: Buffer): Promise<boolean> {
  if (light(key)) return false;
  const storage = getStorage();
  try {
    await storage.put(screenKeyFor(key), await makeScreenCopy(data), "image/jpeg");
    if (!(await storage.exists(key))) {
      await storage.delete(screenKeyFor(key)).catch(() => undefined);
      return false;
    }
    remember(key);
    return true;
  } catch (err) {
    log.warn("Couldn't make a screen copy of a picture: it is shown at print size until one is made", { key, err: errorMessage(err) });
    return false;
  }
}

/** Deletes a picture and its screen copy (best effort). */
export async function deleteWithScreenCopy(key: string): Promise<void> {
  const storage = getStorage();
  await storage.delete(key).catch(() => undefined);
  await storage.delete(screenKeyFor(key)).catch(() => undefined);
  known.delete(key);
}

/** Whether a picture has its screen copy (remembered once found). */
export async function hasScreenCopy(key: string): Promise<boolean> {
  if (light(key)) return false;
  if (known.has(key)) return true;
  const until = missing.get(key);
  if (until && until > Date.now()) return false;
  if (await getStorage().exists(screenKeyFor(key)).catch(() => false)) {
    remember(key);
    return true;
  }
  if (missing.size >= KNOWN_MAX) missing.clear();
  missing.set(key, Date.now() + MISSING_FOR_MS);
  return false;
}

/** The link a browser should use for a picture: its screen copy when there is one, otherwise the picture itself. */
export async function screenUrl(key: string, ttlSeconds?: number): Promise<string> {
  const storage = getStorage();
  return (await hasScreenCopy(key)) ? storage.signedUrl(screenKeyFor(key), ttlSeconds) : storage.signedUrl(key, ttlSeconds);
}

/** Forgets what this process knows about copies (tests). */
export function forgetScreenCopies() {
  known.clear();
  missing.clear();
}
