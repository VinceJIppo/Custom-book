/**
 * The small picture of a character's face, for the round preview on the bookshelf. A character
 * drawing shows the whole figure from several sides, so a preview cut from a fixed spot of it often
 * missed the face. This finds the face (lib/images/findFace.ts) and keeps a small square with the
 * face in the middle, next to the drawing. The worker makes it when a drawing is stored, and a
 * catch-up pass makes it for older ones (lib/images/screenBackfill.ts). It goes when the drawing goes.
 */
import sharp from "sharp";
import { log } from "../log";
import { FIND_EDGE, findFace, type FaceSquare } from "./findFace";
import { faceKeyFor, storeCopy } from "./screen";

/** The face picture's side: sharp in a 64-pixel circle on any phone. */
export const FACE_EDGE = 256;
/** The drawing is cut at this size (long edge): the face is still bigger than FACE_EDGE in it. */
const CUT_FROM = 1200;

type Raw = { data: Buffer; width: number; height: number };
const raw = (r: Raw) => sharp(r.data, { raw: { width: r.width, height: r.height, channels: 3 } });

/** The drawing as pixels, and the face in it: `scale` takes the face's numbers to the drawing's size. */
export async function readDrawing(drawing: Buffer): Promise<{ picture: Raw; face: FaceSquare | null; scale: number; small: Raw }> {
  const { data, info } = await sharp(drawing, { limitInputPixels: 100_000_000 })
    .rotate()
    .resize({ width: CUT_FROM, height: CUT_FROM, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .toColourspace("srgb")
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const picture: Raw = { data, width: info.width, height: info.height };
  const shrunk = await raw(picture).resize({ width: FIND_EDGE, height: FIND_EDGE, fit: "inside" }).raw().toBuffer({ resolveWithObject: true });
  const small: Raw = { data: shrunk.data, width: shrunk.info.width, height: shrunk.info.height };
  return { picture, face: findFace(small), scale: picture.width / small.width, small };
}

/** The face picture of a character drawing. `found` is false when no face could be made out: it then shows where the close-up belongs. */
export async function makeFaceCopy(drawing: Buffer): Promise<{ data: Buffer; found: boolean }> {
  const { picture, face, scale, small } = await readDrawing(drawing);
  return { data: await cut(picture, face ?? usualPlace(small.width, small.height), scale), found: !!face };
}

/** Where the close-up belongs in a drawing: the middle of its right-hand third. */
function usualPlace(width: number, height: number): FaceSquare {
  const side = Math.min(width * 0.36, height);
  return { x: width - side, y: Math.max(0, height * 0.42 - side / 2), side, from: null, to: null, paper: [255, 255, 255] };
}

/** Cuts the square out. What lies past the drawing's edge, or belongs to another view, is bare paper. */
async function cut(picture: Raw, face: FaceSquare, scale: number): Promise<Buffer> {
  const side = Math.max(1, Math.round(face.side * scale));
  const [x, y] = [Math.round(face.x * scale), Math.round(face.y * scale)];
  // A pixel or two of room, as the face was measured in a smaller copy.
  const from = face.from === null ? x : Math.round((face.from - 1.5) * scale);
  const to = face.to === null ? x + side : Math.round((face.to + 2.5) * scale);
  // At least one pixel, whatever the picture's shape.
  const left = Math.min(picture.width - 1, Math.max(0, x, from));
  const top = Math.min(picture.height - 1, Math.max(0, y));
  const width = Math.max(1, Math.min(picture.width, x + side, to) - left);
  const height = Math.max(1, Math.min(picture.height, y + side) - top);
  const [r, g, b] = face.paper;
  const part = await raw(picture).extract({ left, top, width, height }).png().toBuffer();
  const square = await sharp({ create: { width: side, height: side, channels: 3, background: { r, g, b } } })
    .composite([{ input: part, left: Math.max(0, Math.min(side - 1, left - x)), top: Math.max(0, Math.min(side - 1, top - y)) }])
    .png()
    .toBuffer();
  return sharp(square).resize(FACE_EDGE, FACE_EDGE).jpeg({ quality: 86 }).toBuffer();
}

/** Stores the face picture of a character drawing just stored at `key` (best effort: without it the preview is cut from the drawing). */
export async function storeFaceCopy(key: string, drawing: Buffer): Promise<boolean> {
  return storeCopy(
    key,
    faceKeyFor(key),
    async () => {
      const face = await makeFaceCopy(drawing);
      if (!face.found) log.info("No face could be made out in a character drawing, so its preview shows where the close-up belongs", { key });
      return face.data;
    },
    "Couldn't make the face picture of a character drawing: its preview is cut from the drawing instead",
  );
}
