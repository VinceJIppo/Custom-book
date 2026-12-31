/**
 * Order emails to the parent who placed the order (and an alert to admins when
 * an order needs a human). Best effort: a failed email never breaks an order.
 * Each email is sent once per order and status (idempotency key).
 */
import type { Order } from "@prisma/client";
import { db } from "../db";
import { waitsForApproval } from "../books/paid";
import { LOOK_OVER_HOURS, LOOK_OVER_LINE } from "../books/lookOver";
import { getConfig } from "../config";
import { adminEmails } from "../admin";
import { isSamplesEmail } from "../samples/account";
import { getEmailProvider } from "../providers/registry";
import { errorMessage, log } from "../log";
import { cardCents, formatMoney } from "./pricing";
import { copiesIn } from "./items";
import { isTestOrder, TEST_ORDER_LINE } from "./status";
import { brandedHtml, type EmailLine } from "../email/layout";
import { askedAbout } from "../feedback/rules";
import type { ParcelTracking } from "../providers/print/types";

/** How to follow the parcel, or each parcel when the printer sent the books in more than one. */
function trackingLines(order: Order): string[] {
  const parcels = Array.isArray(order.trackings) ? (order.trackings as unknown as ParcelTracking[]).filter((p) => p?.number) : [];
  if (parcels.length > 1) return [`Your books went in ${parcels.length} parcels.`, ...parcels.map((p, i) => (p.url ? `Track parcel ${i + 1} here: ${p.url}` : `Parcel ${i + 1} tracking number: ${p.number}`))];
  return [order.trackingUrl ? `Track the parcel here: ${order.trackingUrl}` : order.trackingNumber ? `Tracking number: ${order.trackingNumber}` : "Tracking details will appear on your order page."];
}

/** On the confirmation: the digital gift (lib/books/gift.ts), offered on the order page the email's button opens. */
const GIFT_LINE = "Is it a gift? Open your order to send a link they can unwrap and read today, while the printed book is on its way.";
const GIFT_LINE_COPIES = "Is it a gift? Open your order to send a link they can unwrap and read today, while the printed books are on their way.";
const GIFT_LINE_MANY = "Are they gifts? Open your order to send one link with a wrapped present for each book, or a link for each family, to unwrap and read today while the printed books are on their way.";

type EmailBook = { bookTitle: string; quantity: number; pageCount: number };
type Content = { subject: string; heading: string; lines: string[]; list?: Array<{ text: string; note?: string; right?: string }>; afterList?: string[] };

/** The books as the order page lists them: the title, its pages, and how many copies. */
const bookRows = (books: EmailBook[]) =>
  books.map((b) => ({ text: b.bookTitle || "Your book", ...(b.pageCount ? { note: `${b.pageCount} pages` } : {}), right: b.quantity === 1 ? "1 copy" : `${b.quantity} copies` }));

/** What paid for the order: the card's part, or a coupon that covered all of it. */
const received = (order: Order) => (cardCents(order) > 0 || !order.couponCents ? `We've received your payment of ${formatMoney(cardCents(order), order.currency)}` : "Your coupon covers this order");

/** How much of a book there is when it's paid for: nothing yet, a story to read, a book that had stopped partway, or all of it. */
type Made = "nothing" | "story" | "partly" | "finished";
async function madeOf(bookId: string | null): Promise<Made> {
  const book = bookId ? await db.book.findUnique({ where: { id: bookId }, select: { status: true, _count: { select: { pages: true } } } }) : null;
  if (book?.status === "story_review") return "story";
  if (book?.status === "ready") return "finished";
  return book?._count.pages ? "partly" : "nothing";
}

/** The email for a status: its subject, its heading (no comma: it's a heading), its words and (several books) the list of them. */
function content(order: Order, status: string, books: EmailBook[], made: Made): Content | null {
  const title = order.bookTitle || "your book";
  if (status === "paid" && waitsForApproval(order)) {
    const [start, next] = {
      nothing: [`and we've started writing "${title}"`, `We'll email you when the story is ready to read. You can change any words you like, then we paint the pictures. ${LOOK_OVER_LINE}`],
      story: [`and the story of "${title}" is ready for you to read`, `Open your order to read it and change any words you like, then we paint the pictures. ${LOOK_OVER_LINE}`],
      partly: [`and we're carrying on with "${title}" from where it stopped`, `We'll email you when it's ready for you. ${LOOK_OVER_LINE}`],
      finished: [`and "${title}" is finished`, `Open your order to look through it, change any picture that isn't right and approve it for printing. You have ${LOOK_OVER_HOURS} hours, then we print it as it is.`],
    }[made];
    return { subject: `Order confirmed: ${title}`, heading: "Thank you for your order", lines: [`Thank you! ${received(order)} ${start}.`, next] };
  }
  // Paid for after its book was deleted (paidWithoutBook in ./service.ts): nothing to fix, and the admin refunds it.
  if (status === "failed" && order.prepaid && !order.bookId) {
    return {
      subject: `About your order: ${title}`,
      heading: "This book can't be made",
      lines: [`Your payment for "${title}" arrived after the book was deleted, so there is nothing to print. We'll refund you in full.`, "If you'd still like the book, start it again and buy it from there."],
    };
  }
  // Several books (or copies) in one order are printed and shipped together, and listed one per row.
  if (books.length > 1 || copiesIn(books) > 1) {
    const list = bookRows(books);
    const n = copiesIn(books);
    switch (status) {
      case "paid":
        return {
          subject: `Order confirmed: ${title}`,
          heading: "Thank you for your order",
          lines: [`Thank you! ${received(order)} and we're sending your ${n} books to the printer:`],
          list,
          afterList: ["They're printed together and shipped together. We'll email you again when they ship.", books.length > 1 ? GIFT_LINE_MANY : GIFT_LINE_COPIES],
        };
      case "shipped":
        return {
          subject: `On their way: ${title}`,
          heading: "Your books are on their way",
          lines: ["Good news: your books have been printed and shipped:"],
          list,
          afterList: trackingLines(order),
        };
      case "delivered":
        return { subject: `Delivered: ${title}`, heading: "Your books have arrived", lines: ["Your books have been delivered:"], list, afterList: ["We hope they bring lots of giggles at story time!"] };
      case "rejected":
      case "failed":
        return { subject: `Your order needs a quick fix: ${title}`, heading: "Your order needs a quick fix", lines: ["The printer couldn't print your books yet. Open your order to see what to fix; sending it again doesn't cost anything extra."] };
      default:
        return null;
    }
  }
  switch (status) {
    case "paid":
      return { subject: `Order confirmed: ${title}`, heading: "Thank you for your order", lines: [`Thank you! ${received(order)} and we're sending "${title}" to the printer.`, "We'll email you again when it ships.", GIFT_LINE] };
    case "shipped":
      return {
        subject: `On its way: ${title}`,
        heading: "Your book is on its way",
        lines: [`Good news: "${title}" has been printed and shipped.`, order.trackingUrl ? `Track it here: ${order.trackingUrl}` : order.trackingNumber ? `Tracking number: ${order.trackingNumber}` : "Tracking details will appear on your order page."],
      };
    case "delivered":
      return { subject: `Delivered: ${title}`, heading: "Your book has arrived", lines: [`"${title}" has been delivered. We hope it brings lots of giggles at story time!`] };
    case "rejected":
    case "failed":
      return { subject: `Your order needs a quick fix: ${title}`, heading: "Your order needs a quick fix", lines: [`The printer couldn't print "${title}" yet. Open your order to see what to fix; sending it again doesn't cost anything extra.`] };
    default:
      return null;
  }
}

/** For the people testing the site, once their book is there. */
const TESTER_LINE = "Thank you for testing StoryStar. Once you've read it together, open your order and tell us what your child did.";

/** A line ending in a web address (a tracking page) is a link the parent can tap. */
const linkLine = (l: string): string | EmailLine => {
  const url = /https?:\/\/\S+$/.exec(l)?.[0];
  return url ? { text: l, href: url } : l;
};

export async function notifyOrderStatus(order: Order, status: string) {
  try {
    const user = await db.user.findUnique({ where: { id: order.userId } });
    const books = await db.orderItem.findMany({ where: { orderId: order.id }, orderBy: { position: "asc" }, select: { bookTitle: true, quantity: true, pageCount: true } });
    const words = content(order, status, books, await madeOf(order.bookId));
    const c = words && isTestOrder(order) ? { ...words, subject: `Test order: ${words.subject}`, lines: [TEST_ORDER_LINE, ...words.lines] } : words;
    // A tester's order page asks them how reading it went (lib/feedback), unless they said already or skipped it.
    const asks = c && status === "delivered" && user?.testerAt && !isTestOrder(order) && !(await db.askedQuestion.findUnique({ where: { userId_about: { userId: user.id, about: askedAbout("arrived", order.id) } }, select: { id: true } }));
    if (asks) {
      if (c.afterList) c.afterList = [...c.afterList, TESTER_LINE];
      else c.lines = [...c.lines, TESTER_LINE];
    }
    if (!user || !c || user.deletedAt || user.email.endsWith(".local") || isSamplesEmail(user.email)) return;
    const link = `${getConfig().APP_URL.replace(/\/$/, "")}/orders/${order.id}`;
    // The number parents quote to us (the contact form asks for it when they aren't signed in).
    const ref = order.id.slice(-8).toUpperCase();
    const email = getEmailProvider();
    await email.send({
      to: user.email,
      subject: c.subject,
      text: [
        c.lines.join("\n\n"),
        ...(c.list ? [c.list.map((r) => `- ${r.text}${r.note ? ` (${r.note})` : ""}: ${r.right ?? ""}`).join("\n")] : []),
        ...(c.afterList ?? []),
        `Order number: ${ref}\nYour order: ${link}`,
      ].join("\n\n"),
      html: brandedHtml({
        preheader: c.lines[0],
        eyebrow: `Order ${ref}`,
        heading: c.heading,
        // A tracking address is a link the parent can tap.
        lines: c.lines.map(linkLine),
        ...(c.list ? { list: c.list } : {}),
        ...(c.afterList ? { afterList: c.afterList.map(linkLine) } : {}),
        button: { label: "View your order", href: link },
        after: [`Order number: ${ref}`],
        signoff: true,
      }),
      idempotencyKey: `order-${order.id}-${status}-${order.providerOrderId ?? "0"}`,
    });
    if (status === "rejected" || status === "failed") {
      // Paid for a book that is gone (paidWithoutBook in service.ts): nobody but an admin can send the money back.
      const reason = [...(isTestOrder(order) ? [TEST_ORDER_LINE] : []), `Reason: ${order.statusReason ?? "not given"}`, ...(order.prepaid && !order.bookId ? ["Please refund it on All orders: the parent has been told we will."] : [])];
      for (const to of adminEmails()) {
        await email.send({
          to,
          subject: `[StoryStar admin] Order ${order.id.slice(-8).toUpperCase()} is ${status}`,
          text: [...reason, link].join("\n\n"),
          html: brandedHtml({ eyebrow: "Admin alert", heading: `Order ${order.id.slice(-8).toUpperCase()} is ${status}`, lines: reason, button: { label: "Open the order", href: link } }),
          idempotencyKey: `admin-${order.id}-${status}-${order.providerOrderId ?? "0"}-${to}`,
        });
      }
    }
  } catch (err) {
    log.warn("Order email failed", { orderId: order.id, status, err: errorMessage(err) });
  }
}
