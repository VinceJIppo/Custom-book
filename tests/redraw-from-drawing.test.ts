import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { getStorage } from "@/lib/storage";
import { createChild, createGrownUp, createPet } from "@/lib/children/service";
import { addPhoto, approveSheetOption, deleteCharacterSheet, startCharacterSheet } from "@/lib/characters/service";
import { sayWhatChanges } from "@/lib/characters/fromDrawing";
import { drainQueue } from "@/lib/jobs/runner";
import { loadImage } from "@/lib/jobs/handlers/characters";
import { resetProviders } from "@/lib/providers/registry";
import { buildCharacterSheetPrompt, WOMAN_OUTFITS } from "@/lib/providers/image/prompt";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import { sheetImages, type CharacterSheetRequest, type ImageProvider } from "@/lib/providers/image/types";
import type { VisionProvider } from "@/lib/providers/vision/types";
import type { ImageData } from "@/lib/providers/types";
import { makeUser, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: () => {} }),
}));

import CharacterPage from "@/app/children/[id]/character/page";

/** Each drawing gets its own color, so a test can tell which one was sent along (by its first pixel). */
let shade = 10;
const png = async (): Promise<ImageData> => {
  shade += 10;
  return { data: await sharp({ create: { width: 300, height: 200, channels: 3, background: { r: shade, g: 80, b: 120 } } }).png().toBuffer(), mimeType: "image/png", width: 300, height: 200 };
};
const photo = () => sharp({ create: { width: 800, height: 1000, channels: 3, background: "#a08060" } }).jpeg().toBuffer();
/** The red value of an image's first pixel. */
const red = async (img: ImageData) => (await sharp(img.data).raw().toBuffer())[0];

function recordingImage() {
  const sheets: Array<CharacterSheetRequest & { prompt: string }> = [];
  const p: ImageProvider = {
    name: "fake",
    model: "fake-image",
    async generateCharacterSheet(input) {
      // The same options the real image services build their prompt from.
      sheets.push({ ...input, prompt: buildCharacterSheetPrompt({ ...input, variant: input.firstVariant ?? 0, hasPrevious: !!input.previous, hasPhotos: input.photos.length > 0, fromDrawing: !!input.drawing }) });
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

const passingVision: VisionProvider = {
  name: "fake",
  model: "fake-vision",
  async checkPhoto() {
    return { value: { faces: 1, ok: true, problems: [], relaxedOk: true }, usage: { provider: "fake", costUsd: 0.01 } };
  },
  async checkPage() {
    throw new Error("not used");
  },
};

const none = { colors: [], animals: [], foods: [], activities: [] };
const STYLE = "painted-whimsy";
let userId: string;
let image: ReturnType<typeof recordingImage>;

beforeEach(async () => {
  await resetDb();
  session.user = await makeUser();
  userId = session.user.id;
  image = recordingImage();
  resetProviders({ image: image.p, vision: passingVision, upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider() });
});
afterEach(() => resetProviders());

async function created(run: Promise<{ ok: boolean; id?: string }>) {
  const res = await run;
  if (!res.ok || !res.id) throw new Error(JSON.stringify(res));
  return res.id;
}

async function started(run: Promise<{ ok: true; sheetId: string } | { ok: false; message: string }>) {
  const res = await run;
  if (!res.ok) throw new Error(res.message);
  return res.sheetId;
}

/** Draws someone from a photo and chooses the drawing: the photo is deleted, as it is by default. */
async function chosenCharacter(childId: string) {
  expect((await addPhoto(userId, childId, await photo(), true)).ok).toBe(true);
  const sheetId = await started(startCharacterSheet(userId, childId, { style: STYLE }));
  await drainQueue();
  expect(await approveSheetOption(userId, sheetId, 0)).toEqual({ ok: true, deletedPhotos: 1 });
  await drainQueue();
  expect(await db.childPhoto.count({ where: { childId } })).toBe(0);
  const sheet = await db.characterSheet.findUniqueOrThrow({ where: { id: sheetId } });
  return { sheetId, key: (sheet.imageKeys as string[])[sheet.selectedIndex ?? 0] };
}

const page = async (id: string) => renderToStaticMarkup(await CharacterPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }));

describe("drawing a chosen character again once the photos are gone", () => {
  it("draws the child from the chosen drawing with the changes, and needs a change to make", async () => {
    const teddy = await created(createChild(userId, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: none, friends: [] }));
    const chosen = await chosenCharacter(teddy);
    const chosenRed = await red(await loadImage(chosen.key));

    // Nothing to change: the same drawing again would only use credits.
    expect(await startCharacterSheet(userId, teddy, { style: STYLE })).toEqual({ ok: false, message: "Say what should change, or choose an outfit, then draw again." });
    expect(sayWhatChanges(false)).toBe("Say what should change, or choose an outfit, then draw again.");

    await started(startCharacterSheet(userId, teddy, { style: STYLE, note: "add a yellow raincoat and rain boots" }));
    await drainQueue();
    const sent = image.sheets[1];
    expect(sent.photos).toEqual([]);
    expect(sent.drawing).toBeTruthy();
    expect(await red(sent.drawing!)).toBe(chosenRed);
    // The chosen drawing is the only image: it isn't sent a second time as the "earlier drawing".
    expect(sent.previous).toBeNull();
    expect(sheetImages(sent)).toHaveLength(1);
    expect(sent.prompt).toContain("There are no photos. The first attached image is the chosen character drawing of a real child.");
    expect(sent.prompt).toContain("Draw this exact same character again, clearly the same child");
    expect(sent.prompt).toContain("Change only what is asked below; everything else stays exactly as it is in the drawing.");
    expect(sent.prompt).toContain("Outfit: the same outfit as in the attached character drawing, unless the changes below say otherwise.");
    expect(sent.prompt).toContain("add a yellow raincoat and rain boots");
    expect(sent.prompt).not.toContain("attached photos");
    expect(sent.prompt).not.toContain("plain t-shirt");
  });

  it("a second try while the first waits is drawn from the chosen character alone, and choosing a try makes it the one to draw from", async () => {
    const teddy = await created(createChild(userId, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: none, friends: [] }));
    const chosen = await chosenCharacter(teddy);
    const chosenRed = await red(await loadImage(chosen.key));

    const first = await started(startCharacterSheet(userId, teddy, { style: STYLE, note: "add freckles" }));
    await drainQueue();
    expect(await db.characterSheet.findUniqueOrThrow({ where: { id: first } })).toMatchObject({ status: "draft" });

    // As the page says, the chosen character is what's drawn from: the waiting try isn't sent as well,
    // so the picture never has two versions of the character to choose between.
    await started(startCharacterSheet(userId, teddy, { style: STYLE, note: "freckles and curlier hair" }));
    await drainQueue();
    const second = image.sheets[2];
    expect(sheetImages(second)).toHaveLength(1);
    expect(await red(second.drawing!)).toBe(chosenRed);
    expect(second.previous).toBeNull();
    expect(second.prompt).not.toContain("The last attached image");

    // Choosing the new try makes it the character: the next try is drawn from it.
    const latest = await db.characterSheet.findFirstOrThrow({ where: { childId: teddy, status: "draft" }, orderBy: { createdAt: "desc" } });
    expect(await approveSheetOption(userId, latest.id, 0)).toEqual({ ok: true, deletedPhotos: 0 });
    await drainQueue();
    expect(await db.characterSheet.findUniqueOrThrow({ where: { id: chosen.sheetId } })).toMatchObject({ status: "rejected" });
    const nowRed = await red(await loadImage((latest.imageKeys as string[])[0]));
    await started(startCharacterSheet(userId, teddy, { style: STYLE, outfit: "a knight costume" }));
    await drainQueue();
    expect(await red(image.sheets[3].drawing!)).toBe(nowRed);
    // The old character's drawing stays for books made with it.
    expect(await getStorage().exists(chosen.key)).toBe(true);
  });

  it("a grown-up with only a new outfit keeps her look and wears the new outfit, never a default one", async () => {
    const mom = await created(createGrownUp(userId, { firstName: "Bina", nickname: "Mama", relationship: "Mom", pronouns: "she", hairLength: "shoulder" }));
    await chosenCharacter(mom);
    await started(startCharacterSheet(userId, mom, { style: STYLE, outfit: "a green raincoat with a striped scarf" }));
    await drainQueue();
    const sent = image.sheets[1];
    expect(sent.prompt).toContain("The first attached image is the chosen character drawing of a real grown-up");
    expect(sent.prompt).toContain("Outfit: a green raincoat with a striped scarf.");
    for (const outfit of WOMAN_OUTFITS) expect(sent.prompt).not.toContain(outfit);
    expect(sent.prompt).toContain("even if the drawing shows it a different length");
  });

  it("a pet keeps whatever it wears in the drawing (a bandana too) unless the change says otherwise", async () => {
    const mittens = await created(createPet(userId, { firstName: "Mittens", species: "cat" }));
    await chosenCharacter(mittens);
    // A pet's box is for a collar or bandana, and the refusal says so.
    expect(await startCharacterSheet(userId, mittens, { style: STYLE })).toEqual({ ok: false, message: "Say what should change, or choose a collar or bandana, then draw again." });
    await started(startCharacterSheet(userId, mittens, { style: STYLE, note: "a fluffier tail" }));
    await drainQueue();
    const sent = image.sheets[1];
    expect(sent.prompt).toContain("The first attached image is the chosen character drawing of a real family pet, a cat.");
    expect(sent.prompt).toContain("Keep whatever it wears in the drawing (a collar, a bandana or anything else) exactly as shown, or nothing if it wears nothing");
    expect(sent.prompt).not.toContain("No clothes");
    expect(sent.prompt).not.toContain("attached photos");
  });

  it("can't start, and says to add a photo, when the chosen drawing's picture is gone or the character was deleted", async () => {
    const teddy = await created(createChild(userId, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: none, friends: [] }));
    const chosen = await chosenCharacter(teddy);
    await getStorage().delete(chosen.key);
    expect(await startCharacterSheet(userId, teddy, { style: STYLE, note: "add freckles" })).toEqual({ ok: false, message: "Add at least one photo first." });

    const rex = await created(createPet(userId, { firstName: "Rex", species: "cat" }));
    const rexChosen = await chosenCharacter(rex);
    expect((await deleteCharacterSheet(userId, rexChosen.sheetId)).ok).toBe(true);
    expect(await startCharacterSheet(userId, rex, { style: STYLE, note: "add a bell" })).toEqual({ ok: false, message: "Add at least one photo first." });
  });

  it("a try with nothing to change fails without paying when the photos go while it waits", async () => {
    const teddy = await created(createChild(userId, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: none, friends: [] }));
    expect((await addPhoto(userId, teddy, await photo(), true)).ok).toBe(true);
    const first = await started(startCharacterSheet(userId, teddy, { style: STYLE }));
    await drainQueue();
    // A fresh try is fine while there's a photo; then the first try is chosen before it is drawn, and that deletes the photo.
    const waiting = await started(startCharacterSheet(userId, teddy, { style: STYLE }));
    expect(await approveSheetOption(userId, first, 0)).toEqual({ ok: true, deletedPhotos: 1 });
    await drainQueue();
    expect(image.sheets).toHaveLength(1);
    expect(await db.characterSheet.findUniqueOrThrow({ where: { id: waiting } })).toMatchObject({
      status: "failed",
      error: "The photos were removed while this waited. Say what should change, or choose an outfit, then draw again.",
    });
  });

  it("a storage hiccup while checking the chosen drawing is tried again, never \"add a photo\"", async () => {
    const teddy = await created(createChild(userId, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: none, friends: [] }));
    await chosenCharacter(teddy);
    const storage = getStorage();
    const exists = vi.spyOn(storage, "exists").mockRejectedValueOnce(new Error("503 Service Unavailable"));
    try {
      const sheetId = await started(startCharacterSheet(userId, teddy, { style: STYLE, note: "add freckles" }));
      await drainQueue();
      expect(await db.characterSheet.findUniqueOrThrow({ where: { id: sheetId } })).toMatchObject({ status: "draft" });
      expect(image.sheets[1].drawing).toBeTruthy();
    } finally {
      exists.mockRestore();
    }
  });

  it("a try whose chosen drawing disappears before it is drawn fails without calling the artist", async () => {
    const teddy = await created(createChild(userId, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: none, friends: [] }));
    const chosen = await chosenCharacter(teddy);
    const sheetId = await started(startCharacterSheet(userId, teddy, { style: STYLE, note: "add freckles" }));
    await getStorage().delete(chosen.key);
    await drainQueue();
    expect(image.sheets).toHaveLength(1);
    expect(await db.characterSheet.findUniqueOrThrow({ where: { id: sheetId } })).toMatchObject({ status: "failed", error: "No photos to draw from. Add a photo and try again." });
  });

  it("with a photo added again, the photo is drawn from as before", async () => {
    const teddy = await created(createChild(userId, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: none, friends: [] }));
    await chosenCharacter(teddy);
    expect((await addPhoto(userId, teddy, await photo(), true)).ok).toBe(true);
    // From photos, nothing needs to change: a fresh try is fine.
    await started(startCharacterSheet(userId, teddy, { style: STYLE }));
    await drainQueue();
    const sent = image.sheets[1];
    expect(sent.photos).toHaveLength(1);
    expect(sent.drawing).toBeNull();
    expect(sent.prompt).toContain("The attached photos show the real child.");
  });
});

describe("the character page", () => {
  it("offers Draw again from the chosen character, with the change box and the outfit open", async () => {
    const teddy = await created(createChild(userId, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: none, friends: [] }));
    await chosenCharacter(teddy);
    const html = await page(teddy);
    expect(html).toContain("There are no photos of Teddy now, so we draw Teddy from the character you chose and change only what you ask.");
    expect(html).toContain("What should change?");
    // A change is needed, so the box isn't marked optional.
    expect(html).toContain('<span class="label">What should change?</span><textarea');
    expect(html).not.toContain("Leave it empty for a fresh new try.");
    expect(html).toMatch(/<details open="">\s*<summary[^>]*>Choose an outfit/);
    expect(html).toMatch(/<button[^>]*data-testid="start-sheet"[^>]*>Draw again<\/button>/);
    expect(html).not.toMatch(/<button disabled=""[^>]*data-testid="start-sheet"/);
    expect(html).not.toContain("Add a photo first, then");
  });

  it("asks for a photo when the chosen drawing's picture is gone", async () => {
    const teddy = await created(createChild(userId, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: none, friends: [] }));
    const chosen = await chosenCharacter(teddy);
    await getStorage().delete(chosen.key);
    const html = await page(teddy);
    expect(html).not.toContain("There are no photos of Teddy now");
    expect(html).toContain("Add a photo first, then");
    expect(html).toContain("Add a photo of Teddy above, then draw again to make a new character.");
  });

  it("with photos kept, Draw again works as before", async () => {
    const teddy = await created(createChild(userId, { firstName: "Theodore", nickname: "Teddy", age: 5, pronouns: "he", favorites: none, friends: [] }));
    await db.childProfile.update({ where: { id: teddy }, data: { deleteOriginalsAfterApproval: false } });
    expect((await addPhoto(userId, teddy, await photo(), true)).ok).toBe(true);
    const sheetId = await started(startCharacterSheet(userId, teddy, { style: STYLE }));
    await drainQueue();
    expect(await approveSheetOption(userId, sheetId, 0)).toEqual({ ok: true, deletedPhotos: 0 });
    const html = await page(teddy);
    expect(html).not.toContain("There are no photos of Teddy now");
    expect(html).toContain("Leave it empty for a fresh new try.");
  });
});
