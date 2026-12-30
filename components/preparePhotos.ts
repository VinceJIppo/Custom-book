import { cropToJpeg, openPhoto } from "@/components/PhotoCropper";

const MB = 1024 * 1024;
/** The server takes 20 MB per photo and 25 MB per message; bigger sends fail before we can explain why. */
const MAX_PHOTO_BYTES = 20 * MB;
const MAX_TOTAL_BYTES = 24 * MB;
/** Taller than this many times its width is a screenshot of a whole page, not a photo. */
const TALL = 2.5;

/**
 * Gets the "photos" in a form ready to send, and says what is wrong with them, if anything. Each one
 * the browser can read is shrunk to a JPEG (most phone photos become 1 to 3 MB), and the count and
 * sizes are checked, so a big send gets a clear message instead of an error page. A HEIC photo the
 * browser can't show is read by openPhoto too. Anything it still can't read goes as it is, for the
 * server to convert. `keepTall`: a screenshot of a whole long page also goes as it is, since shrinking it
 * by its height leaves a strip too narrow to read.
 */
export async function preparePhotos(fd: FormData, maxPhotos: number, { keepTall = false } = {}): Promise<string | null> {
  const files = fd.getAll("photos").filter((f): f is File => f instanceof File && f.size > 0);
  fd.delete("photos");
  if (files.length > maxPhotos) return `Please choose up to ${maxPhotos} photos.`;
  let bytes = 0;
  for (const file of files) {
    const bitmap = await openPhoto(file);
    const asIs = !bitmap || (keepTall && bitmap.height > TALL * bitmap.width && file.size <= MAX_PHOTO_BYTES);
    const out = !asIs ? await cropToJpeg(bitmap, { left: 0, top: 0, width: 1, height: 1 }, file.name).catch(() => file) : file;
    bitmap?.close();
    if (out.size > MAX_PHOTO_BYTES) return `${file.name} is larger than 20 MB. Please choose a smaller photo.`;
    bytes += out.size;
    fd.append("photos", out);
  }
  if (bytes > MAX_TOTAL_BYTES) return `These photos add up to ${Math.round(bytes / MB)} MB, more than we can take at once (24 MB). Please send fewer or smaller photos.`;
  return null;
}
