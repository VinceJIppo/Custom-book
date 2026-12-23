import { beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import sharp from "sharp";
import { db } from "@/lib/db";
import { createChild } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { startExport } from "@/lib/books/export";
import { drainQueue } from "@/lib/jobs/runner";
import { getStorage } from "@/lib/storage";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { resetProviders } from "@/lib/providers/registry";
import { inspectPdf } from "@/lib/print/pdfInspect";
import { featherToWhite, joinPaper } from "@/lib/print/render";
import type { PreflightReport } from "@/lib/print/preflight";
import { buildBookView } from "@/lib/books/view";
import { PAPER_COLORS } from "@/lib/schemas/theme";
import { makeUser, resetDb } from "./helpers";

const CREAM = PAPER_COLORS["painted-whimsy"];
const rgbOf = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** One page of a PDF as pixels, or null when poppler's pdftoppm isn't installed. */
async function pageAt(pdf: Buffer, page: number, dpi: number) {
  try {
    const png = execFileSync("pdftoppm", ["-r", String(dpi), "-f", String(page), "-l", String(page), "-png", "-singlefile", "-"], { input: pdf, maxBuffer: 1 << 28 });
    const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return { width: info.width, height: info.height, at: (x: number, y: number) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)] };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

describe("pictures fading into the paper", () => {
  // Paint runs right to the picture's edges: the hardest case for a clean fade.
  const painted = () => sharp({ create: { width: 900, height: 600, channels: 3, background: "#5a7b9a" } }).png().toBuffer();

  it.each([["cream", CREAM], ["white", "#ffffff"]])("ends in exactly the page's own %s on every edge, with nothing see-through left to turn white", async (_name, paper) => {
    const { data, info } = await sharp(await featherToWhite(await painted(), paper)).raw().toBuffer({ resolveWithObject: true });
    expect(info.channels).toBe(3);
    const px = (x: number, y: number) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
    for (let x = 0; x < info.width; x += 7) for (const y of [0, info.height - 1]) expect(px(x, y), `${x},${y}`).toEqual(rgbOf(paper));
    for (let y = 0; y < info.height; y += 7) for (const x of [0, info.width - 1]) expect(px(x, y), `${x},${y}`).toEqual(rgbOf(paper));
    expect(px(450, 300)).toEqual(rgbOf("#5a7b9a"));
  });

  it("a cover picture joins the cream only where its own near-white paper meets it: paint stays as it is, right to the edge", async () => {
    const paint = await sharp({ create: { width: 300, height: 200, channels: 3, background: "#5a7b9a" } }).png().toBuffer();
    const art = await sharp({ create: { width: 1000, height: 800, channels: 3, background: "#ffffff" } }).composite([{ input: paint, left: 0, top: 500 }, { input: paint, left: 500, top: 0 }]).png().toBuffer();
    // A tenth of the picture is cut off on the left: the edge people see is at 100.
    const { data, info } = await sharp(await joinPaper(art, CREAM, 0.1, 0)).raw().toBuffer({ resolveWithObject: true });
    expect(info.channels).toBe(3);
    const px = (x: number, y: number) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
    for (const [x, y] of [[0, 300], [100, 300], [300, 0], [950, 0]]) expect(px(x, y), `${x},${y}`).toEqual(rgbOf(CREAM));
    for (const [x, y] of [[0, 600], [100, 600], [600, 0]]) expect(px(x, y), `${x},${y}`).toEqual(rgbOf("#5a7b9a"));
    expect(px(600, 400)).toEqual([255, 255, 255]);
    // No step anywhere on the way in.
    for (let x = 101; x < 1000; x++) expect(Math.abs(px(x, 300)[2] - px(x - 1, 300)[2])).toBeLessThanOrEqual(1);
  });

  it("turns the painting's own near-white paper into the page's, and works on a grey picture", async () => {
    const pale = await sharp({ create: { width: 400, height: 400, channels: 3, background: "#f6f4f1" } }).png().toBuffer();
    const { data } = await sharp(await featherToWhite(pale, CREAM)).raw().toBuffer({ resolveWithObject: true });
    for (let i = 0; i < data.length; i += 3 * 97) expect([...data.subarray(i, i + 3)]).toEqual(rgbOf(CREAM));
    const grey = await sharp({ create: { width: 400, height: 400, channels: 3, background: "#777777" } }).greyscale().png().toBuffer();
    const out = await sharp(await featherToWhite(grey, CREAM)).raw().toBuffer({ resolveWithObject: true });
    expect(out.info.channels).toBe(3);
    expect([...out.data.subarray(0, 3)]).toEqual(rgbOf(CREAM));
    expect([...out.data.subarray((200 * 400 + 200) * 3, (200 * 400 + 200) * 3 + 3)]).toEqual([0x77, 0x77, 0x77]);
  });
});

describe("gentle (vignette) pages in print", () => {
  let userId: string;
  let bookId: string;
  beforeEach(async () => {
    resetProviders();
    await resetDb();
    await syncBuiltInThemes(true);
    userId = (await makeUser()).id;
    const themeId = (await listThemesForUser(userId)).find((t) => t.slug === "quiet-meadow")!.id;
    const child = await createChild(userId, { firstName: "Charlie", age: 3, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    const res = await createAndStartBook(userId, { childId: child.id, themeId, options: { length: 12, readingLevel: "6-8", style: "gentle-ink-wash", trimSize: "square-8.5", includePet: false, includeFriend: false } });
    if (!res.ok) throw new Error(res.message);
    bookId = res.bookId;
    await drainQueue();
  });

  it("long words push the picture down instead of being cut off; pictures blend into the page", async () => {
    // An off-white painting background (the grey box seen in printed vignettes).
    const art = await sharp({ create: { width: 2048, height: 1600, channels: 3, background: "#f3f1ee" } })
      .composite([{ input: await sharp({ create: { width: 900, height: 900, channels: 3, background: "#9a7b5a" } }).png().toBuffer(), left: 574, top: 350 }])
      .png()
      .toBuffer();
    const pages = await db.page.findMany({ where: { bookId, kind: "story" }, orderBy: { index: "asc" } });
    for (const p of pages) {
      const key = p.imageKey!.replace(/\.svg$/, ".png");
      await getStorage().put(key, art, "image/png");
      await db.page.update({ where: { id: p.id }, data: { imageKey: key } });
    }
    await db.page.update({
      where: { id: pages[1].id },
      data: { text: "Bramble sits down on the log bench, a fallen log beside the path, and his scarf falls in a heap. \"What if it goes somewhere far away and scary?\" he whispers. Old Willa thinks for a long, slow moment. \"A leaf can go where we cannot,\" she says, and she opens her cloth bag full of leaves." },
    });
    const r = await startExport(userId, bookId, "hardcover-square-8.5");
    if (!r.ok) throw new Error(r.message);
    await drainQueue();
    const exp = await db.bookExport.findUniqueOrThrow({ where: { id: r.exportId } });
    const report = exp.preflight as unknown as PreflightReport;
    expect(report.items.filter((i) => i.level === "error")).toEqual([]);
    const pdf = (await getStorage().get(exp.interiorKey!))!.data;
    expect((await inspectPdf(pdf)).transparency).toEqual([]);
    if (process.env.SAVE_VIGNETTE_PDF) fs.writeFileSync(process.env.SAVE_VIGNETTE_PDF, pdf);

    // The edges of a feathered picture are pure white; the middle keeps the painting.
    const out = await sharp(await featherToWhite(art)).raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number) => out.data[(y * out.info.width + x) * out.info.channels];
    expect(px(2, 2)).toBeGreaterThanOrEqual(253);
    expect(px(1024, 100)).toBeGreaterThanOrEqual(253); // the off-white background is lifted to paper white
    expect(px(1024, 800)).toBeLessThan(200);
  }, 180_000);

  it("cream pages print no box around a picture: from the page to the picture, the color never changes", async () => {
    // Real paintings come on off-white paper, with the scene in the middle.
    const art = await sharp({ create: { width: 1600, height: 1000, channels: 3, background: "#f8f4ec" } })
      .composite([{ input: await sharp({ create: { width: 700, height: 500, channels: 3, background: "#9a7b5a" } }).png().toBuffer(), left: 450, top: 250 }])
      .png()
      .toBuffer();
    // The cover's picture on pure white, cut off a little on both sides to fill its place.
    const coverArt = await sharp({ create: { width: 1700, height: 1000, channels: 3, background: "#ffffff" } })
      .composite([{ input: await sharp({ create: { width: 500, height: 300, channels: 3, background: "#9a7b5a" } }).png().toBuffer(), left: 600, top: 600 }])
      .png()
      .toBuffer();
    const { outline } = await db.book.findUniqueOrThrow({ where: { id: bookId } });
    await getStorage().put(`test/${bookId}-cover.png`, coverArt, "image/png");
    await db.book.update({ where: { id: bookId }, data: { style: "painted-whimsy", coverImageKey: `test/${bookId}-cover.png`, outline: { ...(outline as object), coverFit: "below-title" } } });
    for (const p of await db.page.findMany({ where: { bookId, kind: "story" } })) {
      const key = p.imageKey!.replace(/\.svg$/, ".png");
      await getStorage().put(key, art, "image/png");
      await db.page.update({ where: { id: p.id }, data: { imageKey: key } });
    }
    const r = await startExport(userId, bookId, "hardcover-square-8.5");
    if (!r.ok) throw new Error(r.message);
    await drainQueue();
    const exp = await db.bookExport.findUniqueOrThrow({ where: { id: r.exportId } });
    const pdf = (await getStorage().get(exp.interiorKey!))!.data;
    const coverPdf = (await getStorage().get(exp.coverKey!))!.data;
    for (const file of [pdf, coverPdf]) expect((await inspectPdf(file)).transparency).toEqual([]);
    const [shot, cover] = [await pageAt(pdf, 5, 60), await pageAt(coverPdf, 1, 60)];
    if (!shot || !cover) return;

    // The front cover: no line where the painting's whiter paper meets the title band, nor at the spine.
    const near = (c: number[]) => Math.max(...c.map((v, i) => Math.abs(v - rgbOf(CREAM)[i])));
    const [band, spine] = [Math.round(10 * 0.36 * 60), Math.round(9.5 * 60)];
    for (let x = spine + 6; x < cover.width - 4; x += 9) for (const y of [band - 2, band + 1, band + 3]) expect(near(cover.at(x, y)), `title band at ${x},${y}: ${cover.at(x, y)}`).toBeLessThanOrEqual(2);
    for (let y = band + 4; y < band + 60; y += 7) for (const x of [spine - 2, spine + 1, spine + 3]) expect(near(cover.at(x, y)), `spine at ${x},${y}: ${cover.at(x, y)}`).toBeLessThanOrEqual(2);
    // Further in, the painting keeps its own white.
    expect(Math.min(...cover.at(cover.width - 60, band + 200))).toBeGreaterThanOrEqual(253);

    // Across the page through the middle of the picture: cream, then the scene, then cream. Nothing paler in between.
    const cream = rgbOf(CREAM);
    const far = (c: number[]) => Math.max(...c.map((v, i) => Math.abs(v - cream[i])));
    for (const across of [true, false]) {
      const line = Array.from({ length: across ? shot.width : shot.height }, (_, i) => (across ? shot.at(i, Math.round(shot.height * 0.6)) : shot.at(Math.round(shot.width * 0.5), shot.height - 1 - i)));
      const scene = line.findIndex((c) => far(c) > 60);
      expect(scene, "the scene is on this line").toBeGreaterThan(30);
      for (const c of line.slice(0, scene - 3)) expect(far(c), c.join(",")).toBeLessThanOrEqual(2);
    }
  }, 180_000);

  it("asks for fresh print files only for books on colored paper: white pages never showed the box", async () => {
    const keyFor = async (style: string) => (await buildBookView(await db.book.update({ where: { id: bookId }, data: { style }, include: { pages: true } }))).contentKey;
    const white = await keyFor("gentle-ink-wash");
    expect(await keyFor("watercolor-storybook")).toBe(white);
    expect(await keyFor("painted-whimsy")).not.toBe(white);
  });
});
