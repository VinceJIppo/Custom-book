import { PHOTO_TEXT_MARK } from "./photoText";

const MARK = Buffer.from(PHOTO_TEXT_MARK);

/** The photo in an upload: sent as text (photoAsText), or as it is by a form sent before the page's code loaded and by a page opened before the text came in. */
export async function sentPhotoBytes(sent: File): Promise<Buffer> {
  const bytes = Buffer.from(await sent.arrayBuffer());
  return bytes.subarray(0, MARK.length).equals(MARK) ? Buffer.from(bytes.toString("latin1", MARK.length), "base64") : bytes;
}
