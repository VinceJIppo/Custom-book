import sharp, { type Sharp } from "sharp";
import type { ImageData } from "../providers/types";
import { log } from "../log";
import { decodeHeic, type HeicPixels } from "./heicDecode";
import { heicSize, isHeic } from "./heicSize";

export const ACCEPTED_PHOTO_TYPES = ["image/jpeg", "image/png", "image/heic", "image/heif"] as const;
export const MAX_PHOTO_BYTES = 20 * 1024 * 1024;
/** Shortest edge a photo needs for a good likeness. */
export const MIN_PHOTO_EDGE = 512;
/** Photos are stored no larger than this (long edge). */
const STORED_PHOTO_EDGE = 2048;
/** References sent to image providers are no larger than this (long edge). */
const REFERENCE_EDGE = 1536;
/**
 * Largest HEIC photo (in pixels) the server reads: a 24 MP phone photo (5712 x 4284) fits, a 48 MP
 * one doesn't. Its decoder needs about 25 bytes a pixel at once, which the website's small machine
 * can't spare for bigger ones. Browsers that can't show HEIC convert it themselves first
 * (components/PhotoCropper.tsx), so the server rarely sees one.
 */
export const MAX_HEIC_PIXELS = 25_000_000;

export class PhotoProblem extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PhotoProblem";
  }
}

function sniffType(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (isHeic(buf)) return "image/heic";
  return null;
}

// The website's photo work runs one photo at a time: each takes the CPU for a moment (the site has
// one), and photos side by side would also hold the background threads other requests need.
let line: Promise<unknown> = Promise.resolve();
function inTurn<T>(fn: () => Promise<T>): Promise<T> {
  const run = line.then(fn, fn);
  line = run.catch(() => undefined);
  return run;
}

/** One line per photo read: how often HEIC reaches the server, how big photos are, and what reading them costs. */
function noteRead(type: string, size: { width: number; height: number } | null, started: number, refused?: string) {
  log.info("Photo read", { type, megapixels: size ? Math.round((size.width * size.height) / 100_000) / 10 : null, ms: Date.now() - started, ...(refused ? { refused } : {}) });
}

/**
 * A HEIC photo's pixels, read in a worker thread (lib/images/heicDecode.ts) and given to sharp as
 * they are. Its size is read from the header first, so one that is too large is never decoded.
 */
async function heicPixels(input: Buffer, started: number, msg: { tooBig: string; unreadable: string }): Promise<HeicPixels> {
  const size = heicSize(input);
  if (size && size.width * size.height > MAX_HEIC_PIXELS) {
    noteRead("image/heic", size, started, "too large");
    throw new PhotoProblem(msg.tooBig);
  }
  const r = await decodeHeic(input, MAX_HEIC_PIXELS).catch((err) => {
    log.warn("A HEIC photo couldn't be read", { err: String(err) });
    noteRead("image/heic", size, started, "unreadable");
    throw new PhotoProblem(msg.unreadable);
  });
  if ("tooBig" in r) {
    noteRead("image/heic", r.tooBig, started, "too large");
    throw new PhotoProblem(msg.tooBig);
  }
  return r;
}

/** The decoded pixels as a sharp image. libheif has already turned the photo upright. */
const fromPixels = (px: HeicPixels) => sharp(px.data, { raw: { width: px.width, height: px.height, channels: 4 } }).removeAlpha();

const PHOTO_HEIC = {
  tooBig: "This photo is too large for us to read. Please choose a smaller one, or a screenshot of it.",
  unreadable: "We couldn't read this HEIC photo. Please choose a different one, or a screenshot of it.",
};

/**
 * Normalizes an uploaded photo: detects the real type from its bytes (not the
 * file name), converts HEIC, applies EXIF rotation, then re-encodes as JPEG,
 * which drops all metadata including GPS location.
 */
export async function normalizePhoto(input: Buffer): Promise<ImageData> {
  if (input.length > MAX_PHOTO_BYTES) throw new PhotoProblem("That photo is larger than 20 MB. Please choose a smaller one.");
  const type = sniffType(input);
  if (!type) throw new PhotoProblem("Please upload a JPG, PNG or HEIC photo.");
  return inTurn(async () => {
    const started = Date.now();
    let img: Sharp;
    let oriented: { width: number; height: number };
    if (type === "image/heic") {
      const px = await heicPixels(input, started, PHOTO_HEIC);
      img = fromPixels(px);
      oriented = { width: px.width, height: px.height };
    } else {
      img = sharp(input, { failOn: "error" }).rotate();
      const meta = await img.metadata();
      oriented = meta.orientation && meta.orientation >= 5 ? { width: meta.height ?? 0, height: meta.width ?? 0 } : { width: meta.width ?? 0, height: meta.height ?? 0 };
    }
    if (Math.min(oriented.width, oriented.height) < MIN_PHOTO_EDGE) {
      noteRead(type, oriented, started, "too small");
      throw new PhotoProblem(`This photo is too small (${oriented.width}x${oriented.height}). Please use one at least ${MIN_PHOTO_EDGE} pixels on each side.`);
    }
    img = img.resize(STORED_PHOTO_EDGE, STORED_PHOTO_EDGE, { fit: "inside", withoutEnlargement: true }).toColorspace("srgb");
    // Plain JPEG: mozjpeg made files a little smaller for about 6 times the CPU.
    const { data, info } = await img.jpeg({ quality: 90 }).toBuffer({ resolveWithObject: true });
    noteRead(type, oriented, started);
    return { data, mimeType: "image/jpeg", width: info.width, height: info.height };
  });
}

/** Largest photo (in pixels) a support request may carry: a 48 megapixel phone photo fits (a HEIC one up to MAX_HEIC_PIXELS). */
const MAX_EVIDENCE_PIXELS = 50_000_000;

/** A screenshot of a whole long page (more than 2.5 times as tall as it is wide) is kept this wide, so its words can be read. */
const TALL = { ratio: 2.5, width: 1200, height: 16_000, maxPixels: 120_000_000 };

const EVIDENCE_HEIC = {
  tooBig: "That photo is too large to read. Please send a smaller one or a screenshot of it.",
  unreadable: "One of the photos couldn't be read. Please try a different one.",
};

/**
 * Normalizes a photo sent with a support request (a damaged book, a print fault): any size,
 * HEIC converted, rotated upright and re-encoded as JPEG with every bit of metadata (GPS
 * included) removed. These are only for us and the printer to look at. `keepTall`: a long
 * screenshot is made smaller by its width, not its height (TALL).
 */
export async function normalizeEvidencePhoto(input: Buffer, { keepTall = false } = {}): Promise<ImageData> {
  if (input.length > MAX_PHOTO_BYTES) throw new PhotoProblem("That photo is larger than 20 MB. Please choose a smaller one.");
  const type = sniffType(input);
  if (!type) throw new PhotoProblem("Please attach JPG, PNG or HEIC photos.");
  return inTurn(async () => {
    const started = Date.now();
    let img: Sharp;
    let size: { width: number; height: number } | null = null;
    if (type === "image/heic") {
      const px = await heicPixels(input, started, EVIDENCE_HEIC);
      img = fromPixels(px);
      size = { width: px.width, height: px.height };
    } else {
      img = sharp(input, { failOn: "error", limitInputPixels: keepTall ? TALL.maxPixels : MAX_EVIDENCE_PIXELS }).rotate();
      const meta = await img.metadata().catch(() => null);
      // On its side (orientation 5 to 8): what it measures once it is upright.
      const turned = (meta?.orientation ?? 1) > 4;
      size = meta?.width && meta.height ? { width: turned ? meta.height : meta.width, height: turned ? meta.width : meta.height } : null;
    }
    const tall = keepTall && size && size.height > TALL.ratio * size.width;
    const { data, info } = await img
      .resize(tall ? TALL.width : STORED_PHOTO_EDGE, tall ? TALL.height : STORED_PHOTO_EDGE, { fit: "inside", withoutEnlargement: true })
      .toColorspace("srgb")
      .jpeg({ quality: 85 })
      .toBuffer({ resolveWithObject: true });
    noteRead(type, size, started);
    return { data, mimeType: "image/jpeg", width: info.width, height: info.height };
  });
}

/** Downscales an image for use as a reference input (keeps provider costs and payloads small). */
export async function toReference(image: ImageData): Promise<ImageData> {
  if (image.mimeType === "image/svg+xml") return image;
  if (Math.max(image.width, image.height) <= REFERENCE_EDGE && (image.mimeType === "image/png" || image.mimeType === "image/jpeg")) return image;
  const { data, info } = await sharp(image.data)
    .resize(REFERENCE_EDGE, REFERENCE_EDGE, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 90 })
    .toBuffer({ resolveWithObject: true });
  return { data, mimeType: "image/jpeg", width: info.width, height: info.height };
}

/** True if the buffer still carries EXIF/XMP metadata. Used by tests and as a safety check. */
export async function hasMetadata(buf: Buffer): Promise<boolean> {
  const m = await sharp(buf).metadata();
  return !!(m.exif || m.xmp || m.iptc);
}
