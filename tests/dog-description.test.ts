import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { createPet, updatePet } from "@/lib/children/service";
import { addPhoto, approveSheetOption, DESCRIBED_PHOTO_NOTE, startCharacterSheet } from "@/lib/characters/service";
import { familyFromForm, saveFamily } from "@/lib/children/family";
import { dogLookFromForm } from "@/lib/children/dogLook";
import { drainQueue } from "@/lib/jobs/runner";
import { resetProviders } from "@/lib/providers/registry";
import { buildCharacterSheetPrompt } from "@/lib/providers/image/prompt";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import { DogLookSchema, PetInputSchema, dogLookFacts, dogLookText, isDogSpecies, parseDogLook, petDescription } from "@/lib/schemas/child";
import type { CharacterSheetRequest, ImageProvider } from "@/lib/providers/image/types";
import type { PhotoCheck, VisionProvider } from "@/lib/providers/vision/types";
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
import EditPet from "@/app/pets/[id]/edit/page";
import { savePetAction } from "@/app/pets/actions";
import { clip } from "@/lib/books/appearance";

const png = async (): Promise<ImageData> => ({
  data: await sharp({ create: { width: 300, height: 200, channels: 3, background: "#d0b090" } }).png().toBuffer(),
  mimeType: "image/png",
  width: 300,
  height: 200,
});
const photo = () => sharp({ create: { width: 800, height: 1000, channels: 3, background: "#a08060" } }).jpeg().toBuffer();

function recordingImage() {
  const sheets: Array<CharacterSheetRequest & { prompt: string }> = [];
  const p: ImageProvider = {
    name: "fake",
    model: "fake-image",
    async generateCharacterSheet(input) {
      sheets.push({ ...input, prompt: buildCharacterSheetPrompt({ ...input, variant: input.firstVariant ?? 0, hasPhotos: input.photos.length > 0 }) });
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

/** The photo check's answer for the next photos (a clear photo of one animal unless a test says otherwise). */
let photoVerdict: PhotoCheck = { faces: 1, ok: true, problems: [], relaxedOk: true };
const passingVision: VisionProvider = {
  name: "fake",
  model: "fake-vision",
  async checkPhoto() {
    return { value: photoVerdict, usage: { provider: "fake", costUsd: 0.01 } };
  },
  async checkPage() {
    throw new Error("not used");
  },
};

/** A scruffy little terrier, as a parent would fill in the form. */
const biscuitLook = { breed: "terrier mix", size: "small", colors: "golden tan with a white chest", coat: "short-wiry", markings: "a white stripe down the nose", ears: "floppy", tail: "curled", collar: "a red collar with a bone-shaped tag", details: "a grey muzzle" };
const describedDog = { firstName: "Biscuit", species: "dog", describe: true, petLook: biscuitLook };

let userId: string;
let image: ReturnType<typeof recordingImage>;

/** Blurry and far away: not clear enough on its own, but an animal and no people. */
const blurry: PhotoCheck = { faces: 1, ok: false, problems: ["The pet is blurry."], relaxedOk: true };
/** A person in the photo: never kept, described or not. */
const withPerson: PhotoCheck = { faces: 1, ok: false, problems: ["We found a person in this photo. Crop the photo to just your pet, or use a photo with no people in it."], relaxedOk: false };

beforeEach(async () => {
  photoVerdict = { faces: 1, ok: true, problems: [], relaxedOk: true };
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

describe("which pets can be described", () => {
  it("knows a dog by the word, a puppy or a breed, and nothing else", () => {
    for (const s of ["dog", "Dog", "puppy", "golden retriever", "Labrador", "lab", "cockapoo", "labradoodle", "Jack Russell", "German Shepherd", "terrier mix", "a scruffy mutt", "Great Dane", "westie", "Frenchie", "cocker spaniels", "blue heeler", "pooch", "St Bernard"]) expect(isDogSpecies(s), s).toBe(true);
    for (const s of ["cat", "bunny", "guinea pig", "hamster", "goldfish", "dogfish", "hedgehog", "prairie dog", "lab rat", "seal pup", "fox pup", "Maltese cat", "pony", "", null, undefined]) expect(isDogSpecies(s), String(s)).toBe(false);
  });
});

describe("a dog's description", () => {
  it("needs the size, the coat colors, the coat and the ears, and says what's missing", () => {
    const r = DogLookSchema.safeParse({ colors: "" });
    expect(r.success).toBe(false);
    const errors = Object.fromEntries(r.error!.issues.map((i) => [i.path.join("."), i.message]));
    expect(errors).toEqual({
      size: "Pick how big the dog is.",
      colors: "Say what color the coat is, for example golden tan with a white chest.",
      coat: "Pick what the coat is like.",
      ears: "Pick what the ears are like.",
    });
    expect(DogLookSchema.parse({ size: "medium", colors: "black", coat: "curly", ears: "upright", tail: "", eyes: "", collar: "  " })).toEqual({ size: "medium", colors: "black", coat: "curly", ears: "upright" });
  });

  it("becomes one sentence for the artist and the story, and says nothing about a collar left blank", () => {
    expect(dogLookText(DogLookSchema.parse(biscuitLook))).toBe(
      "a small dog that comes up to a grown-up's shin (terrier mix) with a short, wiry, scruffy coat in golden tan with a white chest; a white stripe down the nose; soft floppy ears that hang down; a tail that curls up over the back; wearing a red collar with a bone-shaped tag; dark brown eyes; a grey muzzle",
    );
    const plain = DogLookSchema.parse({ breed: "not sure", size: "large", colors: "chocolate brown", coat: "short-smooth", ears: "floppy", eyes: "amber" });
    expect(dogLookText(plain)).toBe("a large dog that comes up to a grown-up's thigh with a short, smooth coat in chocolate brown; soft floppy ears that hang down; light amber-brown eyes");
    // A collar chosen when drawing never contradicts the description.
    const prompt = buildCharacterSheetPrompt({ subject: "pet", species: "dog", description: dogLookText(plain), outfit: "a red collar with a little bell", style: "painted-whimsy", variant: 0, hasPhotos: false });
    expect(prompt).not.toMatch(/no collar/i);
    expect(prompt).toContain("It wears: a red collar with a little bell.");
  });

  it("a long description is shortened for the art guide after a whole clause, never mid-word", () => {
    const long = dogLookText(DogLookSchema.parse({ ...biscuitLook, markings: "a white stripe down the nose and a brown patch over the left eye and three white socks", details: "a grey muzzle and one ear that flips inside out when the wind blows across the hill" }));
    expect(long.length).toBeGreaterThan(300);
    const short = clip(long, 300);
    expect(short.length).toBeLessThanOrEqual(300);
    expect(long.startsWith(short)).toBe(true);
    expect(long.slice(short.length, short.length + 2)).toMatch(/^[;,] /);
    expect(clip("short", 300)).toBe("short");
  });

  it("is listed for the profile pages in the parent's own words", () => {
    expect(dogLookFacts(DogLookSchema.parse(biscuitLook))).toEqual([
      ["Breed or mix", "terrier mix"],
      ["Size", "Small"],
      ["Coat colors", "golden tan with a white chest"],
      ["Coat", "Short and wiry"],
      ["Markings", "a white stripe down the nose"],
      ["Ears", "Floppy"],
      ["Tail", "Curled over the back"],
      ["Collar", "a red collar with a bone-shaped tag"],
      ["Anything else", "a grey muzzle"],
    ]);
  });

  it("is only kept for a dog that is described, and then writes the one-line look", () => {
    const dog = PetInputSchema.parse({ kind: "pet", ...describedDog, look: "ignored" });
    expect(dog.petLook).toMatchObject({ size: "small", ears: "floppy" });
    expect(dog.look).toBe(dogLookText(dog.petLook!));
    // Not ticked, or not a dog: whatever was sent is dropped.
    expect(PetInputSchema.parse({ kind: "pet", firstName: "Biscuit", species: "dog", petLook: biscuitLook }).petLook).toBeUndefined();
    expect(PetInputSchema.parse({ kind: "pet", firstName: "Mittens", species: "cat", describe: true, petLook: biscuitLook })).toMatchObject({ petLook: undefined, describe: undefined });
    // Ticked for a dog with nothing filled in asks for the description.
    const r = PetInputSchema.safeParse({ kind: "pet", firstName: "Biscuit", species: "dog", describe: true });
    expect(r.error?.issues.map((i) => [i.path.join("."), i.message])).toEqual([["petLook", "Tell us how the dog looks."]]);
  });
});

describe("saving a described dog", () => {
  it("keeps the description and its one-line look, and clears both when it is unticked", async () => {
    const id = await created(createPet(userId, describedDog));
    const row = await db.childProfile.findUniqueOrThrow({ where: { id } });
    expect(parseDogLook(row.petLook)).toMatchObject({ breed: "terrier mix", colors: "golden tan with a white chest" });
    expect(row.look).toMatch(/^a small dog .* golden tan with a white chest;/);
    expect(petDescription(row)).not.toBeNull();

    await created(updatePet(userId, id, { firstName: "Biscuit", species: "dog", look: "Scruffy and golden" }));
    const after = await db.childProfile.findUniqueOrThrow({ where: { id } });
    expect(after.petLook).toBeNull();
    expect(after.look).toBe("Scruffy and golden");
  });

  it("checks the description's own words: protected names under their field, and the word check", async () => {
    const hero = await createPet(userId, { ...describedDog, petLook: { ...biscuitLook, collar: "a Batman bandana" } });
    expect(hero).toMatchObject({ ok: false, errors: { "petLook.collar": expect.any(String) } });
    const rude = await createPet(userId, { ...describedDog, petLook: { ...biscuitLook, details: "a scar from a knife fight" } });
    expect(rude).toMatchObject({ ok: false, message: expect.stringMatching(/G-rated/) });
    expect(await db.childProfile.count()).toBe(0);
  });
});

describe("a described dog is drawn from the description", () => {
  it("starts with no photo, while an undescribed dog or any other pet still needs one", async () => {
    const biscuit = await created(createPet(userId, describedDog));
    const rex = await created(createPet(userId, { firstName: "Rex", species: "dog" }));
    const mittens = await created(createPet(userId, { firstName: "Mittens", species: "cat" }));
    expect(await startCharacterSheet(userId, rex, { style: "painted-whimsy" })).toEqual({ ok: false, message: "Add a photo of Rex, or describe Rex, first." });
    expect(await startCharacterSheet(userId, mittens, { style: "painted-whimsy" })).toEqual({ ok: false, message: "Add at least one photo first." });
    // A description left on a pet that stopped being a dog is never used.
    await db.childProfile.update({ where: { id: mittens }, data: { petLook: biscuitLook } });
    expect(await startCharacterSheet(userId, mittens, { style: "painted-whimsy" })).toEqual({ ok: false, message: "Add at least one photo first." });
    expect(await startCharacterSheet(userId, biscuit, { style: "painted-whimsy" })).toMatchObject({ ok: true });
  });

  it("the drawing job sends no photos and the description, with the words-only prompt, and the bible is a pet's", async () => {
    const biscuit = await created(createPet(userId, describedDog));
    const start = await startCharacterSheet(userId, biscuit, { style: "painted-whimsy" });
    if (!start.ok) throw new Error(start.message);
    await drainQueue();
    expect(image.sheets).toHaveLength(1);
    const sent = image.sheets[0];
    expect(sent).toMatchObject({ subject: "pet", species: "dog", photos: [] });
    expect(sent.description).toBe(dogLookText(DogLookSchema.parse(biscuitLook)));
    expect(sent.prompt).toContain("There are no photos. Draw an original illustrated family pet, a dog, exactly as the family describes it: a small dog");
    expect(sent.prompt).toContain("Follow every detail of that description");
    expect(sent.prompt).toContain("A collar only if the description gives one");
    expect(sent.prompt).not.toContain("attached photos");
    expect(await approveSheetOption(userId, start.sheetId, 0)).toEqual({ ok: true, deletedPhotos: 0 });
    await drainQueue();
    expect(await db.characterSheet.findUniqueOrThrow({ where: { id: start.sheetId } })).toMatchObject({ status: "approved", bibleStatus: "ready" });
  });

  it("with photos too, the photos come first and the description fills in the rest", async () => {
    const biscuit = await created(createPet(userId, describedDog));
    expect((await addPhoto(userId, biscuit, await photo(), false)).ok).toBe(true);
    const start = await startCharacterSheet(userId, biscuit, { style: "painted-whimsy" });
    if (!start.ok) throw new Error(start.message);
    await drainQueue();
    const sent = image.sheets[0];
    expect(sent.photos).toHaveLength(1);
    expect(sent.prompt).toContain("The attached photos show a real family pet, a dog.");
    expect(sent.prompt).toContain("The family also describes this pet: a small dog");
    expect(sent.prompt).toContain("draw only the pet that matches this description");
    expect(sent.prompt).toContain("where a photo is unclear, or it and the description disagree, follow the description");
  });

  it("a description that stops being valid before the job runs fails the try without calling the artist", async () => {
    const biscuit = await created(createPet(userId, describedDog));
    const start = await startCharacterSheet(userId, biscuit, { style: "painted-whimsy" });
    if (!start.ok) throw new Error(start.message);
    await db.childProfile.update({ where: { id: biscuit }, data: { petLook: { size: "small" } } });
    await drainQueue();
    expect(image.sheets).toEqual([]);
    expect(await db.characterSheet.findUniqueOrThrow({ where: { id: start.sheetId } })).toMatchObject({ status: "failed", error: "Nothing to draw Biscuit from. Add a photo or describe Biscuit, then try again." });
  });
});

describe("the family screen", () => {
  function form(fields: Record<string, string | File>, rows: string[]) {
    const fd = new FormData();
    for (const r of rows) fd.append("row", r);
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    return fd;
  }
  const dogFields = (key: string) => ({
    [`dogBreed_${key}`]: "terrier mix",
    [`dogSize_${key}`]: "small",
    [`dogColors_${key}`]: " golden tan with a white chest ",
    [`dogCoat_${key}`]: "short-wiry",
    [`dogEars_${key}`]: "floppy",
    [`dogTail_${key}`]: "",
  });

  it("reads a described dog's fields and keeps its photo, but never a cat's description", async () => {
    const jpg = new File([await photo()], "b.jpg", { type: "image/jpeg" });
    const fd = form({ kind_1: "pet", firstName_1: "Biscuit", species_1: "dog", describe_1: "on", ...dogFields("1"), photo_1: jpg, kind_2: "pet", firstName_2: "Mittens", species_2: "cat", describe_2: "on", ...dogFields("2"), photo_2: jpg }, ["1", "2"]);
    const [b, m] = familyFromForm(fd).rows;
    expect(b).toMatchObject({ kind: "pet", describe: true, petLook: { breed: "terrier mix", size: "small", colors: "golden tan with a white chest", coat: "short-wiry", ears: "floppy", tail: undefined } });
    expect(b.photo).toBeInstanceOf(File);
    expect(m.describe).toBeUndefined();
    expect(m.petLook).toBeUndefined();
    expect(m.photo).toBeInstanceOf(File);
    expect(dogLookFromForm(fd, "_1").colors).toBe("golden tan with a white chest");
  });

  it("saves a described dog and starts drawing it straight away; a missing field stops the save under that row", async () => {
    const bad = await saveFamily(userId, familyFromForm(form({ kind_1: "pet", firstName_1: "Biscuit", species_1: "dog", describe_1: "on", [`dogSize_1`]: "small" }, ["1"])));
    expect(bad).toMatchObject({ ok: false, rows: { "1": { errors: { "petLook.colors": expect.any(String), "petLook.coat": expect.any(String), "petLook.ears": expect.any(String) } } } });
    expect(await db.childProfile.count()).toBe(0);

    const good = await saveFamily(userId, familyFromForm(form({ kind_1: "pet", firstName_1: "Biscuit", species_1: "dog", describe_1: "on", ...dogFields("1") }, ["1"])));
    expect(good).toMatchObject({ ok: true, saved: [{ name: "Biscuit", kind: "pet", photo: "drawing" }] });
    await drainQueue();
    expect(image.sheets[0]).toMatchObject({ subject: "pet", photos: [] });
  });
});

describe("saving the pet's edit page", () => {
  /** The pet form as a parent fills it in, with the dog's description ticked or not. */
  function petForm(id: string, describe: boolean, about = "") {
    const fd = new FormData();
    for (const [k, v] of Object.entries({ id, firstName: "Biscuit", species: "dog", about, ...(describe ? { describe: "on", dogSize: "small", dogColors: "golden tan", dogCoat: "short-wiry", dogEars: "floppy" } : {}) })) fd.set(k, v);
    return fd;
  }
  /** The page the action sends the parent to (Next.js redirects by throwing). */
  async function goesTo(run: Promise<unknown>) {
    try {
      await run;
    } catch (e) {
      const digest = String((e as { digest?: string }).digest ?? "");
      if (digest.startsWith("NEXT_REDIRECT")) return digest.split(";")[2];
      throw e;
    }
    return null;
  }

  it("starts drawing a dog the moment it is first described, if it has no character yet", async () => {
    const rex = await created(createPet(userId, { firstName: "Biscuit", species: "dog" }));
    expect(await goesTo(savePetAction(null, petForm(rex, true)))).toBe(`/children/${rex}/character`);
    expect(await db.characterSheet.count({ where: { childId: rex } })).toBe(1);
  });

  it("never starts a paid drawing when an already described dog is saved again (a new name or note)", async () => {
    const biscuit = await created(createPet(userId, describedDog));
    // No character yet (never drawn, deleted or failed): saving the form only saves.
    expect(await goesTo(savePetAction(null, petForm(biscuit, true, "Steals socks")))).toBe(`/children/${biscuit}`);
    expect(await db.characterSheet.count()).toBe(0);
    expect((await db.childProfile.findUniqueOrThrow({ where: { id: biscuit } })).about).toBe("Steals socks");
  });

  it("the button says when saving will draw, and the credits it uses", async () => {
    const rex = await created(createPet(userId, { firstName: "Rex", species: "beagle" }));
    const fresh = renderToStaticMarkup(await EditPet({ params: Promise.resolve({ id: rex }), searchParams: Promise.resolve({ describe: "1", from: "character" }) }));
    expect(fresh).toContain("Save and draw Rex");
    expect(fresh).toContain("paid for with credits");
    const biscuit = await created(createPet(userId, describedDog));
    const again = renderToStaticMarkup(await EditPet({ params: Promise.resolve({ id: biscuit }), searchParams: Promise.resolve({}) }));
    expect(again).toContain("Save changes");
    expect(again).not.toContain("paid for with credits");
  });
});

describe("a described dog's photo gets a gentler check", () => {
  it("keeps a blurry photo of a described dog, with a note, but not of an undescribed one", async () => {
    photoVerdict = blurry;
    const biscuit = await created(createPet(userId, describedDog));
    const rex = await created(createPet(userId, { firstName: "Rex", species: "dog" }));
    expect(await addPhoto(userId, biscuit, await photo(), false)).toEqual({ ok: true, photoId: expect.any(String), note: DESCRIBED_PHOTO_NOTE });
    expect(await addPhoto(userId, rex, await photo(), false)).toMatchObject({ ok: false, problems: ["The pet is blurry."] });
    expect(await db.childPhoto.count({ where: { childId: biscuit } })).toBe(1);
    expect(await db.childPhoto.count({ where: { childId: rex } })).toBe(0);
    // A clear photo needs no note.
    photoVerdict = { faces: 1, ok: true, problems: [], relaxedOk: true };
    expect(await addPhoto(userId, biscuit, await photo(), false)).toEqual({ ok: true, photoId: expect.any(String) });
  });

  it("never keeps a photo with a person in it, described or not", async () => {
    photoVerdict = withPerson;
    const biscuit = await created(createPet(userId, describedDog));
    expect(await addPhoto(userId, biscuit, await photo(), false)).toMatchObject({ ok: false, problems: [withPerson.problems[0]] });
    expect(await db.childPhoto.count()).toBe(0);
  });

  it("on the family screen, a described dog's blurry photo is kept and drawn from with the description", async () => {
    photoVerdict = blurry;
    const fd = new FormData();
    fd.append("row", "1");
    for (const [k, v] of Object.entries({ kind_1: "pet", firstName_1: "Biscuit", species_1: "dog", describe_1: "on", dogSize_1: "small", dogColors_1: "golden tan", dogCoat_1: "short-wiry", dogEars_1: "floppy" })) fd.set(k, v);
    fd.set("photo_1", new File([await photo()], "b.jpg", { type: "image/jpeg" }));
    const res = await saveFamily(userId, familyFromForm(fd));
    expect(res).toMatchObject({ ok: true, saved: [{ name: "Biscuit", photo: "drawing" }] });
    expect(res.ok && res.saved[0].note).toBeUndefined();
    await drainQueue();
    expect(image.sheets[0].photos).toHaveLength(1);
    expect(image.sheets[0].description).toMatch(/^a small dog/);
  });

  it("on the family screen, a photo with a person in it is left out, and the dog is still drawn from the description", async () => {
    photoVerdict = withPerson;
    const fd = new FormData();
    fd.append("row", "1");
    for (const [k, v] of Object.entries({ kind_1: "pet", firstName_1: "Biscuit", species_1: "dog", describe_1: "on", dogSize_1: "small", dogColors_1: "golden tan", dogCoat_1: "short-wiry", dogEars_1: "floppy" })) fd.set(k, v);
    fd.set("photo_1", new File([await photo()], "b.jpg", { type: "image/jpeg" }));
    const res = await saveFamily(userId, familyFromForm(fd));
    expect(res).toMatchObject({ ok: true, saved: [{ name: "Biscuit", photo: "drawing", note: `The photo wasn't used: ${withPerson.problems[0]}` }] });
    await drainQueue();
    expect(image.sheets[0].photos).toEqual([]);
  });
});

describe("the pages", () => {
  it("the character page shows the description, and draws from it with no photo", async () => {
    const biscuit = await created(createPet(userId, describedDog));
    const html = renderToStaticMarkup(await CharacterPage({ params: Promise.resolve({ id: biscuit }), searchParams: Promise.resolve({}) }));
    expect(html).toContain("1. Photos or a description");
    expect(html).toContain("How Biscuit looks");
    expect(html).toContain("We draw Biscuit from this description.");
    expect(html).toContain("golden tan with a white chest");
    expect(html).toContain("Short and wiry");
    expect(html).toContain(`/pets/${biscuit}/edit?from=character`);
    // The Draw button works (no "add a photo first" block).
    expect(html).not.toContain("Add a photo or describe Biscuit, then");
  });

  it("an undescribed dog's character page offers to describe it instead of a photo", async () => {
    const rex = await created(createPet(userId, { firstName: "Rex", species: "beagle" }));
    const html = renderToStaticMarkup(await CharacterPage({ params: Promise.resolve({ id: rex }), searchParams: Promise.resolve({}) }));
    expect(html).toContain("No photo of Rex? Describe Rex instead");
    expect(html).toContain(`/pets/${rex}/edit?describe=1&amp;from=character`);
    expect(html).toContain("Add a photo or describe Rex, then");
    // Any other pet keeps the photo page as it was.
    const mittens = await created(createPet(userId, { firstName: "Mittens", species: "cat" }));
    const cat = renderToStaticMarkup(await CharacterPage({ params: Promise.resolve({ id: mittens }), searchParams: Promise.resolve({}) }));
    expect(cat).toContain("1. Photos");
    expect(cat).not.toContain("Describe Mittens");
  });

  it("the edit page opens with the description ticked from the character page, and the long look line left out", async () => {
    const rex = await created(createPet(userId, { firstName: "Rex", species: "beagle", look: "Brown and white" }));
    const fresh = renderToStaticMarkup(await EditPet({ params: Promise.resolve({ id: rex }), searchParams: Promise.resolve({ describe: "1", from: "character" }) }));
    expect(fresh).toContain("Describe Rex");
    expect(fresh).toContain('name="dogColors"');
    expect(fresh).toContain('name="from" value="character"');
    const biscuit = await created(createPet(userId, describedDog));
    const edit = renderToStaticMarkup(await EditPet({ params: Promise.resolve({ id: biscuit }), searchParams: Promise.resolve({}) }));
    expect(edit).toContain("Edit Biscuit");
    expect(edit).toContain('value="golden tan with a white chest"');
    expect(edit).not.toContain('name="look"');
  });
});
