/**
 * Books that are paid for and wait for their parent (lib/books/paid.ts). The worker looks every five minutes:
 *
 * - The story is written and not approved yet: the parent is reminded by email after 1, 3 and 7 days. Nothing
 *   happens on its own, because approving the words is what ends their right to a full refund.
 * - The book is finished: they have LOOK_OVER_HOURS to look it over (Order.approveBy). They are reminded a day
 *   before the time is up, and then the book goes to the printer as it is, as if they had approved it.
 *
 * Nobody's book is printed without that reminder having gone out REMINDER_HOURS before: after a worker or the
 * email service was down, the time is moved to a day after the reminder. The same goes for what they should know
 * before it is printed: a picture change that failed since, or our answer to their message about the book. While
 * such a message is still open the book waits, and the admin is told. Admins can give a book its full time again.
 */
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { emailAdminsOnce } from "../adminMail";
import { changesFailedAt } from "../books/missing";
import type { EmailMessage } from "../providers/email/types";
import { IdempotencyKeyReusedError } from "../providers/types";
import { errorMessage, log } from "../log";
import { getEmailProvider } from "../providers/registry";
import { ensurePrintFiles } from "../books/export";
import { canEmail } from "../books/notify";
import { LOOK_OVER_HOURS, lookOverUntil, REMINDER_HOURS, WORDS_REMINDER_DAYS } from "../books/lookOver";
import { SETTLED } from "../books/paid";
import { brandedHtml } from "../email/layout";
import { approveForPrint } from "./service";
import { isTestOrder, TEST_ORDER_LINE } from "./status";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** Print files that failed are made again at most this often once the time is up. */
const RETRY_FILES_MS = 6 * HOUR;
/** So many orders each time, the longest waiting first. Far more than ever wait, so ones that are held up never keep out the rest. */
const BATCH = 500;

/** Paid orders whose book still waits for its parent. A blocked account's waits for an admin instead. */
const WAITING = { status: "paid", prepaid: true, printApprovedAt: null, bookId: { not: null }, user: { deletedAt: null, approval: { not: "rejected" } } } satisfies Prisma.OrderWhereInput;
const WITH_USER = { user: { select: { email: true } } } as const;
type Waiting = Prisma.OrderGetPayload<{ include: typeof WITH_USER }>;

const site = () => getConfig().APP_URL.replace(/\/$/, "");
const titleOf = (o: Waiting) => o.bookTitle || "Your book";
/** What a test order's emails say first. */
const testLine = (o: Waiting) => (isTestOrder(o) ? [TEST_ORDER_LINE] : []);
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
  await each(await find({ book: SETTLED, approvalRemindedAt: null, approveBy: { lte: new Date(now.getTime() + REMINDER_HOURS * HOUR) } }, { approveBy: "asc" }), "Reminding a parent of their book", async (o) => remindOfBook(o, now, !!(await changesFailedAt(o.bookId!))));
  // A picture still being drawn is waited for: the book isn't SETTLED until it is there.
  await each(await find({ book: SETTLED, approvalRemindedAt: { not: null }, approveBy: { lte: now } }, { approveBy: "asc" }), "Sending a book whose time is up to the printer", (o) => sendAsItIs(o, now));
}

/** Sent before it is recorded, so a worker that stops in between sends it again: the email service drops the copy by its key. */
async function send(message: EmailMessage) {
  try {
    await getEmailProvider().send(message);
  } catch (err) {
    // An earlier try got through after all, with slightly different words.
    if (!(err instanceof IdempotencyKeyReusedError)) throw err;
  }
}

/** The clock as this pass read it. An admin who gives more time, or another worker, changes it, and then this pass has no say. */
const asRead = (o: Waiting) => ({ approveBy: o.approveBy, approvalRemindedAt: o.approvalRemindedAt });

async function remindOfWords(o: Waiting, now: Date) {
  // Every reminder that is due by now counts as this one, so a worker that was away doesn't send several at once.
  const days = (now.getTime() - o.wordsReadyAt!.getTime()) / DAY;
  const reminders = WORDS_REMINDER_DAYS.filter((d) => d <= days).length;
  if (canEmail(o.user.email)) {
    const line = [...testLine(o), `"${titleOf(o)}" is written and waits for you to read it. Change any words you like, then approve it and we'll paint the pictures.`].join(" ");
    const link = `${site()}/books/${o.bookId}`;
    await send({
      to: o.user.email,
      subject: `Your story is waiting: ${titleOf(o)}`,
      text: `${line}\n\n${link}`,
      html: brandedHtml({ preheader: line, eyebrow: "Story written", heading: "Your story is waiting for you", lines: [line], button: { label: "Read your story", href: link }, signoff: true }),
      idempotencyKey: `story-waiting-${o.id}-${reminders}`,
    });
  }
  await db.order.updateMany({ where: { id: o.id, wordsReminders: o.wordsReminders }, data: { wordsReminders: reminders } });
}

/** `failed`: a picture they asked for didn't work, so the earlier one is what would be printed. */
async function remindOfBook(o: Waiting, now: Date, failed: boolean) {
  // This pass runs every few minutes, so a reminder a little late is on time. A later one moves the time.
  const full = now.getTime() + REMINDER_HOURS * HOUR;
  const approveBy = full - o.approveBy!.getTime() > HOUR ? new Date(full) : o.approveBy!;
  if (canEmail(o.user.email)) {
    const title = titleOf(o);
    const lines = failed
      ? [...testLine(o), `Some of the new pictures you asked for in "${title}" didn't work, so the earlier ones are still there. Open your book and choose Try again. It doesn't cost anything extra.`, `The book goes to the printer in ${REMINDER_HOURS} hours, just as it is by then. Happy with it already? Approve it and we'll print it right away.`]
      : [...testLine(o), `"${title}" goes to the printer in ${REMINDER_HOURS} hours, just as it is by then. Open it to read every page and change anything that isn't right.`, "Happy with it already? Approve it and we'll print it right away."];
    const link = `${site()}/books/${o.bookId}`;
    await send({
      to: o.user.email,
      subject: `${REMINDER_HOURS} hours left to check your book: ${title}`,
      text: `${lines.join("\n\n")}\n\n${link}`,
      html: brandedHtml({ preheader: lines[0], eyebrow: "Your order", heading: "Your book prints soon", lines, button: { label: "Check your book", href: link }, signoff: true }),
      // The order as it was: the same for every try at this reminder, and another one for the next.
      idempotencyKey: `approve-reminder-${o.id}-${o.approveBy!.getTime()}-${o.approvalRemindedAt?.getTime() ?? 0}`,
    });
  }
  await db.order.updateMany({ where: { id: o.id, status: "paid", printApprovedAt: null, ...asRead(o) }, data: { approvalRemindedAt: now, approveBy } });
  if (failed) await tellAdmins(o, `Some pictures the parent asked for didn't work, so the book still has the earlier ones. They have been told and have ${REMINDER_HOURS} hours to try again. After that it is printed as it is. "Add ${LOOK_OVER_HOURS} hours" on the All orders page holds it for longer.`, `changes:${now.getTime()}`);
}

/** The parent's messages to us that this book may be about (lib/support), also ones written while signed out. */
const messagesAbout = (o: Waiting): Prisma.SupportRequestWhereInput => ({
  AND: [
    { OR: [{ userId: o.userId }, { userId: null, email: o.user.email }] },
    // One that names no book may be about this one (a wrong address, say). "Damaged" is about a book that came already.
    { OR: [{ bookId: o.bookId }, { orderId: o.id }, { bookId: null, orderId: null, category: { not: "damaged" } }] },
  ],
});

async function sendAsItIs(o: Waiting, now: Date) {
  const open = await db.supportRequest.findFirst({ where: { ...messagesAbout(o), status: { not: "resolved" } }, orderBy: { createdAt: "asc" }, select: { reference: true } });
  if (open) return tellAdmins(o, `The parent wrote to us (${open.reference}) and that message is still open. Answer it on the Support page and mark it resolved. They then get ${REMINDER_HOURS} more hours before the book is printed.`);
  const since = { gt: o.approvalRemindedAt! };
  const failedAt = await changesFailedAt(o.bookId!);
  const failed = !!failedAt && failedAt > o.approvalRemindedAt!;
  if (failed || (await db.supportRequest.count({ where: { ...messagesAbout(o), status: "resolved", resolvedAt: since } }))) return remindOfBook(o, now, failed);

  const files = await ensurePrintFiles(o.userId, o.bookId!, { retryBefore: new Date(now.getTime() - RETRY_FILES_MS) });
  // The next pass finds them ready.
  if (files.state === "making") return;
  const sent = files.state === "ready" ? await approveForPrint(o.userId, o.bookId!, files.exportId, { message: `Sent to print after ${LOOK_OVER_HOURS} hours`, only: { ...asRead(o), user: WAITING.user } }) : files;
  if (!("ok" in sent && sent.ok)) {
    // Approved, refunded, changed or given more time since the list was read: nothing is wrong.
    if (await db.order.count({ where: { id: o.id, ...WAITING, ...asRead(o), book: SETTLED } })) await tellAdmins(o, `It couldn't be sent to the printer: ${sent.message} We keep trying every few hours. If it stays stuck, fix the book or cancel the order.`);
    return;
  }
  log.info("A book went to the printer because the time to look it over was up", { orderId: o.id });
  if (!canEmail(o.user.email)) return;
  const line = [...testLine(o), `The time to look over "${titleOf(o)}" is up, so we've sent it to the printer as it is. We'll email you again when it ships.`].join(" ");
  const link = `${site()}/orders/${o.id}`;
  await send({
    to: o.user.email,
    subject: `Off to the printer: ${titleOf(o)}`,
    text: `${line}\n\n${link}`,
    html: brandedHtml({ preheader: line, eyebrow: "Your order", heading: "Your book is off to the printer", lines: [line], button: { label: "See your order", href: link }, signoff: true }),
    idempotencyKey: `approved-for-you-${o.id}`,
  });
}

/** An admin gives a finished book its full time again (All orders), with a new reminder a day before it is up. */
export async function giveMoreTime(orderId: string, now = new Date()): Promise<boolean> {
  const r = await db.order.updateMany({ where: { id: orderId, ...WAITING, approveBy: { not: null } }, data: { approveBy: lookOverUntil(now), approvalRemindedAt: null } });
  return r.count === 1;
}

/** A book isn't going to the printer as its parent was told it would, or not as they wanted it: somebody has to look. */
async function tellAdmins(o: Waiting, reason: string, about = "held") {
  const link = `${site()}/orders/${o.id}`;
  const lines = [`"${titleOf(o)}" (order ${ref(o)}) needs a look before it goes to the printer.`, ...testLine(o), reason.slice(0, 500)];
  await emailAdminsOnce({
    kind: "book.stopped",
    key: `overdue:${o.id}:${about}`,
    windowMs: DAY,
    what: "Book to look at before print",
    summary: `order ${ref(o)}`,
    meta: { orderId: o.id, bookId: o.bookId },
    build: (to) => ({
      subject: `[StoryStar admin] A book needs a look before print: order ${ref(o)}`,
      text: `${lines.join("\n\n")}\n\n${link}`,
      html: brandedHtml({ eyebrow: "Admin alert", heading: "A book needs a look before print", lines, button: { label: "Open the order", href: link } }),
      idempotencyKey: `admin-overdue-${o.id}-${about}-${Math.floor(Date.now() / DAY)}-${to}`,
    }),
  });
}
