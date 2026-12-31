/** "Your book is ready" and "Your story is ready" emails. Best effort: a failed email never breaks a book. */
import type { Book } from "@prisma/client";
import { db } from "../db";
import { changesFailedAt, picturesMissing } from "./missing";
import { LOOK_OVER_HOURS, timeLeft } from "./lookOver";
import { readOpening } from "./opening";
import { titleBeforeWriting, UNPAID, unpaidProblem, waitingOrderFor } from "./paid";
import { isTestOrder, TEST_ORDER_LINE } from "../orders/status";
import { isHouseAccount, isSamplesEmail } from "../samples/account";
import { getConfig } from "../config";
import { emailAdminsOnce } from "../adminMail";
import { getEmailProvider } from "../providers/registry";
import { errorMessage, log } from "../log";
import { wholeRedrawOf } from "./redraw";
import { brandedHtml } from "../email/layout";
import { tellAdminsOfSample, tellAdminsStoryReady } from "../samples/notify";
import { homeScreenUrl } from "../homeScreen/address";


/** True when this account has a real email address to send to (the local single-user account and the sample books' account have none). */
export function canEmail(email: string): boolean {
  return !email.endsWith(".local") && !isSamplesEmail(email);
}

/**
 * True when finishing this book's pictures sends the "Ready to read" email: every picture run a parent
 * starts (right away or overnight), but not an admin's whole-book redraw of a book that was already ready.
 */
export function emailsWhenPicturesDone(book: Pick<Book, "outline">, email: string): boolean {
  return canEmail(email) && !wholeRedrawOf(book);
}

/** The small line under the button in an account's first "Your book is ready" email, before the help page's address. */
export const HOME_SCREEN_TIP = "Tip: keep StoryStar one tap away on your phone. How to add it to your home screen:";

/** A switch to someone's current drawing (lib/books/currentDrawing.ts) is only ever made on a finished book. */
const switchedDrawing = (outline: unknown) => !!(outline as { drawingSwitch?: unknown } | null)?.drawingSwitch;

/**
 * True when this is the first of the account's books to reach the parent: no other book of theirs is
 * ready, and neither this book nor one being drawn again was finished before. Only a finished book can
 * have its cover redrawn (a book.cover job with `redraw`, lib/books/pages.ts) or switch to someone's
 * current drawing (outline.drawingSwitch), and either sets it back to generating, so its "ready" email
 * comes again; a book still being made for the first time doesn't count. A book that failed doesn't
 * count either, so the tip comes with the first book that really reached the parent. Nothing is
 * stored for this, so books the parent deleted are not known about.
 */
async function firstReadyBook(book: Pick<Book, "id" | "userId" | "outline">): Promise<boolean> {
  const others = await db.book.findMany({ where: { userId: book.userId, id: { not: book.id }, status: { in: ["ready", "generating"] } }, select: { id: true, status: true, outline: true } });
  if (others.some((b) => b.status === "ready")) return false;
  const books = [book, ...others];
  if (books.some((b) => switchedDrawing(b.outline))) return false;
  const covers = await db.generationJob.findMany({ where: { bookId: { in: books.map((b) => b.id) }, type: "book.cover" }, select: { payload: true } });
  return !covers.some((j) => (j.payload as { redraw?: unknown } | null)?.redraw === true);
}

/**
 * "Your book is ready": sent when a book's pictures finish (lib/jobs/handlers/finalize.ts), so nobody
 * has to wait on the page. The account's first one also carries one small line under the button (still
 * the only button) on putting StoryStar on the phone's home screen (the /home-screen help page), unless
 * the account has opened the installed app already (User.homeScreenAppAt, the same rule as the tips on
 * the pages, lib/homeScreen/tips.ts).
 */
export async function notifyBookReady(bookId: string) {
  try {
    const book = await db.book.findUnique({ where: { id: bookId }, include: { user: true } });
    if (book && isSamplesEmail(book.user.email)) return await tellAdminsOfSample(book.id);
    if (!book || !emailsWhenPicturesDone(book, book.user.email)) return;
    // Its payment went back while a picture was being redrawn: nobody is invited to read it.
    if (await unpaidProblem(book.user.email, book.id)) return;
    const order = await waitingOrderFor(book.userId, book.id);
    // Pictures that failed on every try: there is nothing to approve yet.
    if (order && (await picturesMissing(book.id))) return notifyPaidBookStopped(book.id);
    const title = book.title || "Your book";
    const link = `${getConfig().APP_URL.replace(/\/$/, "")}/books/${book.id}`;
    // Said in hours: a parent's time zone isn't kept, and the book's page shows the time on their own clock.
    const left = order?.approveBy ? timeLeft(order.approveBy) : `${LOOK_OVER_HOURS} hours`;
    // Some of a switch or redraw failed on every try. With the time up, the reminder that says so follows (lib/orders/lookOver.ts).
    const undone = !!order && !!(await changesFailedAt(book.id));
    if (undone && !left) return;
    const words = undone
      ? `Some of the new pictures for "${title}" didn't work, so the earlier ones are still there. Open it and choose Try again. It doesn't cost anything extra. You have ${left}, then we print the book as it is.`
      : order
      ? left
        ? `The pictures for "${title}" are finished. Open it to read it, change any page and approve it for printing. You have ${left}, then we print it as it is.`
        : `The pictures for "${title}" are finished, and the time to look it over is up, so it goes to the printer now.`
      : `The pictures for "${title}" are finished. Open it to read it, change any page, or order a printed copy.`;
    const line = order && isTestOrder(order) ? `${words} ${TEST_ORDER_LINE}` : words;
    const help = !book.user.homeScreenAppAt && (await firstReadyBook(book)) ? homeScreenUrl() : null;
    await getEmailProvider().send({
      to: book.user.email,
      subject: `Ready to read: ${title}`,
      text: `${line}\n\n${link}${help ? `\n\n${HOME_SCREEN_TIP}\n${help}` : ""}`,
      html: brandedHtml({
        preheader: line,
        eyebrow: "Pictures finished",
        heading: "Your book is ready",
        lines: [line],
        button: { label: "Open your book", href: link },
        after: help ? [{ text: HOME_SCREEN_TIP, link: { text: help.replace(/^https?:\/\//, ""), href: help } }] : undefined,
        signoff: true,
      }),
      idempotencyKey: `book-ready-${book.id}-${book.version}-${book.updatedAt.getTime()}`,
    });
  } catch (err) {
    log.warn("Book ready email failed", { bookId, err: errorMessage(err) });
  }
}

const testLine = (order: { provider: string } | null) => (order && isTestOrder(order) ? [TEST_ORDER_LINE] : []);

/** "Your story is ready to read" (so nobody has to wait on the page while it's written). */
export async function notifyStoryReady(bookId: string) {
  try {
    const book = await db.book.findUnique({ where: { id: bookId }, include: { user: true } });
    if (book && isSamplesEmail(book.user.email)) return await tellAdminsStoryReady(book);
    if (!book || !canEmail(book.user.email)) return;
    // Refunded while it was being written.
    if (await unpaidProblem(book.user.email, book.id)) return;
    const title = book.title || "Your story";
    const link = `${getConfig().APP_URL.replace(/\/$/, "")}/books/${book.id}`;
    const order = await waitingOrderFor(book.userId, book.id);
    const line = [...testLine(order), `"${title}" is written. Read it, change any words you like, then approve it and we'll paint the pictures.`].join(" ");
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

/** "Your first pages are ready": the cover and first pages of a book that isn't bought yet (lib/books/preview.ts). */
export async function notifyPreviewReady(bookId: string) {
  try {
    const book = await db.book.findUnique({ where: { id: bookId }, include: { user: true, preview: true } });
    const opening = readOpening(book?.preview?.opening);
    // Bought meanwhile: the whole book is on its way, with its own emails.
    if (!book || !opening || book.status !== UNPAID || !canEmail(book.user.email)) return;
    const link = `${getConfig().APP_URL.replace(/\/$/, "")}/books/${book.id}`;
    const line = `The cover and first two pages of "${opening.title}" are painted. Have a look, and buy the book when you want the rest of the story.`;
    await getEmailProvider().send({
      to: book.user.email,
      subject: `Your first pages are ready: ${opening.title}`,
      text: `${line}\n\n${link}`,
      html: brandedHtml({ preheader: line, eyebrow: "First pages", heading: "Your first pages are ready", lines: [line], button: { label: "See your pages", href: link }, signoff: true }),
      idempotencyKey: `preview-ready-${book.id}`,
    });
  } catch (err) {
    log.warn("First pages email failed", { bookId, err: errorMessage(err) });
  }
}

/** Something of a book's first pages failed on every try. They were told we'd email when they're ready, so they hear about this too. */
export async function notifyPreviewStopped(bookId: string) {
  try {
    const book = await db.book.findUnique({ where: { id: bookId }, include: { user: true, preview: true } });
    if (!book?.preview || book.status !== UNPAID || !canEmail(book.user.email)) return;
    const link = `${getConfig().APP_URL.replace(/\/$/, "")}/books/${book.id}`;
    const title = titleBeforeWriting(book);
    const lines = [`Something went wrong on our side while we were making the first pages of "${title}". Nothing you chose is lost.`, "Open your book and choose Try again. It's free, and we only make what is missing."];
    // Two steps that stop together send one email, and one that stops again after "Try again" sends another.
    const tries = await db.rateEvent.count({ where: { kind: "preview.retry", key: book.id } });
    await getEmailProvider().send({
      to: book.user.email,
      subject: `Your first pages need another try: ${title}`,
      text: `${lines.join("\n\n")}\n\n${link}`,
      html: brandedHtml({ preheader: lines[0], eyebrow: "First pages", heading: "Your first pages need another try", lines, button: { label: "Open your book", href: link }, signoff: true }),
      idempotencyKey: `preview-stopped-${book.id}-${tries}`,
    });
  } catch (err) {
    log.warn("Email about first pages that stopped failed", { bookId, err: errorMessage(err) });
  }
}

/**
 * A parent's book couldn't be made into print files twice in a row, so its page stops trying for a while
 * (ensurePrintFiles in lib/books/export.ts): the admins hear about it, since the parent can't fix this.
 */
export async function notifyPrintFilesFailed(exportId: string, reason: string) {
  try {
    const exp = await db.bookExport.findUnique({ where: { id: exportId }, include: { book: { include: { user: { select: { email: true } } } } } });
    if (!exp || isHouseAccount(exp.book.user.email)) return;
    const last = await db.bookExport.findMany({ where: { bookId: exp.bookId }, orderBy: { createdAt: "desc" }, take: 2, select: { status: true } });
    if (last.length < 2 || last.some((e) => e.status !== "failed")) return;
    const { book } = exp;
    const order = await waitingOrderFor(book.userId, book.id);
    const what = order ? `order ${order.id.slice(-8).toUpperCase()}, already paid for` : "not in a paid order yet";
    const lines = [`The print files for "${titleBeforeWriting(book)}" failed twice (${what}). The parent sees that we've been told. Opening the book's print page again after an hour makes them once more.`, ...testLine(order), `Reason: ${reason.slice(0, 300)}`];
    const link = `${getConfig().APP_URL.replace(/\/$/, "")}${order ? `/orders/${order.id}` : "/admin/health"}`;
    await emailAdminsOnce({
      kind: "book.stopped",
      key: `print:${book.id}`,
      windowMs: 24 * 3600_000,
      what: "Print files failed",
      summary: what,
      meta: { bookId: book.id, exportId },
      build: (to) => ({
        subject: `[StoryStar admin] Print files failed: ${what}`,
        text: `${lines.join("\n\n")}\n\n${link}`,
        html: brandedHtml({ eyebrow: "Admin alert", heading: "Print files failed", lines, button: { label: order ? "Open the order" : "See site health", href: link } }),
        idempotencyKey: `admin-print-files-${exportId}-${to}`,
      }),
    });
  } catch (err) {
    log.warn("Couldn't email about failed print files", { exportId, err: errorMessage(err) });
  }
}

/**
 * Making a book somebody paid for stopped (the writing, the plans or a picture failed on every try, or its
 * work was lost). They were told we'd email when it's ready, so they hear about this too, and so does the admin:
 * the money is in and nothing is being made until someone presses "Try again".
 */
export async function notifyPaidBookStopped(bookId: string) {
  try {
    const book = await db.book.findUnique({ where: { id: bookId }, include: { user: true } });
    if (book && isSamplesEmail(book.user.email)) return await tellAdminsOfSample(book.id);
    if (!book || (book.status !== "failed" && !(book.status === "ready" && (await picturesMissing(book.id))))) return;
    const order = await waitingOrderFor(book.userId, book.id);
    if (!order) return;
    const title = titleBeforeWriting(book);
    const site = getConfig().APP_URL.replace(/\/$/, "");
    if (canEmail(book.user.email)) {
      const link = `${site}/books/${book.id}`;
      const lines = [...testLine(order), `Something went wrong on our side while we were making "${title}". Your order is safe and nothing you chose is lost.`, "Open your book and choose Try again. It doesn't cost anything extra. We've been told about it too, so if it stops again we'll look into it."];
      await getEmailProvider().send({
        to: book.user.email,
        subject: `Your book needs another try: ${title}`,
        text: `${lines.join("\n\n")}\n\n${link}`,
        html: brandedHtml({ preheader: lines[0], eyebrow: "Your order", heading: "Your book needs another try", lines, button: { label: "Open your book", href: link }, signoff: true }),
        idempotencyKey: `book-stopped-${book.id}-${book.updatedAt.getTime()}`,
      });
    }
    const ref = order.id.slice(-8).toUpperCase();
    const link = `${site}/orders/${order.id}`;
    const line = [...testLine(order), `Making "${title}" stopped after it was paid for (order ${ref}). The parent was asked to press Try again on the book. If it stops again, cancel the order or make the book for them.`].join(" ");
    await emailAdminsOnce({
      kind: "book.stopped",
      key: book.id,
      // Short, so a second stop after "Try again" is told as well.
      windowMs: 3600_000,
      what: "Paid book stopped",
      summary: `order ${ref}`,
      meta: { bookId: book.id, orderId: order.id },
      build: (to) => ({
        subject: `[StoryStar admin] A paid book stopped: order ${ref}`,
        text: `${line}\n\n${link}`,
        html: brandedHtml({ eyebrow: "Admin alert", heading: "A paid book stopped", lines: [line], button: { label: "Open the order", href: link } }),
        idempotencyKey: `admin-book-stopped-${book.id}-${book.updatedAt.getTime()}-${to}`,
      }),
    });
  } catch (err) {
    log.warn("Couldn't email about a paid book that stopped", { bookId, err: errorMessage(err) });
  }
}
