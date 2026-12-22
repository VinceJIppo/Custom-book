import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { createChild, createGrownUp, createPet, updateChild } from "@/lib/children/service";
import {
  addPhoto,
  approvedSheetFor,
  approvedStyles,
  approveSheetOption,
  characterPagePrimary,
  hasHouseCharacter,
  NEWBORN_NO_PHOTO,
  photoTips,
  startCharacterSheet,
} from "@/lib/characters/service";
import { padBox } from "@/components/PhotoCropper";
import { drainQueue } from "@/lib/jobs/runner";
import { resetProviders } from "@/lib/providers/registry";
import { buildCharacterSheetPrompt } from "@/lib/providers/image/prompt";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import { babyLookText, type ProfileSubject } from "@/lib/schemas/child";
import { petBibleText } from "@/lib/schemas/story";
import type { CharacterSheetRequest, ImageProvider } from "@/lib/providers/image/types";
import type { PhotoSubject, VisionProvider } from "@/lib/providers/vision/types";
import type { ImageData } from "@/lib/providers/types";
import { HOUSE_STYLE } from "@/lib/schemas/theme";
import { makeUser, resetDb } from "./helpers";

// The character page reads the signed-in parent, and refreshes itself through the app router.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: () => {} }),
}));

import CharacterPage from "@/app/children/[id]/character/page";

const png = async (w = 300, h = 200): Promise<ImageData> => ({
  data: await sharp({ create: { width: w, height: h, channels: 3, background: "#d0b090" } }).png().toBuffer(),
  mimeType: "image/png",
  width: w,
  height: h,
});
const photo = () => sharp({ create: { width: 800, height: 1000, channels: 3, background: "#a08060" } }).jpeg().toBuffer();

/** An image service that records every character sheet request (and the prompt it would send). */
function recordingImage() {
  const sheets: Array<CharacterSheetRequest & { prompt: string }> = [];
  const p: ImageProvider = {
    name: "fake",
    model: "fake-image",
    async generateCharacterSheet(input) {
      sheets.push({ ...input, prompt: buildCharacterSheetPrompt({ ...input, variant: input.firstVariant ?? 0 }) });
      return { value: await Promise.all(Array.from({ length: input.count }, () => png())), usage: { provider: "fake", costUsd: 0.05 } };
    },
    async generateIllustration() {
      throw new Error("not used");
    },
    async editIllustration() {
      throw new Error("not used");
    },
  };
  return { p, sheets };
}

/** A photo check that passes everything and records whose photo it was told it is. */
function recordingVision() {
  const subjects: Array<PhotoSubject | undefined> = [];
  const v: VisionProvider = {
    name: "fake",
    model: "fake-vision",
    async checkPhoto(_photo, subject) {
      subjects.push(subject);
      return { value: { faces: 1, ok: true, problems: [] }, usage: { provider: "fake", costUsd: 0.01 } };
    },
    async checkPage() {
      throw new Error("not used");
    },
  };
  return { v, subjects };
}

/** The offline describer, recording whose sheet it was told it describes. */
class RecordingStory extends MockStoryProvider {
  readonly subjects: Array<ProfileSubject | undefined> = [];
  override describeCharacter(sheet: ImageData, subject?: ProfileSubject) {
    this.subjects.push(subject);
    return super.describeCharacter(sheet, subject);
  }
}

const none = { colors: [], animals: [], foods: [], activities: [] };
const babyLook = { hairAmount: "fuzz", hairColor: "light-brown", eyeColor: "dark-brown", skinTone: "light-olive", details: "a dimple" };
const newbornInput = { firstName: "Juniper", nickname: "June", age: 0, newborn: true, pronouns: "she", favorites: none, friends: [], babyLook };
const childInput = { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: none, friends: [] };

let userId: string;
let image: ReturnType<typeof recordingImage>;
let vision: ReturnType<typeof recordingVision>;
let story: RecordingStory;

beforeEach(async () => {
  await resetDb();
  session.user = await makeUser();
  userId = session.user.id;
  image = recordingImage();
  vision = recordingVision();
  story = new RecordingStory();
  resetProviders({ image: image.p, vision: vision.v, upscaler: new MockUpscaler(), story, moderation: new MockModerationProvider() });
});
afterEach(() => resetProviders());

async function created(run: Promise<{ ok: boolean; id?: string }>) {
  const res = await run;
  if (!res.ok || !res.id) throw new Error(JSON.stringify(res));
  return res.id;
}

describe("a newborn is drawn from the parent's description", () => {
  it("starts with no photos for a newborn, while an ordinary child still needs one", async () => {
    const baby = await created(createChild(userId, newbornInput));
    const teddy = await created(createChild(userId, childInput));
    expect(await startCharacterSheet(userId, teddy, { style: "painted-whimsy" })).toEqual({ ok: false, message: "Add at least one photo first." });
    expect(await startCharacterSheet(userId, baby, { style: "painted-whimsy" })).toMatchObject({ ok: true });
    // Every other gate still holds: one drawing at a time.
    expect(await startCharacterSheet(userId, baby, { style: "painted-whimsy" })).toEqual({ ok: false, message: "This character is already being drawn. Give it a minute." });
  });

  it("refuses a newborn whose description is missing or no longer valid", async () => {
    const baby = await created(createChild(userId, newbornInput));
    await db.childProfile.update({ where: { id: baby }, data: { babyLook: { hairAmount: "lots" } } });
    expect(await startCharacterSheet(userId, baby, { style: "painted-whimsy" })).toEqual({ ok: false, message: "Describe how June looks first." });
    expect(await db.characterSheet.count()).toBe(0);
  });

  it("the drawing job sends no photos, the newborn subject and the description, then the bible is a newborn's", async () => {
    const baby = await created(createChild(userId, newbornInput));
    const start = await startCharacterSheet(userId, baby, { style: "painted-whimsy", outfit: "a white swaddle" });
    if (!start.ok) throw new Error(start.message);
    await drainQueue();
    expect(image.sheets).toHaveLength(1);
    const sent = image.sheets[0];
    expect(sent).toMatchObject({ subject: "newborn", photos: [], outfit: "a white swaddle", description: babyLookText({ hairAmount: "fuzz", hairColor: "light-brown", eyeColor: "dark-brown", skinTone: "light-olive", details: "a dimple" }) });
    expect(sent.description).toBe("a newborn baby with a soft fuzz of fine light brown hair, dark brown eyes and light olive skin; a dimple");
    expect(sent.species).toBeUndefined();
    expect(sent.prompt).toContain("There are no photos.");
    const sheet = await db.characterSheet.findUniqueOrThrow({ where: { id: start.sheetId } });
    expect(sheet.status).toBe("draft");

    expect(await approveSheetOption(userId, sheet.id, 0)).toEqual({ ok: true, deletedPhotos: 0 });
    await drainQueue();
    expect(story.subjects).toEqual(["newborn"]);
    const done = await db.characterSheet.findUniqueOrThrow({ where: { id: sheet.id } });
    expect(done).toMatchObject({ status: "approved", bibleStatus: "ready", bible: { signatureOutfit: expect.stringMatching(/sleepsuit/) } });
  });

  it("a description that stops being valid before the job runs fails the try without calling the artist", async () => {
    const baby = await created(createChild(userId, newbornInput));
    const start = await startCharacterSheet(userId, baby, { style: "painted-whimsy" });
    if (!start.ok) throw new Error(start.message);
    await db.childProfile.update({ where: { id: baby }, data: { babyLook: { hairAmount: "lots" } } });
    await drainQueue();
    expect(image.sheets).toEqual([]);
    expect(await db.characterSheet.findUniqueOrThrow({ where: { id: start.sheetId } })).toMatchObject({ status: "failed", error: "Describe how June looks first." });
  });

  it("never sends photos kept from before the child was marked a newborn", async () => {
    const teddy = await created(createChild(userId, childInput));
    expect((await addPhoto(userId, teddy, await photo(), true)).ok).toBe(true);
    await created(updateChild(userId, teddy, { ...childInput, newborn: true, age: 0, babyLook }));
    const start = await startCharacterSheet(userId, teddy, { style: "painted-whimsy" });
    if (!start.ok) throw new Error(start.message);
    await drainQueue();
    expect(image.sheets[0]).toMatchObject({ subject: "newborn", photos: [] });
  });

  it("takes no photos at all, and never pays for a photo check", async () => {
    const baby = await created(createChild(userId, newbornInput));
    expect(await addPhoto(userId, baby, await photo(), true)).toEqual({ ok: false, message: NEWBORN_NO_PHOTO, problems: [] });
    expect(NEWBORN_NO_PHOTO).toBe("Newborns are drawn from your description, so no photo is needed.");
    expect(vision.subjects).toEqual([]);
    expect(await db.childPhoto.count()).toBe(0);
  });
});

describe("unticking newborn starts the character afresh from photos", () => {
  const grownUp = { ...childInput, firstName: "Juniper", nickname: "June", pronouns: "she", age: 1 };
  const page = async (id: string) => renderToStaticMarkup(await CharacterPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }));

  /** A newborn whose baby drawing was used: their character for every book. */
  async function babyWithCharacter() {
    const baby = await created(createChild(userId, newbornInput));
    const start = await startCharacterSheet(userId, baby, { style: HOUSE_STYLE });
    if (!start.ok) throw new Error(start.message);
    await drainQueue();
    expect(await approveSheetOption(userId, start.sheetId, 0)).toMatchObject({ ok: true });
    await drainQueue();
    return { baby, babySheet: start.sheetId };
  }

  it("the baby drawing stops being the character: a photo starts a new drawing, and books wait for it", async () => {
    const { baby, babySheet } = await babyWithCharacter();
    expect((await approvedSheetFor(baby, HOUSE_STYLE))?.sheet.id).toBe(babySheet);
    expect(await hasHouseCharacter(baby)).toBe(true);

    await created(updateChild(userId, baby, grownUp));
    // No character for new books, so the first photo upload starts a drawing (app/actions.ts) and the page asks for one.
    expect(await approvedSheetFor(baby, HOUSE_STYLE)).toBeNull();
    expect(await approvedStyles(baby)).toEqual([]);
    expect(await hasHouseCharacter(baby)).toBe(false);
    expect((await db.childProfile.findUniqueOrThrow({ where: { id: baby } })).activeCharacterSheetId).toBeNull();
    const html = await page(baby);
    expect(html).toContain("None yet. Draw one above and choose it.");
    expect(html).not.toContain("Make a book with June");
    expect(html).not.toContain('data-testid="approved-sheet"');
    expect(html.match(/ss-btn--primary/g)).toHaveLength(1);

    // The new drawing is made from the photo, as try 1, and is the character once used.
    expect((await addPhoto(userId, baby, await photo(), true)).ok).toBe(true);
    const start = await startCharacterSheet(userId, baby, { style: HOUSE_STYLE });
    if (!start.ok) throw new Error(start.message);
    await drainQueue();
    expect(image.sheets.map((s) => [s.subject, s.photos.length])).toEqual([
      ["newborn", 0],
      ["child", 1],
    ]);
    expect(await db.characterSheet.findUniqueOrThrow({ where: { id: start.sheetId } })).toMatchObject({ newborn: false, round: 1, status: "draft" });
    expect(await approveSheetOption(userId, start.sheetId, 0)).toMatchObject({ ok: true });
    expect((await approvedSheetFor(baby, HOUSE_STYLE))?.sheet.id).toBe(start.sheetId);
    // The baby drawing is kept for books made earlier (using the new one never retires it).
    expect(await db.characterSheet.findUniqueOrThrow({ where: { id: babySheet } })).toMatchObject({ status: "approved", newborn: true });

    // Ticking the box again brings the baby drawing back.
    await created(updateChild(userId, baby, newbornInput));
    expect((await approvedSheetFor(baby, HOUSE_STYLE))?.sheet.id).toBe(babySheet);
    expect((await db.childProfile.findUniqueOrThrow({ where: { id: baby } })).activeCharacterSheetId).toBe(babySheet);
  });

  it("there is no limit on tries, and the drawings from photos count their own tries apart from the baby's", async () => {
    const baby = await created(createChild(userId, newbornInput));
    const round = async (r: { ok: boolean; sheetId?: string }) => (await db.characterSheet.findUniqueOrThrow({ where: { id: r.sheetId! } })).round;
    for (let i = 1; i <= 4; i++) {
      const r = await startCharacterSheet(userId, baby, { style: HOUSE_STYLE });
      expect(r).toMatchObject({ ok: true });
      expect(await round(r)).toBe(i);
      await drainQueue();
    }

    // Drawn from photos now: their tries are numbered on their own.
    await created(updateChild(userId, baby, grownUp));
    expect((await addPhoto(userId, baby, await photo(), true)).ok).toBe(true);
    const html = await page(baby);
    expect(html).not.toMatch(/tries used/);
    expect(html).toContain("paid for with credits");
    const fromPhoto = await startCharacterSheet(userId, baby, { style: HOUSE_STYLE });
    expect(fromPhoto).toMatchObject({ ok: true });
    expect(await round(fromPhoto)).toBe(1);

    await drainQueue();
    await created(updateChild(userId, baby, newbornInput));
    const fifth = await startCharacterSheet(userId, baby, { style: HOUSE_STYLE });
    expect(fifth).toMatchObject({ ok: true });
    expect(await round(fifth)).toBe(5);
  });

  it("a baby drawing still waiting when the box is unticked is never drawn, and costs nothing", async () => {
    const baby = await created(createChild(userId, newbornInput));
    const start = await startCharacterSheet(userId, baby, { style: HOUSE_STYLE });
    if (!start.ok) throw new Error(start.message);
    await created(updateChild(userId, baby, grownUp));
    await drainQueue();
    expect(image.sheets).toEqual([]);
    expect(await db.characterSheet.findUniqueOrThrow({ where: { id: start.sheetId } })).toMatchObject({ status: "failed", costUsd: 0 });
  });
});

describe("a pet is drawn from its photos", () => {
  it("is checked as a pet, needs no permission box, and records no guardian consent", async () => {
    const biscuit = await created(createPet(userId, { firstName: "Biscuit", species: "golden retriever" }));
    expect(await addPhoto(userId, biscuit, await photo(), false)).toMatchObject({ ok: true });
    expect(vision.subjects).toEqual(["pet"]);
    const row = await db.childProfile.findUniqueOrThrow({ where: { id: biscuit } });
    expect(row.guardianConsentAt).toBeNull();
    // People still need the box: a child's photo without it is refused before any check.
    const teddy = await created(createChild(userId, childInput));
    expect(await addPhoto(userId, teddy, await photo(), false)).toMatchObject({ ok: false, message: expect.stringMatching(/parent or legal guardian/) });
    expect(vision.subjects).toEqual(["pet"]);
  });

  it("a refused pet photo explains itself in pet words and offers the crop", async () => {
    const biscuit = await created(createPet(userId, { firstName: "Biscuit", species: "dog" }));
    const box = { left: 0.1, top: 0.2, width: 0.5, height: 0.5 };
    vision.v.checkPhoto = async () => ({ value: { faces: 1, ok: false, problems: [], mainFace: box, cropWouldHelp: true }, usage: { provider: "fake", costUsd: 0.01 } });
    expect(await addPhoto(userId, biscuit, await photo(), false)).toEqual({ ok: false, message: "Let's crop this photo to just your pet.", crop: box, problems: ["Please try a clearer photo of just your pet."] });
  });

  it("its sheet uses the pet prompt with its kind of animal, and its bible is described as a pet", async () => {
    const biscuit = await created(createPet(userId, { firstName: "Biscuit", species: "golden retriever" }));
    expect((await addPhoto(userId, biscuit, await photo(), false)).ok).toBe(true);
    const start = await startCharacterSheet(userId, biscuit, { style: "painted-whimsy" });
    if (!start.ok) throw new Error(start.message);
    await drainQueue();
    const sent = image.sheets[0];
    expect(sent).toMatchObject({ subject: "pet", species: "golden retriever" });
    expect(sent.photos).toHaveLength(1);
    expect(sent.description).toBeUndefined();
    expect(sent.prompt).toContain("a real family pet, a golden retriever");
    expect(sent.prompt).toContain("Draw only the pet");

    expect(await approveSheetOption(userId, start.sheetId, 0)).toMatchObject({ ok: true, deletedPhotos: 1 });
    await drainQueue();
    expect(story.subjects).toEqual(["pet"]);
    const done = await db.characterSheet.findUniqueOrThrow({ where: { id: start.sheetId } });
    expect(done).toMatchObject({ bibleStatus: "ready", bible: { glasses: "none", signatureOutfit: "a red collar" } });
    expect(petBibleText(done.bible as never)).toMatch(/^coat: .*; nose: black nose; .*markings: a white patch on the chest; collar: a red collar/);
  });

  it("people and children keep their own subjects", async () => {
    const teddy = await created(createChild(userId, childInput));
    expect((await addPhoto(userId, teddy, await photo(), true)).ok).toBe(true);
    const start = await startCharacterSheet(userId, teddy, { style: "painted-whimsy" });
    if (!start.ok) throw new Error(start.message);
    await drainQueue();
    expect(vision.subjects).toEqual(["child"]);
    expect(image.sheets[0]).toMatchObject({ subject: "child", description: undefined, species: undefined });
    await approveSheetOption(userId, start.sheetId, 0);
    await drainQueue();
    expect(story.subjects).toEqual(["child"]);
    expect(image.sheets[0].pronouns).toBeUndefined();

    // A grown-up's drawing knows she's a woman, so her default outfit suits her.
    const mom = await created(createGrownUp(userId, { firstName: "Rita", relationship: "Mom", pronouns: "she" }));
    expect((await addPhoto(userId, mom, await photo(), true)).ok).toBe(true);
    const momStart = await startCharacterSheet(userId, mom, { style: "painted-whimsy" });
    if (!momStart.ok) throw new Error(momStart.message);
    await drainQueue();
    expect(image.sheets[1]).toMatchObject({ subject: "grownup", pronouns: "she" });
    expect(image.sheets[1].prompt).toMatch(/slim-cut blue jeans and a plain crew-neck t-shirt/);
  });

  it("pet photo tips ask for just the pet with no people", () => {
    expect(photoTips("pet")[0]).toBe("Just your pet in the photo, with no people.");
    expect(photoTips("grownup")[0]).toBe("Just this person in the photo, facing the camera.");
    expect(photoTips()[0]).toBe("Just the child in the photo, facing the camera.");
  });
});

describe("the character page's one persimmon button", () => {
  const base = { approved: false, generating: false, waitingOptions: null, canDraw: false, newborn: false, hasLook: true, photos: 0 };

  it("asks for photos first, then drawing, then using the one drawing, then the book", () => {
    expect(characterPagePrimary(base)).toBe("upload");
    expect(characterPagePrimary({ ...base, photos: 1, canDraw: true })).toBe("draw");
    expect(characterPagePrimary({ ...base, photos: 1, canDraw: true, waitingOptions: 1 })).toBe("use");
    expect(characterPagePrimary({ ...base, photos: 1, canDraw: true, waitingOptions: 1, approved: true })).toBe("book");
    // Approved originals may be deleted: the book stays the main action, never the photo upload.
    expect(characterPagePrimary({ ...base, approved: true })).toBe("book");
  });

  it("shows none while a drawing is on its way, while several options wait, or when the tries are used up", () => {
    expect(characterPagePrimary({ ...base, photos: 1, canDraw: true, generating: true })).toBeNull();
    expect(characterPagePrimary({ ...base, photos: 1, canDraw: true, waitingOptions: 3 })).toBeNull();
    expect(characterPagePrimary({ ...base, photos: 2 })).toBeNull();
  });

  it("a newborn is never asked for photos: drawing, or fixing the description first", () => {
    const baby = { ...base, newborn: true };
    expect(characterPagePrimary({ ...baby, canDraw: true })).toBe("draw");
    expect(characterPagePrimary({ ...baby, hasLook: false })).toBe("describe");
    expect(characterPagePrimary(baby)).toBeNull();
    expect(characterPagePrimary({ ...baby, generating: true, hasLook: false })).toBeNull();
  });
});

describe("the suggested crop for a pet", () => {
  it("frames the whole animal with a little room, centered on it and kept inside the photo", () => {
    const box = padBox({ left: 0.3, top: 0.3, width: 0.4, height: 0.2 });
    expect(box.width).toBeCloseTo(0.46, 6);
    expect(box.height).toBeCloseTo(0.23, 6);
    expect(box.left + box.width / 2).toBeCloseTo(0.5, 6);
    expect(box.top + box.height / 2).toBeCloseTo(0.4, 6);
    // An animal at the edge, or filling the photo: the box never leaves the picture.
    const edge = padBox({ left: 0, top: 0.5, width: 0.5, height: 0.5 });
    expect(edge).toMatchObject({ left: 0, top: 1 - edge.height });
    expect(padBox({ left: 0, top: 0, width: 1, height: 1 })).toEqual({ left: 0, top: 0, width: 1, height: 1 });
  });
});
