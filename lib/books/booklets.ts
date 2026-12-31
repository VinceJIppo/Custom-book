/** The booklets of all of someone's books at once, for the admin pages that list them (app/admin/booklets, app/admin/home-printing). */
import { db } from "../db";
import { errorMessage, log } from "../log";
import { getStorage } from "../storage";
import { buildBookView } from "./view";
import { bookletOf, productsForBook, type BookletFiles, type Printout } from "./export";

/** Where one book stands. */
type BookletStanding =
  | { state: "ready"; booklet: BookletFiles }
  /** A job is on its print files or its booklet right now. */
  | { state: "making" }
  /** Nothing for the book as it is now: the worker makes it on its own (lib/books/printPackets.ts). */
  | { state: "waiting" }
  | { state: "problem"; message: string };

export type BookletLine = { bookId: string; title: string; coverImageKey: string | null } & BookletStanding;

/**
 * Every finished book of this account, newest first, with its booklet for the book as it is now: a
 * booklet made before the last change is never offered. Only reads, and never starts anything.
 */
export async function listBooklets(userId: string): Promise<BookletLine[]> {
  const books = await db.book.findMany({ where: { userId, status: "ready" }, include: { pages: true }, orderBy: { createdAt: "desc" } });
  const ids = books.map((b) => b.id);
  const [exports, jobs] = await Promise.all([
    db.bookExport.findMany({
      where: { bookId: { in: ids } },
      orderBy: { createdAt: "desc" },
      select: { id: true, bookId: true, productId: true, contentKey: true, status: true, preflightOk: true, bookletStatus: true, booklet: true },
    }),
    db.generationJob.findMany({ where: { bookId: { in: ids }, type: "book.export", status: { in: ["queued", "running"] } }, select: { bookId: true } }),
  ]);
  const drawing = new Set(jobs.map((j) => j.bookId));

  const stateOf = async (book: (typeof books)[number]): Promise<BookletStanding> => {
    const product = (await productsForBook(book.trimSize, { offeredOnly: true }))[0];
    if (!product) return { state: "problem", message: "This book's size can't be printed as a hardcover." };
    // Only its key is needed, so no picture links are made.
    const key = (await buildBookView(book, { pageRules: product.pageRules, resolveUrl: async () => "" })).contentKey;
    const current = exports.filter((e) => e.bookId === book.id && e.productId === product.id && e.contentKey === key);
    const files = current.find((e) => e.status === "ready" && e.preflightOk);
    if (files) {
      const b = await bookletOf(files);
      if (b.state === "ready") return { state: "ready", booklet: b };
      if (b.state === "making") return { state: "making" };
      if (b.state === "failed") return { state: "problem", message: "Making the booklet failed. It is tried again on its own within a few hours." };
      return { state: "waiting" };
    }
    // A job on the softcover, or on the book before its last change, isn't making this booklet.
    if (drawing.has(book.id) && current.some((e) => e.status === "rendering")) return { state: "making" };
    if (current[0]?.status === "ready") return { state: "problem", message: "A page still needs a fix before it can print." };
    if (current[0]?.status === "failed") return { state: "problem", message: "Making the print files failed. It is tried again on its own within a few hours." };
    return { state: "waiting" };
  };
  return Promise.all(
    books.map(async (book) => {
      // One book that can't be read must not hide the others' downloads.
      const standing = await stateOf(book).catch((err): BookletStanding => {
        log.warn("Couldn't read a book for the booklet list", { bookId: book.id, err: errorMessage(err) });
        return { state: "problem", message: "This book couldn't be checked. Open its Print files page." };
      });
      return { bookId: book.id, title: book.title ?? "Your book", coverImageKey: book.coverImageKey, ...standing };
    }),
  );
}

/** The same list for a printer at home: a book is ready once it has its files for letter paper. */
export async function listHomePrints(userId: string): Promise<BookletLine[]> {
  return (await listBooklets(userId)).map((l): BookletLine => {
    if (l.state !== "ready" || l.booklet.home) return l;
    const { bookId, title, coverImageKey } = l;
    return { bookId, title, coverImageKey, ...(l.booklet.homeError ? { state: "problem", message: "Making the files for home failed. It is tried again on its own within a few hours." } : { state: "waiting" }) };
  });
}

/** A book's title as part of a file name. */
export function fileNameOf(title: string | null) {
  return (title ?? "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "book";
}

/** The download link of a finished booklet, good for `ttlSeconds`. `kind` ends the file's name. */
export function bookletLink(file: Printout, title: string | null, ttlSeconds: number, kind: "booklet" | "home-large" | "home-small" = "booklet") {
  return getStorage().signedUrl(file.fileKey, ttlSeconds, { downloadName: `${fileNameOf(title)}-${kind}.pdf` });
}
