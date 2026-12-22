import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import sharp from "sharp";
import { db } from "@/lib/db";
import { createChild, createGrownUp, createPet } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { requestNewArt } from "@/lib/books/pages";
import { loadAppearance } from "@/lib/books/appearance";
import { drainQueue } from "@/lib/jobs/runner";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { resetProviders } from "@/lib/providers/registry";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { GeminiImageProvider } from "@/lib/providers/gemini/image";
import { buildEditPrompt, buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import { petBibleText, type CharacterBible } from "@/lib/schemas/story";
import { HOUSE_STYLE } from "@/lib/schemas/theme";
import type { EditRequest } from "@/lib/providers/image/types";
import type { ImageData } from "@/lib/providers/types";
import type { StoryContext } from "@/lib/providers/story/types";
import { BibleForm } from "@/components/CharacterForms";
import { SavedLine } from "@/components/FamilyForm";
import { makeUser, resetDb, sampleChild, sampleOptions, superhero } from "./helpers";

const none = { colors: [], animals: [], foods: [], activities: [] };
const baby = { hairAmount: "fuzz", hairColor: "light-brown", eyeColor: "dark-brown", skinTone: "light-olive" };
const scene = (action: string, characters: string[]) => ({ action, characters, setting: "home", mood: "warm", framing: "wide", mustShow: [], continuity: "" });
const png = async (): Promise<ImageData> => ({ data: await sharp({ create: { width: 64, height: 64, channels: 3, background: "#88aaff" } }).png().toBuffer(), mimeType: "image/png", width: 64, height: 64 });

/** What the describer notes for a beagle: the child's fields, each meaning an animal's trait. */
const petBible: CharacterBible = {
  hair: "short tan and white fur",
  eyes: "dark brown",
  skinTone: "black",
  faceShape: "long floppy ears and a soft muzzle",
  glasses: "none",
  freckles: "a white blaze down the nose",
  signatureOutfit: "a red collar",
  otherDetails: "a small beagle with a white-tipped tail",
};
const momBible: CharacterBible = { hair: "long curly black hair", eyes: "brown", skinTone: "warm brown", faceShape: "oval", glasses: "round glasses", freckles: "none", signatureOutfit: "a green cardigan", otherDetails: "" };

let userId: string;
beforeEach(async () => {
  resetProviders();
  await resetDb();
  await syncBuiltInThemes(true);
  userId = (await makeUser()).id;
});
afterEach(() => resetProviders());

describe("a pet is described as an animal in the story and the pictures", () => {
  it("the story's appearance notes use the pet's coat, nose and markings, never hair, skin or glasses", async () => {
    const pet = await createPet(userId, { firstName: "Biscuit", species: "beagle", pronouns: "he" });
    const mom = await createGrownUp(userId, { firstName: "Bina", relationship: "Mom", pronouns: "she" });
    if (!pet.ok || !mom.ok) throw new Error("setup");
    const sheet = (childId: string, bible: CharacterBible) => db.characterSheet.create({ data: { childId, style: HOUSE_STYLE, imageKeys: [], status: "approved", selectedIndex: 0, bible } });
    const petSheet = await sheet(pet.id, petBible);
    const momSheet = await sheet(mom.id, momBible);
    const ctx = {
      child: sampleChild,
      options: sampleOptions,
      theme: superhero(),
      cast: [
        { id: pet.id, kind: "pet", name: "Biscuit", species: "beagle", pronouns: "he", characterSheetId: petSheet.id },
        { id: mom.id, kind: "grownup", name: "Bina", nickname: "Mama", relationship: "Mom", pronouns: "she", characterSheetId: momSheet.id },
      ],
    } as StoryContext;
    const looks = { people: {}, ...(await loadAppearance({ characterSheetId: null }, ctx)) } as { people: Record<string, string> };
    expect(looks.people.Biscuit).toBe(petBibleText(petBible));
    expect(looks.people.Biscuit).toBe("coat: short tan and white fur; eyes: dark brown; nose: black; head and ears: long floppy ears and a soft muzzle; markings: a white blaze down the nose; collar: a red collar; a small beagle with a white-tipped tail");
    expect(looks.people.Biscuit).not.toMatch(/hair|skin tone|glasses/);
    // A person keeps the person's wording.
    expect(looks.people.Mama).toMatch(/^hair: long curly black hair; eyes: brown; skin tone: warm brown; glasses: round glasses;/);
  });

  it("the picture prompt describes the pet's sheet as an animal's", async () => {
    const prompt = buildIllustrationPrompt({
      characterRef: null,
      bible: null,
      childName: "Teddy",
      scene: scene("Biscuit naps beside Teddy", ["Teddy", "Biscuit"]),
      style: "crayon",
      aspect: 1,
      textZone: "bottom",
      palette: [],
      label: "Page 1",
      cast: [
        { name: "Biscuit", label: "Teddy's beagle", kind: "pet", species: "beagle", image: await png(), bible: petBible },
        { name: "Mama", label: "Teddy's mom", kind: "grownup", image: null, bible: momBible },
      ],
    });
    expect(prompt).toContain(`The first attached image is the approved character sheet for Biscuit, Teddy's beagle. Draw Biscuit exactly like that sheet (${petBibleText(petBible)}), in the same art style`);
    const biscuitLine = prompt.split("\n").find((l) => l.includes("for Biscuit"))!;
    expect(biscuitLine).not.toMatch(/hair:|skin tone:|glasses:|freckles:|usual outfit:/);
    // A grown-up's sheet still reads as a person's.
    expect(prompt).toMatch(/Mama, Teddy's mom, looks like this \(hair: long curly black hair; eyes: brown; skin tone: warm brown; face: oval; glasses: round glasses;/);
  });
});

describe("a picture edit keeps a newborn hero a newborn", () => {
  it("the edit prompt carries the newborn rule only for a newborn hero", () => {
    const base = { instruction: "make the blanket blue", style: HOUSE_STYLE, childName: "Rosie", hasCharacterRef: true, textZone: null } as const;
    expect(buildEditPrompt({ ...base, heroNewborn: true })).toContain(
      "Rosie is a tiny newborn baby on every page: held in someone's arms, carried in a sling, lying in a pram, crib or on a blanket; never standing, walking, crawling, sitting up alone or holding things; always dressed;",
    );
    expect(buildEditPrompt(base)).not.toMatch(/newborn/);
  });

  it("the Gemini adapter sends the newborn rule with an edit", async () => {
    const out = (await png()).data.toString("base64");
    const bodies: Array<{ input: Array<{ type: string; text?: string }> }> = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return Response.json({ steps: [{ type: "model_output", content: [{ type: "image", data: out, mime_type: "image/png" }] }] });
    }) as unknown as typeof fetch;
    const g = new GeminiImageProvider({ apiKey: "k", model: "gemini-nano-banana-2.1", pageSize: "auto", fetchImpl });
    const edit: EditRequest = { image: await png(), instruction: "make the blanket blue", characterRef: await png(), style: HOUSE_STYLE, childName: "Rosie", textZone: null, heroNewborn: true };
    await g.editIllustration(edit);
    await g.editIllustration({ ...edit, heroNewborn: undefined });
    expect(bodies[0].input[0].text).toContain("Rosie is a tiny newborn baby on every page");
    expect(bodies[1].input[0].text).not.toContain("newborn");
  });

  it("the page editor's picture change for a newborn's book asks for a newborn", async () => {
    const rosie = await createChild(userId, { firstName: "Rosie", age: 0, newborn: true, babyLook: baby, pronouns: "she", favorites: none, friends: [] });
    if (!rosie.ok) throw new Error("setup");
    const edits: EditRequest[] = [];
    const image = new MockImageProvider();
    const edit = image.editIllustration.bind(image);
    image.editIllustration = async (input) => {
      edits.push(input);
      return edit(input);
    };
    resetProviders({ image });
    const welcome = (await listThemesForUser(userId)).find((t) => t.slug === "welcome-little-one")!;
    const res = await createAndStartBook(userId, {
      childId: rosie.id,
      themeId: welcome.id,
      options: { length: 16, readingLevel: "2-4", style: HOUSE_STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false, voice: "quiet-wisdom", starterId: "welcome-little-one" },
    });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();
    const page = await db.page.findFirstOrThrow({ where: { bookId: res.bookId, kind: "story", imageKey: { not: null } }, orderBy: { index: "asc" } });
    expect(await requestNewArt(userId, page.id, "edit", "make the blanket blue")).toMatchObject({ ok: true });
    await drainQueue();
    expect(edits).toHaveLength(1);
    expect(edits[0]).toMatchObject({ childName: "Rosie", instruction: "make the blanket blue", heroNewborn: true });
  });
});

describe("newborn stories go only with newborn heroes", () => {
  it("refuses the newborn story for an older child, and any other story for a newborn", async () => {
    const oliver = await createChild(userId, { firstName: "Oliver", age: 5, pronouns: "he", favorites: none, friends: [] });
    const rosie = await createChild(userId, { firstName: "Rosalind", nickname: "Rosie", age: 0, newborn: true, babyLook: baby, pronouns: "she", favorites: none, friends: [] });
    if (!oliver.ok || !rosie.ok) throw new Error("setup");
    const themes = await listThemesForUser(userId);
    const welcome = themes.find((t) => t.slug === "welcome-little-one")!.id;
    const hero = themes.find((t) => t.slug === "superhero-squad")!.id;
    const options = { length: 16, readingLevel: "2-4", style: HOUSE_STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false };
    expect(await createAndStartBook(userId, { childId: oliver.id, themeId: welcome, options })).toEqual({ ok: false, message: "That story is made for a newborn baby. Please pick another story for Oliver." });
    expect(await createAndStartBook(userId, { childId: rosie.id, themeId: hero, options })).toEqual({
      ok: false,
      message: "Rosie is a newborn, so Rosie's book needs a story made for newborns. Please pick one of those.",
    });
    expect(await db.book.count()).toBe(0);
    // Each with its own kind of story is fine.
    expect((await createAndStartBook(userId, { childId: rosie.id, themeId: welcome, options })).ok).toBe(true);
    expect((await createAndStartBook(userId, { childId: oliver.id, themeId: hero, options })).ok).toBe(true);
    // First Year at Home follows the first year, so it takes a newborn and an older child alike.
    const firstYear = themes.find((t) => t.slug === "best-seat-in-the-house")!.id;
    expect((await createAndStartBook(userId, { childId: rosie.id, themeId: firstYear, options })).ok).toBe(true);
    expect((await createAndStartBook(userId, { childId: oliver.id, themeId: firstYear, options })).ok).toBe(true);
  });
});

describe("small newborn and family page pieces", () => {
  it("a newborn's detail form has no glasses field (it is always none)", () => {
    const bible = { ...momBible, glasses: "none" };
    const form = (props: { pet?: boolean; newborn?: boolean }) => renderToStaticMarkup(createElement(BibleForm, { childId: "c1", sheetId: "s1", bible, ...props }));
    const newborn = form({ newborn: true });
    expect(newborn).not.toContain(">Glasses<");
    expect(newborn).toContain('<input type="hidden" name="glasses" value="none"/>');
    expect(newborn).toContain(">Hair<");
    expect(form({})).toContain(">Glasses<");
    expect(form({})).not.toContain('type="hidden" name="glasses"');
  });

  it("the summary says what happened to each person at the save (a record that never goes out of date), with a link to their page", () => {
    const line = (s: Parameters<typeof SavedLine>[0]["s"]) => renderToStaticMarkup(createElement(SavedLine, { s }));
    const base = { key: "1", id: "p1", name: "Grandpa", kind: "grownup" as const };
    expect(line({ ...base, photo: "drawing" })).toMatch(/Started drawing Grandpa\. <a [^>]*href="\/children\/p1\/character"[^>]*>Open Grandpa’s page<\/a>/);
    expect(line({ ...base, photo: "fix", note: "We found 2 people in this photo." })).toMatch(/Grandpa: the photo wasn’t used: We found 2 people in this photo\. <a [^>]*href="\/children\/p1\/character"[^>]*>Open Grandpa’s page<\/a>/);
    expect(line({ ...base, photo: "none" })).toMatch(/Grandpa: saved with no photo\. <a [^>]*href="\/children\/p1\/character"[^>]*>Open Grandpa’s page<\/a>/);
    expect(line({ ...base, photo: "added", note: "You've used your character tries." })).toContain("Grandpa: photo added. You&#x27;ve used your character tries.");
  });
});
