/**
 * The family photo sorter (every signed-in parent): a parent picks a set of family photos, the browser finds
 * the faces and dogs in them (nothing leaves the device while it looks), and the parent taps who is
 * who. Only the photos cut out for the people and dogs they add are sent: each crop is checked as the
 * parent goes (lib/familyPhotos/service.ts checkFamilyCrop, through components/familyPhotos/checkQueue.ts),
 * and the people are made from the checked crops (lib/familyPhotos/service.ts makeFamilyFromPhotos).
 *
 * This file is the contract between the finder (components/familyPhotos/engine.ts, which runs the
 * detector) and the screen (components/familyPhotos/FamilyPhotos.tsx). Plain types only. The sorter's
 * own state, the server's answers and the draft are in lib/familyPhotos/contract.ts.
 */

/** A rectangle in the photo's own pixels, after its EXIF rotation is applied (x, y: top left). */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A face the finder found in one photo. */
export interface FoundFace {
  /** Unique in this visit: `${photo}-f${n}`. */
  id: string;
  /** Which photo it is in (the index of the File the parent picked). */
  photo: number;
  /** The photo's key (lib/familyPhotos/photoKey.ts), so a photo chosen again after a reload is recognised; "" when unknown. */
  photoKey: string;
  box: Box;
  /** The detector's own confidence, 0 to 1. */
  score: number;
  /** How sharp the face is, 0 to 1 (variance of the Laplacian, normalized). */
  sharpness: number;
  /** Best first in the grid: 0.5 × size (face height / 400, at most 1) + 0.3 × sharpness + 0.2 × score. */
  quality: number;
  /**
   * The head-and-shoulders photo that would be cut for this face (lib/familyPhotos/crops.ts): at least
   * CROP_MIN pixels on its short side at the photo's own resolution, with no other face in it. Null
   * when no such cut exists: the face is too small to draw from, or too close to someone else's head
   * (hidden from the grid, and counted in PhotoResult.tooSmall or tooClose).
   */
  crop: Box | null;
  /** A small square picture of the face for the grid (an object URL the screen revokes when done). */
  thumb: string;
}

/** A dog the finder found in one photo. */
export interface FoundDog {
  id: string;
  photo: number;
  /** As FoundFace.photoKey. */
  photoKey: string;
  box: Box;
  score: number;
  /** The dog's photo, with no person or face in it, at least CROP_MIN on its short side; null when none fits. */
  crop: Box | null;
  thumb: string;
}

/** What the finder found in one photo. */
export interface PhotoResult {
  photo: number;
  /** The photo's key (lib/familyPhotos/photoKey.ts); "" when this browser couldn't make one. */
  photoKey: string;
  /** The photo's size after rotation, in its own pixels. */
  width: number;
  height: number;
  faces: FoundFace[];
  dogs: FoundDog[];
  /**
   * Every face the detector found in the photo, drawable or not, in photo pixels (a re-cut keeps
   * them all out: lib/familyPhotos/recut.ts nearFor). Kept in page memory only; [] on error.
   */
  faceBoxes: Box[];
  /** Every person box the detector found, in photo pixels. Page memory only; [] on error. */
  persons: Box[];
  /** Faces with no crop even on their own (lib/familyPhotos/crops.ts hiddenReason "small"): counted for the "too small" note, never shown. */
  tooSmall: number;
  /** Faces with no crop only because other people's heads are too close ("close"): counted for the "too close" note, never shown. */
  tooClose: number;
  /** The photo couldn't be opened in this browser (a HEIC it can't read, a broken file) or is too big (over 50 megapixels). */
  error?: "unreadable" | "too-big";
}

/** The finder: loads the detector once, looks at photos one at a time, and cuts the chosen photos. */
export interface FaceEngine {
  /** Loads the detector and its model files (served from this site only). Throws when this browser can't run it. */
  load(): Promise<void>;
  /** Finds the faces and dogs in one photo. Never throws for a bad photo: it says so in `error`. */
  analyze(file: File, photo: number): Promise<PhotoResult>;
  /**
   * Cuts `crop` out of the photo at its own resolution as a JPEG of at most CUT_EDGE pixels on its
   * long edge (never enlarged), unless that would take its short side under CROP_MIN.
   */
  cut(file: File, crop: Box): Promise<Blob>;
  /** Frees the detector and every thumbnail URL it made. */
  dispose(): void;
}

/** A cut photo is at least this many pixels on its short side (the character drawing's photo floor). */
export const CROP_MIN = 512;
/** A cut photo is at most this many pixels on its long edge. */
export const CUT_EDGE = 1600;
/** The most photos one visit looks at. */
export const MAX_SORT_PHOTOS = 30;
/** Where the finder's files are served from (scripts/family-photo-assets.mjs copies them there). */
export const FINDER_BASE = "/family-finder/v1";
