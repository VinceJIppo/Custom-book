/**
 * Where to cut each found face and dog (pure, no browser APIs), in the photo's own pixels.
 *
 * People: a head-and-shoulders square (the same shape as components/PhotoCropper.tsx
 * headAndShoulders) that never holds anyone else's head. Dogs: the dog with a little room around it
 * and no person or face in it at all, because the pet photo check refuses even a hand.
 *
 * Every returned crop is at least CROP_MIN pixels on its short side at the photo's own resolution
 * (photos are never enlarged). When no such crop exists the answer is null.
 */
import { CROP_MIN, CUT_EDGE, type Box } from "./types";

/** The photo's size after its EXIF rotation, in its own pixels. */
export interface PhotoSize {
  width: number;
  height: number;
}

/** A person crop is a square this many face heights on a side... */
export const FACE_SIDE = 2.8;
/** ...shrunk step by step down to this many when someone is close by... */
export const FACE_SIDE_MIN = 2.0;
/**
 * ...or, for a small face whose 2.8 square is under CROP_MIN, widened up to this many to reach CROP_MIN
 * (placed with the same forbidden regions). The floor is a face 86 px tall: 6 x 86 = 516.
 */
export const FACE_SIDE_WIDE = 6.0;
/** The square's centre sits this many face heights below the face centre (room for shoulders). */
export const FACE_DROP = 0.35;
/** Every crop keeps the whole face plus this share of its size on each side. */
export const FACE_MARGIN = 0.08;
/** Other faces are kept out with this much room around them (1.15 = 7.5% each side). */
export const OTHER_FACE_PAD = 1.15;
/** The top share of a person box: their head, when the face finder missed it. */
export const HEAD_ZONE = 0.3;
/** A dog crop starts from the dog box grown this much around its centre. */
export const DOG_PAD = 1.15;
/** A dog crop keeps at least this share of the dog box. */
export const DOG_KEEP = 0.7;

// ---------------------------------------------------------------- box helpers

export const boxRight = (b: Box) => b.x + b.w;
export const boxBottom = (b: Box) => b.y + b.h;
export const boxArea = (b: Box) => Math.max(0, b.w) * Math.max(0, b.h);
export const boxCentre = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/** The shared part of two boxes, or null when they share no area (touching edges share none). */
export function intersection(a: Box, b: Box): Box | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const r = Math.min(boxRight(a), boxRight(b));
  const btm = Math.min(boxBottom(a), boxBottom(b));
  return r > x && btm > y ? { x, y, w: r - x, h: btm - y } : null;
}

/** True when two boxes share some area. Boxes that only touch along an edge do not. */
export function intersects(a: Box, b: Box): boolean {
  return a.x < boxRight(b) && b.x < boxRight(a) && a.y < boxBottom(b) && b.y < boxBottom(a);
}

/** The area two boxes share. */
export function overlapArea(a: Box, b: Box): number {
  const i = intersection(a, b);
  return i ? boxArea(i) : 0;
}

/** How much two boxes overlap: the area they share over the area either covers (0 to 1). */
export function overlapRatio(a: Box, b: Box): number {
  const shared = overlapArea(a, b);
  const either = boxArea(a) + boxArea(b) - shared;
  return either > 0 ? shared / either : 0;
}

/** Intersection over union of two boxes, 0 to 1 (the same measure as overlapRatio). */
export function iou(a: Box, b: Box): number {
  return overlapRatio(a, b);
}

/**
 * The same thing found twice: of boxes overlapping more than `limit` (overlapRatio), only the best
 * scored is kept. Best first.
 */
export function keepBest<T extends { box: Box; score: number }>(items: T[], limit: number): T[] {
  const kept: T[] = [];
  for (const item of [...items].sort((a, b) => b.score - a.score)) {
    if (kept.every((k) => overlapRatio(k.box, item.box) <= limit)) kept.push(item);
  }
  return kept;
}

/** A crop's short side once it is cut (the cut shrinks the long edge to CUT_EDGE). */
export function cutShortSide(b: Box): number {
  return Math.min(b.w, b.h) * Math.min(1, CUT_EDGE / Math.max(b.w, b.h));
}

/** True when the point is inside the box or on its edge. */
export function containsPoint(b: Box, p: { x: number; y: number }): boolean {
  return p.x >= b.x && p.x <= boxRight(b) && p.y >= b.y && p.y <= boxBottom(b);
}

/** True when `inner` lies wholly inside `outer` (edges may touch). */
export function containsBox(outer: Box, inner: Box): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    boxRight(inner) <= boxRight(outer) &&
    boxBottom(inner) <= boxBottom(outer)
  );
}

/** The box grown (factor above 1) or shrunk around its own centre. */
export function scaleBox(b: Box, factor: number): Box {
  const w = b.w * factor;
  const h = b.h * factor;
  return { x: b.x + b.w / 2 - w / 2, y: b.y + b.h / 2 - h / 2, w, h };
}

/** The part of the box inside the photo (zero width or height when none of it is). */
export function clipBox(b: Box, photo: PhotoSize): Box {
  const x = Math.min(Math.max(b.x, 0), photo.width);
  const y = Math.min(Math.max(b.y, 0), photo.height);
  const r = Math.min(Math.max(boxRight(b), 0), photo.width);
  const btm = Math.min(Math.max(boxBottom(b), 0), photo.height);
  return { x, y, w: Math.max(0, r - x), h: Math.max(0, btm - y) };
}

/** The box slid inside the photo, keeping its size where it fits and cut to the photo where it doesn't. */
export function clampBox(b: Box, photo: PhotoSize): Box {
  const w = Math.min(b.w, photo.width);
  const h = Math.min(b.h, photo.height);
  const x = Math.min(Math.max(b.x, 0), photo.width - w);
  const y = Math.min(Math.max(b.y, 0), photo.height - h);
  return { x, y, w, h };
}

/** The box grown around its centre and kept inside the photo (PhotoCropper's padBox, in pixels). */
export function padBox(b: Box, factor: number, photo: PhotoSize): Box {
  return clampBox(scaleBox(b, factor), photo);
}

/** A square around the box (its longer side times `factor`), kept inside the photo: for thumbnails. */
export function squareAround(b: Box, factor: number, photo: PhotoSize): Box {
  const side = Math.max(b.w, b.h) * factor;
  const c = boxCentre(b);
  return clampBox({ x: c.x - side / 2, y: c.y - side / 2, w: side, h: side }, photo);
}

/** The top of a person box, where their head is (forbidden in other people's crops). */
export function headZone(person: Box): Box {
  return { x: person.x, y: person.y, w: person.w, h: person.h * HEAD_ZONE };
}

/**
 * A detector box ([x, y, w, h] in the detection copy's pixels) in the photo's own pixels, cut to the
 * photo. `sx` and `sy` are the copy's size divided by the photo's (at most 1).
 */
export function fromDetector(
  box: readonly [number, number, number, number],
  sx: number,
  sy: number,
  photo: PhotoSize,
): Box {
  return clipBox({ x: box[0] / sx, y: box[1] / sy, w: box[2] / sx, h: box[3] / sy }, photo);
}

/** Whole pixels: grown outward to the nearest pixel, then cut to the photo. */
function wholePixels(b: Box, photo: PhotoSize): Box {
  const x = Math.floor(b.x);
  const y = Math.floor(b.y);
  return clipBox({ x, y, w: Math.ceil(boxRight(b)) - x, h: Math.ceil(boxBottom(b)) - y }, photo);
}

// ---------------------------------------------------------------- people

/** Faces and person boxes found in the same photo, besides the face being cut. */
export interface NearbyPeople {
  /** Every other face in the photo. */
  faces: Box[];
  /** Every person box in the photo (the object finder's "person"), including the face's own. */
  persons: Box[];
}

/**
 * What a crop for `face` must never hold: every other face (with room around it), and the head zone
 * of every person box that is not this face's own (its box does not hold the face's centre).
 */
export function forbiddenFor(face: Box, near: NearbyPeople): Box[] {
  const c = boxCentre(face);
  return [
    ...near.faces.filter((f) => f !== face).map((f) => scaleBox(f, OTHER_FACE_PAD)),
    ...near.persons.filter((p) => !containsPoint(p, c)).map(headZone),
  ];
}

/**
 * The best whole-pixel position for a crop of `side` (cut to the photo where it is bigger) that
 * holds `keep` and no forbidden region: the one closest to `ideal` (the crop's wished-for centre).
 * Null when every position holds something forbidden.
 */
function placeSquare(
  side: number,
  keep: Box,
  photo: PhotoSize,
  forbidden: Box[],
  ideal: { x: number; y: number },
): Box | null {
  const w = Math.min(side, photo.width);
  const h = Math.min(side, photo.height);
  // Top-left corners that keep the crop inside the photo and around `keep`.
  const xLo = Math.max(0, Math.ceil(boxRight(keep)) - w);
  const xHi = Math.min(photo.width - w, Math.floor(keep.x));
  const yLo = Math.max(0, Math.ceil(boxBottom(keep)) - h);
  const yHi = Math.min(photo.height - h, Math.floor(keep.y));
  if (xLo > xHi || yLo > yHi) return null;
  // Only regions some position could reach matter.
  const reach = { x: xLo, y: yLo, w: xHi + w - xLo, h: yHi + h - yLo };
  const near = forbidden.filter((r) => intersects(r, reach));
  const ix = ideal.x - w / 2;
  const iy = ideal.y - h / 2;
  const clampX = (v: number) => Math.min(Math.max(v, xLo), xHi);
  const clampY = (v: number) => Math.min(Math.max(v, yLo), yHi);
  // The closest allowed corner is the wished-for one, or lies against an edge of the allowed range
  // or of a forbidden region: try each such x with each such y.
  const xs = new Set([clampX(Math.round(ix)), xLo, xHi]);
  const ys = new Set([clampY(Math.round(iy)), yLo, yHi]);
  for (const r of near) {
    for (const x of [Math.floor(r.x) - w, Math.ceil(boxRight(r))]) if (x >= xLo && x <= xHi) xs.add(x);
    for (const y of [Math.floor(r.y) - h, Math.ceil(boxBottom(r))]) if (y >= yLo && y <= yHi) ys.add(y);
  }
  let best: Box | null = null;
  let bestDistance = Infinity;
  for (const x of xs) {
    for (const y of ys) {
      const distance = (x - ix) ** 2 + (y - iy) ** 2;
      if (distance >= bestDistance) continue;
      const crop = { x, y, w, h };
      if (near.some((r) => intersects(crop, r))) continue;
      best = crop;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * The head-and-shoulders photo to cut for one face, or null when none is big enough.
 *
 * A square of 2.8 face heights, centred on the face and a little below it. When something forbidden
 * (another face, or the head of a person whose face was missed) is in the way, the square slides
 * away from it, then shrinks step by step down to 2.0 face heights, always keeping the whole face
 * plus an 8% margin. A small face whose 2.8 square is under CROP_MIN widens just enough to reach
 * CROP_MIN, up to 6 face heights (FACE_SIDE_WIDE), placed with the same forbidden regions. The crop
 * stays inside the photo, and it counts only when its short side is at least CROP_MIN pixels.
 */
export function faceCrop(face: Box, photo: PhotoSize, near: NearbyPeople): Box | null {
  const at = facePlacement(face, photo, near);
  if (!at) return null;
  const fh = face.h;
  if (FACE_SIDE * fh < CROP_MIN) {
    // A small face: widen just enough to reach the floor, if that stays within 6 face heights.
    if (CROP_MIN > FACE_SIDE_WIDE * fh || !at.bigEnough(CROP_MIN)) return null;
    return at.place(CROP_MIN);
  }
  for (let step = 0; step <= Math.round((FACE_SIDE - FACE_SIDE_MIN) * 10); step++) {
    const side = Math.floor((FACE_SIDE - step / 10) * fh);
    if (!at.bigEnough(side)) return null;
    const crop = at.place(side);
    if (crop) return crop;
  }
  return null;
}

/**
 * What faceCrop and tightFaceCrop share: the face plus its margin (which every crop holds), the
 * forbidden regions, and the wished-for centre. Null when no crop can exist (a bad box, or something
 * forbidden right against the face).
 */
function facePlacement(face: Box, photo: PhotoSize, near: NearbyPeople) {
  const fh = face.h;
  if (!(fh > 0) || !(face.w > 0) || !(photo.width > 0) || !(photo.height > 0)) return null;
  const keep = wholePixels(scaleBox(face, 1 + 2 * FACE_MARGIN), photo);
  if (keep.w <= 0 || keep.h <= 0) return null;
  const forbidden = forbiddenFor(face, near);
  // Something forbidden right against the face: no crop can leave it out.
  if (forbidden.some((r) => intersects(r, keep))) return null;
  const c = boxCentre(face);
  const ideal = { x: c.x, y: c.y + FACE_DROP * fh };
  return {
    bigEnough: (side: number) => Math.min(side, photo.width, photo.height) >= CROP_MIN,
    place: (side: number) => placeSquare(side, keep, photo, forbidden, ideal),
  };
}

/**
 * The tightest head-and-shoulders crop: a square of FACE_SIDE_MIN face heights (or CROP_MIN when that is
 * bigger and within FACE_SIDE_WIDE face heights), placed as faceCrop places its squares, with the same
 * forbidden regions. Null when none fits.
 */
export function tightFaceCrop(face: Box, photo: PhotoSize, near: NearbyPeople): Box | null {
  const at = facePlacement(face, photo, near);
  if (!at) return null;
  let side = Math.floor(FACE_SIDE_MIN * face.h);
  if (side < CROP_MIN) {
    if (CROP_MIN > FACE_SIDE_WIDE * face.h) return null;
    side = CROP_MIN;
  }
  return at.bigEnough(side) ? at.place(side) : null;
}

/**
 * Why a face has no crop (it is hidden from the grid): null when faceCrop gives one; "small" when
 * even on its own (nobody else in the photo) it would have none; otherwise "close" (a crop exists on
 * its own, but other people's heads block every placement).
 */
export function hiddenReason(face: Box, photo: PhotoSize, near: NearbyPeople): "small" | "close" | null {
  if (faceCrop(face, photo, near)) return null;
  return faceCrop(face, photo, { faces: [], persons: [] }) ? "close" : "small";
}

// ---------------------------------------------------------------- dogs

/**
 * A long thin crop (a dog stretched out) would fall under CROP_MIN on its short side once the cut
 * shrinks its long edge to CUT_EDGE: it is made taller (or wider) to fit, grown evenly or only one
 * way, whichever stays clear of everything in `avoid`. Null when it can't be.
 */
function fitForCut(crop: Box, photo: PhotoSize, avoid: Box[]): Box | null {
  if (cutShortSide(crop) >= CROP_MIN) return crop;
  const wide = crop.w >= crop.h;
  const need = Math.ceil((Math.max(crop.w, crop.h) * CROP_MIN) / CUT_EDGE);
  const room = wide ? photo.height : photo.width;
  if (need > room) return null;
  const at = wide ? crop.y : crop.x;
  const grow = need - (wide ? crop.h : crop.w);
  for (const from of [at - Math.floor(grow / 2), at - grow, at]) {
    const start = Math.min(Math.max(from, 0), room - need);
    const box = wide ? { ...crop, y: start, h: need } : { ...crop, x: start, w: need };
    if (cutShortSide(box) >= CROP_MIN && !avoid.some((o) => intersects(box, o))) return box;
  }
  return null;
}

/**
 * The photo to cut for one dog, or null when none is big enough.
 *
 * Starts from the dog box grown 1.15 (kept inside the photo). It may not share any area with a
 * person box or a face box (`avoid`): it shrinks to leave them out, keeping at least 70% of the dog
 * box, and counts only when its short side is at least CROP_MIN pixels, also once cut (fitForCut).
 * Of the crops that qualify, the one keeping the most dog wins (then the biggest).
 */
export function dogCrop(dog: Box, photo: PhotoSize, avoid: Box[]): Box | null {
  if (!(dog.w > 0) || !(dog.h > 0) || !(photo.width > 0) || !(photo.height > 0)) return null;
  const start = wholePixels(padBox(dog, DOG_PAD, photo), photo);
  const dogIn = clipBox(dog, photo);
  const dogArea = boxArea(dogIn);
  if (dogArea <= 0 || Math.min(start.w, start.h) < CROP_MIN) return null;
  const need = DOG_KEEP * dogArea;
  const near = avoid.filter((r) => intersects(r, start));
  const sr = boxRight(start);
  const sb = boxBottom(start);
  // Each side of the crop sits on the starting box's edge or just clear of something to avoid.
  const uniq = (values: number[]) => [...new Set(values)];
  const lefts = uniq([start.x, ...near.map((r) => Math.ceil(boxRight(r)))].filter((v) => v >= start.x && v < sr));
  const rights = uniq([sr, ...near.map((r) => Math.floor(r.x))].filter((v) => v > start.x && v <= sr));
  const tops = uniq([start.y, ...near.map((r) => Math.ceil(boxBottom(r)))].filter((v) => v >= start.y && v < sb));
  const bottoms = uniq([sb, ...near.map((r) => Math.floor(r.y))].filter((v) => v > start.y && v <= sb));

  let best: Box | null = null;
  let bestKept = -1;
  for (const l of lefts) {
    for (const r of rights) {
      if (r - l < CROP_MIN) continue;
      const keptW = Math.min(r, boxRight(dogIn)) - Math.max(l, dogIn.x);
      if (keptW * dogIn.h < need) continue;
      for (const t of tops) {
        for (const b of bottoms) {
          if (b - t < CROP_MIN) continue;
          const crop = { x: l, y: t, w: r - l, h: b - t };
          if (overlapArea(crop, dogIn) < need) continue;
          if (near.some((o) => intersects(crop, o))) continue;
          const fitted = fitForCut(crop, photo, avoid);
          if (!fitted) continue;
          const kept = overlapArea(fitted, dogIn);
          if (best && (kept < bestKept || (kept === bestKept && boxArea(fitted) <= boxArea(best)))) continue;
          best = fitted;
          bestKept = kept;
        }
      }
    }
  }
  return best;
}
