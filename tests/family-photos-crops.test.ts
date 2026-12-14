import { describe, expect, it } from "vitest";
import {
  boxArea,
  clampBox,
  containsBox,
  cutShortSide,
  dogCrop,
  FACE_SIDE_WIDE,
  faceCrop,
  forbiddenFor,
  fromDetector,
  headZone,
  hiddenReason,
  intersects,
  iou,
  keepBest,
  overlapArea,
  overlapRatio,
  padBox,
  scaleBox,
  squareAround,
  tightFaceCrop,
  type NearbyPeople,
  type PhotoSize,
} from "@/lib/familyPhotos/crops";
import { faceQuality, laplacianVariance, SHARP_FULL, sharpness, toGrey } from "@/lib/familyPhotos/quality";
import { CROP_MIN, CUT_EDGE, type Box } from "@/lib/familyPhotos/types";

const photo: PhotoSize = { width: 2400, height: 1600 };
const nobody: NearbyPeople = { faces: [], persons: [] };
const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });
const shortSide = (b: Box) => Math.min(b.w, b.h);
/** The face plus its 8% margin on each side: every crop must hold it. */
const keepOf = (face: Box) => scaleBox(face, 1.16);

function expectClose(got: Box, want: Box) {
  for (const k of ["x", "y", "w", "h"] as const) expect(got[k]).toBeCloseTo(want[k], 6);
}

/** Checks every rule a returned person crop must keep. */
function expectGoodFaceCrop(crop: Box | null, face: Box, size: PhotoSize, near: NearbyPeople) {
  expect(crop).not.toBeNull();
  const c = crop!;
  for (const v of [c.x, c.y, c.w, c.h]) expect(Number.isInteger(v)).toBe(true);
  expect(containsBox({ x: 0, y: 0, w: size.width, h: size.height }, c)).toBe(true);
  expect(shortSide(c)).toBeGreaterThanOrEqual(CROP_MIN);
  const keep = keepOf(face);
  const keepInPhoto = {
    x: Math.max(0, keep.x),
    y: Math.max(0, keep.y),
    w: Math.min(size.width, keep.x + keep.w) - Math.max(0, keep.x),
    h: Math.min(size.height, keep.y + keep.h) - Math.max(0, keep.y),
  };
  expect(containsBox(c, keepInPhoto)).toBe(true);
  for (const r of forbiddenFor(face, near)) expect(intersects(c, r)).toBe(false);
}

/** A small seeded random number generator, so the scenes are the same on every run. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("box helpers", () => {
  it("tells overlapping boxes from boxes that only touch", () => {
    expect(intersects(box(0, 0, 10, 10), box(5, 5, 10, 10))).toBe(true);
    expect(intersects(box(0, 0, 10, 10), box(10, 0, 10, 10))).toBe(false);
    expect(intersects(box(0, 0, 10, 10), box(0, 10, 10, 10))).toBe(false);
    expect(overlapArea(box(0, 0, 10, 10), box(5, 5, 10, 10))).toBe(25);
    expect(overlapArea(box(0, 0, 10, 10), box(20, 20, 5, 5))).toBe(0);
  });

  it("grows a box around its centre and keeps a padded box inside the photo", () => {
    expect(scaleBox(box(100, 100, 100, 200), 1.5)).toEqual(box(75, 50, 150, 300));
    expectClose(padBox(box(0, 0, 200, 200), 1.15, photo), box(0, 0, 230, 230));
    const big = padBox(box(0, 0, 2400, 1600), 1.15, photo);
    expect(big).toEqual(box(0, 0, 2400, 1600));
  });

  it("slides a box inside the photo, cutting it only where it is bigger than the photo", () => {
    expect(clampBox(box(-50, 1500, 300, 300), photo)).toEqual(box(0, 1300, 300, 300));
    expect(clampBox(box(100, -10, 300, 2000), photo)).toEqual(box(100, 0, 300, 1600));
  });

  it("puts a person's head zone in the top 30% of their box", () => {
    expect(headZone(box(100, 200, 300, 1000))).toEqual(box(100, 200, 300, 300));
  });

  it("maps a detector box from the detection copy back to the photo's own pixels", () => {
    // A 4000 x 3000 photo looked at as a 2048 x 1536 copy.
    const size = { width: 4000, height: 3000 };
    const sx = 2048 / 4000;
    const sy = 1536 / 3000;
    expectClose(fromDetector([1024, 768, 256, 128], sx, sy, size), box(2000, 1500, 500, 250));
    // Boxes that stick out of the copy are cut to the photo.
    expectClose(fromDetector([-10, 1500, 100, 100], sx, sy, size), box(0, 1500 / sy, 90 / sx, 3000 - 1500 / sy));
  });

  it("makes a square thumbnail box around a face, inside the photo", () => {
    const t = squareAround(box(1000, 500, 300, 400), 1.6, photo);
    expect(t.w).toBe(640);
    expect(t.h).toBe(640);
    expect(t.x + t.w / 2).toBe(1150);
    expect(t.y + t.h / 2).toBe(700);
    const edge = squareAround(box(2300, 1500, 100, 100), 1.6, photo);
    expect(containsBox(box(0, 0, 2400, 1600), edge)).toBe(true);
    expect(edge.w).toBe(160);
  });
});

describe("person crops", () => {
  it("cuts a head-and-shoulders square of 2.8 face heights, centred a little below the face", () => {
    const face = box(1000, 400, 400, 400);
    const crop = faceCrop(face, photo, nobody);
    expectGoodFaceCrop(crop, face, photo, nobody);
    // 2.8 x 400 = 1120; centre (1200, 600 + 0.35 x 400 = 740).
    expect(crop).toEqual(box(640, 180, 1120, 1120));
  });

  it("is exactly at the floor for a face 183 px tall, and widens a 182 px face to the floor", () => {
    const at = faceCrop(box(1000, 600, 183, 183), photo, nobody);
    expect(at?.w).toBe(512);
    expect(at?.h).toBe(512);
    // 2.8 x 182 = 509.6 is under the floor: widen to 512 (at most 3.6 x 182 = 655).
    const widened = faceCrop(box(1000, 600, 182, 182), photo, nobody);
    expect(widened?.w).toBe(CROP_MIN);
    expectGoodFaceCrop(widened, box(1000, 600, 182, 182), photo, nobody);
  });

  it("widens a face of 86 px (6 x 86 = 516) to exactly a 512 square, but not one of 85 px (510): too small gives null", () => {
    expect(FACE_SIDE_WIDE).toBe(6);
    const f86 = box(1000, 600, 86, 86);
    const widened = faceCrop(f86, photo, nobody);
    expectGoodFaceCrop(widened, f86, photo, nobody);
    expect(widened).toMatchObject({ w: CROP_MIN, h: CROP_MIN });
    expect(faceCrop(box(1000, 600, 85, 85), photo, nobody)).toBeNull();
    expect(faceCrop(box(1000, 600, 40, 40), photo, nobody)).toBeNull();
    // The 2.8 rule is unchanged for a face big enough: 2.8 x 300 = 840.
    expect(faceCrop(box(1000, 400, 300, 300), photo, nobody)?.w).toBe(840);
  });

  it("widens a small face only when nothing forbidden is near", () => {
    const face = box(1000, 600, 100, 100);
    // Faces 250 px away on both sides: no 512 square around this face can leave them out.
    const near = { faces: [box(750, 600, 100, 100), box(1250, 600, 100, 100)], persons: [] };
    expect(faceCrop(face, photo, near)).toBeNull();
    // Far away, it doesn't matter.
    const far = { faces: [box(2000, 600, 100, 100)], persons: [] };
    expectGoodFaceCrop(faceCrop(face, photo, far), face, photo, far);
    // Another person's head zone (their face not found) counts too.
    const stranger = { faces: [], persons: [box(1150, 450, 300, 1000)] };
    const crop = faceCrop(face, photo, stranger);
    expectGoodFaceCrop(crop, face, photo, stranger);
    expect(intersects(crop!, headZone(stranger.persons[0]))).toBe(false);
  });

  it("says why a face is hidden: too small on its own, or too close to someone else's head", () => {
    expect(hiddenReason(box(1000, 600, 85, 85), photo, nobody)).toBe("small");
    const face = box(1000, 600, 120, 120);
    expect(hiddenReason(face, photo, nobody)).toBeNull();
    const boxedIn = { faces: [box(800, 600, 120, 120), box(1200, 600, 120, 120)], persons: [] };
    expect(faceCrop(face, photo, boxedIn)).toBeNull();
    expect(hiddenReason(face, photo, boxedIn)).toBe("close");
    // Neighbours' head zones (faces not found) box it in the same way.
    const heads = { faces: [], persons: [box(780, 560, 160, 800), box(1180, 560, 160, 800)] };
    expect(hiddenReason(face, photo, heads)).toBe("close");
    // Too small is too small, whoever is near.
    expect(hiddenReason(box(1000, 600, 85, 85), photo, boxedIn)).toBe("small");
  });

  it("slides away from another face before shrinking", () => {
    const face = box(800, 500, 300, 300);
    // The ideal square (side 840, x 530 to 1370) reaches into the neighbour's padded face (from 1277.5).
    const near = { faces: [box(1300, 500, 300, 300)], persons: [] };
    const crop = faceCrop(face, photo, near);
    expectGoodFaceCrop(crop, face, photo, near);
    expect(crop!.w).toBe(840); // still 2.8 face heights
    expect(crop!.x + crop!.w).toBeLessThanOrEqual(1300 - 300 * 0.075);
  });

  it("shrinks (down to 2.0 face heights) when sliding is not enough", () => {
    const face = box(1000, 500, 300, 300);
    // Faces 550 px away on both sides leave a gap of 754 px (773 to 1527) once padded: no 840
    // square fits, so it shrinks in steps of 0.1 face heights to 2.5 x 300 = 750.
    const near = { faces: [box(450, 500, 300, 300), box(1550, 500, 300, 300)], persons: [] };
    const crop = faceCrop(face, photo, near);
    expectGoodFaceCrop(crop, face, photo, near);
    expect(crop!.w).toBe(750);
    expect(crop!.h).toBe(750);
  });

  it("gives null when another face is right against this one", () => {
    const face = box(1000, 500, 300, 300);
    const near = { faces: [box(1310, 520, 300, 300)], persons: [] };
    expect(faceCrop(face, photo, near)).toBeNull();
  });

  it("leaves out the head zone of other people's boxes (heads the face finder missed)", () => {
    const face = box(800, 400, 300, 300);
    // Someone standing to the right whose face was not found: their box doesn't hold this face's centre.
    const stranger = box(1250, 300, 500, 1300);
    const near = { faces: [], persons: [stranger] };
    const crop = faceCrop(face, photo, near);
    expectGoodFaceCrop(crop, face, photo, near);
    expect(intersects(crop!, headZone(stranger))).toBe(false);
    // Without the stranger the crop would have reached into their head zone.
    expect(intersects(faceCrop(face, photo, nobody)!, headZone(stranger))).toBe(true);
  });

  it("does not treat the face's own person box as someone else's head", () => {
    const face = box(1000, 300, 300, 300);
    const own = box(850, 250, 600, 1350); // holds the face centre; its head zone covers the face
    const near = { faces: [], persons: [own] };
    expect(faceCrop(face, photo, near)).toEqual(faceCrop(face, photo, nobody));
  });

  it("clamps the crop inside the photo at its edges and corners", () => {
    for (const face of [box(0, 0, 300, 300), box(2100, 0, 300, 300), box(0, 1300, 300, 300), box(2150, 1350, 250, 250)]) {
      const crop = faceCrop(face, photo, nobody);
      expectGoodFaceCrop(crop, face, photo, nobody);
      expect(crop!.w).toBe(Math.floor(2.8 * face.h));
    }
    expect(faceCrop(box(0, 0, 300, 300), photo, nobody)).toEqual(box(0, 0, 840, 840));
    expect(faceCrop(box(2100, 1300, 300, 300), photo, nobody)).toEqual(box(1560, 760, 840, 840));
  });

  it("cuts the square to a photo smaller than it, and never enlarges a small photo", () => {
    const small = { width: 1000, height: 700 };
    const face = box(350, 150, 300, 300);
    const crop = faceCrop(face, small, nobody);
    expectGoodFaceCrop(crop, face, small, nobody);
    expect(crop).toEqual(box(80, 0, 840, 700));
    // A photo under CROP_MIN on its short side has no crop at all.
    expect(faceCrop(box(200, 100, 200, 200), { width: 800, height: 500 }, nobody)).toBeNull();
  });

  it("never puts anything forbidden inside a returned crop (random group photos)", () => {
    const rand = random(20261213);
    let found = 0;
    let none = 0;
    for (let scene = 0; scene < 400; scene++) {
      const size = { width: 800 + Math.floor(rand() * 4000), height: 600 + Math.floor(rand() * 3000) };
      const people = 1 + Math.floor(rand() * 7);
      const faces: Box[] = [];
      const persons: Box[] = [];
      for (let p = 0; p < people; p++) {
        const h = 60 + rand() * 600;
        const x = rand() * (size.width - h * 0.9);
        const y = rand() * (size.height - h);
        // Not every face is found (a missed head is a person box with no face).
        if (rand() < 0.8) faces.push({ x, y, w: h * (0.75 + rand() * 0.25), h });
        if (rand() < 0.7) {
          const pw = h * (1.5 + rand());
          persons.push(clampBox({ x: x - pw / 3, y: y - h * 0.3, w: pw, h: h * (3 + rand() * 4) }, size));
        }
      }
      for (const face of faces) {
        const near = { faces: faces.filter((f) => f !== face), persons };
        const crop = faceCrop(face, size, near);
        if (crop) {
          found++;
          expectGoodFaceCrop(crop, face, size, near);
        } else {
          none++;
        }
      }
    }
    // The scenes exercise both outcomes.
    expect(found).toBeGreaterThan(100);
    expect(none).toBeGreaterThan(50);
  });
});

describe("tight crops and overlap", () => {
  it("measures intersection over union", () => {
    expect(iou(box(0, 0, 10, 10), box(5, 0, 10, 10))).toBeCloseTo(50 / 150);
    expect(iou(box(0, 0, 100, 100), box(0, 0, 100, 50))).toBe(0.5);
    expect(iou(box(0, 0, 100, 100), box(0, 0, 100, 40))).toBeCloseTo(0.4);
    expect(iou(box(0, 0, 10, 10), box(10, 0, 10, 10))).toBe(0);
    expect(iou(box(3, 4, 10, 10), box(3, 4, 10, 10))).toBe(1);
  });

  it("cuts the tightest square: 2.0 face heights, or CROP_MIN for a small face", () => {
    const face = box(1000, 400, 300, 300);
    const tight = tightFaceCrop(face, photo, nobody);
    expectGoodFaceCrop(tight, face, photo, nobody);
    expect(tight!.w).toBe(600);
    const small = box(1000, 600, 120, 120);
    expect(tightFaceCrop(small, photo, nobody)).toMatchObject({ w: CROP_MIN, h: CROP_MIN });
    expect(tightFaceCrop(box(1000, 600, 85, 85), photo, nobody)).toBeNull();
    // Something forbidden right against the face: none.
    expect(tightFaceCrop(face, photo, { faces: [box(1310, 420, 300, 300)], persons: [] })).toBeNull();
  });

  it("is never bigger than faceCrop and never holds anything forbidden (random group photos)", () => {
    const rand = random(1213);
    let both = 0;
    for (let scene = 0; scene < 300; scene++) {
      const size = { width: 800 + Math.floor(rand() * 4000), height: 600 + Math.floor(rand() * 3000) };
      const faces: Box[] = [];
      const persons: Box[] = [];
      for (let p = 1 + Math.floor(rand() * 6); p > 0; p--) {
        const h = 60 + rand() * 600;
        const x = rand() * (size.width - h * 0.9);
        const y = rand() * (size.height - h);
        if (rand() < 0.8) faces.push({ x, y, w: h * (0.75 + rand() * 0.25), h });
        if (rand() < 0.7) persons.push(clampBox({ x: x - h / 2, y: y - h * 0.3, w: h * 2, h: h * 4 }, size));
      }
      for (const face of faces) {
        const near = { faces: faces.filter((f) => f !== face), persons };
        const wide = faceCrop(face, size, near);
        const tight = tightFaceCrop(face, size, near);
        if (tight) expectGoodFaceCrop(tight, face, size, near);
        if (wide && tight) {
          both++;
          expect(boxArea(tight)).toBeLessThanOrEqual(boxArea(wide));
        }
      }
    }
    expect(both).toBeGreaterThan(100);
  });

  it("never puts another face of the photo in a face's crop, so a face marked Baby later is in no crop (3 faces)", () => {
    const rand = random(99);
    let crops = 0;
    for (let scene = 0; scene < 300; scene++) {
      const size = { width: 1500 + Math.floor(rand() * 3000), height: 1200 + Math.floor(rand() * 2500) };
      const faces: Box[] = [];
      for (let i = 0; i < 3; i++) {
        const h = 90 + rand() * 400;
        faces.push({ x: rand() * (size.width - h), y: rand() * (size.height - h), w: h * 0.85, h });
      }
      for (const face of faces) {
        const crop = faceCrop(face, size, { faces: faces.filter((f) => f !== face), persons: [] });
        if (!crop) continue;
        crops++;
        for (const other of faces) if (other !== face) expect(intersects(crop, other)).toBe(false);
      }
    }
    expect(crops).toBeGreaterThan(200);
  });
});

describe("dog crops", () => {
  it("starts from the dog box grown 1.15 when nobody is near", () => {
    const dog = box(1000, 600, 600, 500);
    const crop = dogCrop(dog, photo, []);
    expect(crop).toEqual(box(955, 562, 690, 576));
  });

  it("never touches a person box or a face box, keeping at least 70% of the dog", () => {
    const dog = box(1000, 600, 600, 500);
    const person = box(1550, 100, 500, 1500); // standing just right of the dog, overlapping its edge
    const face = box(880, 500, 150, 150); // someone's face at the dog's top left corner
    const avoid = [person, face];
    const crop = dogCrop(dog, photo, avoid);
    expect(crop).not.toBeNull();
    for (const a of avoid) expect(intersects(crop!, a)).toBe(false);
    expect(overlapArea(crop!, dog)).toBeGreaterThanOrEqual(0.7 * boxArea(dog));
    expect(shortSide(crop!)).toBeGreaterThanOrEqual(CROP_MIN);
  });

  it("gives null when a person covers too much of the dog (a hug)", () => {
    const dog = box(1000, 600, 600, 500);
    const hugger = box(900, 300, 450, 1300); // covers the left 350 px of the dog: only 42% is free
    expect(dogCrop(dog, photo, [hugger])).toBeNull();
  });

  it("gives null when the dog is too small or the person-free part is under the floor", () => {
    expect(dogCrop(box(1000, 600, 300, 300), photo, [])).toBeNull();
    const dog = box(1000, 600, 600, 560);
    // A face just above the dog's middle leaves only a thin strip.
    expect(dogCrop(dog, photo, [box(1000, 700, 600, 100)])).toBeNull();
  });

  it("clamps at the photo's edges", () => {
    const crop = dogCrop(box(1900, 1000, 500, 600), photo, []);
    expect(crop).not.toBeNull();
    expect(containsBox(box(0, 0, 2400, 1600), crop!)).toBe(true);
    expect(crop!.x + crop!.w).toBe(2400);
    expect(crop!.y + crop!.h).toBe(1600);
    expect(crop).toEqual(box(1825, 910, 575, 690));
  });

  it("never touches a person or face in random scenes", () => {
    const rand = random(42);
    let found = 0;
    for (let scene = 0; scene < 300; scene++) {
      const size = { width: 1200 + Math.floor(rand() * 3000), height: 900 + Math.floor(rand() * 2500) };
      const dw = 200 + rand() * 1200;
      const dh = 200 + rand() * 1000;
      const dog = clampBox({ x: rand() * size.width, y: rand() * size.height, w: dw, h: dh }, size);
      const avoid: Box[] = [];
      for (let i = Math.floor(rand() * 5); i > 0; i--) {
        const w = 100 + rand() * 800;
        avoid.push(clampBox({ x: rand() * size.width, y: rand() * size.height, w, h: w * (0.5 + rand() * 3) }, size));
      }
      const crop = dogCrop(dog, size, avoid);
      if (!crop) continue;
      found++;
      for (const a of avoid) expect(intersects(crop, a)).toBe(false);
      expect(overlapArea(crop, dog)).toBeGreaterThanOrEqual(0.7 * boxArea(dog) - 1e-6);
      expect(shortSide(crop)).toBeGreaterThanOrEqual(CROP_MIN);
      expect(cutShortSide(crop)).toBeGreaterThanOrEqual(CROP_MIN);
      expect(containsBox({ x: 0, y: 0, w: size.width, h: size.height }, crop)).toBe(true);
      expect(containsBox(padBox(dog, 1.15, size), { x: crop.x + 1, y: crop.y + 1, w: crop.w - 2, h: crop.h - 2 })).toBe(true);
    }
    expect(found).toBeGreaterThan(50);
  });

  it("makes a stretched-out dog's crop taller, so it is still over the floor once cut", () => {
    const size = { width: 4032, height: 3024 };
    const crop = dogCrop(box(500, 1500, 3000, 800), size, []);
    expect(crop).not.toBeNull();
    expect(crop!.w).toBe(3450);
    expect(crop!.h).toBe(Math.ceil((3450 * CROP_MIN) / CUT_EDGE));
    expect(cutShortSide(crop!)).toBeGreaterThanOrEqual(CROP_MIN);
  });

  it("grows a thin crop away from a person above the dog, or gives null", () => {
    const size = { width: 4032, height: 3024 };
    const person = box(200, 0, 2200, 2000);
    const crop = dogCrop(box(300, 1800, 1800, 700), size, [person]);
    expect(crop).not.toBeNull();
    expect(intersects(crop!, person)).toBe(false);
    expect(crop!.y).toBe(2000);
    expect(cutShortSide(crop!)).toBeGreaterThanOrEqual(CROP_MIN);
    // With people above and below there is no room to grow: null, never a crop the save would refuse.
    expect(dogCrop(box(300, 1800, 1800, 700), size, [person, box(200, 2560, 2200, 400)])).toBeNull();
  });

  it("never gives a crop the cut would take under the floor (random stretched-out dogs)", () => {
    const rand = random(7);
    let found = 0;
    for (let scene = 0; scene < 300; scene++) {
      const size = { width: 3000 + Math.floor(rand() * 3000), height: 2000 + Math.floor(rand() * 2500) };
      const dog = clampBox({ x: rand() * size.width * 0.3, y: rand() * size.height, w: 1500 + rand() * 2500, h: 250 + rand() * 700 }, size);
      const avoid: Box[] = [];
      for (let i = Math.floor(rand() * 4); i > 0; i--) {
        const w = 200 + rand() * 1200;
        avoid.push(clampBox({ x: rand() * size.width, y: rand() * size.height, w, h: w * (0.5 + rand() * 2) }, size));
      }
      const crop = dogCrop(dog, size, avoid);
      if (!crop) continue;
      found++;
      for (const a of avoid) expect(intersects(crop, a)).toBe(false);
      expect(overlapArea(crop, dog)).toBeGreaterThanOrEqual(0.7 * boxArea(dog) - 1e-6);
      expect(cutShortSide(crop)).toBeGreaterThanOrEqual(CROP_MIN);
      expect(containsBox({ x: 0, y: 0, w: size.width, h: size.height }, crop)).toBe(true);
    }
    expect(found).toBeGreaterThan(50);
  });
});

describe("the same dog found twice", () => {
  it("measures overlap as the shared area over the area either covers", () => {
    expect(overlapRatio(box(0, 0, 10, 10), box(5, 0, 10, 10))).toBeCloseTo(50 / 150);
    expect(overlapRatio(box(0, 0, 10, 10), box(10, 0, 10, 10))).toBe(0);
    expect(overlapRatio(box(0, 0, 10, 10), box(0, 0, 10, 10))).toBe(1);
  });

  it("keeps the best scored of boxes that overlap, and every box that stands apart", () => {
    const a = { box: box(100, 100, 400, 300), score: 0.9 };
    const twice = { box: box(110, 105, 400, 300), score: 0.7 };
    const other = { box: box(800, 100, 400, 300), score: 0.8 };
    const sideBySide = { box: box(1200, 100, 400, 300), score: 0.6 };
    expect(keepBest([twice, other, a, sideBySide], 0.4)).toEqual([a, other, sideBySide]);
  });
});

describe("sharpness and quality", () => {
  it("turns RGBA pixels into grey levels", () => {
    const grey = toGrey([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255]);
    expect(grey[0]).toBeCloseTo(255, 3);
    expect(grey[1]).toBe(0);
    expect(grey[2]).toBeCloseTo(0.299 * 255, 3);
  });

  /** A width x height patch whose columns from `at` on are `level`, the rest 0. */
  const step = (width: number, height: number, at: number, level: number) =>
    Array.from({ length: width * height }, (_, i) => (i % width >= at ? level : 0));

  it("measures the variance of the Laplacian", () => {
    expect(laplacianVariance(new Array(64 * 64).fill(128), 64)).toBe(0);
    // A 5 x 5 step at column 2: each inner row gives 100, -100 and 0, so the variance is 20000 / 3.
    expect(laplacianVariance(step(5, 5, 2, 100), 5)).toBeCloseTo(20000 / 3, 6);
    expect(laplacianVariance([1, 2, 3, 4], 2)).toBe(0); // too small to measure
  });

  it("scales sharpness to 0..1 against SHARP_FULL", () => {
    expect(sharpness(new Array(64 * 64).fill(90), 64)).toBe(0);
    expect(sharpness(step(5, 5, 2, 100), 5)).toBe(1);
    expect(sharpness(step(5, 5, 2, 10), 5)).toBeCloseTo(200 / 3 / SHARP_FULL, 6);
    // A crisp edge is sharper than the same edge blurred.
    const crisp = step(64, 64, 32, 200);
    const soft = Array.from({ length: 64 * 64 }, (_, i) => 200 / (1 + Math.exp(-((i % 64) - 32) / 4)));
    expect(sharpness(crisp, 64)).toBeGreaterThan(sharpness(soft, 64));
  });

  it("scores a face as 0.5 x size + 0.3 x sharpness + 0.2 x detector score", () => {
    expect(faceQuality({ heightPx: 400, sharpness: 1, score: 1 })).toBeCloseTo(1, 9);
    expect(faceQuality({ heightPx: 200, sharpness: 0.5, score: 0.9 })).toBeCloseTo(0.25 + 0.15 + 0.18, 9);
    // Size counts up to 400 px; out-of-range inputs are clamped.
    expect(faceQuality({ heightPx: 1200, sharpness: 2, score: 1.5 })).toBeCloseTo(1, 9);
    expect(faceQuality({ heightPx: 0, sharpness: Number.NaN, score: -1 })).toBe(0);
  });

  it("ranks a big sharp face above a small blurry one", () => {
    const big = faceQuality({ heightPx: 380, sharpness: 0.9, score: 0.85 });
    const small = faceQuality({ heightPx: 160, sharpness: 0.2, score: 0.95 });
    expect(big).toBeGreaterThan(small);
  });
});
