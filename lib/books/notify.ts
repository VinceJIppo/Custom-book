/** "Your book is ready" and "Your story is ready" emails. Best effort: a failed email never breaks a book. */
import type { Book } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { getEmailProvider } from "../providers/registry";
import { errorMessage, log } from "../log";
import { wholeRedrawOf } from "./redraw";
import { brandedHtml } from "../email/layout";


/** True when this account has a real email address to send to (the local single-user account has none). */
export function canEmail(email: string): boolean {
  return !email.endsWith(".local");
}

/**
 * True when finishing this book's pictures sends the "Ready to read" email: every picture run a parent
 * starts (right away or overnight), but not an admin's whole-book redraw of a book that was already ready.
 */
export function emailsWhenPicturesDone(book: Pick<Book, "outline">, email: string): boolean {
  return canEmail(email) && !wholeRedrawOf(book);
}

/** "Your book is ready": sent when a book's pictures finish (lib/jobs/handlers/finalize.ts), so nobody has to wait on the page. */
export async function notifyBookReady(bookId: string) {
  try {
    const book = await db.book.findUnique({ where: { id: bookId }, include: { user: true } });
    if (!book || !emailsWhenPicturesDone(book, book.user.email)) return;
    const title = book.title || "Your book";
    const link = `${getConfig().APP_URL.replace(/\/$/, "")}/books/${book.id}`;
    const line = `The pictures for "${title}" are finished. Open it to read it, change any page, or order a printed copy.`;
    await getEmailProvider().send({
      to: book.user.email,
      subject: `Ready to read: ${title}`,
      text: `${line}\n\n${link}`,
      html: brandedHtml({ preheader: line, eyebrow: "Pictures finished", heading: "Your book is ready", lines: [line], button: { label: "Open your book", href: link }, signoff: true }),
      idempotencyKey: `book-ready-${book.id}-${book.version}-${book.updatedAt.getTime()}`,
    });
  } catch (err) {
    log.warn("Book ready email failed", { bookId, err: errorMessage(err) });
  }
}

/** "Your story is ready to read" (so nobody has to wait on the page while it's written). */
export async function notifyStoryReady(bookId: string) {
  try {
    const book = await db.book.findUnique({ where: { id: bookId }, include: { user: true } });
    if (!book || !canEmail(book.user.email)) return;
    const title = book.title || "Your story";
    const link = `${getConfig().APP_URL.replace(/\/$/, "")}/books/${book.id}`;
    const line = `"${title}" is written. Read it, change any words you like, then approve it and we'll paint the pictures.`;
    await getEmailProvider().send({
      to: book.user.email,
      subject: `Your story is ready to read: ${title}`,
      text: `${line}\n\n${link}`,
      html: brandedHtml({ preheader: line, eyebrow: "Story written", heading: "Your story is ready to read", lines: [line], button: { label: "Read your story", href: link }, signoff: true }),
      idempotencyKey: `story-ready-${book.id}-${book.updatedAt.getTime()}`,
    });
  } catch (err) {
    log.warn("Story ready email failed", { bookId, err: errorMessage(err) });
  }
}
