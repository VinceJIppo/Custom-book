/**
 * Renders print-ready PDFs from the same React page components the flipbook
 * uses. Runs in the background worker: React renders static HTML, headless
 * Chromium (Playwright) loads it with images and fonts served straight from
 * storage via request interception, measures the layout, and prints PDFs.
 */
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { Browser } from "playwright";
import sharp from "sharp";
import { PDFDocument } from "pdf-lib";
import { BookPage } from "../../components/book/BookPage";
import { CoverSpread } from "../../components/book/CoverSpread";
import type { BookView } from "../books/viewTypes";
import type { CoverLayout } from "./cover";
import { BLEED_IN, SAFE_IN, getTrim, pageSizeWithBleed } from "./geometry";
import { getStorage } from "../storage";
import { getConfig } from "../config";
import { FIT_TEXT_SOURCE } from "./fitText";
import { errorMessage, log } from "../log";

/** Print resolution every picture is brought up to (Lulu asks for 300 ppi). */
const TARGET_PPI = 305;

/** Fake origin that never leaves the machine: every request to it is answered locally. */
export const ASSET_ORIGIN = "https://assets.storystar.invalid";
export const fileUrl = (key: string) => `${ASSET_ORIGIN}/files/${key}`;

const FONT_CSS = [
  ["andika", "latin-400.css"],
  ["andika", "latin-400-italic.css"],
  ["andika", "latin-700.css"],
  ["fredoka", "latin-500.css"],
  ["fredoka", "latin-600.css"],
  // The brand's sans, for the "Our story" page that closes every book. One file per weight: the site's
  // variable Figtree would be embedded as Type 3 glyphs, which printers handle poorly.
  ["figtree", "latin-500.css"],
  ["figtree", "latin-600.css"],
  // The brand's display and script faces, for the same page.
  ["young-serif", "latin-400.css"],
  // Both Latin sets (the bookplate writes names like Zoë or Łukasz in it).
  ["sacramento", "400.css"],
  ["eb-garamond", "latin-400.css"],
  ["eb-garamond", "latin-400-italic.css"],
  ["eb-garamond", "latin-500.css"],
  ["cormorant-garamond", "latin-500.css"],
  ["cormorant-garamond", "latin-500-italic.css"],
] as const;

function fontFaces(): string {
  return FONT_CSS.map(([pkg, file]) => {
    const css = fs.readFileSync(path.join(process.cwd(), "node_modules", "@fontsource", pkg, file), "utf8");
    return css.replace(/url\(\.\/files\//g, `url(${ASSET_ORIGIN}/fonts/${pkg}/`);
  }).join("\n");
}

function bookCss(): string {
  return fs.readFileSync(path.join(process.cwd(), "components", "book", "book.css"), "utf8");
}

function htmlDocument(body: string, widthIn: number, heightIn: number) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@page { size: ${widthIn}in ${heightIn}in; margin: 0; }
html, body { margin: 0; padding: 0; background: #fff; }
.bk-page:last-child { break-after: auto; }
${fontFaces()}
${bookCss()}
</style></head><body>${body}</body></html>`;
}

export interface TextIssue {
  page: number;
  kind: "overflow" | "outsideSafeArea";
  text: string;
}

export interface ImageCheck {
  page: number;
  key: string;
  /** Effective resolution as placed on the page. */
  ppi: number;
  placeholder: boolean;
}

export interface RenderedPdf {
  pdf: Buffer;
  pages: number;
  textIssues: TextIssue[];
  images: ImageCheck[];
}

/**
 * Print pictures are big (decoded, enlarged and faded, each holds tens of megabytes), and the
 * browser asks for several at once. Preparing only a few at a time (one by default) keeps the worker's memory low.
 */
let picturesActive = 0;
const picturesWaiting: Array<() => void> = [];
/** Runs at most PRINT_IMAGE_CONCURRENCY picture preparations at once (1 by default: lowest memory). */
export async function limitPictures<T>(fn: () => Promise<T>): Promise<T> {
  if (picturesActive >= getConfig().PRINT_IMAGE_CONCURRENCY) await new Promise<void>((go) => picturesWaiting.push(go));
  else picturesActive++;
  try {
    return await fn();
  } finally {
    // Hand the slot straight to the next one waiting, so the limit is never exceeded.
    const next = picturesWaiting.shift();
    if (next) next();
    else picturesActive--;
  }
}

/** Serves fonts and stored images to the headless browser. Raster art goes in as high-quality JPEG to keep PDFs a sensible size. */
async function serveAsset(url: string): Promise<{ body: Buffer; contentType: string } | null> {
  const u = new URL(url);
  if (u.pathname.startsWith("/fonts/")) {
    const [, , pkg, file] = u.pathname.split("/");
    if (!/^[a-z][a-z-]*$/.test(pkg) || !/^[a-z0-9.-]+$/.test(file)) return null;
    const p = path.join(process.cwd(), "node_modules", "@fontsource", pkg, "files", file);
    if (!fs.existsSync(p)) return null;
    return { body: fs.readFileSync(p), contentType: file.endsWith(".woff2") ? "font/woff2" : "font/woff" };
  }
  if (u.pathname.startsWith("/files/")) return limitPictures(() => servePicture(u));
  return null;
}

async function servePicture(u: URL): Promise<{ body: Buffer; contentType: string } | null> {
  const key = decodeURIComponent(u.pathname.slice("/files/".length));
  const obj = await getStorage().get(key);
  if (!obj) return null;
  // Placeholder SVGs are rasterized (3x, about 300 ppi on a full page) so print files never carry vector transparency.
  let source = obj.meta.contentType === "image/svg+xml" ? sharp(obj.data, { density: 216 }) : sharp(obj.data);
  // ?scale=: the picture is placed too large for its pixels; enlarge it (Lanczos) so it prints at 300 ppi.
  const scale = Math.min(4, Number(u.searchParams.get("scale") ?? "1"));
  if (scale > 1.001) {
    const meta = await source.metadata();
    source = sharp(await source.resize({ width: Math.round((meta.width ?? 1000) * scale), kernel: "lanczos3" }).toBuffer());
  }
  // ?feather=1: soft-edged pictures floating on the page blend into its paper (no visible box around them).
  if (u.searchParams.get("feather") === "1") {
    const paper = /^[0-9a-f]{6}$/i.test(u.searchParams.get("paper") ?? "") ? `#${u.searchParams.get("paper")}` : "#ffffff";
    source = sharp(await featherToWhite(await source.toBuffer(), paper));
  }
  // ?join=x,y&paper=: the front cover's picture, which meets the cream title band above it and the spine beside it.
  const join = /^(0(?:\.\d+)?),(0(?:\.\d+)?)$/.exec(u.searchParams.get("join") ?? "");
  const joinTo = /^[0-9a-f]{6}$/i.exec(u.searchParams.get("paper") ?? "");
  if (join && joinTo) source = sharp(await joinPaper(await source.toBuffer(), `#${joinTo[0]}`, Number(join[1]), Number(join[2])));
  const jpeg = await source.flatten({ background: "#ffffff" }).toColorspace("srgb").jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: true }).toBuffer();
  return { body: jpeg, contentType: "image/jpeg" };
}

/**
 * Lifts the near-white background of a vignette picture to the page's paper color and fades its
 * edges into that color, so it sits on the page like paint on paper. The result is opaque (three
 * channels, nothing see-through), so the PDF needs no transparency and the browser has nothing left
 * to fill in: a see-through edge used to print as a white box on cream pages.
 */
export async function featherToWhite(input: Buffer, paper = "#ffffff"): Promise<Buffer> {
  const pr = [1, 3, 5].map((i) => parseInt(paper.slice(i, i + 2), 16));
  const img = sharp(input).flatten({ background: paper }).toColourspace("srgb").removeAlpha();
  const { width = 1, height = 1 } = await img.metadata();
  const inset = Math.round(Math.min(width, height) * 0.05);
  const mask = await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="black"/><rect x="${inset}" y="${inset}" width="${width - 2 * inset}" height="${height - 2 * inset}" fill="white"/></svg>`,
    ),
  )
    .blur(Math.max(1, inset * 0.6))
    .greyscale()
    .raw()
    .toBuffer();
  // The blur leaves a trace of the picture at its very edge (about 5%). Counted as nothing, so the edge is exactly the paper.
  const trace = Math.min(254, Math.max(mask[Math.floor(height / 2) * width], mask[Math.floor(width / 2)]));
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  const ch = info.channels;
  for (let i = 0, at = 0; i < data.length; i += ch, at++) {
    // Near-white pixels (the painting's own paper) become the page's paper; anything with real color is left alone.
    const m = Math.min(data[i], data[i + 1], data[i + 2]);
    const lift = m <= 214 ? 0 : Math.min(1, (m - 214) / 20);
    const keep = (1 - lift) * Math.max(0, (mask[at] - trace) / (255 - trace));
    for (let c = 0; c < 3; c++) data[i + c] = Math.round(pr[c] + (data[i + c] - pr[c]) * keep);
  }
  return sharp(data, { raw: { width, height, channels: ch } }).png().toBuffer();
}

/** How far in from its edge a cover picture's own paper turns into the book's: this share of the picture. */
const JOIN_SHARE = 0.12;

/**
 * The front cover's picture runs to the edges, so it isn't faded. But where the painting's own near-white
 * paper meets the book's cream (the title band above, the spine on the left) the small difference printed
 * as a line. Near-white paint there becomes the cream at the edge and its own white again further in.
 * Anything with real color is left alone, up to the edge. cropX and cropY: the share of the picture that
 * is cut off on the left and at the top when it fills its place on the cover.
 */
export async function joinPaper(input: Buffer, paper: string, cropX = 0, cropY = 0): Promise<Buffer> {
  const pr = [1, 3, 5].map((i) => parseInt(paper.slice(i, i + 2), 16));
  const { data, info } = await sharp(input).flatten({ background: paper }).toColourspace("srgb").removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels: ch } = info;
  const from = (size: number, crop: number) => Float32Array.from({ length: size }, (_, i) => Math.min(1, Math.max(0, 1 - (i - crop * size) / (JOIN_SHARE * size))));
  const [left, top] = [from(width, cropX), from(height, cropY)];
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += ch) {
      const near = Math.max(left[x], top[y]);
      if (!near) continue;
      const m = Math.min(data[i], data[i + 1], data[i + 2]);
      if (m <= 214) continue;
      const lift = near * Math.min(1, (m - 214) / 20);
      for (let c = 0; c < 3; c++) data[i + c] = Math.round(data[i + c] + (pr[c] - data[i + c]) * lift);
    }
  }
  return sharp(data, { raw: { width, height, channels: ch } }).png().toBuffer();
}

/**
 * Before measuring: fit every text box (shrink a little, let capped boxes grow),
 * blend vignette pictures into the page, and enlarge any picture placed below
 * 300 ppi, so problems are fixed here instead of being handed to the parent.
 */
async function autoFix(page: import("playwright").Page) {
  await page.evaluate(`${FIT_TEXT_SOURCE}(document)`);
  const changed = await page.evaluate((target: number) => {
    let n = 0;
    document.querySelectorAll<HTMLImageElement>("img").forEach((img) => {
      const src = img.getAttribute("src") ?? "";
      if (!src.includes("/files/") || src.includes("?")) return;
      const r = img.getBoundingClientRect();
      if (!r.width || !r.height || !img.naturalWidth) return;
      const ppi = Math.min(img.naturalWidth / (r.width / 96), img.naturalHeight / (r.height / 96));
      const params = new URLSearchParams();
      if (ppi < target) params.set("scale", (target / ppi + 0.01).toFixed(3));
      const spread = img.closest('.bk-cover-spread[data-look="painted"]');
      const vignette = !!img.closest(".bk-vignette");
      if (vignette) params.set("feather", "1");
      if (vignette || spread) {
        // The page's own paper color (cream for Hand-painted whimsy).
        const bg = getComputedStyle(spread ?? img.closest(".bk-page") ?? document.body).backgroundColor.match(/\d+/g);
        if (bg && bg.length >= 3) params.set("paper", bg.slice(0, 3).map((n) => Number(n).toString(16).padStart(2, "0")).join(""));
      }
      if (spread) {
        // The share of the picture the cover cuts off on the left and at the top (it fills its place, centered).
        // No named helpers in here: the worker's loader adds a call to them that the page doesn't have.
        const fill = Math.max(r.width / img.naturalWidth, r.height / img.naturalHeight);
        params.set("join", [r.width / (img.naturalWidth * fill), r.height / (img.naturalHeight * fill)].map((shown) => Math.max(0, (1 - shown) / 2).toFixed(4)).join(","));
      }
      if ([...params.keys()].length) {
        img.setAttribute("src", `${src}?${params.toString()}`);
        n++;
      }
    });
    return n;
  }, TARGET_PPI);
  if (changed) {
    await page.evaluate(async () => {
      await Promise.all(Array.from(document.images).map((img) => (img.complete && img.naturalWidth ? img.decode().catch(() => null) : new Promise((r) => { img.onload = img.onerror = () => r(null); }))));
    });
  }
}

async function withPage<T>(browser: Browser, html: string, fn: (page: import("playwright").Page) => Promise<T>): Promise<T> {
  const context = await browser.newContext({ deviceScaleFactor: 1, javaScriptEnabled: true });
  try {
    const page = await context.newPage();
    await page.route(`${ASSET_ORIGIN}/**`, async (route) => {
      const asset = await serveAsset(route.request().url());
      if (!asset) return route.fulfill({ status: 404, body: "not found" });
      return route.fulfill({ status: 200, body: asset.body, contentType: asset.contentType });
    });
    // Block everything else: print files must not depend on the network.
    await page.route(/^(?!https:\/\/assets\.storystar\.invalid\/).*/, (route) => (route.request().url().startsWith("data:") ? route.continue() : route.abort()));
    await page.setContent(html, { waitUntil: "load", timeout: 120_000 });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(Array.from(document.images).map((img) => (img.complete ? null : img.decode().catch(() => null))));
    });
    return await fn(page);
  } finally {
    await context.close();
  }
}

/** Text overflow and safe-area checks, plus effective image resolution, measured in the real layout. */
async function measure(page: import("playwright").Page, pageSelector: string, safeInsetIn: number) {
  return page.evaluate(
    ({ pageSelector, safeInsetPx }) => {
      const textIssues: Array<{ page: number; kind: "overflow" | "outsideSafeArea"; text: string }> = [];
      const images: Array<{ page: number; src: string; ppi: number }> = [];
      document.querySelectorAll<HTMLElement>(pageSelector).forEach((pageEl, i) => {
        const pr = pageEl.getBoundingClientRect();
        pageEl.querySelectorAll<HTMLElement>(".bk-text, .bk-cover-title, .bk-back, .bk-spine-text").forEach((t) => {
          const snippet = (t.textContent ?? "").trim().slice(0, 40);
          if (!snippet) return;
          if (t.scrollHeight > t.clientHeight + 2 || t.scrollWidth > t.clientWidth + 2) textIssues.push({ page: i + 1, kind: "overflow", text: snippet });
          const r = t.getBoundingClientRect();
          if (safeInsetPx > 0 && (r.left < pr.left + safeInsetPx - 1 || r.top < pr.top + safeInsetPx - 1 || r.right > pr.right - safeInsetPx + 1 || r.bottom > pr.bottom - safeInsetPx + 1)) {
            textIssues.push({ page: i + 1, kind: "outsideSafeArea", text: snippet });
          }
        });
        pageEl.querySelectorAll<HTMLImageElement>("img").forEach((img) => {
          const r = img.getBoundingClientRect();
          // CSS px are 1/96 in. object-fit: cover crops, so the tighter axis decides the resolution.
          const ppi = Math.min(img.naturalWidth / (r.width / 96), img.naturalHeight / (r.height / 96));
          images.push({ page: i + 1, src: img.getAttribute("src") ?? "", ppi: Math.round(ppi) });
        });
      });
      return { textIssues, images };
    },
    { pageSelector, safeInsetPx: safeInsetIn * 96 },
  );
}

function toImageChecks(raw: Array<{ page: number; src: string; ppi: number }>): ImageCheck[] {
  const prefix = `${ASSET_ORIGIN}/files/`;
  return raw
    .filter((i) => i.src.startsWith(prefix))
    .map((i) => {
      const key = decodeURIComponent(i.src.slice(prefix.length));
      return { page: i.page, key: key.split("?")[0], ppi: i.ppi, placeholder: key.split("?")[0].endsWith(".svg") };
    });
}

/**
 * Pages per browser pass. A whole book at print resolution in one browser page holds every
 * picture in memory at once (well over a gigabyte), which can take down a small server, so
 * the interior is drawn a few pages at a time and the parts are joined.
 */
export const INTERIOR_PAGES_PER_PASS = 4;

export async function renderInteriorPdf(browser: Browser, view: BookView, pagesPerPass = INTERIOR_PAGES_PER_PASS): Promise<RenderedPdf> {
  const size = pageSizeWithBleed(getTrim(view.trim.id));
  const merged = await PDFDocument.create();
  const textIssues: TextIssue[] = [];
  const images: Array<{ page: number; src: string; ppi: number }> = [];
  for (let start = 0; start < view.pages.length; start += pagesPerPass) {
    const body = renderToStaticMarkup(
      <>
        {view.pages.slice(start, start + pagesPerPass).map((p) => (
          <BookPage key={p.number} page={p} book={view} mode="print" />
        ))}
      </>,
    );
    const part = await withPage(browser, htmlDocument(body, size.widthIn, size.heightIn), async (page) => {
      await autoFix(page);
      const m = await measure(page, ".bk-page", BLEED_IN + SAFE_IN);
      const pdf = await page.pdf({ width: `${size.widthIn}in`, height: `${size.heightIn}in`, printBackground: true, preferCSSPageSize: true, margin: { top: "0", right: "0", bottom: "0", left: "0" } });
      return { pdf, m };
    });
    // Page numbers in the checks count from the start of the book, not of this pass.
    for (const t of part.m.textIssues) textIssues.push({ ...t, page: t.page + start });
    for (const i of part.m.images) images.push({ ...i, page: i.page + start });
    const doc = await PDFDocument.load(part.pdf);
    for (const pg of await merged.copyPages(doc, doc.getPageIndices())) merged.addPage(pg);
  }
  // Classic cross-reference tables (no object streams): the most widely accepted form for print.
  const pdf = Buffer.from(await merged.save({ useObjectStreams: false }));
  return { pdf, pages: view.pages.length, textIssues, images: toImageChecks(images) };
}

export async function renderCoverPdf(browser: Browser, view: BookView, layout: CoverLayout): Promise<RenderedPdf> {
  const body = renderToStaticMarkup(<CoverSpread book={view} layout={layout} mode="print" />);
  return withPage(browser, htmlDocument(body, layout.widthIn, layout.heightIn), async (page) => {
    // Cover text is placed inside each panel's safe area by construction; check only for overflow here.
    await autoFix(page);
    const m = await measure(page, ".bk-cover-spread", 0);
    const pdf = await page.pdf({ width: `${layout.widthIn}in`, height: `${layout.heightIn}in`, printBackground: true, preferCSSPageSize: true, margin: { top: "0", right: "0", bottom: "0", left: "0" } });
    return { pdf, pages: 1, textIssues: m.textIssues, images: toImageChecks(m.images) };
  });
}

/**
 * How the print browser starts. The worker shares a small machine with the website, so Chromium
 * runs lean: one renderer process, one raster thread and no GPU process.
 */
export const PRINT_BROWSER_ARGS = [
  // In a container /dev/shm is tiny (64 MB); large print pages would crash the renderer there.
  "--disable-dev-shm-usage",
  "--renderer-process-limit=1",
  "--num-raster-threads=1",
  "--disable-gpu",
];

/** The longest one book's print files may take. Past it the browser is closed and the job tries again later. */
export const PRINT_RENDER_LIMIT_MS = 10 * 60_000;

export async function launchBrowser(): Promise<Browser> {
  const { chromium } = await import("playwright");
  try {
    // Playwright's own signal handlers close the browser as soon as the process is asked to stop: off, so
    // a render running at a deploy can finish (scripts/worker.ts closes the browser if it runs out of time).
    return await chromium.launch({ args: PRINT_BROWSER_ARGS, handleSIGTERM: false, handleSIGINT: false, handleSIGHUP: false });
  } catch (err) {
    throw new Error(
      `Couldn't start the PDF renderer (headless Chromium). Run "npx playwright install chromium" once, then try again. (${err instanceof Error ? err.message.split("\n")[0] : String(err)})`,
    );
  }
}

/** A print render stopped by its time limit. Not permanent: the job tries again later, like after any other error. */
export class PrintTimeLimitError extends Error {
  constructor(limitMs: number) {
    const [n, unit] = limitMs >= 60_000 ? [Math.floor(limitMs / 60_000), "minute"] : [Math.max(1, Math.floor(limitMs / 1000)), "second"];
    super(`Making the print files took more than ${n} ${unit}${n === 1 ? "" : "s"}, so it was stopped.`);
    this.name = "PrintTimeLimitError";
  }
}

// Print renders in this process, one at a time: each headless browser takes about half a gigabyte,
// and two at once could starve the website that shares the machine.
let printBusy = false;
const printWaiting: Array<() => void> = [];

/**
 * Runs `fn` with a fresh print browser, one render at a time in this process (a second caller
 * waits its turn). The browser is always closed afterwards. A render that runs past its time limit
 * has its browser closed and fails with PrintTimeLimitError, so its job tries again later.
 */
export async function withPrintBrowser<T>(
  fn: (browser: Browser) => Promise<T>,
  opts: { limitMs?: number; launch?: () => Promise<Browser> } = {},
): Promise<T> {
  if (printBusy) await new Promise<void>((go) => printWaiting.push(go));
  else printBusy = true;
  try {
    return await renderWithin(fn, opts.limitMs ?? PRINT_RENDER_LIMIT_MS, opts.launch ?? launchBrowser);
  } finally {
    // Hand the turn straight to the next render waiting, so two never overlap.
    const next = printWaiting.shift();
    if (next) next();
    else printBusy = false;
  }
}

async function renderWithin<T>(fn: (browser: Browser) => Promise<T>, limitMs: number, launch: () => Promise<Browser>): Promise<T> {
  const browser = await launch();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const work = Promise.resolve().then(() => fn(browser));
  try {
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new PrintTimeLimitError(limitMs));
      }, limitMs);
    });
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
    await browser.close().catch((err) => log.warn("Couldn't close the PDF renderer", { err: errorMessage(err) }));
    // A render cut off by its time limit ends as soon as its browser is gone. Wait for that (at most
    // half a minute) so the next render never runs beside what is left of it.
    if (timedOut) {
      let wait: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([work.then(() => undefined, () => undefined), new Promise<void>((done) => (wait = setTimeout(done, 30_000)))]);
      clearTimeout(wait);
    }
  }
}
