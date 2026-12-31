/**
 * Print export: render interior + cover PDFs for one product, run preflight,
 * store the files, and (on request) have the print provider validate them.
 */
import { Prisma, type BookExport } from "@prisma/client";
import { isAdminEmail } from "../admin";
import { db } from "../db";
import { enqueue } from "../jobs/queue";
import { getPrintRouter } from "../providers/registry";
import type { ProductSpec } from "../providers/print/types";
import { buildBookView } from "./view";
import type { PreflightReport } from "../print/preflight";

export type ExportResult = { ok: true; exportId: string } | { ok: false; message: string };

/** Bindings parents can order. Softcover stays in the catalog (and for admins) but isn't offered. */
export const OFFERED_BINDINGS: readonly string[] = ["hardcover"];

/** Products for a book's size. offeredOnly: only what parents can order (hardcover). */
export async function productsForBook(trimSize: string, opts: { offeredOnly?: boolean } = {}): Promise<ProductSpec[]> {
  const router = getPrintRouter();
  const all: ProductSpec[] = [];
  for (const p of await router.allProducts()) if (p.trimSize === trimSize && (!opts.offeredOnly || OFFERED_BINDINGS.includes(p.binding))) all.push(p);
  return all;
}

export type PrintFilesState = { state: "ready"; exportId: string } | { state: "making"; since: Date } | { state: "failed"; message: string; /** Making them broke off: nothing says the book itself needs a fix. */ brokeOff?: true; /** What went wrong, in the raw (for admins). */ detail?: string };

/** After two failed tries a book's print files are left alone this long, then opening its page tries again. */
const RETRY_FILES_AFTER_MS = 3600_000;
const FILES_BROKE_OFF = "Something went wrong on our side and we've been told. Please look again in about an hour: opening this page tries once more.";

/**
 * Parents never make print files themselves: when a book is finished (and again
 * whenever it changes), this makes the hardcover files in the background. The
 * print checks fix what they can on their own.
 *
 * A version of the book whose files failed twice in the last hour isn't tried again here. `retryBefore` replaces that
 * rule: it is tried again when its last failed try started before that moment. With `evenIfRefused`,
 * files that passed our own checks count as ready also when the printer's check turned them down.
 */
export async function ensurePrintFiles(userId: string, bookId: string, opts: { retryBefore?: Date; evenIfRefused?: boolean } = {}): Promise<PrintFilesState> {
  const book = await db.book.findFirst({ where: { id: bookId, userId }, include: { pages: true } });
  if (!book || book.status !== "ready" || !book.pages.length) return { state: "failed", message: "The book isn't finished yet." };
  const product = (await productsForBook(book.trimSize, { offeredOnly: true }))[0];
  if (!product) return { state: "failed", message: "This book's size can't be printed as a hardcover." };
  const currentKey = (await buildBookView(book, { pageRules: product.pageRules })).contentKey;
  let exports = await db.bookExport.findMany({ where: { bookId, productId: product.id }, orderBy: { createdAt: "desc" }, take: 5 });
  const rendering = exports.find((e) => e.status === "rendering");
  if (rendering) {
    // Only "being made" while a job is actually on it. If the worker stopped and the job is
    // gone or failed, this try failed: mark it so, and start again below (at most twice).
    const live = await db.generationJob.count({ where: { bookId, type: "book.export", status: { in: ["queued", "running"] } } });
    if (live) return { state: "making", since: rendering.createdAt };
    await db.bookExport.updateMany({ where: { id: rendering.id, status: "rendering" }, data: { status: "failed", error: "Making the print files stopped before it finished." } });
    exports = await db.bookExport.findMany({ where: { bookId, productId: product.id }, orderBy: { createdAt: "desc" }, take: 5 });
  }
  // Good files for this version, also when a later try at the same files failed (orders use them too).
  const good = await db.bookExport.findFirst({ where: { bookId, productId: product.id, contentKey: currentKey, status: "ready", preflightOk: true, ...(opts.evenIfRefused ? {} : { validationStatus: { not: "failed" } }) }, orderBy: { createdAt: "desc" }, select: { id: true } });
  if (good) return { state: "ready", exportId: good.id };
  const current = exports.find((e) => e.contentKey === currentKey);
  if (current?.status === "ready" && !current.preflightOk) return { state: "failed", message: "A page still needs a fix before it can print. Open Edit pages, or ask us for help." };
  // The latest try for this version failed: try once more, then wait a while.
  const failed = exports.filter((e) => e.contentKey === currentKey && e.status === "failed");
  const { retryBefore } = opts;
  const tooSoon = retryBefore ? failed.some((e) => e.createdAt >= retryBefore) : failed.filter((e) => e.createdAt.getTime() > Date.now() - RETRY_FILES_AFTER_MS).length >= 2;
  if (tooSoon) return { state: "failed", message: FILES_BROKE_OFF, detail: current?.error ?? undefined, brokeOff: true };
  const started = await startExport(userId, bookId, product.id);
  return started.ok ? { state: "making", since: new Date() } : { state: "failed", message: started.message };
}

export async function startExport(userId: string, bookId: string, productId: string): Promise<ExportResult> {
  const book = await db.book.findFirst({ where: { id: bookId, userId }, include: { pages: true } });
  if (!book) return { ok: false, message: "Book not found." };
  if (book.status !== "ready") return { ok: false, message: "Finish the book first: it is still being made." };
  if (book.pages.some((p) => p.imageStatus === "pending")) return { ok: false, message: "A picture is still being drawn. Try again when it's done." };
  const product = (await productsForBook(book.trimSize)).find((p) => p.id === productId);
  if (!product) return { ok: false, message: "That product isn't available for this book's size." };
  if (await db.bookExport.count({ where: { bookId, status: "rendering" } })) return { ok: false, message: "Print files are already being made." };

  const view = await buildBookView(book, { pageRules: product.pageRules });
  const exp = await db.$transaction(async (tx) => {
    const e = await tx.bookExport.create({
      data: { bookId, userId, productId: product.id, provider: product.provider, sku: product.sku, status: "rendering", contentKey: view.contentKey },
    });
    // The address the key was made with goes to the worker, which draws exactly that.
    await enqueue("book.export", { exportId: e.id, siteAddress: view.siteAddress }, { userId, bookId, maxAttempts: 2 }, tx);
    return e;
  });
  return { ok: true, exportId: exp.id };
}

export async function startValidation(userId: string, exportId: string): Promise<ExportResult> {
  const exp = await db.bookExport.findFirst({ where: { id: exportId, userId } });
  if (!exp || exp.status !== "ready") return { ok: false, message: "Make the print files first." };
  if (!exp.preflightOk) return { ok: false, message: "Fix the preflight errors first; the printer would reject these files." };
  if (exp.validationStatus === "running") return { ok: false, message: "Already checking with the printer." };
  await db.$transaction(async (tx) => {
    await tx.bookExport.update({ where: { id: exp.id }, data: { validationStatus: "running", validationProgress: "Queued", validation: undefined } });
    await enqueue("export.validate", { exportId: exp.id }, { userId, bookId: exp.bookId, maxAttempts: 2 }, tx);
  });
  return { ok: true, exportId: exp.id };
}

/** A finished booklet (BookExport.booklet once bookletStatus is "ready"). */
export interface BookletFiles extends Printout {
  /** The same book for letter paper, on a printer at home. Added after the booklet itself; the worker catches up on booklets from before there were any. */
  home?: { large: Printout; small: Printout };
  /** Why adding them stopped, in the raw. */
  homeError?: string;
}
/** One PDF to print, its cover first. */
export interface Printout {
  fileKey: string;
  /** Sheets of paper, the cover among them. */
  sheets: number;
  /** Page size after cutting. */
  widthIn: number;
  heightIn: number;
}

/** A booklet is being made only while a job is on it: a worker that stopped for good must not leave the page waiting. */
const bookletJobs = (exportId: string, bookId: string) =>
  db.generationJob.findMany({ where: { bookId, type: "export.booklet", status: { in: ["queued", "running"] } }, select: { payload: true } }).then((jobs) => jobs.some((j) => (j.payload as { exportId?: string }).exportId === exportId));

export type BookletState = { state: "none" } | { state: "making" } | { state: "failed"; message: string } | ({ state: "ready" } & BookletFiles);

export async function bookletOf(read: Pick<BookExport, "id" | "bookId" | "bookletStatus" | "booklet">): Promise<BookletState> {
  let exp: Pick<BookExport, "bookletStatus" | "booklet"> = read;
  if (exp.bookletStatus === "making") {
    if (await bookletJobs(read.id, read.bookId)) return { state: "making" };
    // No job: it stopped for good, or it finished since this row was read.
    exp = (await db.bookExport.findUnique({ where: { id: read.id }, select: { bookletStatus: true, booklet: true } })) ?? exp;
  }
  const saved = exp.booklet as (Partial<BookletFiles> & { error?: string }) | null;
  if (exp.bookletStatus === "ready" && saved?.fileKey) return { state: "ready", ...(saved as BookletFiles) };
  // Ready without that file: made when the cover and the inside were two files. The worker makes it again.
  if (exp.bookletStatus === "none" || exp.bookletStatus === "ready") return { state: "none" };
  return { state: "failed", message: saved?.error ?? "Making the booklet stopped before it finished." };
}

/**
 * Admins: lay these print files out as a stapled booklet to print at a shop such as FedEx Office, and for
 * letter paper at home (lib/print/booklet.ts). A finished booklet stays on offer while the files for home
 * are added to it.
 */
export async function startBooklet(userId: string, exportId: string): Promise<ExportResult> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!user || !isAdminEmail(user.email)) return { ok: false, message: "Only admins can make a booklet." };
  const exp = await db.bookExport.findFirst({ where: { id: exportId, userId } });
  if (!exp || exp.status !== "ready") return { ok: false, message: "Make the print files first." };
  if (!exp.preflightOk) return { ok: false, message: "Fix the preflight problems first." };
  const { state } = await bookletOf(exp);
  if (state === "making" || (state === "ready" && (await bookletJobs(exp.id, exp.bookId)))) return { ok: false, message: "The booklet is already being made." };
  await db.$transaction(async (tx) => {
    // Two taps at once: only the one that finds the row as it was read starts a job.
    const mine = await tx.bookExport.updateMany({ where: { id: exp.id, bookletStatus: exp.bookletStatus, updatedAt: exp.updatedAt }, data: state === "ready" ? { bookletStatus: "ready" } : { bookletStatus: "making", booklet: Prisma.DbNull } });
    if (mine.count) await enqueue("export.booklet", { exportId: exp.id }, { userId, bookId: exp.bookId, maxAttempts: 2 }, tx);
  });
  return { ok: true, exportId: exp.id };
}

export async function listExports(userId: string, bookId: string) {
  return db.bookExport.findMany({ where: { bookId, userId }, orderBy: { createdAt: "desc" }, take: 5 });
}

export function preflightOf(exp: BookExport): PreflightReport | null {
  return (exp.preflight as unknown as PreflightReport | null) ?? null;
}
