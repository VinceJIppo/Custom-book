import { afterEach, beforeEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { db } from "@/lib/db";
import { getStorage } from "@/lib/storage";
import { resetProviders } from "@/lib/providers/registry";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockVisionProvider } from "@/lib/providers/vision/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { drainQueue } from "@/lib/jobs/runner";
import { createChild } from "@/lib/children/service";
import { addPhoto, approveSheetOption, startCharacterSheet } from "@/lib/characters/service";
import { HOUSE_STYLE } from "@/lib/schemas/theme";
import { makeUser, resetDb } from "./helpers";

const none = { colors: [], animals: [], foods: [], activities: [] };
const photo = () => sharp({ create: { width: 800, height: 1000, channels: 3, background: "#a08060" } }).jpeg().toBuffer();

let userId: string;

beforeEach(async () => {
  await resetDb();
  userId = (await makeUser()).id;
  resetProviders({ image: new MockImageProvider(), vision: new MockVisionProvider(), upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider() });
});
afterEach(() => resetProviders());

async function child(input: Record<string, unknown>) {
  const c = await createChild(userId, { favorites: none, friends: [], ...input });
  if (!c.ok) throw new Error(JSON.stringify(c));
  return c.id;
}

/** Draws the person's character from the photos they have now, and returns the drawing waiting to be used. */
async function drawn(childId: string) {
  const start = await startCharacterSheet(userId, childId, { style: HOUSE_STYLE });
  if (!start.ok) throw new Error(start.message);
  await drainQueue();
  return db.characterSheet.findUniqueOrThrow({ where: { id: start.sheetId } });
}

/** A photo added straight to the profile, `msAfter` past `at`. */
async function photoAfter(childId: string, at: Date, msAfter: number) {
  const key = `users/${userId}/children/${childId}/photos/later-${msAfter}.jpg`;
  await getStorage().put(key, await photo(), "image/jpeg");
  return db.childPhoto.create({ data: { childId, storageKey: key, width: 800, height: 1000, createdAt: new Date(at.getTime() + msAfter) } });
}

describe("when a drawing read its photos", () => {
  it("records the newest photo the drawing was made from, and nothing for a newborn", async () => {
    const isla = await child({ firstName: "Isla", age: 5, pronouns: "she" });
    for (let i = 0; i < 2; i++) expect(await addPhoto(userId, isla, await photo(), true)).toMatchObject({ ok: true });
    const photos = await db.childPhoto.findMany({ where: { childId: isla } });
    const newest = Math.max(...photos.map((p) => p.createdAt.getTime()));
    const sheet = await drawn(isla);
    expect(sheet.status).toBe("draft");
    expect(sheet.photosAt?.getTime()).toBe(newest);

    const baby = await child({ firstName: "June", age: 0, newborn: true, pronouns: "she", babyLook: { hairAmount: "fuzz", hairColor: "light-brown", eyeColor: "dark-brown", skinTone: "light-olive" } });
    const babySheet = await drawn(baby);
    expect(babySheet.status).toBe("draft");
    expect(babySheet.photosAt).toBeNull();
  });

  it("approving deletes only the photos it was made from, and keeps one added while it was drawn", async () => {
    const isla = await child({ firstName: "Isla", age: 5, pronouns: "she" });
    for (let i = 0; i < 2; i++) expect(await addPhoto(userId, isla, await photo(), true)).toMatchObject({ ok: true });
    const sheet = await drawn(isla);
    const later = await photoAfter(isla, sheet.photosAt!, 1000);
    expect(await approveSheetOption(userId, sheet.id, 0)).toEqual({ ok: true, deletedPhotos: 2 });
    expect((await db.childPhoto.findMany({ where: { childId: isla } })).map((p) => p.id)).toEqual([later.id]);
    expect(await getStorage().exists(later.storageKey)).toBe(true);
  });

  it("a drawing that recorded no time deletes every photo, as before", async () => {
    const isla = await child({ firstName: "Isla", age: 5, pronouns: "she" });
    expect(await addPhoto(userId, isla, await photo(), true)).toMatchObject({ ok: true });
    const sheet = await drawn(isla);
    await db.characterSheet.update({ where: { id: sheet.id }, data: { photosAt: null } });
    await photoAfter(isla, sheet.createdAt, 60_000);
    expect(await approveSheetOption(userId, sheet.id, 0)).toEqual({ ok: true, deletedPhotos: 2 });
    expect(await db.childPhoto.count({ where: { childId: isla } })).toBe(0);
  });
});
