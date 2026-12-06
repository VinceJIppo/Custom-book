import { beforeEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { db } from "@/lib/db";
import { createChild } from "@/lib/children/service";
import { addPhoto, approveSheetOption, deleteCharacterSheet, saveBible, startCharacterSheet } from "@/lib/characters/service";
import { bibleFieldsFor, checkBibleInput } from "@/lib/characters/bibleFields";
import { BIBLE_LIMITS, CharacterBibleSchema } from "@/lib/schemas/story";
import { BibleForm } from "@/components/CharacterForms";
import { drainQueue } from "@/lib/jobs/runner";
import { enqueue } from "@/lib/jobs/queue";
import { resetProviders } from "@/lib/providers/registry";
import { makeUser, resetDb } from "./helpers";

const details = {
  hair: "shoulder-length wavy chestnut brown hair with a side part, held back by a small yellow clip on the left",
  eyes: "large warm hazel-brown eyes with long dark lashes and a little fleck of gold in the left iris",
  skinTone: "light olive",
  faceShape: "round face with full cheeks",
  glasses: "none",
  freckles: "a few light freckles across the nose",
  signatureOutfit: "a mustard-yellow raincoat with big wooden toggle buttons over a navy and white striped dress, white socks and red rubber boots",
  otherDetails: "",
};

describe("checking the details a parent types", () => {
  it("keeps the words exactly (trimmed, spaces tidied), never cut", () => {
    const r = checkBibleInput({ ...details, hair: `  ${details.hair}\n` , eyes: details.eyes.replace(/ /g, "  ") }, {});
    expect(r).toEqual({ ok: true, bible: details });
    // Eyes longer than the old 80-character cut are kept whole.
    expect(details.eyes.length).toBeGreaterThan(80);
  });

  it("names the field and the reason when one is too long or too short", () => {
    const long = checkBibleInput({ ...details, eyes: "x".repeat(BIBLE_LIMITS.eyes + 5) }, {});
    expect(long).toEqual({ ok: false, field: "eyes", message: `Eyes: please keep it to ${BIBLE_LIMITS.eyes} characters (it has ${BIBLE_LIMITS.eyes + 5}).` });
    const short = checkBibleInput({ ...details, hair: "a" }, {});
    expect(short).toMatchObject({ ok: false, field: "hair", message: "Hair: please describe it in a few words." });
    // Only spaces counts as empty: glasses can't be saved blank.
    expect(checkBibleInput({ ...details, glasses: "   " }, {})).toMatchObject({ ok: false, field: "glasses", message: 'Glasses: please describe it in a few words, or write "none".' });
    // Other details may be left empty.
    expect(checkBibleInput({ ...details, otherDetails: "" }, {}).ok).toBe(true);
  });

  it("uses the pet's words for a pet, and a baby or pet never has glasses", () => {
    expect(checkBibleInput({ ...details, hair: "a" }, { pet: true })).toMatchObject({ ok: false, field: "hair", message: "Coat: please describe it in a few words." });
    const baby = checkBibleInput({ ...details, glasses: "round glasses" }, { newborn: true });
    expect(baby.ok && baby.bible.glasses).toBe("none");
    expect(bibleFieldsFor({ newborn: true }).map((f) => f.key)).not.toContain("glasses");
    expect(bibleFieldsFor({ pet: true }).find((f) => f.key === "signatureOutfit")?.label).toBe("Collar");
  });

  it("the AI's description is still cut at the same limits, so nothing longer is ever stored", () => {
    const parsed = CharacterBibleSchema.parse({ ...details, eyes: "y ".repeat(80) });
    expect(parsed.eyes.length).toBeLessThanOrEqual(BIBLE_LIMITS.eyes);
    expect(parsed.eyes.endsWith("...")).toBe(true);
  });

  it("the form's boxes take exactly as much as is kept, and show the whole text", () => {
    const html = renderToStaticMarkup(createElement(BibleForm, { childId: "c1", sheetId: "s1", bible: details }));
    for (const [key, max] of Object.entries(BIBLE_LIMITS)) expect(html).toMatch(new RegExp(`<textarea name="${key}"[^>]*maxLength="${max}"`));
    expect(html).toContain(details.signatureOutfit);
    expect(html).not.toContain('type="text"');
  });
});

describe("saving a character's details", () => {
  let userId: string;
  let childId: string;
  beforeEach(async () => {
    resetProviders();
    await resetDb();
    userId = (await makeUser()).id;
    const child = await createChild(userId, { firstName: "Mia", age: 5, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    childId = child.id;
    await db.childProfile.update({ where: { id: childId }, data: { deleteOriginalsAfterApproval: false } });
    await addPhoto(userId, childId, await sharp({ create: { width: 800, height: 1000, channels: 3, background: "#d0b090" } }).jpeg().toBuffer(), true);
  });

  async function approved(style: string) {
    const r = await startCharacterSheet(userId, childId, { style });
    if (!r.ok) throw new Error(r.message);
    await drainQueue();
    await approveSheetOption(userId, r.sheetId, 0);
    await drainQueue();
    return r.sheetId;
  }

  it("stores long details whole and says which field is wrong instead of cutting it", async () => {
    const sheetId = await approved("crayon");
    expect(await saveBible(userId, sheetId, details)).toEqual({ ok: true, bible: details });
    expect((await db.characterSheet.findUniqueOrThrow({ where: { id: sheetId } })).bible).toEqual(details);
    const tooLong = await saveBible(userId, sheetId, { ...details, faceShape: "z".repeat(BIBLE_LIMITS.faceShape + 1) });
    expect(tooLong).toMatchObject({ ok: false, field: "faceShape" });
    // Nothing changed.
    expect((await db.characterSheet.findUniqueOrThrow({ where: { id: sheetId } })).bible).toEqual(details);
  });

  it("deleting one character never stops another drawing's description from being written", async () => {
    const older = await approved("crayon");
    const newer = await approved("bold-comic");
    // The newer drawing's description is still waiting to be written.
    await db.characterSheet.update({ where: { id: newer }, data: { bible: undefined, bibleStatus: "pending" } });
    await enqueue("character.bible", { sheetId: newer }, { userId, childId });
    await enqueue("character.bible", { sheetId: older }, { userId, childId });
    expect((await deleteCharacterSheet(userId, older)).ok).toBe(true);
    const jobs = await db.generationJob.findMany({ where: { type: "character.bible", childId, status: { in: ["queued", "cancelled"] } } });
    const byStatus = (id: string) => jobs.filter((j) => (j.payload as { sheetId?: string }).sheetId === id).map((j) => j.status);
    expect(byStatus(older)).toEqual(["cancelled"]);
    expect(byStatus(newer)).toEqual(["queued"]);
  });
});
