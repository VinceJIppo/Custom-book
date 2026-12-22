import { afterEach, beforeEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { db } from "@/lib/db";
import { createChild, createPet, deleteChildEverything } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { requestNewCover } from "@/lib/books/pages";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { addPhoto, approveSheetOption, approvedSheetFor, deleteCharacterSheet, startCharacterSheet } from "@/lib/characters/service";
import { drainQueue } from "@/lib/jobs/runner";
import { getStorage, keys } from "@/lib/storage";
import { resetProviders } from "@/lib/providers/registry";
import { makeUser, resetDb } from "./helpers";

describe("deleting characters", () => {
  let userId: string;
  let childId: string;
  beforeEach(async () => {
    resetProviders();
    await resetDb();
    userId = (await makeUser()).id;
    const child = await createChild(userId, { firstName: "Mia", age: 5, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    childId = child.id;
    const photo = await sharp({ create: { width: 800, height: 1000, channels: 3, background: "#d0b090" } }).jpeg().toBuffer();
    await db.childProfile.update({ where: { id: childId }, data: { deleteOriginalsAfterApproval: false } });
    await addPhoto(userId, childId, photo, true);
  });

  async function approved(style: string) {
    const r = await startCharacterSheet(userId, childId, { style });
    if (!r.ok) throw new Error(r.message);
    await drainQueue();
    await approveSheetOption(userId, r.sheetId, 0);
    await drainQueue();
    return db.characterSheet.findUniqueOrThrow({ where: { id: r.sheetId } });
  }

  it("draws a person as many times as the parent likes: only credits limit tries", async () => {
    for (let i = 0; i < 5; i++) {
      expect((await startCharacterSheet(userId, childId, { style: "crayon" })).ok).toBe(true);
      await drainQueue();
    }
    expect(await db.characterSheet.findMany({ where: { childId }, select: { round: true }, orderBy: { createdAt: "asc" } })).toEqual([1, 2, 3, 4, 5].map((round) => ({ round })));
  });

  it("erases the pictures and moves the active character to another style", async () => {
    const crayon = await approved("crayon");
    const comic = await approved("bold-comic");
    expect((await db.childProfile.findUniqueOrThrow({ where: { id: childId } })).activeCharacterSheetId).toBe(comic.id);
    const keys = comic.imageKeys as string[];
    const kept = keys[comic.selectedIndex!];
    expect(await getStorage().exists(kept)).toBe(true);

    expect((await deleteCharacterSheet(userId, comic.id)).ok).toBe(true);
    const gone = await db.characterSheet.findUniqueOrThrow({ where: { id: comic.id } });
    expect(gone).toMatchObject({ status: "deleted", selectedIndex: null, bible: null });
    expect(await getStorage().exists(kept)).toBe(false);
    expect(await approvedSheetFor(childId, "bold-comic")).toBeNull();
    expect((await db.childProfile.findUniqueOrThrow({ where: { id: childId } })).activeCharacterSheetId).toBe(crayon.id);
    expect((await deleteCharacterSheet(userId, comic.id)).ok).toBe(false);
  });

  it("discards a set of options before one is picked", async () => {
    const r = await startCharacterSheet(userId, childId, { style: "crayon" });
    if (!r.ok) throw new Error(r.message);
    // Still drawing: can't delete yet.
    const busy = await deleteCharacterSheet(userId, r.sheetId);
    expect(busy.ok).toBe(false);
    await drainQueue();
    const draft = await db.characterSheet.findUniqueOrThrow({ where: { id: r.sheetId } });
    expect(draft.status).toBe("draft");
    expect((await deleteCharacterSheet(userId, r.sheetId)).ok).toBe(true);
    for (const k of draft.imageKeys as string[]) expect(await getStorage().exists(k)).toBe(false);
  });

  it("only the owner can delete", async () => {
    const sheet = await approved("crayon");
    const other = await makeUser("other@example.com");
    expect((await deleteCharacterSheet(other.id, sheet.id)).ok).toBe(false);
    expect((await db.characterSheet.findUniqueOrThrow({ where: { id: sheet.id } })).status).toBe("approved");
  });
});

describe("deleting a pet", () => {
  let userId: string;
  let petId: string;
  beforeEach(async () => {
    resetProviders();
    await resetDb();
    userId = (await makeUser()).id;
    const pet = await createPet(userId, { firstName: "Biscuit", species: "beagle" });
    if (!pet.ok) throw new Error("pet");
    petId = pet.id;
    await db.childProfile.update({ where: { id: petId }, data: { deleteOriginalsAfterApproval: false } });
    const photo = await sharp({ create: { width: 800, height: 1000, channels: 3, background: "#c8a070" } }).jpeg().toBuffer();
    // A pet's photo needs no permission box.
    expect(await addPhoto(userId, petId, photo, false)).toMatchObject({ ok: true });
  });

  /** Every stored file of the pet: its photos and every drawing of every character. */
  async function files() {
    const photos = (await db.childPhoto.findMany({ where: { childId: petId } })).map((p) => p.storageKey);
    const drawings = (await db.characterSheet.findMany({ where: { childId: petId } })).flatMap((s) => s.imageKeys as string[]);
    return [...photos, ...drawings];
  }

  async function approvedPetSheet() {
    const r = await startCharacterSheet(userId, petId, { style: "crayon" });
    if (!r.ok) throw new Error(r.message);
    await drainQueue();
    await approveSheetOption(userId, r.sheetId, 0);
    await drainQueue();
    return db.characterSheet.findUniqueOrThrow({ where: { id: r.sheetId } });
  }

  it("deleting the pet's character erases its pictures", async () => {
    const sheet = await approvedPetSheet();
    const kept = (sheet.imageKeys as string[])[sheet.selectedIndex!];
    expect(await getStorage().exists(kept)).toBe(true);
    expect((await deleteCharacterSheet(userId, sheet.id)).ok).toBe(true);
    expect(await getStorage().exists(kept)).toBe(false);
  });

  it("deleting the pet erases its photos, its characters and the profile", async () => {
    await approvedPetSheet();
    const stored = await files();
    expect(stored.length).toBeGreaterThanOrEqual(2);
    for (const k of stored) expect(await getStorage().exists(k), k).toBe(true);

    expect(await deleteChildEverything(userId, petId)).toMatchObject({ ok: true });
    for (const k of stored) expect(await getStorage().exists(k), k).toBe(false);
    expect(await getStorage().deletePrefix(keys.childPrefix(userId, petId))).toBe(0);
    expect(await db.childProfile.count({ where: { id: petId } })).toBe(0);
    expect(await db.childPhoto.count({ where: { childId: petId } })).toBe(0);
    expect(await db.characterSheet.count({ where: { childId: petId } })).toBe(0);
  });
});

describe("deleting a child while their work is running", () => {
  let userId: string;
  let childId: string;
  let themeId: string;
  const options = { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false };
  const spent = async () => (await db.spendLog.aggregate({ where: { userId }, _sum: { costUsd: true } }))._sum.costUsd ?? 0;
  beforeEach(async () => {
    resetProviders();
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
    themeId = (await listThemesForUser(userId)).find((t) => t.slug === "superhero-squad")!.id;
    const child = await createChild(userId, { firstName: "Mia", age: 5, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    childId = child.id;
  });
  afterEach(() => resetProviders());

  async function startBook() {
    const res = await createAndStartBook(userId, { childId, themeId, options });
    if (!res.ok) throw new Error(res.message);
    return res.bookId;
  }

  /** Pictures that delete the child the first time one is drawn, each costing $0.05. */
  function imagesThatDeleteTheChild() {
    const images = new MockImageProvider();
    const draw = images.generateIllustration.bind(images);
    let deleted = false;
    images.generateIllustration = async (req) => {
      const r = await draw(req);
      if (!deleted) {
        deleted = true;
        await deleteChildEverything(userId, childId);
      }
      return { ...r, usage: { provider: "fake", costUsd: 0.05, imageCalls: 1 } };
    };
    return images;
  }

  it("charges a story step whose child was deleted while it ran", async () => {
    const story = new MockStoryProvider();
    const plan = story.generateOutline.bind(story);
    story.generateOutline = async (ctx) => {
      const r = await plan(ctx);
      await deleteChildEverything(userId, childId);
      return { ...r, usage: { provider: "anthropic", costUsd: 0.3 } };
    };
    resetProviders({ story });
    await startBook();
    await drainQueue();
    expect(await spent()).toBeCloseTo(0.3, 6);
    expect(await db.generationJob.count({ where: { userId } })).toBe(0);
  });

  it("charges a picture whose child was deleted while it was drawn, and leaves no file behind", async () => {
    await startBook();
    resetProviders({ image: imagesThatDeleteTheChild(), upscaler: new MockUpscaler() });
    await drainQueue();
    // One picture was drawn before the delete stopped the rest.
    expect(await spent()).toBeCloseTo(0.05, 6);
    expect(await getStorage().deletePrefix(keys.childPrefix(userId, childId))).toBe(0);
  });

  it("deleting a child while its cover is redrawn charges the cover and removes it", async () => {
    const bookId = await startBook();
    await drainQueue();
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("ready");
    resetProviders({ image: imagesThatDeleteTheChild(), upscaler: new MockUpscaler() });
    expect(await requestNewCover(userId, bookId, "at the beach")).toEqual({ ok: true });
    await drainQueue();
    expect(await spent()).toBeCloseTo(0.05, 6);
    expect(await db.book.count({ where: { id: bookId } })).toBe(0);
    expect(await getStorage().deletePrefix(keys.childPrefix(userId, childId))).toBe(0);
  });
});
