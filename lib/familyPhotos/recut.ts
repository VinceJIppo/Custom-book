/**
 * The one re-cut a refused crop may get (pure, no browser APIs). When the photo checker refuses a
 * crop but says where it saw the main face or animal (a CropHint, in fractions of the crop that was
 * sent), a tighter crop of the tapped face (or dog) is cut and checked once more, with the same rules
 * as the first: never another face, never another person's head (people), never a person or face at
 * all (dogs). Nothing here compares faces: the hint only says where in the crop to look.
 */
import type { CardKind, CropHint } from "./contract";
import { boxArea, boxCentre, containsPoint, dogCrop, iou, tightFaceCrop, type NearbyPeople, type PhotoSize } from "./crops";
import type { Box } from "./types";

/** A person hint must overlap the tapped face this much (or hold its centre) to be about that face. */
export const RECUT_FACE_IOU = 0.3;
/** A dog hint must overlap the tapped dog this much. */
export const RECUT_DOG_IOU = 0.3;
/** A re-cut is worth a check only when it is at most this share of the old crop's area. */
export const RECUT_MAX_SHARE = 0.8;

const unit = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** The hint (fractions of the crop that was sent) in photo pixels: the cut is a uniform scale, so fractions map straight back. */
export function toPhotoBox(hint: CropHint, crop: Box): Box {
  const left = unit(hint.left);
  const top = unit(hint.top);
  const right = unit(hint.left + hint.width);
  const bottom = unit(hint.top + hint.height);
  return {
    x: crop.x + left * crop.w,
    y: crop.y + top * crop.h,
    w: Math.max(0, right - left) * crop.w,
    h: Math.max(0, bottom - top) * crop.h,
  };
}

const sameBox = (a: Box, b: Box) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/** Every other face (removed by value, not by reference) and every person box of the target's photo. */
export function nearFor(result: { faceBoxes: Box[]; persons: Box[] }, target: Box): NearbyPeople {
  return { faces: result.faceBoxes.filter((f) => !sameBox(f, target)), persons: [...result.persons] };
}

/**
 * The one re-cut a crop suggestion gets, or null.
 * person: only when the hint overlaps the tapped face (iou >= 0.3, or the hint holds its centre); tightFaceCrop around the tapped face.
 * dog: only when iou(hint, dog box) >= 0.3; dogCrop(hint box, photo, [...near.persons, ...near.faces]).
 * Null unless the new box is at most 0.8 of the old crop's area.
 */
export function recutBox(kind: CardKind, target: Box, crop: Box, hint: CropHint, photo: PhotoSize, near: NearbyPeople): Box | null {
  const seen = toPhotoBox(hint, crop);
  if (!(seen.w > 0) || !(seen.h > 0)) return null;
  let box: Box | null;
  if (kind === "person") {
    if (iou(seen, target) < RECUT_FACE_IOU && !containsPoint(seen, boxCentre(target))) return null;
    box = tightFaceCrop(target, photo, near);
  } else {
    if (iou(seen, target) < RECUT_DOG_IOU) return null;
    box = dogCrop(seen, photo, [...near.persons, ...near.faces]);
  }
  return box && boxArea(box) <= RECUT_MAX_SHARE * boxArea(crop) ? box : null;
}
