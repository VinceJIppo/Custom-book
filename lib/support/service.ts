/**
 * Contact page requests: triage (category -> priority), safety checks (honeypot, rate limit,
 * card numbers, optional Turnstile), saving with a short reference, photos for damaged books,
 * the email to the support inbox (parent as reply-to) and the acknowledgement to the parent.
 * Every request is saved first, so nothing lives only in an inbox.
 */
import crypto from "node:crypto";
import type { Prisma, SupportRequest } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { getStorage } from "../storage";
import { userPrefix } from "../accounts/deleteAccount";
import { getEmailProvider } from "../providers/registry";
import { normalizeEvidencePhoto, PhotoProblem } from "../images/process";
import { errorMessage, log } from "../log";
import { CATEGORIES, isCategory, SUPPORT_STATUSES, type SupportCategory, type SupportPriority, type SupportStatus } from "./categories";

export const MAX_SUPPORT_PHOTOS = 4;
const MESSAGE_MIN = 10;
const MESSAGE_MAX = 2000;

export type SupportResult = { ok: true; reference: string | null } | { ok: false; message: string; errors?: Record<string, string> };

export interface SupportInput {
  user: { id: string; email: string } | null;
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

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** True if the text contains something shaped like a payment card number (13 to 19 digits passing the Luhn check). */
export function containsCardNumber(text: string): boolean {
  for (const m of text.matchAll(/(?:\d[ -]?){13,19}/g)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length < 13 || digits.length > 19) continue;
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let d = Number(digits[digits.length - 1 - i]);
      if (i % 2 === 1) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
}

const REF_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export function newReference(): string {
  const bytes = crypto.randomBytes(5);
  return `SS-${[...bytes].map((b) => REF_ALPHABET[b % REF_ALPHABET.length]).join("")}`;
}

/** One-way hash of a network address, only used to rate-limit visitors who aren't signed in. */
export function hashIp(ip: string): string {
  const salt = getConfig().STORAGE_SIGNING_SECRET ?? "storystar-support";
  return crypto.createHash("sha256").update(`${salt}:${ip}`).digest("hex").slice(0, 32);
}

/** The category sets the priority; a few answers raise it (never lower it). */
export function priorityFor(category: SupportCategory, ctx: { kind?: string; order?: { status: string; estimatedArrival: string | null } | null; today?: string }): SupportPriority {
  const base = CATEGORIES[category].priority;
  if (category === "billing" && ctx.kind === "twice") return "P1";
  if (category === "where" && ctx.order?.estimatedArrival && ctx.order.status !== "delivered") {
    const today = ctx.today ?? new Date().toISOString().slice(0, 10);
    if (ctx.order.estimatedArrival < today) return "P2";
  }
  return base;
}

export function turnstileEnabled() {
  const c = getConfig();
  return !!(c.TURNSTILE_SITE_KEY && c.TURNSTILE_SECRET_KEY);
}

async function verifyTurnstile(token: string | undefined, ip: string | null | undefined): Promise<boolean> {
  if (!token) return false;
  try {
    const body = new URLSearchParams({ secret: getConfig().TURNSTILE_SECRET_KEY!, response: token, ...(ip ? { remoteip: ip } : {}) });
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
    const json = (await res.json()) as { success?: boolean };
    return json.success === true;
  } catch (err) {
    log.warn("Turnstile check failed", { err: errorMessage(err) });
    return false;
  }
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

  const message = (input.message ?? "").trim();
  if (message.length < MESSAGE_MIN) errors.message = "Please tell us a little more (a sentence or two).";
  if (message.length > MESSAGE_MAX) errors.message = `Please keep it under ${MESSAGE_MAX} characters.`;
  const email = input.user ? input.user.email : (input.email ?? "").trim().toLowerCase();
  if (!input.user && !EMAIL_RE.test(email)) errors.email = "Enter the email address we should reply to.";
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

  // Rate limit: per account, or per network address for visitors.
  const ipHash = input.ip ? hashIp(input.ip) : null;
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const recent = input.user
    ? await db.supportRequest.count({ where: { userId: input.user.id, createdAt: { gte: hourAgo } } })
    : ipHash
      ? await db.supportRequest.count({ where: { userId: null, ipHash, createdAt: { gte: hourAgo } } })
      : 0;
  if (recent >= cfg.SUPPORT_MAX_PER_HOUR) {
    return { ok: false, message: "You've sent several messages in the last hour, and we have them all. Please wait a little before sending another." };
  }

  // Only the parent's own order and book can be attached.
  const order = input.user && input.orderId ? await db.order.findFirst({ where: { id: input.orderId, userId: input.user.id } }) : null;
  const book = input.user && input.bookId ? await db.book.findFirst({ where: { id: input.bookId, userId: input.user.id }, select: { id: true, title: true } }) : null;
  if (input.user && info.asks.order === "required" && !order) {
    const hasOrders = await db.order.count({ where: { userId: input.user.id, paidAt: { not: null } } });
    if (hasOrders) return { ok: false, message: "Choose the order this is about.", errors: { orderId: "Choose the order this is about." } };
  }

  // Photos (damaged or misprinted books, signed in): checked before anything is saved.
  const photos: Buffer[] = [];
  if (info.asks.photos && input.user && input.photos?.length) {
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
          fromPath: clean(input.fromPath, 200)?.startsWith("/") ? clean(input.fromPath, 200) : null,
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

  if (photos.length && input.user) {
    const keys: string[] = [];
    for (const [i, data] of photos.entries()) {
      const key = `${userPrefix(input.user.id)}support/${saved.id}/${i + 1}.jpg`;
      await getStorage().put(key, data, "image/jpeg");
      keys.push(key);
    }
    saved = await db.supportRequest.update({ where: { id: saved.id }, data: { photoKeys: keys } });
  }

  await sendSupportEmails(saved);
  return { ok: true, reference: saved.reference };
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Where support requests go: SUPPORT_EMAIL, or the admins. */
export function supportInbox(): string[] {
  const c = getConfig();
  if (c.SUPPORT_EMAIL) return [c.SUPPORT_EMAIL];
  return (c.ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
}

/** The subject: tags first so inbox filters (and phone alerts for P0 and P1) can match them. */
export function supportSubject(r: Pick<SupportRequest, "priority" | "category" | "reference" | "message" | "orderId">): string {
  const tag = isCategory(r.category) ? CATEGORIES[r.category].tag : r.category;
  const firstLine = r.message.split("\n")[0].replace(/\s+/g, " ").trim();
  const gist = firstLine.length > 60 ? `${firstLine.slice(0, 57)}...` : firstLine;
  const order = r.orderId ? `Order ${r.orderId.slice(-8).toUpperCase()}: ` : "";
  return `[${r.priority}][${tag}] ${order}${gist} (${r.reference})`;
}

/** Emails the support inbox (reply goes to the parent) and acknowledges the parent. Best effort. */
export async function sendSupportEmails(r: SupportRequest): Promise<void> {
  const cfg = getConfig();
  const app = cfg.APP_URL.replace(/\/$/, "");
  const info = isCategory(r.category) ? CATEGORIES[r.category] : null;
  const details = (r.details ?? {}) as Record<string, string>;
  const kindLabel = info?.asks.kind?.options.find((o) => o.value === details.kind)?.label;
  const photos = (r.photoKeys as string[]) ?? [];
  const lines = [
    `${info?.label ?? r.category} (${r.priority}), reference ${r.reference}`,
    `From: ${r.name ? `${r.name} ` : ""}<${r.email}>${r.userId ? "" : " (not signed in)"}`,
    kindLabel ? `Answer: ${kindLabel}` : "",
    r.orderId ? `Order: ${app}/orders/${r.orderId}` : details.orderNumber ? `Order number they typed: ${details.orderNumber}` : "",
    r.bookId ? `Book: ${details.bookTitle || "(untitled)"} ${app}/books/${r.bookId}` : "",
    details.pages ? `Pages: ${details.pages}` : "",
    photos.length ? `Photos: ${photos.length} (see the admin page)` : "",
    r.fromPath ? `Came from: ${r.fromPath}` : "",
    r.errorRef ? `Error reference: ${r.errorRef}` : "",
    "",
    r.message,
    "",
    `Admin page: ${app}/admin/support/${r.id}`,
    "Reply to this email to answer the parent directly.",
  ].filter((l, i, a) => l !== "" || (i > 0 && a[i - 1] !== ""));
  const inbox = supportInbox();
  let sent = inbox.length > 0;
  for (const to of inbox) {
    try {
      await getEmailProvider().send({
        to,
        subject: supportSubject(r),
        text: lines.join("\n"),
        html: lines.map((l) => (l ? `<p>${esc(l)}</p>` : "")).join(""),
        replyTo: r.email,
        idempotencyKey: `support-${r.id}-${to}`,
      });
    } catch (err) {
      sent = false;
      log.error("Support email failed", { reference: r.reference, err: errorMessage(err) });
    }
  }
  if (sent) await db.supportRequest.update({ where: { id: r.id }, data: { emailedAt: new Date() } });

  // The parent's copy: their reference and what happens next.
  if (r.email.endsWith(".local")) return;
  const ack = [
    `Thanks for writing to StoryStar. Your reference is ${r.reference}.`,
    r.priority === "P0" ? "We look at safety reports before anything else." : "",
    cfg.SUPPORT_RESPONSE_TIME ? `We reply ${cfg.SUPPORT_RESPONSE_TIME}.` : "We'll reply as soon as we can.",
    "If you think of anything else, just reply to this email.",
    "",
    "What you sent:",
    r.message,
  ].filter((l, i, a) => l !== "" || (i > 0 && a[i - 1] !== ""));
  try {
    await getEmailProvider().send({
      to: r.email,
      subject: `We got your message (${r.reference})`,
      text: ack.join("\n"),
      html: ack.map((l) => (l ? `<p>${esc(l)}</p>` : "")).join(""),
      replyTo: cfg.SUPPORT_EMAIL,
      idempotencyKey: `support-ack-${r.id}`,
    });
  } catch (err) {
    log.warn("Support acknowledgement failed", { reference: r.reference, err: errorMessage(err) });
  }
}

// ---------------------------------------------------------------- Admin inbox

const PRIORITY_ORDER = ["P0", "P1", "P2", "P3", "P4"];

/** Open requests (or one status), most urgent and oldest first. */
export async function listSupportRequests(opts: { status?: SupportStatus | "open" } = {}) {
  const status = opts.status ?? "open";
  const rows = await db.supportRequest.findMany({
    where: status === "open" ? { status: { not: "resolved" } } : { status },
    include: { order: { select: { id: true, status: true, providerOrderId: true, bookTitle: true } } },
    orderBy: { createdAt: "asc" },
    take: 300,
  });
  return rows.sort((a, b) => PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority) || a.createdAt.getTime() - b.createdAt.getTime());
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
  if (status) {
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
  if (!r.order) return null;
  const details = (r.details ?? {}) as Record<string, string>;
  const kind = CATEGORIES.damaged.asks.kind!.options.find((o) => o.value === details.kind)?.label ?? "Problem with a printed book";
  const urls = await Promise.all(((r.photoKeys as string[]) ?? []).map((k) => getStorage().signedUrl(k, 7 * 24 * 3600)));
  return [
    `Lulu print job: ${r.order.providerOrderId ?? "(not sent to Lulu)"}`,
    `Our order: ${r.order.id.slice(-8).toUpperCase()} (${r.order.bookTitle || "book"})`,
    `Shipped: ${r.order.status}`,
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
