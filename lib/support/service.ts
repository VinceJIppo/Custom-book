/**
 * Contact page requests: triage (category -> priority), safety checks (honeypot, rate limit,
 * card numbers, optional Turnstile), saving with a short reference, photos for damaged books,
 * the email to the support inbox (parent as reply-to) and the acknowledgement to the parent.
 * Every request is saved first, so nothing lives only in an inbox.
 */
import crypto from "node:crypto";
import { z } from "zod";
import type { Prisma, SupportRequest } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { adminEmails } from "../admin";
import { getStorage } from "../storage";
import { userPrefix } from "../accounts/deleteAccount";
import { getEmailProvider } from "../providers/registry";
import { normalizeEvidencePhoto, PhotoProblem } from "../images/process";
import { errorMessage, log } from "../log";
import { isTestOrder, showsArrival, STATUS_LABELS as ORDER_STATUS_LABELS, type OrderStatus, type StatusEvent } from "../orders/status";
import { checkTurnstile, hashIp, turnstileEnabled } from "../security/turnstile";
import { CATEGORIES, isCategory, SUPPORT_STATUSES, type SupportCategory, type SupportPriority, type SupportStatus } from "./categories";
import { brandedHtml } from "../email/layout";
import { hideGiftKey } from "../books/giftLink";

export const MAX_SUPPORT_PHOTOS = 4;
const MESSAGE_MIN = 10;
const MESSAGE_MAX = 2000;

export type SupportResult = { ok: true; reference: string | null } | { ok: false; message: string; errors?: Record<string, string> };

export interface SupportInput {
  /** The signed-in account. `approved: false` (waiting for approval, or blocked) shares the visitors' hourly cap. */
  user: { id: string; email: string; approved?: boolean } | null;
  category: string;
  message: string;
  /** Visitors only: where to reply. */
  email?: string;
  name?: string;
  orderId?: string;
  bookId?: string;
  /** Visitors only: the order number they typed (we can't check it's theirs). */
  orderNumber?: string;
  pages?: string;
  /** The category's choice (problem, billing or privacy kind). */
  kind?: string;
  photos?: Buffer[];
  fromPath?: string;
  errorRef?: string;
  ip?: string | null;
  /** The hidden field people can't see; bots fill it in. */
  honeypot?: string;
  turnstileToken?: string;
}

/** A visitor's reply address, checked the way sign-in checks one. */
const VisitorEmail = z.string().trim().toLowerCase().email().max(254);

/** A visitor's acknowledgements per address per day (their address is never verified). */
const MAX_VISITOR_ACKS_PER_DAY = 2;

const luhn = (d: string) => {
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let x = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) {
      x *= 2;
      if (x > 9) x -= 9;
    }
    sum += x;
  }
  return sum % 10 === 0;
};

/** A card network's prefix and length: Amex, Visa, Mastercard, Discover and UnionPay, JCB, Diners. */
function cardShaped(d: string): boolean {
  const n = d.length;
  if (/^3[47]/.test(d)) return n === 15;
  if (/^4/.test(d)) return n === 13 || n === 16 || n === 19;
  if (/^(5[1-5]|2[2-7])/.test(d)) return n === 16;
  if (/^(6011|64[4-9]|65|62)/.test(d)) return n >= 16 && n <= 19;
  if (/^35(2[89]|[3-8])/.test(d)) return n >= 16 && n <= 19;
  if (/^3(0[0-5]|[689])/.test(d)) return n >= 14 && n <= 19;
  return false;
}

/**
 * True if the text holds a payment card number: a card network's prefix and length that passes
 * the Luhn check, written whole or in groups ("4242 4242 4242 4242"). Only whole numbers count,
 * so a long tracking number never matches because some stretch inside it looks like a card.
 */
export function containsCardNumber(text: string): boolean {
  for (const m of text.matchAll(/\d+(?:[ -]\d+)*/g)) {
    const groups = m[0].split(/[ -]/);
    for (let i = 0; i < groups.length; i++) {
      let digits = "";
      for (let j = i; j < groups.length; j++) {
        digits += groups[j];
        if (digits.length > 19) break;
        if (digits.length >= 13 && cardShaped(digits) && luhn(digits)) return true;
      }
    }
  }
  return false;
}

/** Hides the code in a pasted sign-in link, so the saved and emailed message can't be used to sign in. */
export function redactSignInLinks(text: string): string {
  return text.replace(/(\/signin\/verify\?\S*?token=)[^\s&]+/gi, "$1[removed]");
}

const REF_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export function newReference(): string {
  const bytes = crypto.randomBytes(5);
  return `SS-${[...bytes].map((b) => REF_ALPHABET[b % REF_ALPHABET.length]).join("")}`;
}

/** One-way hash of a network address, only used to rate-limit visitors who aren't signed in. */
export { hashIp, turnstileEnabled };

/** The category sets the priority; a few answers raise it (never lower it). */
export function priorityFor(category: SupportCategory, ctx: { kind?: string; order?: { status: string; estimatedArrival: string | null } | null; today?: string }): SupportPriority {
  const base = CATEGORIES[category].priority;
  // A double charge, or a mistake in an order just paid for ("cancel", its first name), which has to reach the printer before the book ships.
  if (category === "billing" && (ctx.kind === "twice" || ctx.kind === "cancel")) return "P1";
  // A wrong address can only be fixed before the book ships (and the printer can't promise even then).
  if (category === "where" && ctx.kind === "address") return "P1";
  // Late: still on its way (not delivered, cancelled or refunded) and past its arrival date.
  if (category === "where" && ctx.order?.estimatedArrival && showsArrival(ctx.order.status)) {
    const today = ctx.today ?? new Date().toISOString().slice(0, 10);
    if (ctx.order.estimatedArrival < today) return "P2";
  }
  return base;
}

/** The contact form needs a passed check (an outage means "try again", since nothing is lost). */
async function verifyTurnstile(token: string | undefined, ip: string | null | undefined): Promise<boolean> {
  return (await checkTurnstile(token, ip)) === "passed";
}

const clean = (v: string | undefined, max: number) => (v ?? "").replace(/\s+/g, " ").trim().slice(0, max) || undefined;

/** Saves a contact page request, then emails the support inbox and the parent (best effort). */
export async function createSupportRequest(input: SupportInput): Promise<SupportResult> {
  // Bots fill in the hidden field: say thanks and save nothing.
  if (input.honeypot && input.honeypot.trim()) return { ok: true, reference: null };
  if (!isCategory(input.category)) return { ok: false, message: "Choose what your message is about." };
  const category = input.category;
  const info = CATEGORIES[category];
  const cfg = getConfig();
  const errors: Record<string, string> = {};

  const message = redactSignInLinks((input.message ?? "").trim());
  if (message.length < MESSAGE_MIN) errors.message = "Please tell us a little more (a sentence or two).";
  if (message.length > MESSAGE_MAX) errors.message = `Please keep it under ${MESSAGE_MAX} characters.`;
  const email = input.user ? input.user.email : (VisitorEmail.safeParse(input.email ?? "").data ?? "");
  if (!input.user && !email) errors.email = "Enter the email address we should reply to.";
  const name = clean(input.name, 80);
  const pages = info.asks.pages ? clean(input.pages, 120) : undefined;
  const orderNumber = input.user ? undefined : clean(input.orderNumber, 40);
  const kind = info.asks.kind ? input.kind : undefined;
  if (info.asks.kind && !info.asks.kind.options.some((o) => o.value === kind)) errors.kind = "Choose one of the options.";
  if ([message, name ?? "", pages ?? "", orderNumber ?? ""].some(containsCardNumber)) {
    errors.message = "That looks like a card number. Please never send card details: we don't need them, and we'll find the charge from its date and amount.";
  }
  if (Object.keys(errors).length) return { ok: false, message: "Please check the form.", errors };

  if (!input.user && turnstileEnabled() && !(await verifyTurnstile(input.turnstileToken, input.ip))) {
    return { ok: false, message: "Please complete the check that you're not a robot, then send again." };
  }

  // Rate limit: per account, or per network address for visitors. Visitors with no address
  // share one bucket, and all visitors together have an hourly cap.
  const ipHash = input.user ? null : hashIp(input.ip || "unknown");
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const recent = input.user
    ? await db.supportRequest.count({ where: { userId: input.user.id, createdAt: { gte: hourAgo } } })
    : await db.supportRequest.count({ where: { userId: null, ipHash, createdAt: { gte: hourAgo } } });
  if (recent >= cfg.SUPPORT_MAX_PER_HOUR) {
    return { ok: false, message: "You've sent several messages in the last hour, and we have them all. Please wait a little before sending another." };
  }
  // Visitors share one hourly cap across the site.
  if (!input.user && (await db.supportRequest.count({ where: { userId: null, createdAt: { gte: hourAgo } } })) >= cfg.SUPPORT_VISITOR_MAX_PER_HOUR) {
    return { ok: false, message: "We're getting a lot of messages right now. Please sign in and send it from your account, or try again in an hour." };
  }
  // Accounts still waiting for approval (or blocked) have their own cap, so making accounts isn't
  // a way around it, and a visitor flood can't lock them out. Each still gets one message a day.
  if (input.user && input.user.approved === false) {
    const [waiting, mineToday] = await Promise.all([
      db.supportRequest.count({ where: { createdAt: { gte: hourAgo }, user: { approval: { not: "approved" } } } }),
      db.supportRequest.count({ where: { userId: input.user.id, createdAt: { gte: new Date(Date.now() - 86400_000) } } }),
    ]);
    if (waiting >= cfg.SUPPORT_PENDING_MAX_PER_HOUR && mineToday > 0) {
      return { ok: false, message: `We're getting a lot of messages right now. Please try again in an hour${cfg.SUPPORT_EMAIL ? `, or email us at ${cfg.SUPPORT_EMAIL}` : ""}.` };
    }
  }

  // Only the parent's own order and book can be attached.
  const order = input.user && input.orderId ? await db.order.findFirst({ where: { id: input.orderId, userId: input.user.id } }) : null;
  const book = input.user && input.bookId ? await db.book.findFirst({ where: { id: input.bookId, userId: input.user.id }, select: { id: true, title: true } }) : null;
  if (input.user && info.asks.order === "required" && !order) {
    const hasOrders = await db.order.count({ where: { userId: input.user.id, paidAt: { not: null } } });
    if (hasOrders) return { ok: false, message: "Choose the order this is about.", errors: { orderId: "Choose the order this is about." } };
  }

  // Photos (damaged or misprinted books): only with one of the parent's paid orders attached,
  // checked before anything is saved. Without one they're ignored, and we ask for them by email.
  const photos: Buffer[] = [];
  if (info.asks.photos && input.user && order?.paidAt && input.photos?.length) {
    const files = input.photos.filter((p) => p.length > 0);
    if (files.length > MAX_SUPPORT_PHOTOS) return { ok: false, message: `Please attach up to ${MAX_SUPPORT_PHOTOS} photos.`, errors: { photos: `Up to ${MAX_SUPPORT_PHOTOS} photos.` } };
    for (const f of files) {
      try {
        photos.push((await normalizeEvidencePhoto(f)).data);
      } catch (err) {
        const msg = err instanceof PhotoProblem ? err.message : "One of the photos couldn't be read. Please try a different one.";
        return { ok: false, message: msg, errors: { photos: msg } };
      }
    }
  }

  const priority = priorityFor(category, { kind, order });
  const details: Record<string, string> = {};
  if (kind) details.kind = kind;
  if (pages) details.pages = pages;
  if (orderNumber) details.orderNumber = orderNumber;
  if (book) details.bookTitle = book.title ?? "";

  let saved: SupportRequest | null = null;
  for (let attempt = 0; attempt < 5 && !saved; attempt++) {
    try {
      saved = await db.supportRequest.create({
        data: {
          reference: newReference(),
          userId: input.user?.id ?? null,
          email,
          name: name ?? null,
          category,
          priority,
          orderId: order?.id ?? null,
          bookId: book?.id ?? null,
          message,
          details: details as Prisma.InputJsonValue,
          fromPath: clean(input.fromPath, 200)?.startsWith("/") ? hideGiftKey(clean(input.fromPath, 200)!) : null,
          errorRef: clean(input.errorRef, 80) ?? null,
          appVersion: process.env.RENDER_GIT_COMMIT?.slice(0, 12) ?? null,
          ipHash: input.user ? null : ipHash,
        },
      });
    } catch (err) {
      // A reference already in use: try another one.
      if ((err as { code?: string }).code !== "P2002") throw err;
    }
  }
  if (!saved) return { ok: false, message: "Something went wrong saving your message. Please try again." };

  // The request is saved: from here on nothing reaches the parent as an error.
  let request: SupportRequest = saved;
  if (photos.length && input.user) {
    const keys: string[] = [];
    let missing = 0;
    for (const [i, data] of photos.entries()) {
      const key = `${userPrefix(input.user.id)}support/${request.id}/${i + 1}.jpg`;
      try {
        await getStorage().put(key, data, "image/jpeg");
        keys.push(key);
      } catch (err) {
        missing++;
        log.error("Support photo could not be stored", { reference: request.reference, err: errorMessage(err) });
      }
    }
    const withPhotos: SupportRequest = { ...request, photoKeys: keys, details: missing ? { ...details, photosMissing: String(missing) } : request.details };
    try {
      request = await db.supportRequest.update({ where: { id: request.id }, data: { photoKeys: keys, details: withPhotos.details as Prisma.InputJsonValue } });
    } catch (err) {
      log.error("Support photos could not be recorded", { reference: request.reference, err: errorMessage(err) });
      request = withPhotos;
    }
  }

  await sendSupportInboxEmail(request).catch((err) => log.error("Support email failed", { reference: request.reference, err: errorMessage(err) }));
  await sendSupportAck(request).catch((err) => log.warn("Support acknowledgement failed", { reference: request.reference, err: errorMessage(err) }));
  return { ok: true, reference: request.reference };
}


/** Where support requests go: SUPPORT_EMAIL, or the admins. */
export function supportInbox(): string[] {
  const c = getConfig();
  if (c.SUPPORT_EMAIL) return [c.SUPPORT_EMAIL];
  return adminEmails();
}

/** The subject: tags first so inbox filters (and phone alerts for P0 and P1) can match them. */
export function supportSubject(r: Pick<SupportRequest, "priority" | "category" | "reference" | "message" | "orderId">): string {
  const tag = isCategory(r.category) ? CATEGORIES[r.category].tag : r.category;
  const firstLine = r.message.split("\n")[0].replace(/\s+/g, " ").trim();
  const gist = firstLine.length > 60 ? `${firstLine.slice(0, 57)}...` : firstLine;
  const order = r.orderId ? `Order ${r.orderId.slice(-8).toUpperCase()}: ` : "";
  return `[${r.priority}][${tag}] ${order}${gist} (${r.reference})`;
}

/**
 * Emails the support inbox, with the parent as the reply-to. Sets emailedAt when at least one
 * address took it (the admin page flags requests whose email never went out). Best effort.
 */
export async function sendSupportInboxEmail(r: SupportRequest): Promise<boolean> {
  const cfg = getConfig();
  const app = cfg.APP_URL.replace(/\/$/, "");
  const info = isCategory(r.category) ? CATEGORIES[r.category] : null;
  const details = (r.details ?? {}) as Record<string, string>;
  const kindLabel = info?.asks.kind?.options.find((o) => o.value === details.kind)?.label;
  const photos = (r.photoKeys as string[]) ?? [];
  const missing = Number(details.photosMissing ?? 0);
  const photoLine = photos.length || missing ? `Photos: ${photos.length} attached (see the admin page)${missing ? `, ${missing} could not be saved (ask the parent to send them again)` : ""}` : "";
  const lines = [
    `${info?.label ?? r.category} (${r.priority}), reference ${r.reference}`,
    `From: ${r.name ? `${r.name} ` : ""}<${r.email}>${r.userId ? "" : " (not signed in, address not checked)"}`,
    kindLabel ? `Answer: ${kindLabel}` : "",
    r.orderId ? `Order: ${app}/orders/${r.orderId}` : details.orderNumber ? `Order number they typed: ${details.orderNumber}` : "",
    r.bookId ? `Book: ${details.bookTitle || "(untitled)"} ${app}/books/${r.bookId}` : "",
    details.pages ? `Pages: ${details.pages}` : "",
    photoLine,
    r.fromPath ? `Came from: ${r.fromPath}` : "",
    r.errorRef ? `Error reference: ${r.errorRef}` : "",
    "",
    r.message,
    "",
    `Admin page: ${app}/admin/support/${r.id}`,
    "Reply to this email to answer the parent directly.",
  ].filter((l, i, a) => l !== "" || (i > 0 && a[i - 1] !== ""));
  let delivered = 0;
  for (const to of supportInbox()) {
    try {
      await getEmailProvider().send({
        to,
        subject: supportSubject(r),
        text: lines.join("\n"),
        html: brandedHtml({
          eyebrow: `Support ${r.priority}`,
          heading: `${info?.label ?? "Support request"} ${r.reference}`.replace(/,/g, ""),
          // Only the app's own order address is a link; nothing the sender typed ever is.
          lines: lines.filter((l) => !l.startsWith("Admin page: ")).map((l) => (r.orderId && l === `Order: ${app}/orders/${r.orderId}` ? { text: l, href: `${app}/orders/${r.orderId}` } : l)),
          button: { label: "Open it in the admin page", href: `${app}/admin/support/${r.id}` },
        }),
        replyTo: r.email,
        idempotencyKey: `support-${r.id}-${to}`,
      });
      delivered++;
    } catch (err) {
      log.error("Support email failed", { reference: r.reference, to, err: errorMessage(err) });
    }
  }
  if (!delivered) return false;
  await db.supportRequest
    .update({ where: { id: r.id }, data: { emailedAt: new Date() } })
    .catch((err) => log.error("Could not mark support email sent", { reference: r.reference, err: errorMessage(err) }));
  return true;
}

/**
 * The parent's copy: their reference and what happens next. A visitor's address isn't checked,
 * so visitors get fixed words only (never their own text back) and at most two a day.
 */
export async function sendSupportAck(r: SupportRequest): Promise<void> {
  if (r.email.endsWith(".local")) return;
  const cfg = getConfig();
  const verified = !!r.userId;
  if (!verified) {
    const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const earlier = await db.supportRequest.count({ where: { userId: null, email: r.email, createdAt: { gte: dayAgo }, id: { not: r.id } } });
    if (earlier >= MAX_VISITOR_ACKS_PER_DAY) return;
  }
  // Replies go to the inbox that got the request (not the sending address, which has none).
  const replyTo = cfg.SUPPORT_EMAIL ?? supportInbox()[0];
  const ack = [
    `Thanks for writing to StoryStar. Your reference is ${r.reference}.`,
    r.priority === "P0" ? "We look at safety reports before anything else." : "",
    `We reply ${cfg.SUPPORT_RESPONSE_TIME}.`,
    replyTo ? "If you think of anything else, just reply to this email." : "",
    ...(verified ? ["", "What you sent:", r.message] : []),
  ].filter((l, i, a) => l !== "" || (i > 0 && a[i - 1] !== ""));
  await getEmailProvider().send({
    to: r.email,
    subject: `We got your message (${r.reference})`,
    text: ack.join("\n"),
    html: brandedHtml({ preheader: `Your reference is ${r.reference}.`, heading: "We got your message", lines: ack, signoff: true }),
    replyTo,
    idempotencyKey: `support-ack-${r.id}`,
  });
}

// ---------------------------------------------------------------- Admin inbox

/** The most requests the admin inbox shows at once (it says when there are more). */
export const SUPPORT_LIST_LIMIT = 300;

/** Open requests (or one status), most urgent and oldest first; resolved ones newest first. */
export async function listSupportRequests(opts: { status?: SupportStatus | "open" } = {}) {
  const status = opts.status ?? "open";
  const where: Prisma.SupportRequestWhereInput = status === "open" ? { status: { not: "resolved" } } : { status };
  const [rows, total] = await Promise.all([
    db.supportRequest.findMany({
      where,
      include: { order: { select: { id: true, status: true, providerOrderId: true, bookTitle: true } } },
      // P0 to P4 sort as text, so the most urgent come first.
      orderBy: status === "resolved" ? [{ resolvedAt: "desc" }, { createdAt: "desc" }] : [{ priority: "asc" }, { createdAt: "asc" }],
      take: SUPPORT_LIST_LIMIT,
    }),
    db.supportRequest.count({ where }),
  ]);
  return { rows, total };
}

export async function getSupportRequest(id: string) {
  return db.supportRequest.findUnique({
    where: { id },
    include: { order: true, book: { select: { id: true, title: true } }, user: { select: { id: true, email: true, deletedAt: true } } },
  });
}

export async function updateSupportRequest(id: string, input: { status?: string; adminNote?: string }) {
  const status = SUPPORT_STATUSES.find((s) => s === input.status);
  const data: Prisma.SupportRequestUpdateInput = {};
  // Saving a note on a message that was resolved before doesn't resolve it again (lib/orders/lookOver.ts goes by when it was).
  if (status && (await db.supportRequest.count({ where: { id, status: { not: status } } }))) {
    data.status = status;
    data.resolvedAt = status === "resolved" ? new Date() : null;
  }
  if (input.adminNote !== undefined) data.adminNote = input.adminNote.trim().slice(0, 2000) || null;
  return db.supportRequest.update({ where: { id }, data });
}

/**
 * What Lulu needs for a print or damage claim, in one block to copy into Lulu's support form:
 * the Lulu print job, the problem, the parent's words and links to the photos (valid 7 days).
 */
export async function luluClaimText(r: NonNullable<Awaited<ReturnType<typeof getSupportRequest>>>): Promise<string | null> {
  // A test order was never at Lulu.
  if (!r.order || isTestOrder(r.order)) return null;
  const details = (r.details ?? {}) as Record<string, string>;
  const kind = CATEGORIES.damaged.asks.kind!.options.find((o) => o.value === details.kind)?.label ?? "Problem with a printed book";
  const urls = await Promise.all(((r.photoKeys as string[]) ?? []).map((k) => getStorage().signedUrl(k, 7 * 24 * 3600)));
  const history = Array.isArray(r.order.statusHistory) ? (r.order.statusHistory as unknown as StatusEvent[]) : [];
  const shippedAt = history.find((e) => e.status === "shipped")?.at;
  return [
    `Lulu print job: ${r.order.providerOrderId ?? "(not sent to Lulu)"}`,
    `Our order: ${r.order.id.slice(-8).toUpperCase()} (${r.order.bookTitle || "book"})`,
    `Order status: ${ORDER_STATUS_LABELS[r.order.status as OrderStatus] ?? r.order.status}`,
    // The day in UTC, and labelled so: this text goes to Lulu, and the admin page around it shows local times.
    ...(shippedAt ? [`Shipped on: ${new Date(shippedAt).toISOString().slice(0, 10)} (UTC)`] : []),
    ...(r.order.trackingNumber ? [`Tracking: ${[r.order.carrier, r.order.trackingNumber].filter(Boolean).join(" ")}`] : []),
    `Problem: ${kind}`,
    "",
    r.message,
    "",
    urls.length ? `Photos:\n${urls.join("\n")}` : "Photos: none attached yet (ask the parent for clear photos in good light).",
  ].join("\n");
}

/** Signed links to a request's photos for the admin page. */
export async function supportPhotoUrls(r: Pick<SupportRequest, "photoKeys">): Promise<string[]> {
  return Promise.all(((r.photoKeys as string[]) ?? []).map((k) => getStorage().signedUrl(k, 3600)));
}
