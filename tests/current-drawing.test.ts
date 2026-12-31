import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { createChild, createGrownUp } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { approveStory } from "@/lib/books/pictures";
import { guideWithLook, newerDrawings, newerDrawingsToShow, switchToCurrentDrawing } from "@/lib/books/currentDrawing";
import { getBookForUser } from "@/lib/books/service";
import { appearanceText } from "@/lib/books/appearance";
import { maybeFinalizeBook } from "@/lib/jobs/handlers/finalize";
import { enqueue } from "@/lib/jobs/queue";
import { drainQueue } from "@/lib/jobs/runner";
import { resetProviders } from "@/lib/providers/registry";
import { resetConfigCache } from "@/lib/config";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { getStorage } from "@/lib/storage";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { MockVisionProvider } from "@/lib/providers/vision/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import type { IllustrationRequest } from "@/lib/providers/image/types";
import type { CharacterBible } from "@/lib/schemas/story";
import { newerDrawingText } from "@/components/NewerDrawing";
import { bookLooks, retiredDetails } from "@/lib/books/realLooks";
import { buildIllustrationPrompt } from "@/lib/providers/image/prompt";
import { getBookProgress } from "@/lib/books/progress";
import { orderableExports } from "@/lib/orders/service";
import { restoreVersion } from "@/lib/books/pages";
import { bookSpentSoFar, jobEstimate, redrawsUsd } from "@/lib/spending/hold";
import { SITE_BUSY } from "@/lib/spending/lock";
import { holdSiteLock, makeUser, resetDb } from "./helpers";

const STYLE = "crayon";
const options = { length: 12, readingLevel: "4-6", style: STYLE, trimSize: "square-8.5", includePet: false, includeFriend: false };
const bible = (hair: string): CharacterBible => ({ hair, eyes: "brown", skinTone: "warm tan", faceShape: "oval", glasses: "none", freckles: "none", signatureOutfit: "a green cardigan", otherDetails: "" });
const OLD = bible("long red curls");
const NEW = bible("a short silver bob");

describe("using someone's current drawing in a book", () => {
  let userId: string;
  let oliverId: string;
  let karlaId: string;
  let themeId: string;
  let reqs: IllustrationRequest[];

  async function sheet(childId: string, b: CharacterBible, opts: { approvedAt: Date; status?: string; bibleStatus?: string; newborn?: boolean }) {
    const key = `users/${userId}/children/${childId}/sheets/${b.hair.replace(/\W+/g, "-")}-${opts.newborn ? "baby" : "photo"}.png`;
    await getStorage().put(key, await sharp({ create: { width: 48, height: 48, channels: 3, background: { r: 200, g: 180, b: 160 } } }).png().toBuffer(), "image/png");
    return db.characterSheet.create({
      data: { childId, style: STYLE, status: opts.status ?? "approved", round: 1, imageKeys: [key], selectedIndex: 0, approvedAt: opts.approvedAt, bible: b as unknown as Prisma.InputJsonValue, bibleStatus: opts.bibleStatus ?? "ready", newborn: !!opts.newborn },
    });
  }

  /** Karla drawn again: the new drawing is approved and the old one retired, as approveSheetOption does. */
  async function drawKarlaAgain(extra: { bibleStatus?: string } = {}) {
    await db.characterSheet.updateMany({ where: { childId: karlaId, status: "approved" }, data: { status: "rejected" } });
    const s = await sheet(karlaId, NEW, { approvedAt: new Date(Date.now() + 60_000), ...extra });
    await db.childProfile.update({ where: { id: karlaId }, data: { activeCharacterSheetId: s.id } });
    return s;
  }

  /** A finished book with Karla in it, her old drawing frozen in, and her on pages 2 and 5 and the cover. */
  async function finishedBook(cover = true) {
    const res = await createAndStartBook(userId, { childId: oliverId, themeId, options: { ...options, cast: [{ profileId: karlaId }] } });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();
    const book = await db.book.findUniqueOrThrow({ where: { id: res.bookId }, include: { pages: { where: { kind: "story" }, orderBy: { index: "asc" } } } });
    expect(book.status).toBe("ready");
    for (const p of book.pages) {
      const scene = p.scene as { characters: string[]; action: string };
      const withKarla = p.storyNumber === 2 || p.storyNumber === 5;
      await db.page.update({ where: { id: p.id }, data: { scene: { ...scene, characters: withKarla ? ["Oliver", "Aunt Karla"] : ["Oliver"], action: "Oliver looks up at the sky", mustShow: [] } as Prisma.InputJsonValue, text: withKarla ? p.text : "Oliver looked up at the stars." } });
    }
    const outline = book.outline as Record<string, unknown> & { coverScene: { characters: string[] } };
    await db.book.update({
      where: { id: book.id },
      data: {
        outline: {
          ...outline,
          coverScene: { ...outline.coverScene, characters: cover ? ["Oliver", "Aunt Karla"] : ["Oliver"], action: "Oliver waves", mustShow: [] },
          characters: [
            { name: "Oliver", species: "a boy", look: "as on the character sheet" },
            { name: "Aunt Karla", species: "a grown-up woman", look: appearanceText(OLD) },
          ],
        } as Prisma.InputJsonValue,
      },
    });
    reqs.length = 0;
    return book.id;
  }

  beforeEach(async () => {
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
    themeId = (await listThemesForUser(userId)).find((t) => t.slug === "superhero-squad")!.id;
    const img = new MockImageProvider();
    reqs = [];
    const draw = img.generateIllustration.bind(img);
    img.generateIllustration = async (req) => {
      reqs.push(req);
      return draw(req);
    };
    resetProviders({ image: img, upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider() });
    const oliver = await createChild(userId, { firstName: "Oliver", age: 5, pronouns: "he", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    const karla = await createGrownUp(userId, { firstName: "Karla", relationship: "Aunt", pronouns: "she" });
    if (!oliver.ok || !karla.ok) throw new Error("setup");
    oliverId = oliver.id;
    karlaId = karla.id;
    await sheet(karlaId, OLD, { approvedAt: new Date() });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.env.STORY_REVIEW = "false";
    resetConfigCache();
    resetProviders();
  });

  it("the book page's offer reuses the book the page read, and reads everyone's drawings in one query (not one per person)", async () => {
    const bookId = await finishedBook();
    await drawKarlaAgain();
    const withoutLinks = (list: Awaited<ReturnType<typeof newerDrawingsToShow>>) => list.map(({ oldUrl, newUrl, ...d }) => ({ ...d, oldUrl: !!oldUrl, newUrl: !!newUrl }));
    const byId = await newerDrawingsToShow(userId, bookId);
    expect(byId.map((d) => d.personId)).toEqual([karlaId]);
    const book = await getBookForUser(userId, bookId);
    const findBook = vi.spyOn(db.book, "findFirst");
    const sheetOne = vi.spyOn(db.characterSheet, "findFirst");
    const sheetMany = vi.spyOn(db.characterSheet, "findMany");
    const reused = await newerDrawingsToShow(userId, book!);
    // The same offer, with its pictures, from the book already read.
    expect(withoutLinks(reused)).toEqual(withoutLinks(byId));
    expect(findBook).not.toHaveBeenCalled();
    // The book's drawings, everyone's current ones and the ones it was made with: a query each, for the whole cast.
    expect(sheetOne).not.toHaveBeenCalled();
    expect(sheetMany.mock.calls.length).toBeLessThanOrEqual(4);
    // The book still uses the drawing it was made with: nothing to leave out, found without a query per person.
    sheetMany.mockClear();
    const looks = await bookLooks(await db.book.findUniqueOrThrow({ where: { id: bookId } }));
    expect(looks.earlier).toEqual({});
    expect(sheetOne).not.toHaveBeenCalled();
    expect(sheetMany).toHaveBeenCalledTimes(2);
  });

  it("offers nothing while the book uses everyone's current drawing", async () => {
    const bookId = await finishedBook();
    expect(await newerDrawings(userId, bookId)).toEqual([]);
    // Someone else's book is never offered, whatever its drawings.
    const other = await makeUser("other@example.com");
    await drawKarlaAgain();
    expect(await newerDrawings(other.id, bookId)).toEqual([]);
    expect(await switchToCurrentDrawing(other.id, bookId, karlaId)).toEqual({ ok: false, message: "Book not found." });
  });

  it("switches a finished book to Karla's current drawing and redraws only the pages she is on and the cover", async () => {
    const bookId = await finishedBook();
    const now = await drawKarlaAgain();
    const [offer, ...rest] = await newerDrawings(userId, bookId);
    expect(rest).toEqual([]);
    expect(offer).toMatchObject({ personId: karlaId, name: "Karla", star: false, sheetId: now.id, ready: true, pages: [2, 5], cover: true });
    expect(offer.estimateUsd).toBeGreaterThan(0);
    expect(newerDrawingText({ ...offer, finished: true })).toMatch(/^This book still shows Karla's earlier drawing\. We'll redraw pages 2 and 5, where Karla appears, and the cover with the current drawing\./);

    const before = await db.page.findMany({ where: { bookId, kind: "story" }, orderBy: { index: "asc" } });
    expect(await switchToCurrentDrawing(userId, bookId, karlaId)).toEqual({ ok: true, pictures: 3 });
    // Each one counts toward the picture changes that come with the book.
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).pictureChanges).toBe(3);
    const book = await db.book.findUniqueOrThrow({ where: { id: bookId } });
    expect(book.status).toBe("generating");
    expect((book.castSnapshot as Array<{ id: string; characterSheetId: string }>).find((m) => m.id === karlaId)?.characterSheetId).toBe(now.id);
    // Her look in the book's character guide is the new drawing's; everyone else's is untouched.
    const guide = (book.outline as { characters: Array<{ name: string; look: string }> }).characters;
    expect(guide.find((c) => c.name === "Aunt Karla")?.look).toBe(appearanceText(NEW));
    expect(guide.find((c) => c.name === "Oliver")?.look).toBe("as on the character sheet");
    const jobs = await db.generationJob.findMany({ where: { bookId, status: "queued" } });
    expect(jobs.map((j) => j.type).sort()).toEqual(["book.cover", "page.illustrate", "page.illustrate"]);
    // A second press does nothing more.
    expect((await switchToCurrentDrawing(userId, bookId, karlaId)).ok).toBe(false);

    await drainQueue();
    const after = await db.page.findMany({ where: { bookId, kind: "story" }, orderBy: { index: "asc" }, include: { versions: true } });
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("ready");
    for (const p of after) {
      const old = before.find((b) => b.id === p.id)!;
      if (p.storyNumber === 2 || p.storyNumber === 5) {
        expect(p.imageKey).not.toBe(old.imageKey);
        expect(p.text).toBe(old.text);
        // The old picture is in the page's history and can be restored.
        expect(p.versions.map((v) => v.note)).toContain("Redraw with Karla's current drawing");
        expect(p.versions.find((v) => v.note === "Redraw with Karla's current drawing")?.imageKey).toBe(old.imageKey);
      } else {
        expect(p.imageKey).toBe(old.imageKey);
        expect(p.versions).toHaveLength(0);
      }
    }
    // Every new picture was drawn from her new drawing, and told to follow it.
    expect(reqs).toHaveLength(3);
    for (const r of reqs) {
      expect(r.cast?.find((c) => c.name === "Karla")?.bible?.hair).toBe("a short silver bob");
      expect(r.cast?.find((c) => c.name === "Karla")?.image).not.toBeNull();
      // It never asks for Karla where the page doesn't have her: only that she looks like her sheet.
      expect(r.note).toBe("Karla in this picture must look exactly as Karla's character sheet shows: the same face, hair and skin tone.");
    }
    expect(await newerDrawings(userId, bookId)).toEqual([]);
  });

  it("a page that never got its picture isn't one of the picture changes, and its failed try is replaced", async () => {
    const bookId = await finishedBook();
    await drawKarlaAgain();
    const page = await db.page.findFirstOrThrow({ where: { bookId, storyNumber: 5 } });
    await db.page.update({ where: { id: page.id }, data: { imageKey: null, workingImageKey: null, imageStatus: "failed" } });
    const failed = await db.generationJob.findFirstOrThrow({ where: { bookId, pageId: page.id, type: "page.illustrate" } });
    await db.generationJob.update({ where: { id: failed.id }, data: { status: "failed" } });
    expect((await newerDrawings(userId, bookId))[0]).toMatchObject({ pages: [2, 5], cover: true, changes: 2 });
    expect(await switchToCurrentDrawing(userId, bookId, karlaId)).toEqual({ ok: true, pictures: 3 });
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).pictureChanges).toBe(2);
    await drainQueue();
    expect((await db.page.findUniqueOrThrow({ where: { id: page.id } })).imageKey).not.toBeNull();
    expect(await db.generationJob.count({ where: { bookId, status: "failed" } })).toBe(0);
  });

  it("says the site is busy and starts nothing when it waited too long for its turn at the free budget", async () => {
    const bookId = await finishedBook();
    await drawKarlaAgain();
    const lock = await holdSiteLock();
    try {
      expect(await switchToCurrentDrawing(userId, bookId, karlaId)).toEqual({ ok: false, message: SITE_BUSY });
    } finally {
      await lock.release();
    }
    const book = await db.book.findUniqueOrThrow({ where: { id: bookId } });
    expect(book.status).toBe("ready");
    expect(await db.generationJob.count({ where: { bookId, status: "queued" } })).toBe(0);
    expect((await db.user.findUniqueOrThrow({ where: { id: userId } })).moneyLockUntil).toBeNull();
    // Once the site is free again, the same press works.
    expect(await switchToCurrentDrawing(userId, bookId, karlaId)).toEqual({ ok: true, pictures: 3 });
  });

  it("holds only the new pictures' cost, shows whose drawing they use, and can't be ordered or restored over meanwhile", async () => {
    const bookId = await finishedBook();
    await db.book.update({ where: { id: bookId }, data: { estimatedCostUsd: 40 } });
    await drawKarlaAgain();
    const page2 = await db.page.findFirstOrThrow({ where: { bookId, storyNumber: 2 } });
    await db.pageVersion.create({ data: { pageId: page2.id, version: 0, text: page2.text, imageKey: page2.imageKey, layout: page2.layout, textZone: page2.textZone, note: "Layout: imageTop" } });
    expect((await switchToCurrentDrawing(userId, bookId, karlaId)).ok).toBe(true);
    const book = await db.book.findUniqueOrThrow({ where: { id: bookId } });
    // What it has spent plus the three new pictures, never the old $40 estimate.
    expect(book.estimatedCostUsd).toBeLessThan(5);
    expect((await getBookProgress(bookId, 12)).steps.find((s) => s.id === "art")?.detail).toBe("Redrawing the pictures with Karla's current drawing");
    expect((await orderableExports(userId, bookId)).exports).toEqual([]);
    const version = await db.pageVersion.findFirstOrThrow({ where: { pageId: page2.id } });
    expect(await restoreVersion(userId, page2.id, version.id)).toEqual({ ok: false, message: "This page's picture is being drawn. Restore it once it's done." });
  });

  it("sets aside a big family's crowded pages too, and says so in the price", async () => {
    const bookId = await finishedBook();
    await drawKarlaAgain();
    const { castSnapshot } = await db.book.findUniqueOrThrow({ where: { id: bookId } });
    const karla = (castSnapshot as Array<Record<string, unknown>>)[0];
    const more = ["Ava", "Ben", "Cora"].map((name) => ({ ...karla, id: `person-${name}`, name, characterSheetId: null }));
    await db.book.update({ where: { id: bookId }, data: { castSnapshot: [karla, ...more] as Prisma.InputJsonValue } });
    const checker = Object.assign(new MockVisionProvider(), { name: "anthropic" });
    resetProviders({ image: new MockImageProvider(), upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider(), vision: checker });
    process.env.IMAGE_PROVIDER = "gemini";
    resetConfigCache();
    try {
      const usual = 3 * jobEstimate("page.illustrate");
      const family = redrawsUsd(3, 4);
      expect(family).toBeGreaterThan(usual + 0.2);
      expect((await newerDrawings(userId, bookId))[0]).toMatchObject({ name: "Karla", pages: [2, 5], cover: true, estimateUsd: Math.round(family * 100) / 100 });
      expect(await switchToCurrentDrawing(userId, bookId, karlaId)).toEqual({ ok: true, pictures: 3 });
      expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).estimatedCostUsd! - (await bookSpentSoFar(bookId))).toBeCloseTo(family, 9);
    } finally {
      delete process.env.IMAGE_PROVIDER;
      resetConfigCache();
    }
  });

  it("finds a page a parent's picture change put Karla on, and never a page whose plan sends her away", async () => {
    const bookId = await finishedBook(false);
    const page7 = await db.page.findFirstOrThrow({ where: { bookId, storyNumber: 7 } });
    // Page 7 lists only Oliver, but the parent asked for Karla there with Change this picture.
    await db.pageVersion.create({ data: { pageId: page7.id, version: 1, text: page7.text, imageKey: page7.imageKey, layout: page7.layout, textZone: page7.textZone, note: "Edit: add Aunt Karla waving from the porch" } });
    // Page 5 names her, but its plan says she isn't in the picture.
    const page5 = await db.page.findFirstOrThrow({ where: { bookId, storyNumber: 5 } });
    const scene5 = page5.scene as Record<string, unknown>;
    await db.page.update({ where: { id: page5.id }, data: { scene: { ...scene5, plan: { lines: ["Oliver is at the window."], away: ["Aunt Karla"] } } as Prisma.InputJsonValue } });
    await drawKarlaAgain();
    const [offer] = await newerDrawings(userId, bookId);
    expect(offer.pages).toEqual([2, 7]);
  });

  it("a note that took Karla out never counts, and a restored picture counts the notes that made it", async () => {
    const bookId = await finishedBook(false);
    const page7 = await db.page.findFirstOrThrow({ where: { bookId, storyNumber: 7 } });
    const page9 = await db.page.findFirstOrThrow({ where: { bookId, storyNumber: 9 } });
    const v = (pageId: string, version: number, note: string, p: typeof page7) => db.pageVersion.create({ data: { pageId, version, text: p.text, imageKey: p.imageKey, layout: p.layout, textZone: p.textZone, note } });
    // Page 7: Karla was taken out.
    await v(page7.id, 1, "Edit: take Aunt Karla out of this picture", page7);
    // Page 9: Karla added, then a sunset redraw, then the Karla picture restored.
    await v(page9.id, 1, "Redraw: add Aunt Karla waving", page9);
    await v(page9.id, 2, "Redraw: make it sunset", page9);
    await v(page9.id, 3, "Restored version 2", page9);
    await drawKarlaAgain();
    const [offer] = await newerDrawings(userId, bookId);
    // Pages 2 and 5 list her; 9 shows her restored picture; 7 never counts.
    expect(offer.pages).toEqual([2, 5, 9]);
  });

  it("the switch's progress words never show for a later cover redraw", async () => {
    const bookId = await finishedBook();
    await drawKarlaAgain();
    expect((await switchToCurrentDrawing(userId, bookId, karlaId)).ok).toBe(true);
    await drainQueue();
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("ready");
    // A week later, a plain cover redraw.
    const later = new Date(Date.now() + 7 * 86_400_000);
    await db.book.update({ where: { id: bookId }, data: { status: "generating" } });
    await db.generationJob.create({ data: { type: "book.cover", status: "queued", userId, bookId, payload: { redraw: true }, createdAt: later } });
    expect((await getBookProgress(bookId, 12)).steps.find((s) => s.id === "art")?.detail).not.toMatch(/current drawing/);
  });

  it("an earlier drawing's details never come back: a book made while Karla was pregnant draws her as she is now", async () => {
    // Karla's first drawing was of her pregnant, and the book's words and character list were written from it.
    await db.characterSheet.updateMany({ where: { childId: karlaId, status: "approved" }, data: { bible: { ...OLD, otherDetails: "visibly pregnant with a round belly" } as unknown as Prisma.InputJsonValue } });
    const bookId = await finishedBook();
    const outline = (await db.book.findUniqueOrThrow({ where: { id: bookId } })).outline as Record<string, unknown>;
    const pregnant = { name: "Aunt Karla", species: "a grown-up woman", look: "long red curls; visibly pregnant with a round belly" };
    await db.page.updateMany({ where: { bookId, storyNumber: 2 }, data: { text: "Aunt Karla, round with the new baby, laughed." } });
    await drawKarlaAgain();
    expect((await switchToCurrentDrawing(userId, bookId, karlaId)).ok).toBe(true);
    // Even if the book's character list still had her old look (as a book switched before this fix may).
    const now = (await db.book.findUniqueOrThrow({ where: { id: bookId } })).outline as Record<string, unknown>;
    await db.book.update({ where: { id: bookId }, data: { outline: { ...now, characters: [outline.characters ? (outline.characters as unknown[])[0] : {}, pregnant] } as Prisma.InputJsonValue } });
    await drainQueue();
    const page2 = reqs.find((r) => r.story?.pageText?.includes("round with the new baby"))!;
    const prompt = buildIllustrationPrompt(page2);
    // She is drawn from her current drawing, and told her earlier one is gone, words or not.
    expect(prompt).toContain("Karla was drawn differently when this book was made, with hair: long red curls; visibly pregnant with a round belly. That is no longer how Karla looks");
    expect(page2.story?.characters?.join(" ")).not.toMatch(/pregnant/);
    expect(page2.story?.characters?.join(" ")).toMatch(/a short silver bob/);
    // Any later redraw of the page gets the same.
    const later = await bookLooks((await db.book.findUniqueOrThrow({ where: { id: bookId } })));
    expect(later.retired[karlaId]).toBe("hair: long red curls; visibly pregnant with a round belly");
  });

  it("a book switched before this fix offers one refresh of Karla's pictures, and never again after it", async () => {
    await db.characterSheet.updateMany({ where: { childId: karlaId, status: "approved" }, data: { bible: { ...OLD, otherDetails: "visibly pregnant with a round belly" } as unknown as Prisma.InputJsonValue } });
    const bookId = await finishedBook();
    await drawKarlaAgain();
    expect((await switchToCurrentDrawing(userId, bookId, karlaId)).ok).toBe(true);
    await drainQueue();
    // A switch made now needs no refresh.
    expect(await newerDrawings(userId, bookId)).toEqual([]);
    // As a book switched before this fix: no record that her pictures left her earlier look out.
    const outline = (await db.book.findUniqueOrThrow({ where: { id: bookId } })).outline as Record<string, unknown>;
    await db.book.update({ where: { id: bookId }, data: { outline: { ...outline, lookRedrawn: undefined } as Prisma.InputJsonValue } });
    const [offer, ...rest] = await newerDrawings(userId, bookId);
    expect(rest).toEqual([]);
    expect(offer).toMatchObject({ kind: "refresh", personId: karlaId, retired: "hair: long red curls; visibly pregnant with a round belly", pages: [2, 5], cover: true, old: "drawing" });
    expect(offer.oldImageKey).toBeTruthy();
    expect(newerDrawingText({ ...offer, finished: true })).toMatch(/^Some pictures in this book may still show Karla as the earlier drawing did \(hair: long red curls; visibly pregnant with a round belly\)\. We'll redraw pages 2 and 5, where Karla appears, and the cover with the current drawing, leaving that out\./);
    reqs.length = 0;
    expect(await switchToCurrentDrawing(userId, bookId, karlaId)).toEqual({ ok: true, pictures: 3 });
    await drainQueue();
    expect(reqs).toHaveLength(3);
    for (const r of reqs) expect(buildIllustrationPrompt(r)).toContain("That is no longer how Karla looks");
    expect(await newerDrawings(userId, bookId)).toEqual([]);
  });

  it("people still drawn as the book was made are left exactly as they were", async () => {
    const bookId = await finishedBook();
    const book = await db.book.findUniqueOrThrow({ where: { id: bookId } });
    const looks = await bookLooks(book);
    expect(looks.retired).toEqual({});
    const guide = [{ name: "Aunt Karla", species: "a grown-up woman", look: "the plan's own words" }];
    expect(looks.fixGuide(guide)).toBe(guide);
  });

  it("never starts while a page of the book is still waiting for a picture", async () => {
    const bookId = await finishedBook();
    await drawKarlaAgain();
    await db.page.updateMany({ where: { bookId, storyNumber: 9 }, data: { imageStatus: "pending" } });
    expect(await switchToCurrentDrawing(userId, bookId, karlaId)).toEqual({ ok: false, message: "A picture in this book is being drawn right now. Try again when it's done." });
  });

  it("says it plainly when the book drew someone from words, and says what it uses of the picture changes that come with the book", () => {
    const base = { name: "Karla", finished: true, ready: true, pages: [2, 5], cover: false, counted: true };
    expect(newerDrawingText({ ...base, old: "words" })).toBe(
      "This book draws Karla from your description. We'll redraw pages 2 and 5, where Karla appears, with Karla's drawing. The words stay the same, and each page's earlier picture stays in its history so you can bring it back. This uses 2 of the picture changes that come with this book.",
    );
    expect(newerDrawingText({ ...base, old: "drawing", counted: false })).toMatch(/bring it back\.$/);
    expect(newerDrawingText({ ...base, old: "drawing", included: true })).toMatch(/bring it back\. One redraw like this comes with your book, so it doesn't use any of your picture changes\.$/);
    expect(newerDrawingText({ ...base, old: "words", finished: false })).toBe("This story describes Karla in words. Switch now and every picture will show Karla as drawn now. Nothing is painted yet, so nothing is lost.");
  });

  it("someone in no picture is switched for free, with nothing redrawn", async () => {
    const bookId = await finishedBook(false);
    await db.page.updateMany({ where: { bookId, kind: "story" }, data: { scene: { characters: ["Oliver"], action: "Oliver looks up at the sky", mustShow: [], setting: "a backyard", mood: "calm", framing: "wide", timeOfDay: "night" } as Prisma.InputJsonValue, text: "Oliver looked up at the stars." } });
    await drawKarlaAgain();
    const [offer] = await newerDrawings(userId, bookId);
    expect(offer).toMatchObject({ pages: [], cover: false, estimateUsd: 0 });
    expect(newerDrawingText({ ...offer, finished: true })).toBe("Karla isn't in any picture of this book yet. Switch now and any picture you redraw later will show Karla as drawn now.");
    expect(await switchToCurrentDrawing(userId, bookId, karlaId)).toEqual({ ok: true, pictures: 0 });
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("ready");
    expect(await db.generationJob.count({ where: { bookId, status: "queued" } })).toBe(0);
  });

  it("waits while the new drawing's details are written, and while a picture of the book is being drawn", async () => {
    const bookId = await finishedBook();
    const now = await drawKarlaAgain({ bibleStatus: "pending" });
    const [offer] = await newerDrawings(userId, bookId);
    expect(offer.ready).toBe(false);
    expect(newerDrawingText({ ...offer, finished: true })).toBe("Karla's new drawing is still being finished. Refresh this page in a minute to use it in this book.");
    expect(await switchToCurrentDrawing(userId, bookId, karlaId)).toEqual({ ok: false, message: "Karla's new drawing is still being finished. Try again in a minute." });
    await db.characterSheet.update({ where: { id: now.id }, data: { bibleStatus: "ready" } });
    const page = await db.page.findFirstOrThrow({ where: { bookId, kind: "story", storyNumber: 7 } });
    await enqueue("page.edit", { pageId: page.id, note: "make him smile" }, { userId, bookId, pageId: page.id });
    expect(await switchToCurrentDrawing(userId, bookId, karlaId)).toEqual({ ok: false, message: "A picture in this book is being drawn right now. Try again when it's done." });
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("ready");
  });

  it("a newborn's drawing never stands in for a drawing from photos, nor one in another style", async () => {
    const bookId = await finishedBook();
    await sheet(karlaId, NEW, { approvedAt: new Date(Date.now() + 60_000), newborn: true });
    const other = await sheet(karlaId, bible("braids"), { approvedAt: new Date(Date.now() + 120_000) });
    await db.characterSheet.update({ where: { id: other.id }, data: { style: "painted-whimsy" } });
    expect(await newerDrawings(userId, bookId)).toEqual([]);
  });

  it("while the story is read, the star switches to their current drawing for free and the pictures will use it", async () => {
    process.env.STORY_REVIEW = "true";
    resetConfigCache();
    await sheet(oliverId, bible("short brown hair"), { approvedAt: new Date() });
    const res = await createAndStartBook(userId, { childId: oliverId, themeId, options });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();
    expect((await db.book.findUniqueOrThrow({ where: { id: res.bookId } })).status).toBe("story_review");
    await db.characterSheet.updateMany({ where: { childId: oliverId, status: "approved" }, data: { status: "rejected" } });
    const now = await sheet(oliverId, bible("a curly brown mop"), { approvedAt: new Date(Date.now() + 60_000) });
    const [offer] = await newerDrawings(userId, res.bookId);
    expect(offer).toMatchObject({ personId: oliverId, name: "Oliver", star: true, pages: [], cover: false, estimateUsd: 0 });
    expect(newerDrawingText({ ...offer, finished: false })).toBe("This story still uses Oliver's earlier drawing. Switch now and every picture will show Oliver as drawn now. Nothing is painted yet, so nothing is lost.");
    expect(await switchToCurrentDrawing(userId, res.bookId, oliverId)).toEqual({ ok: true, pictures: 0 });
    const book = await db.book.findUniqueOrThrow({ where: { id: res.bookId } });
    expect(book).toMatchObject({ status: "story_review", characterSheetId: now.id });
    expect(await db.generationJob.count({ where: { bookId: res.bookId, status: "queued" } })).toBe(0);
    // The pictures are drawn from the new drawing.
    expect((await approveStory(userId, res.bookId)).ok).toBe(true);
    await drainQueue();
    expect(reqs.length).toBeGreaterThan(0);
    expect(reqs.every((r) => r.bible?.hair === "a curly brown mop")).toBe(true);
  });

  it("a finished book waits for the switch's new cover even when its pages are done first", async () => {
    const bookId = await finishedBook();
    await drawKarlaAgain();
    expect((await switchToCurrentDrawing(userId, bookId, karlaId)).ok).toBe(true);
    // The pages are drawn; the cover job is still waiting.
    await db.page.updateMany({ where: { bookId, kind: "story" }, data: { imageStatus: "done" } });
    await db.generationJob.updateMany({ where: { bookId, type: "page.illustrate" }, data: { status: "succeeded" } });
    expect(await maybeFinalizeBook(bookId)).toBe(false);
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("generating");
    // Once the new cover is saved, the book is ready.
    await db.book.update({ where: { id: bookId }, data: { coverImageKey: "users/x/new-cover.png" } });
    expect(await maybeFinalizeBook(bookId)).toBe(true);
  });
});

describe("rewriting one person's look in the character guide", () => {
  const guide = [
    { name: "Grandma Rose", species: "a grandmother (a grown-up woman)", look: "old" },
    { name: "Rose", species: "a child aged 6", look: "old kid" },
    { name: "Mr. Puddle", species: "a duck", look: "yellow" },
  ];
  it("finds their entry by exact name first, never another person's, and never a grown-up's for a child", () => {
    expect(guideWithLook(guide, ["Rose"], ["Grandma Rose"], "new", true)).toEqual([guide[0], { ...guide[1], look: "new" }, guide[2]]);
    expect(guideWithLook(guide, ["Grandma Rose", "Rose"], ["Rose"], "new", false)).toEqual([{ ...guide[0], look: "new" }, guide[1], guide[2]]);
    // A child named only in a grown-up's entry is not given it.
    expect(guideWithLook([guide[0]], ["Rose"], [], "new", true)).toEqual([guide[0]]);
    // Dad is also Sam, like his son: Dad's entry is "Dad", and the son keeps "Sam".
    const family = [
      { name: "Sam", species: "a boy", look: "son" },
      { name: "Dad", species: "a grown-up man", look: "dad" },
    ];
    expect(guideWithLook(family, ["Dad", "Sam"], ["Sam"], "new", false)).toEqual([family[0], { ...family[1], look: "new" }]);
    expect(guideWithLook(family, ["Sam"], ["Dad", "Sam"], "new", true)).toEqual([{ ...family[0], look: "new" }, family[1]]);
    expect(guideWithLook([family[0]], ["Dad", "Sam"], ["Sam"], "new", false)).toEqual([family[0]]);
    // The son listed as "Little Sam" is still found by the name the words call him.
    const little = [{ name: "Little Sam", species: "a boy", look: "son" }, family[1]];
    expect(guideWithLook(little, ["Sam"], ["Dad", "Sam"], "new", true)).toEqual([{ ...little[0], look: "new" }, family[1]]);
    // Not listed: unchanged.
    expect(guideWithLook(guide, ["Karla"], [], "new", false)).toBe(guide);
    expect(guideWithLook(undefined, ["Karla"], [], "new", false)).toBeUndefined();
  });
});

describe("what an earlier drawing had that the current one doesn't", () => {
  const b = (over: Partial<CharacterBible>): CharacterBible => ({ hair: "short brown hair", eyes: "brown", skinTone: "warm tan", faceShape: "oval", glasses: "none", freckles: "none", signatureOutfit: "a green cardigan", otherDetails: "", ...over });
  it("lists each changed detail as it was, never blanks or none", () => {
    expect(retiredDetails(b({ otherDetails: "visibly pregnant with a round belly." }), b({}))).toBe("visibly pregnant with a round belly");
    expect(retiredDetails(b({ hair: "long red curls", signatureOutfit: "a maternity dress" }), b({}))).toBe("hair: long red curls; outfit: a maternity dress");
    expect(retiredDetails(b({ glasses: "round gold glasses" }), b({ glasses: "none" }))).toBe("glasses: round gold glasses");
    expect(retiredDetails(b({ glasses: "None." }), b({ glasses: "thin black glasses" }))).toBe("");
    expect(retiredDetails(b({}), b({}))).toBe("");
  });
});
