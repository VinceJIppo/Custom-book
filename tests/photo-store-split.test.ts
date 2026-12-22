import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/lib/db";
import { getStorage, keys } from "@/lib/storage";
import { resetProviders } from "@/lib/providers/registry";
import type { PhotoCheck } from "@/lib/providers/vision/types";
import { addPhoto, newPhotoId, photoVerdict, storeCheckedPhoto } from "@/lib/characters/service";
import { CROP_ID } from "@/lib/familyPhotos/contract";
import { makeUser, resetDb } from "./helpers";

const SAVE_MESSAGE = "We couldn't save this photo just now. Please try again in a few minutes.";
const box = { left: 0.2, top: 0.1, width: 0.2, height: 0.25 };

let userId: string;
let childId: string;
const image = async () => ({ data: await sharp({ create: { width: 640, height: 640, channels: 3, background: "#c0a080" } }).jpeg().toBuffer(), mimeType: "image/jpeg", width: 640, height: 640 });
const child = (firstName: string) => db.childProfile.create({ data: { userId, firstName, age: 5, pronouns: "she", favorites: {}, friends: [] } });

beforeEach(async () => {
  await resetDb();
  userId = (await makeUser()).id;
  childId = (await child("Isla")).id;
});
afterEach(() => {
  vi.restoreAllMocks();
  resetProviders();
});

describe("photoVerdict (addPhoto's pass rule)", () => {
  const check = (over: Partial<PhotoCheck>): PhotoCheck => ({ faces: 1, ok: true, problems: [], ...over });

  it("passes a good person photo", () => {
    expect(photoVerdict(check({}), "child", false)).toEqual({ ok: true, lenient: false });
  });

  it("fails a person photo with a crop to suggest", () => {
    expect(photoVerdict(check({ faces: 2, ok: false, problems: ["We found 2 faces."], mainFace: box, cropWouldHelp: true }), "child", false)).toEqual({
      ok: false,
      message: "Let's crop this photo to the main face.",
      crop: box,
      problems: ["We found 2 faces."],
    });
  });

  it("fails a person photo with no crop, in plain words for whoever it is", () => {
    expect(photoVerdict(check({ ok: false, problems: [] }), "grownup", false)).toEqual({
      ok: false,
      message: "This photo won't give a good likeness.",
      crop: undefined,
      problems: ["Please try a clearer photo of just this person."],
    });
    expect(photoVerdict(check({ ok: false, problems: [], mainFace: box, cropWouldHelp: false }), "child", false)).toMatchObject({ ok: false, crop: undefined, problems: ["Please try a clearer photo of just the child."] });
  });

  it("lets a described dog pass on the gentler check", () => {
    expect(photoVerdict(check({ ok: false, relaxedOk: true, problems: ["A bit blurry."] }), "pet", true)).toEqual({ ok: true, lenient: true });
  });

  it("refuses a pet photo that passes only the gentler check when the dog isn't described", () => {
    expect(photoVerdict(check({ ok: false, relaxedOk: true, problems: [] }), "pet", false)).toEqual({
      ok: false,
      message: "This photo won't give a good likeness.",
      crop: undefined,
      problems: ["Please try a clearer photo of just your pet."],
    });
  });
});

describe("storeCheckedPhoto", () => {
  it("stores the object before the row, under the photo's own id", async () => {
    const put = vi.spyOn(getStorage(), "put");
    const create = vi.spyOn(db.childPhoto, "create");
    const r = await storeCheckedPhoto(userId, childId, await image(), 1);
    if (!r.ok) throw new Error(r.message);
    expect(put.mock.invocationCallOrder[0]).toBeLessThan(create.mock.invocationCallOrder[0]);
    const row = await db.childPhoto.findUniqueOrThrow({ where: { id: r.photoId } });
    expect(row).toMatchObject({ childId, storageKey: keys.photo(userId, childId, r.photoId), width: 640, height: 640, faces: 1 });
    expect(await getStorage().exists(row.storageKey)).toBe(true);
  });

  it("a storage failure leaves no row and says so", async () => {
    vi.spyOn(getStorage(), "put").mockRejectedValueOnce(new Error("disk full"));
    const r = await storeCheckedPhoto(userId, childId, await image(), 1);
    expect(r).toEqual({ ok: false, message: SAVE_MESSAGE, detail: "Photo storage: Error: disk full" });
    expect(await db.childPhoto.count()).toBe(0);
  });

  it("a row that can't be saved takes its object with it, and the error goes on", async () => {
    const del = vi.spyOn(getStorage(), "delete");
    vi.spyOn(db.childPhoto, "create").mockRejectedValueOnce(new Error("database gone"));
    const id = newPhotoId();
    await expect(storeCheckedPhoto(userId, childId, await image(), 1, id)).rejects.toThrow("database gone");
    expect(del).toHaveBeenCalledWith(keys.photo(userId, childId, id));
    expect(await getStorage().exists(keys.photo(userId, childId, id))).toBe(false);
    expect(await db.childPhoto.count()).toBe(0);
  });

  it("the same id again for the same person is kept (a retried Make)", async () => {
    const id = newPhotoId();
    expect(await storeCheckedPhoto(userId, childId, await image(), 1, id)).toEqual({ ok: true, photoId: id });
    expect(await storeCheckedPhoto(userId, childId, await image(), 1, id)).toEqual({ ok: true, photoId: id });
    expect(await db.childPhoto.count({ where: { childId } })).toBe(1);
    expect(await getStorage().exists(keys.photo(userId, childId, id))).toBe(true);
  });

  it("an id that already belongs to another person is refused, and only the object just stored goes", async () => {
    const other = (await child("Leo")).id;
    const id = newPhotoId();
    expect(await storeCheckedPhoto(userId, other, await image(), 1, id)).toEqual({ ok: true, photoId: id });
    const r = await storeCheckedPhoto(userId, childId, await image(), 1, id);
    expect(r).toEqual({ ok: false, message: SAVE_MESSAGE, detail: "Photo storage: this photo id belongs to another profile" });
    expect(await getStorage().exists(keys.photo(userId, childId, id))).toBe(false);
    // Leo's photo is untouched.
    expect(await db.childPhoto.findUniqueOrThrow({ where: { id } })).toMatchObject({ childId: other, storageKey: keys.photo(userId, other, id) });
    expect(await getStorage().exists(keys.photo(userId, other, id))).toBe(true);
  });
});

describe("addPhoto after the split", () => {
  it("never makes a row with a pending storage key", async () => {
    const create = vi.spyOn(db.childPhoto, "create");
    const r = await addPhoto(userId, childId, (await image()).data, true);
    expect(r).toMatchObject({ ok: true });
    expect(create).toHaveBeenCalledTimes(1);
    for (const [arg] of create.mock.calls) expect((arg as { data: { storageKey: string } }).data.storageKey).not.toBe("pending");
    expect(await db.childPhoto.count({ where: { storageKey: "pending" } })).toBe(0);
  });

  it("new photo ids are 32 lowercase hex characters", () => {
    for (let i = 0; i < 20; i++) expect(newPhotoId()).toMatch(CROP_ID);
    expect(newPhotoId()).not.toBe(newPhotoId());
  });
});
