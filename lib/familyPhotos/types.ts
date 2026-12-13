/**
 * The family photo sorter (admin-only first phase): a parent picks a set of family photos, the
 * browser finds the faces and dogs in them (nothing leaves the device while it looks), and the parent
 * taps who is who. Only the photos cut out for the people and dogs they add are sent, through the
 * same path as the "Add family members" page (lib/children/family.ts saveFamily), so every photo
 * check, permission box and money limit stays as it is.
 *
 * This file is the contract between the finder (components/familyPhotos/engine.ts, which runs the
 * detector) and the screen (components/familyPhotos/FamilyPhotos.tsx). Plain types only.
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
   * when no such cut exists: the face is too small to draw from (hidden from the grid).
   */
  crop: Box | null;
  /** A small square picture of the face for the grid (an object URL the screen revokes when done). */
  thumb: string;
}

/** A dog the finder found in one photo. */
export interface FoundDog {
  id: string;
  photo: number;
  box: Box;
  score: number;
  /** The dog's photo, with no person or face in it, at least CROP_MIN on its short side; null when none fits. */
  crop: Box | null;
  thumb: string;
}

/** What the finder found in one photo. */
export interface PhotoResult {
  photo: number;
  /** The photo's size after rotation, in its own pixels. */
  width: number;
  height: number;
  faces: FoundFace[];
  dogs: FoundDog[];
  /** Faces found but too small to draw from (no crop): counted for the "too small" note, never shown. */
  tooSmall: number;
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
