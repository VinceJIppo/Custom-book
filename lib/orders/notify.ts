/**
 * Order emails to the parent who placed the order (and an alert to admins when
 * an order needs a human). Best effort: a failed email never breaks an order.
 * Each email is sent once per order and status (idempotency key).
 */
import type { Order } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { adminEmails } from "../admin";
import { getEmailProvider } from "../providers/registry";
import { errorMessage, log } from "../log";
import { formatMoney } from "./pricing";
import { copiesIn } from "./items";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function content(order: Order, status: string, books: Array<{ bookTitle: string; quantity: number }>): { subject: string; lines: string[] } | null {
  const title = order.bookTitle || "your book";
  // Several books (or copies) in one order ship together in one parcel.
  if (books.length > 1 || copiesIn(books) > 1) {
    const list = books.map((b) => (b.quantity > 1 ? `"${b.bookTitle || "Your book"}" (${b.quantity} copies)` : `"${b.bookTitle || "Your book"}"`)).join(" and ");
    switch (status) {
      case "paid":
        return { subject: `Order confirmed: ${title}`, lines: [`Thank you! We've received your payment of ${formatMoney(order.totalCents, order.currency)} and we're sending your ${copiesIn(books)} books to the printer: ${list}.`, "They're printed together and shipped in one parcel. We'll email you again when it ships."] };
      case "shipped":
        return {
          subject: `On their way: ${title}`,
          lines: [`Good news: your books have been printed and shipped together: ${list}.`, order.trackingUrl ? `Track the parcel here: ${order.trackingUrl}` : order.trackingNumber ? `Tracking number: ${order.trackingNumber}` : "Tracking details will appear on your order page."],
        };
      case "delivered":
        return { subject: `Delivered: ${title}`, lines: [`Your books have been delivered: ${list}. We hope they bring lots of giggles at story time!`] };
      case "rejected":
      case "failed":
        return { subject: `Your order needs a quick fix: ${title}`, lines: ["The printer couldn't print your books yet. Open your order to see what to fix; sending it again doesn't cost anything extra."] };
      default:
        return null;
    }
  }
  switch (status) {
    case "paid":
      return { subject: `Order confirmed: ${title}`, lines: [`Thank you! We've received your payment of ${formatMoney(order.totalCents, order.currency)} and we're sending "${title}" to the printer.`, "We'll email you again when it ships."] };
    case "shipped":
      return {
        subject: `On its way: ${title}`,
        lines: [`Good news: "${title}" has been printed and shipped.`, order.trackingUrl ? `Track it here: ${order.trackingUrl}` : order.trackingNumber ? `Tracking number: ${order.trackingNumber}` : "Tracking details will appear on your order page."],
      };
    case "delivered":
      return { subject: `Delivered: ${title}`, lines: [`"${title}" has been delivered. We hope it brings lots of giggles at story time!`] };
    case "rejected":
    case "failed":
      return { subject: `Your order needs a quick fix: ${title}`, lines: [`The printer couldn't print "${title}" yet. Open your order to see what to fix; sending it again doesn't cost anything extra.`] };
    default:
      return null;
  }
}

export async function notifyOrderStatus(order: Order, status: string) {
  try {
    const user = await db.user.findUnique({ where: { id: order.userId } });
    const books = await db.orderItem.findMany({ where: { orderId: order.id }, orderBy: { position: "asc" }, select: { bookTitle: true, quantity: true } });
    const c = content(order, status, books);
    if (!user || !c || user.deletedAt || user.email.endsWith(".local")) return;
    const link = `${getConfig().APP_URL.replace(/\/$/, "")}/orders/${order.id}`;
    // The number parents quote to us (the contact form asks for it when they aren't signed in).
    const ref = order.id.slice(-8).toUpperCase();
    const email = getEmailProvider();
    await email.send({
      to: user.email,
      subject: c.subject,
      text: `${c.lines.join("\n\n")}\n\nOrder number: ${ref}\nYour order: ${link}`,
      html: `${c.lines.map((l) => `<p>${esc(l)}</p>`).join("")}<p>Order number: ${ref}</p><p><a href="${link}">View your order</a></p>`,
      idempotencyKey: `order-${order.id}-${status}-${order.providerOrderId ?? "0"}`,
    });
    if (status === "rejected" || status === "failed") {
      for (const to of adminEmails()) {
        await email.send({
          to,
          subject: `[StoryStar admin] Order ${order.id.slice(-8).toUpperCase()} is ${status}`,
          text: `Reason: ${order.statusReason ?? "not given"}\n\n${link}`,
          html: `<p>Reason: ${esc(order.statusReason ?? "not given")}</p><p><a href="${link}">Open the order</a></p>`,
          idempotencyKey: `admin-${order.id}-${status}-${order.providerOrderId ?? "0"}`,
        });
      }
    }
  } catch (err) {
    log.warn("Order email failed", { orderId: order.id, status, err: errorMessage(err) });
  }
}
