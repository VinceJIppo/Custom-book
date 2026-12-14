/**
 * An opaque key for a photo the parent chose, so a photo chosen again after a reload is recognised
 * (lib/familyPhotos/picker.ts bind) and two faces from one photo are never the same person
 * (samePhoto). It never holds the file name, and nothing about a face.
 *
 * Browser and Node (WebCrypto): no other dependency.
 */

/** The key reads at most this many bytes from the start of the file. */
export const PHOTO_KEY_BYTES = 262_144;

/**
 * An opaque key for a chosen photo, so a photo chosen again after a reload is recognised. Never the file name.
 * digest = SHA-256 (crypto.subtle.digest) over ONE buffer: the first min(size, PHOTO_KEY_BYTES) bytes of the
 * file, followed by the UTF-8 bytes of `|${size}` (no lastModified: iOS can give a re-picked photo a new one).
 * key = the digest's 32 bytes as 64 lowercase hex characters (matches PHOTO_KEY).
 * "" when this browser has no crypto.subtle (an http page other than localhost).
 */
export async function photoKey(file: Blob & { lastModified?: number }): Promise<string> {
  const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
  if (!subtle || typeof subtle.digest !== "function") return "";
  const head = new Uint8Array(await file.slice(0, Math.min(file.size, PHOTO_KEY_BYTES)).arrayBuffer());
  const tail = new TextEncoder().encode(`|${file.size}`);
  const all = new Uint8Array(head.length + tail.length);
  all.set(head, 0);
  all.set(tail, head.length);
  const digest = new Uint8Array(await subtle.digest("SHA-256", all));
  let hex = "";
  for (const b of digest) hex += b.toString(16).padStart(2, "0");
  return hex;
}
