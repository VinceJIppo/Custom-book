import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { childSnapshot, createChild, createGrownUp, createPet, getChild, listPeople, updateChild, updatePet } from "@/lib/children/service";
import { resetProviders } from "@/lib/providers/registry";
import type { ModerationProvider } from "@/lib/providers/moderation/types";
import { HOUSE_STYLE } from "@/lib/schemas/theme";
import type { StartSheetResult } from "@/lib/characters/service";
import { PETS_NOT_YET } from "@/lib/family";
import { makeUser, resetDb } from "./helpers";

// The server action reads the signed-in parent, revalidates and redirects; outside Next.js those are stand-ins.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// The switch for newborns and pets (lib/features.ts), on unless a test turns it off.
const features = vi.hoisted(() => ({ live: true }));
vi.mock("@/lib/features", () => ({
  get FAMILY_EXTRAS_LIVE() {
    return features.live;
  },
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error(`redirect ${url}`), { url });
  },
}));
// Starting a drawing is the character service's job (and its own tests'); here it says yes, no, or fails.
const drawing = vi.hoisted(() => ({ calls: [] as Array<{ userId: string; childId: string; input: { style: string } }>, result: null as StartSheetResult | Error | null }));
vi.mock("@/lib/characters/service", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/characters/service")>();
  return {
    ...real,
    startCharacterSheet: async (userId: string, childId: string, input: { style: string }) => {
      drawing.calls.push({ userId, childId, input });
      if (drawing.result instanceof Error) throw drawing.result;
      return drawing.result ?? real.startCharacterSheet(userId, childId, input);
    },
  };
});

import { saveChildAction } from "@/app/actions";
import { savePetAction } from "@/app/pets/actions";

/** A word check that records every text it is asked about, and refuses "zombie". */
class RecordingModeration implements ModerationProvider {
  readonly name = "mock";
  readonly texts: string[] = [];
  async check(text: string) {
    this.texts.push(text);
    return /zombie/i.test(text) ? { ok: false, categories: ["scary"], message: "Let's keep it gentle." } : { ok: true, categories: [] };
  }
}

const none = { colors: [], animals: [], foods: [], activities: [] };
const baby = { hairAmount: "fuzz", hairColor: "light-brown", eyeColor: "dark-brown", skinTone: "light-olive" };

function form(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

/** Runs a server action and returns where it redirected to (or throws what it returned instead). */
async function redirectOf(run: Promise<unknown>): Promise<string> {
  try {
    const res = await run;
    throw new Error(`no redirect: ${JSON.stringify(res)}`);
  } catch (err) {
    if (err && typeof err === "object" && "url" in err) return String((err as { url: string }).url);
    throw err;
  }
}

let moderation: RecordingModeration;
let userId: string;

beforeEach(async () => {
  moderation = new RecordingModeration();
  resetProviders({ moderation });
  await resetDb();
  session.user = await makeUser();
  userId = session.user.id;
  drawing.calls = [];
  drawing.result = null;
  features.live = true;
});
afterEach(() => resetProviders());

describe("newborn profiles", () => {
  it("a newborn is saved with age 0, the flag, the baby look and the look sentence the artist reads", async () => {
    const res = await createChild(userId, { firstName: "Juniper", nickname: "June", age: "7", newborn: true, pronouns: "she", favorites: none, friends: [], babyLook: { ...baby, details: "chubby cheeks and a dimple" } });
    if (!res.ok) throw new Error(JSON.stringify(res));
    const row = await db.childProfile.findUniqueOrThrow({ where: { id: res.id } });
    expect(row).toMatchObject({ kind: "child", age: 0, newborn: true, babyLook: { ...baby, details: "chubby cheeks and a dimple" } });
    expect(row.look).toBe("a newborn baby with a soft fuzz of fine light brown hair, dark brown eyes and light olive skin; chubby cheeks and a dimple");
    // The book snapshot carries the flag and the look.
    expect(childSnapshot(row)).toMatchObject({ age: 0, newborn: true, babyLook: { hairAmount: "fuzz" } });
  });

  it("refuses a newborn without a look, and an ordinary child aged 0", async () => {
    const noLook = await createChild(userId, { firstName: "June", age: 0, newborn: true, pronouns: "she", favorites: none, friends: [] });
    expect(noLook).toMatchObject({ ok: false, errors: { babyLook: "Tell us how the baby looks." } });
    const blank = await createChild(userId, { firstName: "June", age: 0, newborn: true, pronouns: "she", favorites: none, friends: [], babyLook: { ...baby, hairColor: "", eyeColor: "" } });
    expect(blank).toMatchObject({ ok: false, errors: { "babyLook.hairColor": expect.any(String), "babyLook.eyeColor": "Pick an eye color." } });
    expect(await createChild(userId, { firstName: "Mia", age: 0, pronouns: "she", favorites: none, friends: [] })).toMatchObject({ ok: false, errors: { age: "Age must be 1 to 12" } });
    expect(await db.childProfile.count()).toBe(0);
  });

  it("the baby's details go through the protected-name check and the one word check per save", async () => {
    const named = await createChild(userId, { firstName: "June", age: 0, newborn: true, pronouns: "she", favorites: none, friends: [], babyLook: { ...baby, details: "looks just like Spider-Man" } });
    expect(named).toMatchObject({ ok: false, errors: { "babyLook.details": expect.any(String) } });
    expect(moderation.texts).toEqual([]); // refused before any paid check

    const scary = await createChild(userId, { firstName: "June", age: 0, newborn: true, pronouns: "she", favorites: { ...none, colors: ["yellow"] }, friends: [], babyLook: { ...baby, details: "a zombie grin" } });
    expect(scary).toMatchObject({ ok: false, message: "Let's keep it gentle." });
    // One check covers every free-text field, the baby's details included.
    expect(moderation.texts).toEqual(["yellow. a zombie grin"]);
    expect(await db.childProfile.count()).toBe(0);
  });

  it("unticking newborn clears the baby look, and the child needs an age again", async () => {
    const res = await createChild(userId, { firstName: "June", age: 0, newborn: true, pronouns: "she", favorites: none, friends: [], babyLook: baby });
    if (!res.ok) throw new Error("setup");
    expect(await updateChild(userId, res.id, { firstName: "June", age: 0, pronouns: "she", favorites: none, friends: [] })).toMatchObject({ ok: false, errors: { age: expect.any(String) } });
    expect(await updateChild(userId, res.id, { firstName: "June", age: 1, pronouns: "she", favorites: none, friends: [], babyLook: baby })).toEqual({ ok: true, id: res.id });
    expect(await db.childProfile.findUniqueOrThrow({ where: { id: res.id } })).toMatchObject({ age: 1, newborn: false, babyLook: null, look: null });
  });
});

describe("pet profiles", () => {
  it("a pet is saved with its kind of animal and never as a child or grown-up", async () => {
    const res = await createPet(userId, { firstName: "Biscuit", species: "golden retriever puppy", look: "fluffy golden coat", about: "steals socks" });
    if (!res.ok) throw new Error(JSON.stringify(res));
    expect(await db.childProfile.findUniqueOrThrow({ where: { id: res.id } })).toMatchObject({ kind: "pet", species: "golden retriever puppy", pronouns: "they", age: 0, look: "fluffy golden coat", about: "steals socks", newborn: false });
    expect((await listPeople(userId)).map((p) => p.kind)).toEqual(["pet"]);
    // The kind can't be smuggled in.
    const sneaky = await createPet(userId, { firstName: "Rex", species: "dog", kind: "child" });
    if (!sneaky.ok) throw new Error("setup");
    expect((await db.childProfile.findUniqueOrThrow({ where: { id: sneaky.id } })).kind).toBe("pet");
  });

  it("checks the name, the kind of animal and the words like any other profile", async () => {
    expect(await createPet(userId, { firstName: "Biscuit" })).toMatchObject({ ok: false, errors: { species: "What kind of animal? For example dog or cat." } });
    expect(await createPet(userId, { firstName: "B1scuit!", species: "dog" })).toMatchObject({ ok: false, errors: { firstName: expect.any(String) } });
    expect(await createPet(userId, { firstName: "Biscuit", species: "dog", look: "dressed as Spider-Man" })).toMatchObject({ ok: false, errors: { look: expect.any(String) } });
    expect(moderation.texts).toEqual([]);
    expect(await createPet(userId, { firstName: "Biscuit", species: "dog", about: "a zombie dog" })).toMatchObject({ ok: false, message: "Let's keep it gentle." });
    expect(moderation.texts).toEqual(["dog. a zombie dog"]);
    expect(await db.childProfile.count()).toBe(0);
  });

  it("updates only this parent's pets, and child and grown-up edits never touch a pet", async () => {
    const pet = await createPet(userId, { firstName: "Biscuit", species: "dog" });
    const child = await createChild(userId, { firstName: "Mia", age: 5, pronouns: "she", favorites: none, friends: [] });
    const mom = await createGrownUp(userId, { firstName: "Bina", relationship: "Mom", pronouns: "she" });
    if (!pet.ok || !child.ok || !mom.ok) throw new Error("setup");
    expect(await updatePet(userId, pet.id, { firstName: "Biscuit", species: "beagle", pronouns: "he" })).toEqual({ ok: true, id: pet.id });
    expect(await db.childProfile.findUniqueOrThrow({ where: { id: pet.id } })).toMatchObject({ species: "beagle", pronouns: "he" });

    expect(await updatePet(userId, child.id, { firstName: "Mia", species: "cat" })).toMatchObject({ ok: false, message: "Pet not found." });
    expect(await updatePet(userId, mom.id, { firstName: "Bina", species: "cat" })).toMatchObject({ ok: false, message: "Pet not found." });
    expect(await updateChild(userId, pet.id, { firstName: "Biscuit", age: 3, pronouns: "he", favorites: none, friends: [] })).toMatchObject({ ok: false, message: "Child not found." });
    const stranger = await makeUser("someone@example.com");
    expect(await updatePet(stranger.id, pet.id, { firstName: "Mine", species: "dog" })).toMatchObject({ ok: false, message: "Pet not found." });
    expect(await getChild(userId, child.id)).toMatchObject({ kind: "child", species: null });
    expect(await db.childProfile.findUniqueOrThrow({ where: { id: pet.id } })).toMatchObject({ kind: "pet", firstName: "Biscuit", species: "beagle" });
  });
});

describe("saving from the forms", () => {
  const newbornForm = (extra: Record<string, string> = {}) =>
    form({ firstName: "Juniper", pronouns: "she", newborn: "on", age: "9", babyHair: "some", babyHairColor: "black", babyHairTexture: "", babyEyeColor: "brown", babySkinTone: "deep-brown", babyDetails: "", ...extra });

  it("a new newborn starts drawing straight away and goes to the character page", async () => {
    drawing.result = { ok: true, sheetId: "sheet_1" };
    const url = await redirectOf(saveChildAction(null, newbornForm()));
    const row = await db.childProfile.findFirstOrThrow({ where: { userId } });
    expect(url).toBe(`/children/${row.id}/character?new=1`);
    expect(drawing.calls).toEqual([{ userId, childId: row.id, input: { style: HOUSE_STYLE } }]);
    // The form's hidden age is ignored for a newborn.
    expect(row).toMatchObject({ age: 0, newborn: true, babyLook: { hairAmount: "some", hairColor: "black", eyeColor: "brown", skinTone: "deep-brown" } });
    expect(row.look).toBe("a newborn baby with some short soft black hair, brown eyes and deep brown skin");
  });

  it("the real form sends no age at all for a newborn (the field is removed when the box is ticked)", async () => {
    drawing.result = { ok: true, sheetId: "sheet_1" };
    const fd = newbornForm({ babyHair: "none", babyHairColor: "red" });
    fd.delete("age");
    const url = await redirectOf(saveChildAction(null, fd));
    const row = await db.childProfile.findFirstOrThrow({ where: { userId } });
    expect(url).toBe(`/children/${row.id}/character?new=1`);
    // No hair: the color sent anyway is dropped from the look and the sentence.
    expect(row).toMatchObject({ age: 0, newborn: true, babyLook: { hairAmount: "none", eyeColor: "brown", skinTone: "deep-brown" } });
    expect(row.babyLook).not.toHaveProperty("hairColor");
    expect(row.look).toBe("a newborn baby with no hair yet (a smooth little bald head), brown eyes and deep brown skin");
  });

  it("when the drawing can't start, the profile is kept and the reason travels to the character page", async () => {
    drawing.result = { ok: false, message: "You've used this month's character drawings. They refill on the 1st & more." };
    const url = await redirectOf(saveChildAction(null, newbornForm()));
    const row = await db.childProfile.findFirstOrThrow({ where: { userId } });
    expect(url).toBe(`/children/${row.id}/character?new=1&drawNote=${encodeURIComponent("You've used this month's character drawings. They refill on the 1st & more.")}`);
    expect(new URL(url, "http://x").searchParams.get("drawNote")).toBe("You've used this month's character drawings. They refill on the 1st & more.");

    // Even a failure inside the drawing service keeps the profile and says so, rather than crashing.
    drawing.result = new Error("database is busy");
    const url2 = await redirectOf(saveChildAction(null, newbornForm({ firstName: "Rosa" })));
    expect(url2).toMatch(/^\/children\/\w+\/character\?new=1&drawNote=We(%20|\+)couldn/);
    expect(await db.childProfile.count({ where: { userId, newborn: true } })).toBe(2);
  });

  it("with the real drawing service, a new newborn is drawn from the description with no photo and no note", async () => {
    const url = await redirectOf(saveChildAction(null, newbornForm()));
    const row = await db.childProfile.findFirstOrThrow({ where: { userId } });
    expect(drawing.calls).toHaveLength(1);
    expect(url).toBe(`/children/${row.id}/character?new=1`);
    expect(await db.childPhoto.count({ where: { childId: row.id } })).toBe(0);
    expect(await db.characterSheet.findMany({ where: { childId: row.id } })).toMatchObject([{ status: "generating", style: HOUSE_STYLE }]);
  });

  it("other children, and edits, don't start a drawing; a refused save returns the errors", async () => {
    const url = await redirectOf(saveChildAction(null, form({ firstName: "Mia", age: "5", pronouns: "she" })));
    const mia = await db.childProfile.findFirstOrThrow({ where: { userId } });
    expect(url).toBe(`/children/${mia.id}/character?new=1`);
    expect(mia).toMatchObject({ age: 5, newborn: false, babyLook: null });
    // Ticking newborn on an existing child saves the look without drawing on its own, and goes back to their page.
    expect(await redirectOf(saveChildAction(null, newbornForm({ id: mia.id, firstName: "Mia" })))).toBe(`/children/${mia.id}/character`);
    expect(await db.childProfile.findUniqueOrThrow({ where: { id: mia.id } })).toMatchObject({ age: 0, newborn: true });
    expect(drawing.calls).toEqual([]);

    const refused = await saveChildAction(null, newbornForm({ babyEyeColor: "", babySkinTone: "" }));
    expect(refused).toMatchObject({ ok: false, errors: { "babyLook.eyeColor": "Pick an eye color.", "babyLook.skinTone": "Pick a skin tone." } });
    expect(drawing.calls).toEqual([]);
  });

  it("a new pet goes on to its photos; an edited pet back to its page", async () => {
    const url = await redirectOf(savePetAction(null, form({ firstName: "Biscuit", species: "dog", pronouns: "", look: "", about: "" })));
    const pet = await db.childProfile.findFirstOrThrow({ where: { userId } });
    expect(url).toBe(`/children/${pet.id}/character?new=1`);
    expect(pet).toMatchObject({ kind: "pet", species: "dog", pronouns: "they", look: null });
    expect(await redirectOf(savePetAction(null, form({ id: pet.id, firstName: "Biscuit", species: "cat", pronouns: "she" })))).toBe(`/children/${pet.id}/character`);
    expect(await db.childProfile.findUniqueOrThrow({ where: { id: pet.id } })).toMatchObject({ species: "cat", pronouns: "she" });
    expect(await savePetAction(null, form({ firstName: "Biscuit", species: "" }))).toMatchObject({ ok: false, errors: { species: expect.any(String) } });
  });

  it("while pets are switched off, a new pet is refused and a pet already added can still be edited", async () => {
    const pet = await createPet(userId, { firstName: "Biscuit", species: "dog" });
    if (!pet.ok) throw new Error("setup");
    features.live = false;
    expect(await savePetAction(null, form({ firstName: "Pepper", species: "cat" }))).toEqual({ ok: false, errors: {}, message: PETS_NOT_YET });
    expect(await db.childProfile.count({ where: { userId, kind: "pet" } })).toBe(1);
    expect(await redirectOf(savePetAction(null, form({ id: pet.id, firstName: "Biscuit", species: "beagle" })))).toBe(`/children/${pet.id}/character`);
    expect(await db.childProfile.findUniqueOrThrow({ where: { id: pet.id } })).toMatchObject({ species: "beagle" });
  });
});
