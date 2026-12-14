import { describe, expect, it } from "vitest";
import { boxArea, dogCrop, faceCrop, forbiddenFor, headZone, intersects, type NearbyPeople } from "@/lib/familyPhotos/crops";
import { nearFor, recutBox, toPhotoBox } from "@/lib/familyPhotos/recut";
import { CROP_MIN, type Box } from "@/lib/familyPhotos/types";

const photo = { width: 4000, height: 3000 };
const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });

function expectClose(got: Box, want: Box) {
  for (const k of ["x", "y", "w", "h"] as const) expect(got[k]).toBeCloseTo(want[k], 6);
}

describe("re-cutting a refused crop", () => {
  it("maps a hint from fractions of the crop back to photo pixels", () => {
    const crop = box(1000, 500, 1200, 1200);
    expectClose(toPhotoBox({ left: 0.25, top: 0.1, width: 0.5, height: 0.4 }, crop), box(1300, 620, 600, 480));
    expectClose(toPhotoBox({ left: 0, top: 0, width: 1, height: 1 }, crop), crop);
    // A hint sticking out of the crop is cut to it.
    expectClose(toPhotoBox({ left: -0.1, top: 0.9, width: 0.3, height: 0.5 }, crop), box(1000, 1580, 240, 120));
  });

  it("keeps every other face out, removed by value, and every person box", () => {
    const target = box(100, 100, 50, 50);
    const result = { faceBoxes: [box(100, 100, 50, 50), box(400, 100, 60, 60), box(800, 100, 40, 40)], persons: [box(0, 0, 300, 900)] };
    const near = nearFor(result, { ...target });
    expect(near.faces).toEqual([box(400, 100, 60, 60), box(800, 100, 40, 40)]);
    expect(near.persons).toEqual(result.persons);
    // The result itself is unchanged.
    expect(result.faceBoxes).toHaveLength(3);
  });

  it("re-cuts a person only when the hint is about the tapped face", () => {
    const face = box(1700, 1000, 300, 300);
    const near: NearbyPeople = { faces: [box(2600, 1000, 300, 300)], persons: [] };
    const crop = faceCrop(face, photo, near)!;
    expect(crop.w).toBe(840);
    // The hint covers the face: a tighter crop.
    const toCrop = (b: Box) => ({ left: (b.x - crop.x) / crop.w, top: (b.y - crop.y) / crop.h, width: b.w / crop.w, height: b.h / crop.h });
    const tight = recutBox("person", face, crop, toCrop(box(1690, 990, 320, 320)), photo, near);
    expect(tight).not.toBeNull();
    expect(tight!.w).toBe(600);
    // A big hint around the face's centre (iou under 0.3, but it holds the centre) counts too.
    expect(recutBox("person", face, crop, toCrop(box(1500, 800, 700, 700)), photo, near)).toEqual(tight);
    // A hint somewhere else in the crop (someone at the edge): no re-cut.
    expect(recutBox("person", face, crop, toCrop(box(crop.x, crop.y, 150, 150)), photo, near)).toBeNull();
    // An empty hint: none.
    expect(recutBox("person", face, crop, { left: 0.5, top: 0.5, width: 0, height: 0 }, photo, near)).toBeNull();
  });

  it("never holds anything forbidden, and is at most 0.8 of the old crop's area", () => {
    const face = box(1700, 1000, 300, 300);
    const near: NearbyPeople = { faces: [box(2350, 1050, 280, 280)], persons: [box(1100, 900, 400, 1800)] };
    const crop = faceCrop(face, photo, near)!;
    const hint = { left: (face.x - crop.x) / crop.w, top: (face.y - crop.y) / crop.h, width: face.w / crop.w, height: face.h / crop.h };
    const tight = recutBox("person", face, crop, hint, photo, near)!;
    expect(tight).not.toBeNull();
    for (const r of forbiddenFor(face, near)) expect(intersects(tight, r)).toBe(false);
    expect(intersects(tight, headZone(near.persons[0]))).toBe(false);
    expect(boxArea(tight)).toBeLessThanOrEqual(0.8 * boxArea(crop));
    // A crop already as tight as it gets: no re-cut is worth a check.
    const small = box(1700, 1000, 150, 150);
    const smallCrop = faceCrop(small, photo, { faces: [], persons: [] })!;
    expect(smallCrop.w).toBe(CROP_MIN);
    expect(recutBox("person", small, smallCrop, { left: 0.3, top: 0.2, width: 0.3, height: 0.3 }, photo, { faces: [], persons: [] })).toBeNull();
  });

  it("re-cuts a dog around the hint, never touching a person or a face", () => {
    const dog = box(1000, 1200, 1400, 1100);
    const person = box(2300, 300, 700, 2600);
    const otherFace = box(2400, 400, 200, 200);
    const near: NearbyPeople = { faces: [otherFace], persons: [person] };
    const crop = dogCrop(dog, photo, [person, otherFace])!;
    expect(crop).not.toBeNull();
    // The checker saw the dog in the left part of the crop.
    const seen = box(1000, 1300, 1000, 900);
    const hint = { left: (seen.x - crop.x) / crop.w, top: (seen.y - crop.y) / crop.h, width: seen.w / crop.w, height: seen.h / crop.h };
    const re = recutBox("dog", dog, crop, hint, photo, near);
    expect(re).not.toBeNull();
    expect(intersects(re!, person)).toBe(false);
    expect(intersects(re!, otherFace)).toBe(false);
    expect(Math.min(re!.w, re!.h)).toBeGreaterThanOrEqual(CROP_MIN);
    expect(boxArea(re!)).toBeLessThanOrEqual(0.8 * boxArea(crop));
    // A hint off the dog (iou under 0.3): none.
    expect(recutBox("dog", dog, crop, { left: 0, top: 0, width: 0.1, height: 0.1 }, photo, near)).toBeNull();
  });
});
