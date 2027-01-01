/**
 * Photos travel as text (base64). Cloudflare stands in front of the live site and reads every upload for signs
 * of an attack, and the bytes of a perfectly good JPEG look like one now and then: in December 2026 it
 * refused 5 of 36 test pictures, always the same ones, so trying again never helped, and nothing reached our log.
 * Letters and digits have nothing in them to mistake. The browser packs each photo here just before it is sent,
 * and the server unpacks it with sentPhotoBytes (lib/images/sentPhoto.ts).
 */
export const PHOTO_TEXT_MARK = "storystar-photo:";

/** The server takes 25 MB per request (next.config.ts), and as text a photo is a third bigger. Checked before packing. */
export const MAX_SEND_BYTES = 18 * 1024 * 1024;

/** What to say about photos that are too much for one request together, or null. */
export const tooMuchAtOnce = (bytes: number) =>
  bytes > MAX_SEND_BYTES ? `These photos add up to ${Math.round(bytes / 1024 / 1024)} MB, more than we can take at once (${MAX_SEND_BYTES / 1024 / 1024} MB). Please send fewer or smaller photos.` : null;

// A multiple of 3, so the pieces join up, and few enough bytes for one call on every phone.
const PIECE = 24 * 1024;

/** Bytes as text, in pieces that join up. */
export function bytesAsText(bytes: Uint8Array): string {
  const text: string[] = [];
  for (let i = 0; i < bytes.length; i += PIECE) text.push(btoa(String.fromCharCode(...bytes.subarray(i, i + PIECE))));
  return text.join("");
}

/** The same photo as text, under the same name. One that can't be read here goes as it is. */
export async function photoAsText(photo: File): Promise<File> {
  try {
    return new File([PHOTO_TEXT_MARK, bytesAsText(new Uint8Array(await photo.arrayBuffer()))], photo.name, { type: "text/plain" });
  } catch {
    return photo;
  }
}

/**
 * Every photo in a form's `field`, as text: for a form whose photos couldn't be shrunk and checked first
 * (components/preparePhotos.ts). Like it, says what is wrong when they are too much to send.
 */
export async function photosAsText(fd: FormData, field = "photos"): Promise<string | null> {
  const files = fd.getAll(field).filter((f): f is File => f instanceof File && f.size > 0);
  const tooMuch = tooMuchAtOnce(files.reduce((n, f) => n + f.size, 0));
  if (tooMuch) return tooMuch;
  fd.delete(field);
  for (const f of files) fd.append(field, await photoAsText(f));
  return null;
}
