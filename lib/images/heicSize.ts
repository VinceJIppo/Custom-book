/**
 * Reading a HEIC photo's header without decoding it. Shared by the browser (components/PhotoCropper.tsx)
 * and the server (lib/images/process.ts), so it uses no Node or browser APIs.
 */

/** The ftyp brands of HEIC and HEIF photos (iPhones write "heic"; other phones often "mif1"). */
const HEIC_BRANDS = ["heic", "heix", "hevc", "hevx", "mif1", "msf1", "heim", "heis"];

const ascii = (b: Uint8Array, at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);

/** True when the bytes start like a HEIC or HEIF file (an ftyp box with a HEIC brand). */
export function isHeic(b: Uint8Array): boolean {
  return b.length >= 12 && ascii(b, 4) === "ftyp" && HEIC_BRANDS.includes(ascii(b, 8));
}

type Box = { type: string; body: number; end: number };

/** The boxes between start and end (ISO BMFF: a 4-byte size, a 4-byte type, then the body). */
function boxes(b: Uint8Array, start: number, end: number): Box[] {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: Box[] = [];
  let at = start;
  while (at + 8 <= end) {
    let size = view.getUint32(at);
    const type = ascii(b, at + 4);
    let body = at + 8;
    if (size === 1) {
      // A 64-bit size: only the low half can matter for a file we accept (20 MB at most).
      if (at + 16 > end) break;
      size = view.getUint32(at + 8) === 0 ? view.getUint32(at + 12) : end - at;
      body = at + 16;
    } else if (size === 0) size = end - at;
    if (size < body - at || at + size > end) break;
    out.push({ type, body, end: at + size });
    at += size;
  }
  return out;
}

/**
 * The photo's size from its header: the largest "ispe" (image size) box. A HEIC holds several
 * pictures (the photo, its thumbnail, an iPhone's 512-pixel tiles, a depth map), and the photo
 * itself is the largest. Null when the header can't be read. Sizes are before any rotation,
 * which doesn't change the pixel count.
 */
export function heicSize(b: Uint8Array): { width: number; height: number } | null {
  if (!isHeic(b)) return null;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const meta = boxes(b, 0, b.length).find((x) => x.type === "meta");
  // meta and ispe are "full boxes": a version and flags (4 bytes) come before their contents.
  const iprp = meta && boxes(b, meta.body + 4, meta.end).find((x) => x.type === "iprp");
  const ipco = iprp && boxes(b, iprp.body, iprp.end).find((x) => x.type === "ipco");
  if (!ipco) return null;
  let best: { width: number; height: number } | null = null;
  for (const p of boxes(b, ipco.body, ipco.end)) {
    if (p.type !== "ispe" || p.body + 12 > p.end) continue;
    const width = view.getUint32(p.body + 4);
    const height = view.getUint32(p.body + 8);
    if (!best || width * height > best.width * best.height) best = { width, height };
  }
  return best;
}
