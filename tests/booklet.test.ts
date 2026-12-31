import { execFileSync } from "node:child_process";
import { Prisma } from "@prisma/client";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { PDFDocument, rgb } from "pdf-lib";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BookletSection } from "@/components/BookletSection";
import { bookletOf, startBooklet } from "@/lib/books/export";
import { getBookProgress } from "@/lib/books/progress";
import { retryBook } from "@/lib/books/service";
import { NOT_BOOK_JOBS } from "@/lib/jobs/queue";
import { bookletHandler } from "@/lib/jobs/handlers/export";
import { resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db";
import { drainQueue } from "@/lib/jobs/runner";
import { bookletSides, bookletSize, foldingOrder, leafSize, makeBooklet, makeLeaves } from "@/lib/print/booklet";
import { BLEED_IN, BOOKLET_SHEET, HOME_SHEET, TRIM_SIZES, type TrimSize } from "@/lib/print/geometry";
import { getStorage, keys } from "@/lib/storage";
import { watchStamp } from "@/lib/watch/stamps";
import { makeUser, resetDb } from "./helpers";

const PT = 72;
/** A color per page, far enough apart to tell which page landed where. */
const colorOf = (page: number) => [(page * 53) % 200, (page * 97) % 200, 40 + ((page * 29) % 160)];
const FRONT = [200, 30, 30];
const BACK = [30, 160, 40];
const SPINE = [250, 200, 0];
const PAPER = "#fbf6ee";
const PAPER_RGB = [251, 246, 238];
const ink = ([r, g, b]: number[]) => rgb(r / 255, g / 255, b / 255);

async function interiorPdf(trim: TrimSize, pages: number) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    const [w, h] = [(trim.widthIn + 2 * BLEED_IN) * PT, (trim.heightIn + 2 * BLEED_IN) * PT];
    const p = doc.addPage([w, h]);
    p.drawRectangle({ x: 0, y: 0, width: w, height: h, color: ink(colorOf(i)) });
    // A white tab at the top left of the finished page, so a page turned upside down or mirrored shows.
    p.drawRectangle({ x: (BLEED_IN + 0.5) * PT, y: h - (BLEED_IN + 1.5) * PT, width: PT, height: PT, color: rgb(1, 1, 1) });
  }
  return doc.save();
}

async function coverPdf(trim: TrimSize, dims: { widthIn: number; heightIn: number; spineIn: number }) {
  const doc = await PDFDocument.create();
  const p = doc.addPage([dims.widthIn * PT, dims.heightIn * PT]);
  const mid = (dims.widthIn / 2) * PT;
  p.drawRectangle({ x: 0, y: 0, width: mid, height: dims.heightIn * PT, color: ink(BACK) });
  p.drawRectangle({ x: mid, y: 0, width: mid, height: dims.heightIn * PT, color: ink(FRONT) });
  p.drawRectangle({ x: mid - (dims.spineIn / 2) * PT, y: 0, width: dims.spineIn * PT, height: dims.heightIn * PT, color: ink(SPINE) });
  return doc.save();
}

/** Every page of a PDF as pixels, or null when poppler's pdftoppm isn't installed. */
async function shots(pdf: Buffer, dpi: number) {
  const pages = (await PDFDocument.load(pdf)).getPageCount();
  const out = [];
  for (let n = 1; n <= pages; n++) {
    let png: Buffer;
    try {
      png = execFileSync("pdftoppm", ["-r", String(dpi), "-f", String(n), "-l", String(n), "-png", "-singlefile", "-"], { input: pdf, maxBuffer: 1 << 28 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
    const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const at = (xIn: number, yIn: number) => {
      const [x, y] = [Math.round(xIn * dpi), Math.round(yIn * dpi)];
      return [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
    };
    out.push(at);
  }
  return out;
}
const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) <= 3);

describe("the booklet's layout", () => {
  it("fits every book size on an 11 x 17 sheet with room for the marks, never larger than the book", () => {
    expect(bookletSize(TRIM_SIZES["square-8.5"])).toMatchObject({ widthIn: 8, heightIn: 8 });
    expect(bookletSize(TRIM_SIZES["portrait-8.5x11"])).toMatchObject({ widthIn: 7.727, heightIn: 10 });
    expect(bookletSize(TRIM_SIZES["portrait-8x10"])).toEqual({ widthIn: 8, heightIn: 10, scale: 1 });
    for (const trim of Object.values(TRIM_SIZES)) {
      const s = bookletSize(trim);
      expect((BOOKLET_SHEET.widthIn - 2 * s.widthIn) / 2 - BLEED_IN * s.scale, trim.id).toBeGreaterThanOrEqual(0.374);
      expect((BOOKLET_SHEET.heightIn - s.heightIn) / 2 - BLEED_IN * s.scale, trim.id).toBeGreaterThanOrEqual(0.374);
    }
  });

  it("fits every book size on letter paper, folded or one page on each side", () => {
    expect(bookletSize(TRIM_SIZES["square-8.5"], HOME_SHEET)).toMatchObject({ widthIn: 5, heightIn: 5 });
    expect(leafSize(TRIM_SIZES["square-8.5"])).toMatchObject({ widthIn: 7.5, heightIn: 7.5 });
    for (const trim of Object.values(TRIM_SIZES)) {
      const [small, large] = [bookletSize(trim, HOME_SHEET), leafSize(trim)];
      expect((HOME_SHEET.widthIn - 2 * small.widthIn) / 2 - BLEED_IN * small.scale, trim.id).toBeGreaterThanOrEqual(0.374);
      expect((HOME_SHEET.heightIn - small.heightIn) / 2 - BLEED_IN * small.scale, trim.id).toBeGreaterThanOrEqual(0.374);
      expect((8.5 - large.widthIn) / 2 - BLEED_IN * large.scale, trim.id).toBeGreaterThanOrEqual(0.374);
      expect((11 - large.heightIn) / 2 - BLEED_IN * large.scale, trim.id).toBeGreaterThanOrEqual(0.374);
      expect(large.widthIn).toBeGreaterThan(small.widthIn);
    }
  });

  it.each([24, 26, 28, 30, 32, 40])("folds a %i page book so that it reads in order and pages keep their left or right", (pages) => {
    const sides = bookletSides(pages);
    expect(sides.length % 4).toBe(0);
    expect([sides[0], sides[1], sides.at(-2), sides.at(-1)]).toEqual(["front", null, null, "back"]);
    // At most one plain leaf is added, after the last page.
    expect(sides.length - 4 - pages).toBeLessThanOrEqual(2);
    // Page 1 of the book is a right-hand page: on the right, sides count 1, 3, 5...
    for (let p = 0; p < pages; p++) expect(sides.indexOf(p) % 2).toBe(p % 2);

    // Nest the sheets, fold them, and leaf through: each sheet gives two leaves, one before and one after the middle.
    const order = foldingOrder(sides.length);
    const before: number[] = [];
    const after: number[] = [];
    for (let i = 0; i < order.length; i += 2) {
      const [front, back] = [order[i], order[i + 1]];
      before.push(front[1], back[0]);
      after.unshift(back[1], front[0]);
    }
    expect([...before, ...after]).toEqual(sides.map((_, i) => i));
  });

  it("refuses a number of sides that can't be folded", () => {
    expect(() => foldingOrder(30)).toThrow(/multiple of 4/);
  });
});

describe("the booklet's files", () => {
  const DIMS = {
    "square-8.5": { widthIn: 18.75, heightIn: 10, spineIn: 0.25 },
    "portrait-8.5x11": { widthIn: 17.382, heightIn: 11.25, spineIn: 0.132 },
  };
  const book = async (trimId: keyof typeof DIMS, pages: number) => {
    const [trim, coverDims] = [TRIM_SIZES[trimId], DIMS[trimId]];
    return { interior: await interiorPdf(trim, pages), cover: await coverPdf(trim, coverDims), trim, coverDims, paper: PAPER };
  };
  const wanted = (side: ReturnType<typeof bookletSides>[number]) => (side === "front" ? FRONT : side === "back" ? BACK : side === null ? PAPER_RGB : colorOf(side));
  type Shot = NonNullable<Awaited<ReturnType<typeof shots>>>[number];
  /** Bare paper at the sheet's own edges, where no office or home printer can print. */
  const bareEdges = (at: Shot, w: number, h: number) => {
    for (let x = 0.1; x < w; x += 0.5) for (const y of [0.1, h - 0.1]) expect(at(x, y)).toEqual([255, 255, 255]);
    for (let y = 0.1; y < h; y += 0.5) for (const x of [0.1, w - 0.1]) expect(at(x, y)).toEqual([255, 255, 255]);
  };

  it.each([
    ["square-8.5", 26, "11 x 17", BOOKLET_SHEET],
    ["portrait-8.5x11", 32, "11 x 17", BOOKLET_SHEET],
    ["square-8.5", 26, "letter", HOME_SHEET],
    ["portrait-8.5x11", 32, "letter", HOME_SHEET],
  ] as const)("folded: prints every page of a %s book of %i pages on %s paper in its place, upright, with color past the cut and none across the fold", async (trimId, pages, _name, sheet) => {
    const files = await book(trimId, pages);
    const { trim } = files;
    const made = await makeBooklet(files, sheet);
    // One file: two pages for each sheet of paper, the cover's first.
    const drawn = (await PDFDocument.load(made.pdf)).getPages();
    expect(drawn).toHaveLength(2 * made.sheets);
    expect(made.sheets).toBe(bookletSides(pages).length / 4);
    for (const p of drawn) expect(p.getSize()).toEqual({ width: sheet.widthIn * PT, height: sheet.heightIn * PT });
    const seen = await shots(made.pdf, 50);
    if (!seen) return;

    const fold = sheet.widthIn / 2;
    const middle = sheet.heightIn / 2;
    const past = BLEED_IN * (made.heightIn / trim.heightIn) * 0.6;
    const [left, top] = [fold - made.widthIn, (sheet.heightIn - made.heightIn) / 2];
    const sides = bookletSides(pages);
    const order = foldingOrder(sides.length);
    seen.forEach((at, i) => {
      order[i].forEach((n, right) => {
        const side = sides[n];
        const want = wanted(side);
        const x0 = right ? fold : left;
        const where = `sheet side ${i + 1}, ${right ? "right" : "left"}`;
        // The middle, right up to the fold, and past the outer cuts.
        const outer = right ? fold + made.widthIn + past : left - past;
        for (const [x, y] of [[x0 + made.widthIn / 2, middle], [right ? fold + 0.05 : fold - 0.05, middle], [outer, middle], [x0 + made.widthIn / 2, top - past], [x0 + made.widthIn / 2, top + made.heightIn + past]]) {
          expect(near(at(x, y), want), `${where} at ${x.toFixed(2)},${y.toFixed(2)}: ${at(x, y)} instead of ${want}`).toBe(true);
        }
        // The tab: at the top left of each story page.
        if (typeof side === "number") expect(at(x0 + 0.95 * (made.widthIn / trim.widthIn), top + 0.95 * (made.heightIn / trim.heightIn)), where).toEqual([255, 255, 255]);
      });
      bareEdges(at, sheet.widthIn, sheet.heightIn);
    });
  }, 60_000);

  it.each([["square-8.5", 26], ["portrait-8.5x11", 32], ["square-8.5", 25]] as const)("large, for home: prints a %s book of %i pages in reading order, one page on each side of letter paper, with room for staples", async (trimId, pages) => {
    const files = await book(trimId, pages);
    const { trim } = files;
    const made = await makeLeaves(files);
    const sides = bookletSides(pages, false);
    expect(sides.slice(0, 4)).toEqual(["front", null, 0, 1]);
    expect(sides.slice(-2)).toEqual([null, "back"]);
    // Page 1 of the book is on the front of a sheet, page 2 on its back, as in the printed book.
    for (let p = 0; p < pages; p++) expect(sides.indexOf(p)).toBe(p + 2);
    const drawn = (await PDFDocument.load(made.pdf)).getPages();
    expect(drawn).toHaveLength(sides.length);
    expect(made.sheets).toBe(sides.length / 2);
    for (const p of drawn) expect(p.getSize()).toEqual({ width: 8.5 * PT, height: 11 * PT });
    const seen = await shots(made.pdf, 50);
    if (!seen) return;
    const past = BLEED_IN * (made.heightIn / trim.heightIn) * 0.6;
    const [left, top] = [(8.5 - made.widthIn) / 2, (11 - made.heightIn) / 2];
    seen.forEach((at, i) => {
      const want = wanted(sides[i]);
      // The side the sheet turns on: art up to the page's edge, and nothing of the spine or the extra color past it.
      const [inner, outer] = i % 2 ? [left + made.widthIn, left - past] : [left, left + made.widthIn + past];
      const inward = i % 2 ? -0.05 : 0.05;
      // Marks to cut on at the outer edge only: one on the stapled side would have the staples cut off.
      const marked = (x: number) => [-0.04, -0.02, 0, 0.02, 0.04].some((d) => at(x + d, top - BLEED_IN - 0.13)[0] < 245);
      expect([marked(i % 2 ? left : left + made.widthIn), marked(inner)], `page ${i + 1} marks`).toEqual([true, false]);
      expect(at(inner - inward, 5.5), `page ${i + 1} beside the staples`).toEqual([255, 255, 255]);
      for (const [x, y] of [[4.25, 5.5], [inner + inward, 5.5], [outer, 5.5], [4.25, top - past], [4.25, top + made.heightIn + past]]) {
        expect(near(at(x, y), want), `page ${i + 1} at ${x.toFixed(2)},${y.toFixed(2)}: ${at(x, y)} instead of ${want}`).toBe(true);
      }
      if (typeof sides[i] === "number") expect(at(left + 0.95 * (made.widthIn / trim.widthIn), top + 0.95 * (made.heightIn / trim.heightIn))).toEqual([255, 255, 255]);
      // A quarter inch in, where the staples go, is bare paper all the way down on the side the sheet turns on.
      for (let y = 1; y < 10; y += 0.5) if (y > top + 0.2 && y < top + made.heightIn - 0.2) expect(at(i % 2 ? 8.25 : 0.25, y)).toEqual([255, 255, 255]);
      bareEdges(at, 8.5, 11);
    });
  }, 60_000);
});

describe("making a booklet from the print files page", () => {
  const DIMS = { widthIn: 18.75, heightIn: 10, spineIn: 0.25, spineTextAllowed: false };
  let userId: string;
  let bookId: string;
  let exportId: string;

  beforeEach(async () => {
    process.env.ADMIN_EMAILS = "owner@storystar.test";
    resetConfigCache();
    await resetDb();
    userId = (await makeUser("owner@storystar.test")).id;
    const child = await db.childProfile.create({ data: { userId, firstName: "Pia", age: 4, pronouns: "she", favorites: {}, friends: [] } });
    const theme = await db.theme.create({ data: { slug: `t-${Date.now()}`, name: "T", config: {}, isBuiltIn: false } });
    const book = await db.book.create({ data: { userId, childId: child.id, themeId: theme.id, status: "ready", title: "Pia and the pond", style: "painted-whimsy", trimSize: "square-8.5", options: {}, childSnapshot: {}, themeSnapshot: {} } });
    bookId = book.id;
    const exp = await db.bookExport.create({ data: { bookId, userId, productId: "hardcover-square-8.5", provider: "mock", sku: "s", status: "ready", preflightOk: true, contentKey: "k", pageCount: 26, coverDims: DIMS } });
    exportId = exp.id;
    const [interiorKey, coverKey] = (["interior", "cover"] as const).map((part) => keys.exportFile(userId, child.id, bookId, exportId, part));
    await getStorage().put(interiorKey, Buffer.from(await interiorPdf(TRIM_SIZES["square-8.5"], 26)), "application/pdf");
    await getStorage().put(coverKey, Buffer.from(await coverPdf(TRIM_SIZES["square-8.5"], DIMS)), "application/pdf");
    await db.bookExport.update({ where: { id: exportId }, data: { interiorKey, coverKey } });
  });
  afterEach(() => {
    delete process.env.ADMIN_EMAILS;
    resetConfigCache();
  });
  const row = () => db.bookExport.findUniqueOrThrow({ where: { id: exportId } });

  it("makes one file for the shop and two for home on the worker, next to the book's print files, which stay as they were", async () => {
    expect(await bookletOf(await row())).toEqual({ state: "none" });
    expect((await watchStamp(userId, { kind: "print", id: bookId }))?.busy).toBe(false);
    expect(await startBooklet(userId, exportId)).toEqual({ ok: true, exportId });
    expect(await bookletOf(await row())).toEqual({ state: "making" });
    const making = await watchStamp(userId, { kind: "print", id: bookId });
    expect(making?.busy).toBe(true);
    await drainQueue();
    const made = await bookletOf(await row());
    expect(made).toMatchObject({ state: "ready", sheets: 8, widthIn: 8, heightIn: 8 });
    if (made.state !== "ready") return;
    expect(await row()).toMatchObject({ status: "ready", preflightOk: true, validationStatus: "none", error: null });
    const book = await db.book.findUniqueOrThrow({ where: { id: bookId } });
    // Under the book's own folder, so deleting the book or the account removes it.
    expect(made.fileKey.startsWith(keys.bookPrefix(userId, book.childId, bookId))).toBe(true);
    const pagesOf = async (key: string) => (await PDFDocument.load((await getStorage().get(key))!.data)).getPages().map((p) => p.getSize());
    expect(await pagesOf(made.fileKey)).toEqual(Array(16).fill({ width: 17 * PT, height: 11 * PT }));
    // The same book for letter paper: one page on each side standing up, and folded lying down.
    expect(made.home).toMatchObject({ large: { sheets: 15, widthIn: 7.5, heightIn: 7.5 }, small: { sheets: 8, widthIn: 5, heightIn: 5 } });
    const { large, small } = made.home!;
    expect(await pagesOf(large.fileKey)).toEqual(Array(30).fill({ width: 8.5 * PT, height: 11 * PT }));
    expect(await pagesOf(small.fileKey)).toEqual(Array(16).fill({ width: 11 * PT, height: 8.5 * PT }));
    expect(new Set([made.fileKey, large.fileKey, small.fileKey]).size).toBe(3);
    for (const f of [large, small]) expect(f.fileKey.startsWith(keys.bookPrefix(userId, book.childId, bookId))).toBe(true);
    const ready = await watchStamp(userId, { kind: "print", id: bookId });
    expect(ready?.busy).toBe(false);
    expect(ready?.stamp).not.toBe(making?.stamp);
  });

  it("is for admins, and only for their own files that passed the checks", async () => {
    const other = await makeUser("parent@storystar.test");
    expect(await startBooklet(other.id, exportId)).toMatchObject({ ok: false, message: "Only admins can make a booklet." });
    process.env.ADMIN_EMAILS = "owner@storystar.test, parent@storystar.test";
    resetConfigCache();
    expect(await startBooklet(other.id, exportId)).toMatchObject({ ok: false });
    await db.bookExport.update({ where: { id: exportId }, data: { preflightOk: false } });
    expect(await startBooklet(userId, exportId)).toMatchObject({ ok: false, message: "Fix the preflight problems first." });
    await db.bookExport.update({ where: { id: exportId }, data: { preflightOk: true, status: "rendering" } });
    expect(await startBooklet(userId, exportId)).toMatchObject({ ok: false, message: "Make the print files first." });
    expect(await db.generationJob.count()).toBe(0);
  });

  it("a booklet from when the cover and the inside were two files is made again as one", async () => {
    await db.bookExport.update({ where: { id: exportId }, data: { bookletStatus: "ready", booklet: { coverKey: "c", insideKey: "i", insideSheets: 7, widthIn: 8, heightIn: 8 } } });
    expect(await bookletOf(await row())).toEqual({ state: "none" });
    expect(await startBooklet(userId, exportId)).toEqual({ ok: true, exportId });
    await drainQueue();
    expect(await bookletOf(await row())).toMatchObject({ state: "ready", sheets: 8, fileKey: expect.stringMatching(/-booklet\.pdf$/) });
  });

  it("adds the files for home to a finished booklet, which stays on offer meanwhile and when that fails", async () => {
    const shop = { fileKey: "users/x/shop.pdf", sheets: 8, widthIn: 8, heightIn: 8 };
    await db.bookExport.update({ where: { id: exportId }, data: { bookletStatus: "ready", booklet: shop } });
    expect(await startBooklet(userId, exportId)).toEqual({ ok: true, exportId });
    expect(await bookletOf(await row())).toEqual({ state: "ready", ...shop });
    expect(await startBooklet(userId, exportId)).toMatchObject({ ok: false, message: "The booklet is already being made." });

    const storage = getStorage();
    const put = storage.put.bind(storage);
    storage.put = async (key, ...rest) => {
      if (key.includes("-home-small")) throw new Error("Storage was away");
      return put(key, ...rest);
    };
    try {
      // Its second and last try.
      await db.generationJob.updateMany({ where: { type: "export.booklet" }, data: { maxAttempts: 1 } });
      await drainQueue();
      expect(await bookletOf(await row())).toEqual({ state: "ready", ...shop, homeError: "Storage was away" });

      // A new book's booklet is on offer too when only that part fails.
      await db.bookExport.update({ where: { id: exportId }, data: { bookletStatus: "none", booklet: Prisma.DbNull } });
      expect((await startBooklet(userId, exportId)).ok).toBe(true);
      await db.generationJob.updateMany({ where: { type: "export.booklet", status: "queued" }, data: { maxAttempts: 1 } });
      await drainQueue();
      expect(await bookletOf(await row())).toMatchObject({ state: "ready", sheets: 8, homeError: "Storage was away", fileKey: expect.stringMatching(/-booklet\.pdf$/) });
    } finally {
      storage.put = put;
    }
    expect((await startBooklet(userId, exportId)).ok).toBe(true);
    await drainQueue();
    const made = await bookletOf(await row());
    expect(made).toMatchObject({ state: "ready", home: { large: { sheets: 15 }, small: { sheets: 8 } } });
    expect(made).not.toHaveProperty("homeError");
  });

  it("starts one job however often the button is tapped", async () => {
    await Promise.all([startBooklet(userId, exportId), startBooklet(userId, exportId), startBooklet(userId, exportId)]);
    expect(await db.generationJob.count({ where: { type: "export.booklet" } })).toBe(1);
    expect(await startBooklet(userId, exportId)).toMatchObject({ ok: false, message: "The booklet is already being made." });
  });

  it("says so when it fails, and can be tried again; a job that vanished doesn't leave the page waiting", async () => {
    const { interiorKey } = await row();
    const file = (await getStorage().get(interiorKey!))!.data;
    await getStorage().delete(interiorKey!);
    await startBooklet(userId, exportId);
    await drainQueue();
    expect(await bookletOf(await row())).toEqual({ state: "failed", message: "The print files are missing. Make new print files." });
    // The book's own files are not marked as failed by it.
    expect(await row()).toMatchObject({ status: "ready", validationStatus: "none", error: null });

    await getStorage().put(interiorKey!, file, "application/pdf");
    expect((await startBooklet(userId, exportId)).ok).toBe(true);
    await db.generationJob.deleteMany();
    expect(await bookletOf(await row())).toMatchObject({ state: "failed" });
    expect((await watchStamp(userId, { kind: "print", id: bookId }))?.busy).toBe(false);
    expect((await startBooklet(userId, exportId)).ok).toBe(true);
    await drainQueue();
    expect(await bookletOf(await row())).toMatchObject({ state: "ready" });
  });

  it("a failed booklet, print file or order never makes the finished book look unfinished, and Try again on the book leaves it finished", async () => {
    for (const type of NOT_BOOK_JOBS) await db.generationJob.create({ data: { type, status: "failed", error: "Storage was away", payload: {}, userId, bookId } });
    const progress = await getBookProgress(bookId, 16, { withProblems: true });
    expect(progress).toMatchObject({ failedJobs: 0, problems: [] });
    expect(await retryBook(userId, bookId)).toEqual({ ok: true, retried: 0 });
    expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("ready");
    expect(await db.generationJob.count({ where: { status: "failed" } })).toBe(NOT_BOOK_JOBS.length);
    // A picture that failed still counts, and is tried again.
    await db.generationJob.create({ data: { type: "page.illustrate", status: "failed", error: "No answer", payload: {}, userId, bookId } });
    expect((await getBookProgress(bookId, 16)).failedJobs).toBe(1);
    expect(await retryBook(userId, bookId)).toEqual({ ok: true, retried: 1 });
  });

  it("a page drawn while the booklet finishes shows the booklet, not a failure", async () => {
    await startBooklet(userId, exportId);
    const readBefore = await row();
    expect(readBefore.bookletStatus).toBe("making");
    await drainQueue();
    expect(await bookletOf(readBefore)).toMatchObject({ state: "ready", sheets: 8 });
  });

  it.each([
    ["at once", "booklet", false],
    ["while the files for home are made", "home-large", false],
    ["and storage fails right after", "home-small", true],
  ])("leaves nothing in storage when the book was deleted while its booklet was being made: %s", async (_when, deletedAt, fails) => {
    await startBooklet(userId, exportId);
    const job = await db.generationJob.findFirstOrThrow({ where: { type: "export.booklet" } });
    const { childId } = await db.book.findUniqueOrThrow({ where: { id: bookId } });
    const storage = getStorage();
    const put = storage.put.bind(storage);
    storage.put = async (...args) => {
      if (args[0].includes(`-${deletedAt}.`)) {
        await db.bookExport.deleteMany({ where: { id: exportId } });
        if (fails) throw new Error("Storage was away");
      }
      return put(...args);
    };
    try {
      expect(await bookletHandler(job)).toEqual({ result: { deleted: true } });
    } finally {
      storage.put = put;
    }
    for (const name of ["booklet", "home-large", "home-small"] as const) expect(await storage.exists(keys.exportFile(userId, childId, bookId, exportId, name)), name).toBe(false);
  });
});

describe("the booklet on the page", () => {
  const show = (booklet: Parameters<typeof BookletSection>[0]["booklet"], canMake = true) => renderToStaticMarkup(createElement(BookletSection, { bookId: "b", exportId: "e", booklet, canMake, action: async () => {} }));

  it("offers the button, waits, and then shows the file with what to say at the counter", () => {
    expect(show({ state: "none" })).toContain("Make FedEx booklet");
    expect(show({ state: "none" }, false)).toMatch(/<button disabled=""[^>]*>Make FedEx booklet/);
    expect(show({ state: "making" })).not.toContain("<button");
    expect(show({ state: "failed", message: "No paper." })).toMatch(/No paper\..*Try again/s);
    const ready = show({ state: "ready", fileKey: "f", sheets: 8, widthIn: 8, heightIn: 8, url: "/booklet" });
    expect(ready.match(/href="[^"]*"/g)).toEqual(['href="/booklet"']);
    // One file, so the shop has to be told which sheet is the cover.
    expect(ready).toContain("The first sheet (pages 1 and 2) is the cover");
    expect(ready.replace(/<!-- -->/g, "")).toMatch(/\(8 sheets\).*Finished size 8 x 8 inches\..*11 x 17 inch paper at 100% actual size.*short edge/s);
    // The page's one persimmon button is Make print files.
    for (const html of [show({ state: "none" }), ready]) expect(html).not.toContain("ss-btn--primary");
  });

  it("keeps the site's writing rules: headings start with a capital and have no comma, and no long dashes", () => {
    for (const html of [show({ state: "none" }), show({ state: "ready", fileKey: "f", sheets: 8, widthIn: 8, heightIn: 8, url: "/f" })]) {
      expect(html).not.toMatch(/[\u2013\u2014]/);
      for (const [, heading] of html.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)) expect(heading).toMatch(/^3\. [A-Z][^,]*$/);
    }
  });
});
