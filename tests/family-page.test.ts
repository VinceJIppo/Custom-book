import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import type { ModerationProvider } from "@/lib/providers/moderation/types";
import type { PhotoCheck, PhotoSubject, VisionProvider } from "@/lib/providers/vision/types";
import { FAMILY_CONSENT, familyFromForm, saveFamily, type FamilyRow } from "@/lib/children/family";
import { FAMILY_MAX_ROWS, PETS_NOT_YET, photoPermissionText, safeReturnTo, type FamilyState } from "@/lib/family";
import { SavedLine } from "@/components/FamilyForm";
import { HOUSE_STYLE } from "@/lib/schemas/theme";
import { makeUser, resetDb } from "./helpers";

// The server action reads the signed-in parent and revalidates; outside Next.js those are stand-ins.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// The form moves on to the characters after a save; outside Next.js the router is a stand-in.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: () => {}, replace: () => {} }),
}));
// The switch for pets on this page (lib/features.ts), on unless a test turns it off.
const features = vi.hoisted(() => ({ live: true }));
vi.mock("@/lib/features", () => ({
  get FAMILY_EXTRAS_LIVE() {
    return features.live;
  },
}));

import { saveFamilyAction } from "@/app/people/actions";
import AddFamilyMembers from "@/app/people/new/page";

const jpeg = (color = "#a08060") => sharp({ create: { width: 800, height: 1000, channels: 3, background: color } }).jpeg().toBuffer();
const file = async (name: string, color?: string) => new File([new Uint8Array(await jpeg(color))], name, { type: "image/jpeg" });

/** A photo check that records whose photo it was told it is; a photo file named "blurry..." fails. */
function recordingVision() {
  const subjects: Array<PhotoSubject | undefined> = [];
  const fail = { value: false };
  const v: VisionProvider = {
    name: "fake",
    model: "fake-vision",
    async checkPhoto(_photo, subject) {
      subjects.push(subject);
      const value: PhotoCheck = fail.value ? { faces: 2, ok: false, problems: ["We found 2 people in this photo. Crop to just one."] } : { faces: 1, ok: true, problems: [] };
      return { value, usage: { provider: "fake", costUsd: 0.01 } };
    },
    async checkPage() {
      throw new Error("not used");
    },
  };
  return { v, subjects, fail };
}

/** A word check that records what it is asked about and refuses "zombie". */
class RecordingModeration implements ModerationProvider {
  readonly name = "mock";
  readonly texts: string[] = [];
  async check(text: string) {
    this.texts.push(text);
    return /zombie/i.test(text) ? { ok: false, categories: ["scary"], message: "Let's keep it gentle." } : { ok: true, categories: [] };
  }
}

const grownUp = (key: string, over: Partial<FamilyRow> = {}): FamilyRow => ({ key, kind: "grownup", firstName: "Bina", relationship: "Mom", pronouns: "she", ...over });
const pet = (key: string, over: Partial<FamilyRow> = {}): FamilyRow => ({ key, kind: "pet", firstName: "Biscuit", species: "beagle", ...over });
const kid = (key: string, over: Partial<FamilyRow> = {}): FamilyRow => ({ key, kind: "child", firstName: "Oliver", age: "3", pronouns: "he", ...over });
const baby = (key: string, over: Partial<FamilyRow> = {}): FamilyRow => ({ key, kind: "child", firstName: "Mila", pronouns: "she", newborn: true, babyLook: { hairAmount: "fuzz", hairColor: "dark-brown", eyeColor: "brown", skinTone: "light-olive" }, ...over });

let userId: string;
let vision: ReturnType<typeof recordingVision>;
let moderation: RecordingModeration;

beforeEach(async () => {
  features.live = true;
  await resetDb();
  session.user = await makeUser();
  userId = session.user.id;
  vision = recordingVision();
  moderation = new RecordingModeration();
  resetProviders({ vision: vision.v, moderation, image: new MockImageProvider(), upscaler: new MockUpscaler(), story: new MockStoryProvider() });
});
afterEach(() => resetProviders());

describe("where Continue goes", () => {
  it("keeps a path on this site and sends anything else home", () => {
    for (const ok of ["/", "/books/new?childId=abc123", "/books/new?childId=abc&advanced=1#cast", "/children/x1/character"]) expect(safeReturnTo(ok), ok).toBe(ok);
    // Dot segments that resolve to "//host" are refused too.
    for (const bad of ["//evil.example", "/\\evil.example", "https://evil.example/", "javascript:alert(1)", "books/new", "", " /books", "/books new", "/a\nb", "/a\\b", "/..//evil.example", "/.//evil.example", "/%2e%2e//evil.example", "/books/..//evil.example", undefined, null, ["/books"], `/${"a".repeat(600)}`]) {
      expect(safeReturnTo(bad), String(bad)).toBe("/");
    }
  });
});

describe("saving several family members at once", () => {
  it("checks every row first: one wrong row saves nothing, and each row gets its own errors", async () => {
    const res = await saveFamily(userId, {
      consent: false,
      rows: [grownUp("1"), pet("2", { species: undefined }), grownUp("3", { firstName: "Grandpa", relationship: undefined, pronouns: undefined }), pet("4", { firstName: "R2D2" })],
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.message).toMatch(/^Nothing was saved yet/);
    expect(Object.keys(res.rows).sort()).toEqual(["2", "3", "4"]);
    expect(res.rows["2"].errors).toEqual({ species: "What kind of animal? For example dog or cat." });
    expect(res.rows["3"].errors).toEqual({ relationship: "Who are they to the children? For example Mom, Dad or Grandma.", pronouns: "Choose male or female." });
    expect(res.rows["4"].errors.firstName).toMatch(/Letters/);
    expect(await db.childProfile.count({ where: { userId } })).toBe(0);
  });

  it("a row the word check refuses saves nothing, and the message sits under that row", async () => {
    const res = await saveFamily(userId, { consent: false, rows: [grownUp("1"), pet("7", { species: "zombie dog" })] });
    expect(res).toEqual({ ok: false, message: expect.stringMatching(/^Nothing was saved yet/), rows: { "7": { errors: {}, message: "Let's keep it gentle." } }, consent: undefined });
    expect(await db.childProfile.count({ where: { userId } })).toBe(0);
  });

  it("a grown-up's photo needs the permission box (a pet's doesn't), or nothing is saved", async () => {
    const photo = await file("mom.jpg");
    const res = await saveFamily(userId, { consent: false, rows: [grownUp("1", { photo }), pet("2")] });
    expect(res).toMatchObject({ ok: false, consent: FAMILY_CONSENT, rows: {} });
    expect(await db.childProfile.count({ where: { userId } })).toBe(0);
    expect(vision.subjects).toEqual([]);
    // A pet's photo alone needs no permission box.
    const petOnly = await saveFamily(userId, { consent: false, rows: [pet("2", { photo: await file("biscuit.jpg") })] });
    expect(petOnly.ok).toBe(true);
  });

  it("refuses more than six at once", async () => {
    const rows = Array.from({ length: FAMILY_MAX_ROWS + 1 }, (_, i) => pet(String(i + 1)));
    expect(await saveFamily(userId, { consent: false, rows })).toMatchObject({ ok: false, message: "Add up to 6 family members at a time." });
    expect(await saveFamily(userId, { consent: false, rows: [] })).toMatchObject({ ok: false });
    expect(await db.childProfile.count({ where: { userId } })).toBe(0);
  });

  it("creates grown-ups and pets, checks each photo for the right subject, and starts the drawing when it passes", async () => {
    const res = await saveFamily(userId, {
      consent: true,
      rows: [grownUp("1", { photo: await file("mom.jpg") }), pet("2", { photo: await file("biscuit.jpg") }), grownUp("3", { firstName: "Grandpa", relationship: "Grandpa", pronouns: "he" })],
    });
    if (!res.ok) throw new Error(JSON.stringify(res));
    const [mom, biscuit, grandpa] = res.saved;
    expect(res.saved.map((s) => [s.key, s.name, s.kind, s.photo])).toEqual([
      ["1", "Bina", "grownup", "drawing"],
      ["2", "Biscuit", "pet", "drawing"],
      ["3", "Grandpa", "grownup", "none"],
    ]);
    // The pet's photo is checked as a pet's (one animal, no people); the grown-up's as a person's.
    expect(vision.subjects).toEqual(["grownup", "pet"]);
    expect(await db.childProfile.findUniqueOrThrow({ where: { id: biscuit.id } })).toMatchObject({ kind: "pet", species: "beagle", firstName: "Biscuit", pronouns: "they", age: 0 });
    expect(await db.childProfile.findUniqueOrThrow({ where: { id: mom.id } })).toMatchObject({ kind: "grownup", relationship: "Mom", pronouns: "she", guardianConsentAt: expect.any(Date) });
    expect(await db.childProfile.findUniqueOrThrow({ where: { id: grandpa.id } })).toMatchObject({ kind: "grownup", relationship: "Grandpa", pronouns: "he" });
    // A pet's photo never records the permission box.
    expect((await db.childProfile.findUniqueOrThrow({ where: { id: biscuit.id } })).guardianConsentAt).toBeNull();
    // Each photo is stored, and each drawing has started in the house style.
    for (const s of [mom, biscuit]) {
      expect(await db.childPhoto.count({ where: { childId: s.id } })).toBe(1);
      expect(await db.characterSheet.findFirst({ where: { childId: s.id } })).toMatchObject({ style: HOUSE_STYLE, status: "generating" });
    }
    expect(await db.characterSheet.count({ where: { childId: grandpa.id } })).toBe(0);
    // Typed words are checked, once per row. The family page's own button words (Mom, Grandpa) need no check.
    expect(moderation.texts).toEqual(["beagle"]);
  });

  it("keeps every profile when a photo fails its check, and says what to fix", async () => {
    vision.fail.value = true;
    const res = await saveFamily(userId, { consent: true, rows: [grownUp("1", { photo: await file("mom-and-me.jpg") }), pet("2")] });
    if (!res.ok) throw new Error(JSON.stringify(res));
    expect(res.saved[0]).toMatchObject({ name: "Bina", photo: "fix", note: "We found 2 people in this photo. Crop to just one." });
    expect(res.saved[1]).toMatchObject({ name: "Biscuit", photo: "none" });
    expect(await db.childProfile.count({ where: { userId } })).toBe(2);
    // The photo that failed is not stored, and nothing is drawn.
    expect(await db.childPhoto.count()).toBe(0);
    expect(await db.characterSheet.count()).toBe(0);
  });

  it("a photo that passes still keeps its profile when the drawing can't start (today's free budget)", async () => {
    // Drawings priced as Gemini (nothing is drawn here), with room for one in today's free budget.
    Object.assign(process.env, { IMAGE_PROVIDER: "gemini", FREE_DAILY_BUDGET_USD: "0.2" });
    resetConfigCache();
    try {
      const res = await saveFamily(userId, { consent: false, rows: [pet("1", { photo: await file("a.jpg") }), pet("2", { firstName: "Pepper", species: "cat", photo: await file("b.jpg") })] });
      if (!res.ok) throw new Error(JSON.stringify(res));
      expect(res.saved[0].photo).toBe("drawing");
      expect(res.saved[1]).toMatchObject({ name: "Pepper", photo: "added", note: expect.stringMatching(/busy today/) });
      expect(await db.childPhoto.count({ where: { childId: res.saved[1].id } })).toBe(1);
      expect(await db.characterSheet.count({ where: { childId: res.saved[1].id } })).toBe(0);
    } finally {
      delete process.env.IMAGE_PROVIDER;
      delete process.env.FREE_DAILY_BUDGET_USD;
      resetConfigCache();
    }
  });
});

describe("children on the family screen", () => {
  it("a child's photo needs the permission box, a newborn needs no photo, and a child without an age gets a plain error", async () => {
    const noAge = await saveFamily(userId, { consent: false, rows: [kid("1", { age: undefined }), baby("2", { babyLook: { hairAmount: "some", eyeColor: "brown", skinTone: "fair" } })] });
    expect(noAge).toMatchObject({ ok: false, rows: { "1": { errors: { age: "Add their age, 1 to 12." } }, "2": { errors: { "babyLook.hairColor": "Pick a hair color, or choose No hair yet." } } } });
    const photo = await file("oliver.jpg");
    expect(await saveFamily(userId, { consent: false, rows: [kid("1", { photo })] })).toMatchObject({ ok: false, consent: FAMILY_CONSENT });
    expect(await db.childProfile.count({ where: { userId } })).toBe(0);
  });

  it("saves a brother with a photo and a newborn sister drawn from her description, next to a grown-up", async () => {
    const res = await saveFamily(userId, { consent: true, rows: [kid("1", { photo: await file("oliver.jpg") }), baby("2"), grownUp("3")] });
    if (!res.ok) throw new Error(JSON.stringify(res));
    expect(res.saved.map((s) => [s.key, s.name, s.kind, s.photo, !!s.newborn])).toEqual([
      ["1", "Oliver", "child", "drawing", false],
      ["2", "Mila", "child", "drawing", true],
      ["3", "Bina", "grownup", "none", false],
    ]);
    const [oliver, mila] = res.saved;
    expect(await db.childProfile.findUniqueOrThrow({ where: { id: oliver.id } })).toMatchObject({ kind: "child", age: 3, pronouns: "he", newborn: false, guardianConsentAt: expect.any(Date) });
    expect(await db.childProfile.findUniqueOrThrow({ where: { id: mila.id } })).toMatchObject({ kind: "child", age: 0, pronouns: "she", newborn: true, look: expect.stringContaining("brown") });
    // Only Oliver's photo is checked, as a child's; Mila's drawing starts from her description.
    expect(vision.subjects).toEqual(["child"]);
    expect(await db.childPhoto.count({ where: { childId: mila.id } })).toBe(0);
    for (const s of [oliver, mila]) expect(await db.characterSheet.findFirst({ where: { childId: s.id } })).toMatchObject({ style: HOUSE_STYLE, status: "generating" });
  });

  it("checks and keeps every photo before any drawing starts", async () => {
    const res = await saveFamily(userId, { consent: true, rows: [pet("1", { photo: await file("a.jpg") }), grownUp("2", { photo: await file("b.jpg") }), kid("3", { photo: await file("c.jpg") })] });
    if (!res.ok) throw new Error(JSON.stringify(res));
    expect(res.saved.map((s) => s.photo)).toEqual(["drawing", "drawing", "drawing"]);
    const photos = await db.childPhoto.findMany({ where: { child: { userId } }, select: { createdAt: true } });
    const sheets = await db.characterSheet.findMany({ where: { child: { userId } }, select: { createdAt: true } });
    expect(photos).toHaveLength(3);
    expect(sheets).toHaveLength(3);
    // A drawing sets credits aside as it starts, so it must never come before a later person's photo check.
    expect(Math.max(...photos.map((p) => +p.createdAt))).toBeLessThanOrEqual(Math.min(...sheets.map((s) => +s.createdAt)));
  });

  it("when today's free budget runs out partway, everyone is saved with their photo, and the rest say why", async () => {
    // Room for one drawing (priced as Gemini) after the photo checks.
    Object.assign(process.env, { IMAGE_PROVIDER: "gemini", FREE_DAILY_BUDGET_USD: "0.2" });
    resetConfigCache();
    try {
      const res = await saveFamily(userId, { consent: true, rows: [pet("1", { photo: await file("a.jpg") }), grownUp("2", { photo: await file("b.jpg") }), kid("3", { photo: await file("c.jpg") })] });
      if (!res.ok) throw new Error(JSON.stringify(res));
      expect(res.saved.map((s) => [s.name, s.photo])).toEqual([
        ["Biscuit", "drawing"],
        ["Bina", "added"],
        ["Oliver", "added"],
      ]);
      expect(res.saved[1].note).toMatch(/busy today/);
      // Each later person keeps their photo, ready to draw from their page.
      for (const s of res.saved) expect(await db.childPhoto.count({ where: { childId: s.id } })).toBe(1);
    } finally {
      delete process.env.IMAGE_PROVIDER;
      delete process.env.FREE_DAILY_BUDGET_USD;
      resetConfigCache();
    }
  });

  it("a newborn whose drawing can't start is still saved, and says why", async () => {
    // Today's free budget has no room for one drawing priced as Gemini.
    Object.assign(process.env, { IMAGE_PROVIDER: "gemini", FREE_DAILY_BUDGET_USD: "0.1" });
    resetConfigCache();
    try {
      const res = await saveFamily(userId, { consent: false, rows: [baby("1")] });
      if (!res.ok) throw new Error(JSON.stringify(res));
      expect(res.saved[0]).toMatchObject({ name: "Mila", photo: "notStarted", newborn: true, note: expect.stringMatching(/busy today/) });
      expect(await db.childProfile.count({ where: { userId, newborn: true } })).toBe(1);
    } finally {
      delete process.env.IMAGE_PROVIDER;
      delete process.env.FREE_DAILY_BUDGET_USD;
      resetConfigCache();
    }
  });
});

describe("the permission box's words and the summary", () => {
  it("words the permission box for the photos on the page", () => {
    expect(photoPermissionText(0, 1)).toBe("These are photos of me, or this person has given me permission to upload them.");
    expect(photoPermissionText(1, 0)).toBe("I am this child\u2019s parent or legal guardian, or I have permission from their parent or legal guardian to upload their photos.");
    expect(photoPermissionText(2, 0)).toBe("I am these children\u2019s parent or legal guardian, or I have permission from their parents or legal guardians to upload their photos.");
    expect(photoPermissionText(1, 1)).toBe("I am this child\u2019s parent or legal guardian, or I have permission from their parent or legal guardian to upload their photos. The grown-ups in these photos are me or have given me permission to upload them.");
    expect(photoPermissionText(2, 3)).toBe("I am these children\u2019s parent or legal guardian, or I have permission from their parents or legal guardians to upload their photos. The grown-ups in these photos are me or have given me permission to upload them.");
  });

  it("says when a newborn was saved but the drawing didn't start, with a link to their page", () => {
    const html = renderToStaticMarkup(SavedLine({ s: { key: "1", id: "abc", name: "Mila", kind: "child", newborn: true, photo: "notStarted", note: "You have used this month's character tries." } }));
    expect(html).toContain("Mila: saved, but the drawing didn\u2019t start. You have used this month&#x27;s character tries.");
    expect(html).toContain('href="/children/abc/character"');
  });
});

describe("the Add family members page and its action", () => {
  function form(fields: Record<string, string | File>, rows: string[]) {
    const fd = new FormData();
    for (const r of rows) fd.append("row", r);
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    return fd;
  }

  it("reads each row from the form, including its photo", async () => {
    const photo = await file("biscuit.jpg");
    const fd = form({ kind_1: "grownup", firstName_1: " Bina ", relationship_1: "Mom", pronouns_1: "she", kind_9: "pet", firstName_9: "Biscuit", species_9: "beagle", photo_9: photo, consent: "on" }, ["1", "9", "bad key!"]);
    const input = familyFromForm(fd);
    expect(input.consent).toBe(true);
    expect(input.rows).toHaveLength(2);
    expect(input.rows[0]).toMatchObject({ key: "1", kind: "grownup", firstName: "Bina", relationship: "Mom", pronouns: "she", photo: null });
    expect(input.rows[1]).toMatchObject({ key: "9", kind: "pet", firstName: "Biscuit", species: "beagle" });
    expect(input.rows[1].photo).toBeInstanceOf(File);
  });

  it("reads a child row, and a newborn's look (a newborn's photo is dropped)", async () => {
    const fd = form(
      { kind_1: "child", firstName_1: "Oliver", age_1: "3", pronouns_1: "he", photo_1: await file("o.jpg"), kind_2: "child", firstName_2: "Mila", pronouns_2: "she", newborn_2: "on", age_2: "5", babyHair_2: "none", babyEyeColor_2: "blue", babySkinTone_2: "fair", photo_2: await file("m.jpg") },
      ["1", "2"],
    );
    const [o, m] = familyFromForm(fd).rows;
    expect(o).toMatchObject({ kind: "child", firstName: "Oliver", age: "3", newborn: false });
    expect(o.photo).toBeInstanceOf(File);
    expect(m).toMatchObject({ kind: "child", newborn: true, babyLook: { hairAmount: "none", eyeColor: "blue", skinTone: "fair" }, photo: null });
  });

  it("the action saves the rows for the signed-in parent and reports each one", async () => {
    const fd = form({ kind_1: "pet", firstName_1: "Biscuit", species_1: "beagle", photo_1: await file("biscuit.jpg"), kind_2: "grownup", firstName_2: "Bina", relationship_2: "Mom", pronouns_2: "she" }, ["1", "2"]);
    const res: FamilyState = await saveFamilyAction(null, fd);
    if (!res.ok) throw new Error(JSON.stringify(res));
    expect(res.saved.map((s) => [s.name, s.kind, s.photo])).toEqual([
      ["Biscuit", "pet", "drawing"],
      ["Bina", "grownup", "none"],
    ]);
    expect(vision.subjects).toEqual(["pet"]);
    expect(await db.childProfile.count({ where: { userId, kind: "pet", species: "beagle" } })).toBe(1);
  });

  it("each row starts by asking who this is: one button each for children, grown-ups and pets", async () => {
    const html = renderToStaticMarkup(await AddFamilyMembers({ searchParams: Promise.resolve({ add: "child" }) }));
    expect(html).toContain("Who is this?");
    const buttons = [...html.matchAll(/class="ss-chip" aria-pressed="false">(?:<svg[\s\S]*?<\/svg>)?([^<]+)<\/button>/g)].map((m) => m[1]);
    expect(buttons).toEqual(["Girl", "Boy", "Newborn baby", "Mom", "Dad", "Grandma", "Grandpa", "Aunt", "Uncle", "Someone else", "Dog", "Cat", "Another pet"]);
    // Nothing else to fill in until a button is tapped: the button says the rest.
    for (const field of ["age_1", "newborn_1", "relationship_1", "species_1", "pronouns_1"]) expect(html).not.toContain(`name="${field}"`);
    expect(html).toContain('name="firstName_1"');
    expect(html).toContain('name="kind_1" value="child"');
    expect(html).toContain("+ Add someone else");
    expect(html).toContain("Brothers and sisters, grown-ups and pets");
  });

  it("starts with a grown-up row, or a pet row with ?add=pet, and has one persimmon button", async () => {
    const page = async (sp: Record<string, string>) => renderToStaticMarkup(await AddFamilyMembers({ searchParams: Promise.resolve(sp) }));
    const html = await page({});
    expect(html).toContain('<h1 class="heading">Add family members</h1>');
    expect(html.match(/ss-btn--primary/g)).toHaveLength(1);
    expect(html).toContain("Save family members");
    expect(html).toContain('name="kind_1" value="grownup"');
    expect(html).toContain('<datalist id="family-relationships">');
    expect(html).toContain("+ Add someone else");
    // No permission box until a grown-up has a photo.
    expect(html).not.toContain('name="consent"');
    const pets = await page({ add: "pet", returnTo: "//evil.example" });
    expect(pets).toContain('name="kind_1" value="pet"');
    expect(pets.match(/ss-btn--primary/g)).toHaveLength(1);
    expect(pets).toContain(">Dog</button>");
  });

  it("while pets are switched off, adds children and grown-ups only: no Pet choice, no pet button, no newborn box, and a pet sent anyway is refused", async () => {
    features.live = false;
    const page = async (sp: Record<string, string>) => renderToStaticMarkup(await AddFamilyMembers({ searchParams: Promise.resolve(sp) }));
    expect(await page({ add: "child" })).not.toContain('name="newborn_1"');
    for (const html of [await page({}), await page({ add: "pet" })]) {
      expect(html).toContain('<h1 class="heading">Add family members</h1>');
      expect(html).not.toMatch(/pet|dog/i);
      expect(html).toContain("Brothers and sisters and grown-ups who can join the children in their stories");
      expect(html).toContain('name="kind_1" value="grownup"');
      expect(html).toContain(">Girl</button>");
      expect(html).toContain(">Mom</button>");
      expect(html).not.toContain("Newborn baby");
      expect(html).toContain("+ Add someone else");
      expect(html.match(/ss-btn--primary/g)).toHaveLength(1);
    }
    const sent = form({ kind_1: "grownup", firstName_1: "Bina", relationship_1: "Mom", pronouns_1: "she", kind_2: "pet", firstName_2: "Biscuit", species_2: "beagle" }, ["1", "2"]);
    expect(await saveFamilyAction(null, sent)).toEqual({ ok: false, message: PETS_NOT_YET, rows: {} });
    expect(await db.childProfile.count({ where: { userId } })).toBe(0);
    const grownUps = await saveFamilyAction(null, form({ kind_1: "grownup", firstName_1: "Bina", relationship_1: "Mom", pronouns_1: "she" }, ["1"]));
    expect(grownUps).toMatchObject({ ok: true, saved: [{ name: "Bina", kind: "grownup", photo: "none" }] });
  });
});
