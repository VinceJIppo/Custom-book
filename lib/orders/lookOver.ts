/**
 * Books that are paid for and wait for their parent (lib/books/paid.ts). The worker looks every five minutes:
 *
 * - The story is written and not approved yet: the parent is reminded by email after 1, 3 and 7 days. Nothing
 *   happens on its own, because approving the words is what ends their right to a full refund.
 * - The book is finished: they have LOOK_OVER_HOURS to look it over (Order.approveBy). They are reminded a day
 *   before the time is up, and then the book goes to the printer as it is, as if they had approved it.
 *
 * Nobody's book is printed without that reminder having gone out REMINDER_HOURS before: after a worker or the
 * email service was down, the time is moved to a day after the reminder.
 */
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { emailAdminsOnce } from "../adminMail";
import { errorMessage, log } from "../log";
import { getEmailProvider } from "../providers/registry";
import { ensurePrintFiles } from "../books/export";
import { canEmail } from "../books/notify";
import { LOOK_OVER_HOURS, lookOverUntil, REMINDER_HOURS, WORDS_REMINDER_DAYS } from "../books/lookOver";
import { SETTLED } from "../books/paid";
import { brandedHtml } from "../email/layout";
import { approveForPrint } from "./service";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** Print files that failed are made again at most this often once the time is up. */
const RETRY_FILES_MS = 6 * HOUR;
/** So many orders each time, the longest waiting first. */
const BATCH = 50;

/** Paid orders whose book still waits for its parent. A blocked account's waits for an admin instead. */
const WAITING = { status: "paid", prepaid: true, printApprovedAt: null, bookId: { not: null }, user: { deletedAt: null, approval: { not: "rejected" } } } satisfies Prisma.OrderWhereInput;
const WITH_USER = { user: { select: { email: true } } } as const;
type Waiting = Prisma.OrderGetPayload<{ include: typeof WITH_USER }>;

const site = () => getConfig().APP_URL.replace(/\/$/, "");
const titleOf = (o: Waiting) => o.bookTitle || "Your book";
const ref = (o: Waiting) => o.id.slice(-8).toUpperCase();

export async function lookOverPass(opts: { now?: Date; stopping?: () => boolean } = {}): Promise<void> {
  const now = opts.now ?? new Date();
  const each = async (orders: Waiting[], what: string, run: (o: Waiting) => Promise<void>) => {
    for (const o of orders) {
      if (opts.stopping?.()) return;
      // One order's trouble never holds up the others.
      await run(o).catch((err) => log.error(`${what} failed`, { orderId: o.id, err: errorMessage(err) }));
    }
  };
  const find = (where: Prisma.OrderWhereInput, orderBy: Prisma.OrderOrderByWithRelationInput) => db.order.findMany({ where: { ...WAITING, ...where }, orderBy, take: BATCH, include: WITH_USER });

  // The times that start each wait. Finishing a book starts its own (lib/books/paid.ts startLookOver); this catches any it missed.
  await db.order.updateMany({ where: { ...WAITING, wordsReadyAt: null, book: { status: "story_review" } }, data: { wordsReadyAt: now } });
  await db.order.updateMany({ where: { ...WAITING, approveBy: null, book: SETTLED }, data: { approveBy: lookOverUntil(now) } });

  const dueWords = WORDS_REMINDER_DAYS.map((days, sent) => ({ wordsReminders: sent, wordsReadyAt: { lte: new Date(now.getTime() - days * DAY) } }));
  await each(await find({ book: { status: "story_review" }, OR: dueWords }, { wordsReadyAt: "asc" }), "Reminding a parent of their story", (o) => remindOfWords(o, now));
  await each(await find({ book: SETTLED, approvalRemindedAt: null, approveBy: { lte: new Date(now.getTime() + REMINDER_HOURS * HOUR) } }, { approveBy: "asc" }), "Reminding a parent of their book", (o) => remindOfBook(o, now));
  // A picture still being drawn is waited for: the book isn't SETTLED until it is there.
  await each(await find({ book: SETTLED, approvalRemindedAt: { not: null }, approveBy: { lte: now } }, { approveBy: "asc" }), "Sending a book whose time is up to the printer", (o) => sendAsItIs(o, now));
}

async function remindOfWords(o: Waiting, now: Date) {
  // Every reminder that is due by now counts as this one, so a worker that was away doesn't send several at once.
  const days = (now.getTime() - o.wordsReadyAt!.getTime()) / DAY;
  const reminders = WORDS_REMINDER_DAYS.filter((d) => d <= days).length;
  const mine = await db.order.updateMany({ where: { id: o.id, wordsReminders: o.wordsReminders }, data: { wordsReminders: reminders } });
  if (!mine.count || !canEmail(o.user.email)) return;
  const line = `"${titleOf(o)}" is written and waits for you to read it. Change any words you like, then approve it and we'll paint the pictures.`;
  const link = `${site()}/books/${o.bookId}`;
  try {
    await getEmailProvider().send({
      to: o.user.email,
      subject: `Your story is waiting: ${titleOf(o)}`,
      text: `${line}\n\n${link}`,
      html: brandedHtml({ preheader: line, eyebrow: "Story written", heading: "Your story is waiting for you", lines: [line], button: { label: "Read your story", href: link }, signoff: true }),
      idempotencyKey: `story-waiting-${o.id}-${reminders}`,
    });
  } catch (err) {
    // Not sent: the next pass tries again.
    await db.order.updateMany({ where: { id: o.id, wordsReminders: reminders }, data: { wordsReminders: o.wordsReminders } });
    throw err;
  }
}

async function remindOfBook(o: Waiting, now: Date) {
  // This pass runs every few minutes, so a reminder a little late is on time. A later one moves the time.
  const full = now.getTime() + REMINDER_HOURS * HOUR;
  const approveBy = full - o.approveBy!.getTime() > HOUR ? new Date(full) : o.approveBy!;
  const mine = await db.order.updateMany({ where: { id: o.id, status: "paid", printApprovedAt: null, approvalRemindedAt: null, approveBy: o.approveBy }, data: { approvalRemindedAt: now, approveBy } });
  if (!mine.count || !canEmail(o.user.email)) return;
  const lines = [`"${titleOf(o)}" goes to the printer in ${REMINDER_HOURS} hours, just as it is now. Open it to read every page and change anything that isn't right.`, "Happy with it already? Approve it and we'll print it right away."];
  const link = `${site()}/books/${o.bookId}`;
  try {
    await getEmailProvider().send({
      to: o.user.email,
      subject: `${REMINDER_HOURS} hours left to check your book: ${titleOf(o)}`,
      text: `${lines.join("\n\n")}\n\n${link}`,
      html: brandedHtml({ preheader: lines[0], eyebrow: "Your order", heading: "Your book prints soon", lines, button: { label: "Check your book", href: link }, signoff: true }),
      idempotencyKey: `approve-reminder-${o.id}-${approveBy.getTime()}`,
    });
  } catch (err) {
    // Not sent: the next pass tries again, and the book waits for it.
    await db.order.updateMany({ where: { id: o.id, approvalRemindedAt: now }, data: { approvalRemindedAt: null, approveBy: o.approveBy } });
    throw err;
  }
}

async function sendAsItIs(o: Waiting, now: Date) {
  const files = await ensurePrintFiles(o.userId, o.bookId!, { retryBefore: new Date(now.getTime() - RETRY_FILES_MS) });
  // The next pass finds them ready.
  if (files.state === "making") return;
  const sent = files.state === "ready" ? await approveForPrint(o.userId, o.bookId!, files.exportId, `Sent to print after ${LOOK_OVER_HOURS} hours`) : files;
  if (!("ok" in sent && sent.ok)) return tellAdmins(o, sent.message);
  log.info("A book went to the printer because the time to look it over was up", { orderId: o.id });
  if (!canEmail(o.user.email)) return;
  const line = `The ${LOOK_OVER_HOURS} hours to look over "${titleOf(o)}" are up, so we've sent it to the printer as it is. We'll email you again when it ships.`;
  const link = `${site()}/orders/${o.id}`;
  await getEmailProvider().send({
    to: o.user.email,
    subject: `Off to the printer: ${titleOf(o)}`,
    text: `${line}\n\n${link}`,
    html: brandedHtml({ preheader: line, eyebrow: "Your order", heading: "Your book is off to the printer", lines: [line], button: { label: "See your order", href: link }, signoff: true }),
    idempotencyKey: `approved-for-you-${o.id}`,
  });
}

/** The time is up and the book can't be printed: the parent was told it would be, so somebody has to look. */
async function tellAdmins(o: Waiting, reason: string) {
  const link = `${site()}/orders/${o.id}`;
  const lines = [`The time to look over "${titleOf(o)}" (order ${ref(o)}) is up, but it couldn't be sent to the printer. We keep trying every few hours. If it stays stuck, fix the book or refund the order.`, `Reason: ${reason.slice(0, 300)}`];
  await emailAdminsOnce({
    kind: "book.stopped",
    key: `overdue:${o.id}`,
    windowMs: DAY,
    what: "Book not sent to print",
    summary: `order ${ref(o)}`,
    meta: { orderId: o.id, bookId: o.bookId },
    build: (to) => ({
      subject: `[StoryStar admin] A book couldn't be sent to print: order ${ref(o)}`,
      text: `${lines.join("\n\n")}\n\n${link}`,
      html: brandedHtml({ eyebrow: "Admin alert", heading: "A book couldn't be sent to print", lines, button: { label: "Open the order", href: link } }),
      idempotencyKey: `admin-overdue-${o.id}-${Math.floor(Date.now() / DAY)}-${to}`,
    }),
  });
}
