/**
 * Worker-only export jobs (they load the PDF renderer, which needs
 * react-dom/server and headless Chromium).
 */
import type { GenerationJob, Prisma } from "@prisma/client";
import { db } from "../../db";
import { getConfig } from "../../config";
import { getStorage, keys } from "../../storage";
import { getPrintRouter } from "../../providers/registry";
import { PermanentProviderError } from "../../providers/types";
import { buildBookView } from "../../books/view";
import { CLOSING_LAYOUTS, planPadding } from "../../print/padding";
import { coverLayout } from "../../print/cover";
import { getTrim, HOME_SHEET } from "../../print/geometry";
import { inspectPdf } from "../../print/pdfInspect";
import { makeBooklet, makeLeaves, type Booklet } from "../../print/booklet";
import { PAPER_COLORS } from "../../schemas/theme";
import { bookletOf, startBooklet, type BookletFiles, type Printout } from "../../books/export";
import { errorMessage, log } from "../../log";
import { runPreflight } from "../../print/preflight";
import type { JobOutcome } from "../types";
import { isPrivateUrl, publicUrlHelp } from "../../print/publicUrl";
import { trackPrintBrowser } from "../memoryWatch";

/**
 * A render the memory watch stopped by closing its browser. The runner puts the job back in the queue
 * for later without using a try (a few times; lib/jobs/runner.ts). Its message is what the print page
 * shows only once the job has given up.
 */
export class PrintMemoryStopError extends Error {
  readonly memoryStop = true;
  constructor() {
    super("The print files were stopped because the machine was short of memory. Please press Make print files again later.");
    this.name = "PrintMemoryStopError";
  }
}

/**
 * Saves what was made on the export. When the book was deleted meanwhile there is nothing to save it on:
 * the files just stored are removed again, so nothing of a deleted child stays behind.
 */
async function saveOrRemove(exportId: string, files: string[], data: Prisma.BookExportUpdateManyMutationInput): Promise<boolean> {
  if ((await db.bookExport.updateMany({ where: { id: exportId }, data })).count) return true;
  await Promise.all(files.map((key) => getStorage().delete(key)));
  return false;
}

/** The job: render, inspect, preflight, store. */
export async function exportHandler(job: GenerationJob): Promise<JobOutcome> {
  const exportId = (job.payload as { exportId?: string }).exportId;
  const exp = exportId ? await db.bookExport.findUnique({ where: { id: exportId } }) : null;
  if (!exp) throw new PermanentProviderError("Export no longer exists");
  const cfg = getConfig();
  const book = await db.book.findUniqueOrThrow({ where: { id: exp.bookId }, include: { pages: true } });
  const router = getPrintRouter();
  const { provider, product } = await router.choose(exp.productId);

  const { fileUrl, renderCoverPdf, renderInteriorPdf, withPrintBrowser } = await import("../../print/render");
  const siteAddress = (job.payload as { siteAddress?: string }).siteAddress;
  const view = await buildBookView(book, { pageRules: product.pageRules, resolveUrl: fileUrl, siteAddress });
  // Never store files that don't match their key (the book changed after the export was asked
  // for, or this worker runs a different version). "stale" isn't a failure: the next look at
  // the book starts fresh files under the current key.
  if (view.contentKey !== exp.contentKey) {
    await db.bookExport.update({ where: { id: exp.id }, data: { status: "stale", error: "The book changed while its print files were being made." } });
    return { result: { stale: true } };
  }
  // The book's own pages plus the closing "Our story" page: everything else is designed filler.
  const contentPages = view.pages.filter((p) => p.pageId !== null || (CLOSING_LAYOUTS as readonly string[]).includes(p.layout)).length;
  const padding = planPadding(contentPages, product.pageRules);
  const pageCount = view.pages.length;

  const dims = await provider.getCoverDimensions(product, pageCount);
  const layout = coverLayout({ trim: getTrim(book.trimSize), widthIn: dims.widthIn, heightIn: dims.heightIn, spineIn: dims.spineIn, binding: product.binding, spineText: dims.spineTextAllowed });

  // One print render at a time in this process, in a browser that is always closed afterwards and
  // stopped after 10 minutes (the job then tries again like after any other error). The memory watch
  // (lib/jobs/memoryWatch.ts) may close it sooner, when the machine is nearly out of memory.
  const { interior, cover } = await withPrintBrowser(async (browser) => {
    const tracked = trackPrintBrowser(browser);
    try {
      const interior = await renderInteriorPdf(browser, view);
      const cover = await renderCoverPdf(browser, view, layout);
      return { interior, cover };
    } catch (err) {
      if (tracked.closedForMemory()) throw new PrintMemoryStopError();
      throw err;
    } finally {
      tracked.done();
    }
  });
  const [interiorInspection, coverInspection] = await Promise.all([inspectPdf(interior.pdf), inspectPdf(cover.pdf)]);
  const report = runPreflight({
    view,
    productLabel: product.label,
    pageRules: product.pageRules,
    padding,
    interior: { inspection: interiorInspection, textIssues: interior.textIssues, images: interior.images },
    cover: {
      inspection: coverInspection,
      textIssues: cover.textIssues,
      images: cover.images,
      expectedWidthIn: dims.widthIn,
      expectedHeightIn: dims.heightIn,
      approximate: dims.approximate,
      spineTextAllowed: dims.spineTextAllowed,
      hasSpineText: !!layout.spineText,
    },
  });

  const storage = getStorage();
  const interiorKey = keys.exportFile(book.userId, book.childId, book.id, exp.id, "interior");
  const coverKey = keys.exportFile(book.userId, book.childId, book.id, exp.id, "cover");
  await storage.put(interiorKey, interior.pdf, "application/pdf");
  await storage.put(coverKey, cover.pdf, "application/pdf");
  const saved = await saveOrRemove(exp.id, [interiorKey, coverKey], {
    status: "ready",
    pageCount,
    interiorKey,
    coverKey,
    coverDims: dims as unknown as Prisma.InputJsonValue,
    preflight: report as unknown as Prisma.InputJsonValue,
    preflightOk: report.ok,
    error: null,
  });
  if (!saved) return { result: { deleted: true } };
  // An admin's book gets its booklet for a print shop as well (startBooklet refuses everyone else). The
  // files are fine whatever happens to it: lib/books/printPackets.ts makes a missing one later.
  if (report.ok && cfg.AUTO_PRINT_FILES) await startBooklet(book.userId, exp.id).catch((err) => log.warn("Couldn't start the booklet", { exportId: exp.id, err: errorMessage(err) }));
  return { result: { pageCount, preflightOk: report.ok, errors: report.errors, warnings: report.warnings } };
}


/** The job: hand public signed URLs to the print provider and wait for its verdict. */
export async function validateHandler(job: GenerationJob): Promise<JobOutcome> {
  const exportId = (job.payload as { exportId?: string }).exportId;
  const exp = exportId ? await db.bookExport.findUnique({ where: { id: exportId } }) : null;
  if (!exp || !exp.interiorKey || !exp.coverKey || !exp.pageCount) throw new PermanentProviderError("Export files are missing");
  const { provider, product } = await getPrintRouter().choose(exp.productId);
  const cfg = getConfig();
  const ttl = cfg.PRINT_FILE_URL_TTL_SECONDS;
  const storage = getStorage();
  const interiorUrl = await storage.signedUrl(exp.interiorKey, ttl, { absolute: true });
  const coverUrl = await storage.signedUrl(exp.coverKey, ttl, { absolute: true });
  if (provider.name !== "mock" && isPrivateUrl(interiorUrl)) {
    throw new PermanentProviderError(publicUrlHelp(provider.name, interiorUrl));
  }
  const lease = cfg.JOB_LEASE_SECONDS * 1000;
  const result = await provider.validateFiles({
    interiorUrl,
    coverUrl,
    product,
    pageCount: exp.pageCount,
    onProgress: async (message) => {
      // Keep the job's lease alive during long provider checks, and show progress.
      await db.generationJob.update({ where: { id: job.id }, data: { lockedUntil: new Date(Date.now() + lease) } });
      await db.bookExport.update({ where: { id: exp.id }, data: { validationProgress: message } });
    },
  });
  await db.bookExport.update({
    where: { id: exp.id },
    data: { validationStatus: result.ok ? "passed" : "failed", validation: result as unknown as Prisma.InputJsonValue, validationProgress: null },
  });
  return { result: { ok: result.ok, problems: result.problems.length } };
}

/** The job: lay the finished print files out as a stapled booklet for a print shop, and for letter paper at home, and store all three. */
export async function bookletHandler(job: GenerationJob): Promise<JobOutcome> {
  const exportId = (job.payload as { exportId?: string }).exportId;
  const exp = exportId ? await db.bookExport.findUnique({ where: { id: exportId }, include: { book: { select: { userId: true, childId: true, trimSize: true, style: true } } } }) : null;
  const storage = getStorage();
  const [interior, cover] = await Promise.all([exp?.interiorKey, exp?.coverKey].map((key) => (key ? storage.get(key) : null)));
  if (!exp || !interior || !cover) throw new PermanentProviderError("The print files are missing. Make new print files.");
  const { book } = exp;
  const files = {
    interior: interior.data,
    cover: cover.data,
    trim: getTrim(book.trimSize),
    coverDims: exp.coverDims as { widthIn: number; heightIn: number; spineIn: number },
    paper: PAPER_COLORS[book.style] ?? "#ffffff",
  };
  const stored: string[] = [];
  const store = async (name: "booklet" | "home-large" | "home-small", { pdf, ...made }: Booklet): Promise<Printout> => {
    const fileKey = keys.exportFile(book.userId, book.childId, exp.bookId, exp.id, name);
    stored.push(fileKey);
    await storage.put(fileKey, pdf, "application/pdf");
    return { fileKey, ...made };
  };
  const save = (booklet: BookletFiles) => saveOrRemove(exp.id, stored, { bookletStatus: "ready", booklet: booklet as unknown as Prisma.InputJsonValue });

  // The shop's booklet is on offer as soon as it is there. One that is already finished is left as it is.
  const before = await bookletOf(exp);
  let shop: Printout;
  if (before.state === "ready") shop = { fileKey: before.fileKey, sheets: before.sheets, widthIn: before.widthIn, heightIn: before.heightIn };
  else if (!(await save((shop = await store("booklet", await makeBooklet(files)))))) return { result: { deleted: true } };
  try {
    // One after the other: each holds the whole book's pictures in memory until it is stored.
    const large = await store("home-large", await makeLeaves(files));
    const small = await store("home-small", await makeBooklet(files, HOME_SHEET));
    if (!(await save({ ...shop, home: { large, small } }))) return { result: { deleted: true } };
  } catch (err) {
    // Deleted meanwhile: no later try will come by to clean up.
    if (await db.bookExport.count({ where: { id: exp.id } })) throw err;
    await Promise.all(stored.map((key) => storage.delete(key)));
    return { result: { deleted: true } };
  }
  return { result: { sheets: shop.sheets } };
}

/** Marks exports as failed when their job gives up (called by the runner). */
export async function exportJobGaveUp(job: GenerationJob, message: string) {
  const exportId = (job.payload as { exportId?: string }).exportId;
  if (!exportId) return;
  if (job.type === "book.export") {
    await db.bookExport.updateMany({ where: { id: exportId }, data: { status: "failed", error: message } });
    const { notifyPrintFilesFailed } = await import("../../books/notify");
    await notifyPrintFilesFailed(exportId, message);
  }
  if (job.type === "export.validate") await db.bookExport.updateMany({ where: { id: exportId }, data: { validationStatus: "failed", validationProgress: null, error: message } });
  if (job.type === "export.booklet") {
    // The shop's booklet was done: only the files for home are missing, and it stays on offer.
    const exp = await db.bookExport.findUnique({ where: { id: exportId }, select: { bookletStatus: true, booklet: true } });
    const done = exp?.bookletStatus === "ready" ? (exp.booklet as BookletFiles | null) : null;
    const data = done?.fileKey ? { booklet: { ...done, homeError: message } as unknown as Prisma.InputJsonValue } : { bookletStatus: "failed", booklet: { error: message } };
    await db.bookExport.updateMany({ where: { id: exportId }, data });
  }
}

