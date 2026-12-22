/**
 * The family photo finder (browser only): finds every face and dog in the parent's photos, on their
 * own device, and cuts the chosen ones. It implements FaceEngine (lib/familyPhotos/types.ts).
 *
 * - The detector is the Human library (@vladmandic/human) on TensorFlow.js's WASM backend: BlazeFace
 *   for faces and NanoDet for people and dogs. Nothing else is turned on: no face descriptors,
 *   landmarks, age, sex or emotion.
 * - The library is fetched only when load() is called (a dynamic import, so only the photo page
 *   downloads it), and its model and WASM files come only from our own site (FINDER_BASE, copied
 *   there by scripts/family-photo-assets.mjs).
 * - It runs on the page's main thread, one photo at a time, waiting for a frame between steps so the
 *   page keeps updating.
 */
import type { Config, Human, Result } from "@vladmandic/human";
import {
  dogCrop,
  faceCrop,
  fromDetector,
  hiddenReason,
  keepBest,
  squareAround,
  type PhotoSize,
} from "@/lib/familyPhotos/crops";
import { photoKey } from "@/lib/familyPhotos/photoKey";
import { openHeic } from "@/components/PhotoCropper";
import { faceQuality, SHARP_PATCH, sharpness, toGrey } from "@/lib/familyPhotos/quality";
import {
  CROP_MIN,
  CUT_EDGE,
  FINDER_BASE,
  type Box,
  type FaceEngine,
  type FoundDog,
  type FoundFace,
  type PhotoResult,
} from "@/lib/familyPhotos/types";

/** Photos bigger than this are refused ("too-big") before they are decoded. */
export const MAX_PIXELS = 50_000_000;
/** The detector looks at a copy of the photo at most this many pixels on its long edge. */
export const DETECT_EDGE = 2048;
/** Grid thumbnails are squares this many pixels on a side. */
export const THUMB_EDGE = 128;
/**
 * The longest the detector may take on one photo. It runs on the page's thread, so a slow phone
 * holds the timer back while it works: this only fires when the detector has stopped answering
 * (the library swallows its own errors and never settles), and then the finder counts as broken.
 */
export const DETECT_LIMIT_MS = 30_000;
/** Two dogs whose boxes overlap more than this are one dog seen twice. */
export const DOG_OVERLAP = 0.4;

/** The detector's settings (measured in headless Chromium: 0.1 to 0.2 s to load, 0.2 to 0.5 s a photo). */
export const FINDER_CONFIG: Partial<Config> = {
  backend: "wasm",
  wasmPath: `${FINDER_BASE}/wasm/`,
  modelBasePath: `${FINDER_BASE}/models/`,
  // The browser's own cache keeps the files (served as immutable). The library's IndexedDB copy is
  // keyed by model name only, so it could outlive a new version folder: it stays off.
  cacheModels: false,
  debug: false,
  async: false,
  warmup: "none",
  cacheSensitivity: 0,
  deallocate: true,
  filter: { enabled: false },
  face: {
    enabled: true,
    // iouThreshold: the library's 0.1 drops one of two faces that touch (a cheek kiss), and a face it
    // drops is one the crop rules can't keep out of the other's photo. At 0.4 both stay, with no
    // doubles (measured on the fixture photos).
    detector: { modelPath: "blazeface.json", rotation: false, maxDetected: 30, minConfidence: 0.5, iouThreshold: 0.4 },
    mesh: { enabled: false },
    iris: { enabled: false },
    description: { enabled: false },
    emotion: { enabled: false },
    antispoof: { enabled: false },
    liveness: { enabled: false },
    attention: { enabled: false },
  },
  body: { enabled: false },
  hand: { enabled: false },
  gesture: { enabled: false },
  segmentation: { enabled: false },
  // iouThreshold 1 turns off the library's own overlap pass for objects: it mixes every kind of
  // object together and compares boxes with x and y swapped, so it drops real people standing side
  // by side, and those boxes keep other people out of each crop. Every person box is kept here (a
  // spare one only keeps more out), and the engine removes doubled dogs itself (keepBest).
  object: { enabled: true, modelPath: "nanodet.json", minConfidence: 0.4, maxDetected: 200, iouThreshold: 1 },
};

type HumanModule = typeof import("@vladmandic/human");

/**
 * The library, fetched on first use. The `typeof window` test is in the same expression on purpose:
 * the server build drops the import entirely, so it never tries to bundle the library's Node.js
 * build (which needs @tensorflow/tfjs-node).
 */
function importHuman(): Promise<HumanModule> {
  return typeof window === "undefined"
    ? Promise.reject(new Error("The photo finder runs only in a browser"))
    : import("@vladmandic/human");
}

/** Waits for the next frame (or a moment, when the tab is in the background) so the page can update. */
function frame(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const go = () => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(go);
    setTimeout(go, 50);
  });
}

/** A decoded photo, upright (EXIF rotation applied). close() frees it. */
interface Decoded {
  source: CanvasImageSource;
  width: number;
  height: number;
  close(): void;
}

/** Loads the file into an <img>: its upright size without a full decode, and a fallback decoder. */
function loadImg(file: File): Promise<{ img: HTMLImageElement; release(): void } | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    const release = () => {
      img.onload = img.onerror = null;
      img.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
    img.onload = () => resolve({ img, release });
    img.onerror = () => {
      release();
      resolve(null);
    };
    img.decoding = "async";
    img.src = url;
  });
}

/**
 * Decodes a photo at its full resolution. "too-big" when it is over MAX_PIXELS (checked from the
 * image header first, so a huge photo is never fully decoded), "unreadable" when this browser can't
 * open it. A HEIC photo this browser can't show is read in a worker (openHeic), upright and no bigger
 * than the photo forms send.
 */
async function decode(file: File): Promise<Decoded | "unreadable" | "too-big"> {
  const probe = await loadImg(file);
  let probeKept = false;
  try {
    if (probe && probe.img.naturalWidth * probe.img.naturalHeight > MAX_PIXELS) return "too-big";
    if (typeof createImageBitmap === "function") {
      try {
        const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
        if (bitmap.width * bitmap.height > MAX_PIXELS) {
          bitmap.close();
          return "too-big";
        }
        if (bitmap.width > 0 && bitmap.height > 0) {
          return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
        }
        bitmap.close();
      } catch {
        // Fall back to the <img> decode below.
      }
    }
    if (!probe || !(probe.img.naturalWidth > 0) || !(probe.img.naturalHeight > 0)) {
      const heic = await openHeic(file).catch(() => null);
      return heic ? { source: heic, width: heic.width, height: heic.height, close: () => heic.close() } : "unreadable";
    }
    try {
      await probe.img.decode();
    } catch {
      return "unreadable";
    }
    probeKept = true;
    const { img, release } = probe;
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: release };
  } finally {
    if (probe && !probeKept) probe.release();
  }
}

function makeCanvas(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

/** Frees a canvas's pixels now (Safari keeps them until the element is collected otherwise). */
function freeCanvas(canvas: HTMLCanvasElement) {
  canvas.width = 0;
  canvas.height = 0;
}

function context(canvas: HTMLCanvasElement, readBack = false): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d", readBack ? { willReadFrequently: true } : undefined);
  if (!ctx) throw new Error("This browser can't draw photos");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  return ctx;
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not make the photo"))), "image/jpeg", quality);
  });
}

/** Draws `box` of the source into a new canvas of `width` by `height` on white (JPEG has no transparency). */
function drawPart(source: CanvasImageSource, box: Box, width: number, height: number, readBack = false) {
  const canvas = makeCanvas(width, height);
  const ctx = context(canvas, readBack);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, box.x, box.y, box.w, box.h, 0, 0, canvas.width, canvas.height);
  return { canvas, ctx };
}

/** A model the library has really loaded: on a failed download it still hands back an empty one. */
const loaded = (model: unknown) => !!(model as { executor?: unknown } | null | undefined)?.executor;

/** Races the detector against DETECT_LIMIT_MS. */
function withinLimit<T>(work: Promise<T>): Promise<T> {
  return new Promise<T>((done, fail) => {
    const timer = setTimeout(() => fail(new FinderStopped()), DETECT_LIMIT_MS);
    work.then(
      (v) => {
        clearTimeout(timer);
        done(v);
      },
      (e) => {
        clearTimeout(timer);
        fail(e);
      },
    );
  });
}

/** The detector stopped answering: the finder can't be used again on this page. */
class FinderStopped extends Error {
  constructor() {
    super("The photo finder stopped working");
  }
}

export function createFaceEngine(): FaceEngine {
  let human: Human | null = null;
  let loading: Promise<Human> | null = null;
  let disposed = false;
  let stopped = false;
  const thumbs = new Set<string>();
  // One photo at a time: the detector isn't re-entrant, and a phone holds one full decode at most.
  let queue: Promise<unknown> = Promise.resolve();
  function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  }

  function free(h: Human) {
    // Freeing is best effort, one step at a time (a model that never loaded can throw on dispose):
    // the page is done with the finder either way.
    for (const model of Object.values(h.models.models)) {
      try {
        model?.dispose();
      } catch {
        // Next model.
      }
    }
    try {
      h.models.reset();
      // Marks the library as fresh, so a later engine loads the models again instead of reusing
      // the ones disposed here.
      h.reset();
    } catch {
      // As above.
    }
  }

  async function start(): Promise<Human> {
    if (typeof WebAssembly !== "object") throw new Error("This browser can't run the photo finder (no WebAssembly)");
    const { Human: HumanClass } = await importHuman();
    const h = new HumanClass(structuredClone(FINDER_CONFIG));
    await h.load();
    const backend = String(h.tf?.getBackend?.() ?? "");
    const ready = backend === "wasm" && loaded(h.models.models.blazeface) && loaded(h.models.models.nanodet);
    if (!ready || disposed) {
      free(h);
      throw new Error(disposed ? "The photo finder was closed" : "This browser can't run the photo finder");
    }
    return h;
  }

  async function load(): Promise<void> {
    if (disposed) throw new Error("The photo finder was closed");
    if (human) return;
    if (!loading) {
      loading = start();
      loading.catch(() => {
        loading = null; // A later load() tries again.
      });
    }
    const h = await loading;
    if (disposed) throw new Error("The photo finder was closed");
    human = h;
  }

  async function thumbnail(source: CanvasImageSource, box: Box): Promise<string> {
    const { canvas } = drawPart(source, box, THUMB_EDGE, THUMB_EDGE);
    try {
      const url = URL.createObjectURL(await toJpeg(canvas, 0.85));
      if (disposed) URL.revokeObjectURL(url);
      else thumbs.add(url);
      return url;
    } finally {
      freeCanvas(canvas);
    }
  }

  /** How sharp a face is: its patch of the detection copy, at SHARP_PATCH pixels square, in grey. */
  function faceSharpness(copy: HTMLCanvasElement, faceOnCopy: Box): number {
    if (!(faceOnCopy.w >= 1) || !(faceOnCopy.h >= 1)) return 0;
    const { canvas, ctx } = drawPart(copy, faceOnCopy, SHARP_PATCH, SHARP_PATCH, true);
    try {
      return sharpness(toGrey(ctx.getImageData(0, 0, SHARP_PATCH, SHARP_PATCH).data), SHARP_PATCH);
    } finally {
      freeCanvas(canvas);
    }
  }

  async function analyzeNow(file: File, photo: number): Promise<PhotoResult> {
    if (disposed) throw new Error("The photo finder was closed");
    if (stopped) throw new FinderStopped();
    if (!human) await load();
    const h = human!;
    // The photo's key (no file name), so a photo chosen again after a reload is recognised.
    const key = await photoKey(file).catch(() => "");
    const result: PhotoResult = { photo, photoKey: key, width: 0, height: 0, faces: [], dogs: [], faceBoxes: [], persons: [], tooSmall: 0, tooClose: 0 };
    const decoded = await decode(file);
    if (decoded === "unreadable" || decoded === "too-big") return { ...result, error: decoded };
    const size: PhotoSize = { width: decoded.width, height: decoded.height };
    result.width = size.width;
    result.height = size.height;
    let copy: HTMLCanvasElement | null = null;
    try {
      await frame();
      // The detection copy: at most DETECT_EDGE on its long edge.
      const scale = Math.min(1, DETECT_EDGE / Math.max(size.width, size.height));
      const whole = { x: 0, y: 0, w: size.width, h: size.height };
      copy = drawPart(decoded.source, whole, size.width * scale, size.height * scale, true).canvas;
      const sx = copy.width / size.width;
      const sy = copy.height / size.height;
      await frame();
      if (disposed) throw new Error("The photo finder was closed");
      const found: Result = await withinLimit(h.detect(copy));
      if (disposed) throw new Error("The photo finder was closed");
      await frame();

      // Only boxes and scores leave the detector's result.
      const faces = (found.face ?? []).map((f) => ({
        box: fromDetector(f.box, sx, sy, size),
        score: f.boxScore || f.score || 0,
      })).filter((f) => f.box.w > 0 && f.box.h > 0);
      const objects = (found.object ?? []).map((o) => ({ label: o.label, score: o.score, box: fromDetector(o.box, sx, sy, size) }));
      const persons = objects.filter((o) => o.label === "person" && o.box.w > 0 && o.box.h > 0).map((o) => o.box);
      const dogs = keepBest(
        objects.filter((o) => o.label === "dog" && o.box.w > 0 && o.box.h > 0),
        DOG_OVERLAP,
      );
      // Every face and person box stays in page memory, so a re-cut keeps them all out (lib/familyPhotos/recut.ts).
      result.faceBoxes = faces.map((f) => f.box);
      result.persons = persons;

      const drawable: Omit<FoundFace, "id" | "thumb">[] = [];
      for (const face of faces) {
        const others = faces.filter((f) => f !== face).map((f) => f.box);
        const near = { faces: others, persons };
        const crop = faceCrop(face.box, size, near);
        if (!crop) {
          // Hidden from the grid: too small even on its own, or too close to someone else's head.
          if (hiddenReason(face.box, size, near) === "close") result.tooClose++;
          else result.tooSmall++;
          continue;
        }
        const onCopy = { x: face.box.x * sx, y: face.box.y * sy, w: face.box.w * sx, h: face.box.h * sy };
        const sharp = faceSharpness(copy, onCopy);
        drawable.push({
          photo,
          photoKey: key,
          box: face.box,
          score: face.score,
          sharpness: sharp,
          quality: faceQuality({ heightPx: face.box.h, sharpness: sharp, score: face.score }),
          crop,
        });
      }
      drawable.sort((a, b) => b.quality - a.quality);
      for (const [n, face] of drawable.entries()) {
        await frame();
        const thumb = await thumbnail(decoded.source, squareAround(face.box, 1.6, size));
        result.faces.push({ ...face, id: `${photo}-f${n}`, thumb });
      }

      const avoid = [...persons, ...faces.map((f) => f.box)];
      dogs.sort((a, b) => b.score - a.score);
      for (const [n, dog] of dogs.entries()) {
        await frame();
        const entry: FoundDog = {
          id: `${photo}-d${n}`,
          photo,
          photoKey: key,
          box: dog.box,
          score: dog.score,
          crop: dogCrop(dog.box, size, avoid),
          thumb: await thumbnail(decoded.source, squareAround(dog.box, 1.05, size)),
        };
        result.dogs.push(entry);
      }
      if (disposed) throw new Error("The photo finder was closed");
      return result;
    } catch (err) {
      if (disposed) throw new Error("The photo finder was closed");
      if (err instanceof FinderStopped) {
        // The detector may still hold this photo: nothing more goes to it on this page.
        stopped = true;
        for (const found of [...result.faces, ...result.dogs]) {
          URL.revokeObjectURL(found.thumb);
          thumbs.delete(found.thumb);
        }
        throw err;
      }
      // Something about this photo stopped the detector or the drawing: it counts as one the
      // browser couldn't open, and the visit goes on with the next photo.
      console.warn("Photo finder: a photo could not be looked at", err instanceof Error ? err.message : err);
      for (const found of [...result.faces, ...result.dogs]) {
        URL.revokeObjectURL(found.thumb);
        thumbs.delete(found.thumb);
      }
      return {
        photo,
        photoKey: key,
        width: size.width,
        height: size.height,
        faces: [],
        dogs: [],
        faceBoxes: [],
        persons: [],
        tooSmall: 0,
        tooClose: 0,
        error: "unreadable",
      };
    } finally {
      if (copy) freeCanvas(copy);
      decoded.close();
    }
  }

  async function cutNow(file: File, crop: Box): Promise<Blob> {
    if (disposed) throw new Error("The photo finder was closed");
    const decoded = await decode(file);
    if (decoded === "unreadable") throw new Error("This photo can't be opened in this browser");
    if (decoded === "too-big") throw new Error("This photo is too big");
    try {
      const x = Math.max(0, Math.round(crop.x));
      const y = Math.max(0, Math.round(crop.y));
      const w = Math.min(decoded.width, Math.round(crop.x + crop.w)) - x;
      const h = Math.min(decoded.height, Math.round(crop.y + crop.h)) - y;
      if (!(w > 0) || !(h > 0)) throw new Error("The part to cut is outside the photo");
      await frame();
      // At most CUT_EDGE on the long edge, but never shrunk below CROP_MIN on the short one (the
      // server refuses photos under that): a long thin crop keeps a longer edge.
      const scale = Math.min(1, Math.max(CUT_EDGE / Math.max(w, h), CROP_MIN / Math.min(w, h)));
      const { canvas } = drawPart(decoded.source, { x, y, w, h }, w * scale, h * scale);
      try {
        return await toJpeg(canvas, 0.9);
      } finally {
        freeCanvas(canvas);
      }
    } finally {
      decoded.close();
    }
  }

  function dispose() {
    disposed = true;
    for (const url of thumbs) URL.revokeObjectURL(url);
    thumbs.clear();
    if (human) free(human);
    human = null;
    loading = null;
  }

  return {
    load,
    analyze: (file, photo) => oneAtATime(() => analyzeNow(file, photo)),
    cut: (file, crop) => oneAtATime(() => cutNow(file, crop)),
    dispose,
  };
}
