/**
 * Email magic-link sign-in. No passwords.
 *
 * - A link holds a random 256-bit token; the DB stores only its SHA-256 hash.
 * - Links last 15 minutes and work once.
 * - The link opens a page with a "Sign in" button (a POST), because email
 *   scanners often open links automatically and would otherwise use them up.
 * - Asking for a link looks the same whether or not the email has an account, so
 *   nobody can probe for accounts (except when a sign-up limit below is reached).
 *   At most 5 links per email per hour.
 * - Bots: a hidden trap field, Cloudflare Turnstile when it's set up, and for emails
 *   with no account yet, limits per network and across the whole site.
 * - A new account's approval is decided when its first link is used (lib/accounts/risk.ts).
 * - Sessions: a random token in an httpOnly cookie; the DB stores its hash.
 */
import { notifyAdminsOfRequest } from "../accounts/approval";
import { decideSignup } from "../accounts/risk";
import { recordSignup } from "../accounts/signupLog";
import { emailKeyHash } from "../accounts/emailKey";
import { checkTurnstile, hashIp, turnstileEnabled } from "../security/turnstile";
import { hit, HOUR } from "../rateLimit";
import crypto from "node:crypto";
import { z } from "zod";
import { db } from "../db";
import { getConfig } from "../config";
import { getEmailProvider } from "../providers/registry";
import { errorMessage, log } from "../log";
import { isDeletedEmail } from "../accounts/deleted";
import { brandedHtml } from "../email/layout";

export const LINK_MINUTES = 15;
const MAX_LINKS_PER_HOUR = 5;

export function hashToken(token: string) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function newToken() {
  return crypto.randomBytes(32).toString("base64url");
}

const EmailSchema = z.string().trim().toLowerCase().email().max(254);

export function normalizeEmail(input: unknown): string | null {
  const r = EmailSchema.safeParse(input);
  // The placeholder address of a deleted account can never sign in.
  return r.success && !isDeletedEmail(r.data) ? r.data : null;
}

export type LinkResult = { ok: true; devLink?: string } | { ok: false; message: string };

/** Where the request came from, for the bot checks. */
export interface LinkContext {
  ip?: string | null;
  turnstileToken?: string;
  /** The hidden trap field people never see; bots fill it in. */
  honeypot?: string;
}

/** Emails a sign-in link. Returns the link itself only for the offline mock in development. */
export async function requestSignInLink(rawEmail: unknown, ctx: LinkContext = {}): Promise<LinkResult> {
  // A bot filled in the trap field: say "sent" and send nothing.
  if (ctx.honeypot?.trim()) return { ok: true };
  const email = normalizeEmail(rawEmail);
  if (!email) return { ok: false, message: "Enter a valid email address." };
  let checked = true;
  if (turnstileEnabled()) {
    const check = await checkTurnstile(ctx.turnstileToken, ctx.ip);
    // Cloudflare looked at a real check and said no: the same answer for every address.
    if (check === "failed" && ctx.turnstileToken) return { ok: false, message: "Please complete the check that you're not a robot, then ask for your link again." };
    // No check (it couldn't load in this browser: a blocker, a school network) or Cloudflare is
    // down: the link still goes out, and a new account waits for review (noted below).
    if (check !== "passed") checked = false;
  }
  const sentRecently = await db.loginToken.count({ where: { email, createdAt: { gte: new Date(Date.now() - HOUR) } } });
  if (sentRecently >= MAX_LINKS_PER_HOUR) return { ok: false, message: "We've sent several links already. Check your inbox (and spam folder), or try again in an hour." };
  // New addresses only (people who already have an account are never held up by these):
  // a few per network an hour, and a cap across the whole site, so scripts can't make
  // accounts by the thousand or use up our email sending.
  if (!(await db.user.findUnique({ where: { email }, select: { id: true } }))) {
    const cfg = getConfig();
    if (!(await hit("signin.link.network", hashIp(ctx.ip || "unknown"), cfg.SIGNIN_LINKS_PER_NETWORK_PER_HOUR, HOUR))) {
      return { ok: false, message: "We've sent a lot of sign-in links to new addresses from your network in the last hour. Please try again a little later." };
    }
    // Unchecked requests have their own, smaller bucket, so scripts skipping the check can't use
    // up the sign-ups real parents need.
    if (!(await hit(checked ? "signin.link.new" : "signin.link.unchecked", "all", checked ? cfg.SIGNIN_NEW_EMAIL_LINKS_PER_HOUR : cfg.SIGNIN_UNCHECKED_LINKS_PER_HOUR, HOUR))) {
      return { ok: false, message: "We're getting a lot of new sign-ups right now. Please try again in an hour." };
    }
  }

  // The bot check didn't pass: note it for this inbox, so a new account made from this link waits
  // for review (lib/accounts/risk.ts). It's a note, not a limit, so the answer is ignored. It's
  // written only here, once a link really goes out (after every limit above), and at most twice
  // an hour per inbox, so skipping the check can't grow the table. Keep the window no longer than
  // the 2-hour look-back in risk.ts minus LINK_MINUTES, or a link could outlive its note.
  if (!checked) await hit("signin.unchecked", emailKeyHash(email), 1, HOUR);

  const token = newToken();
  await db.loginToken.create({ data: { email, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + LINK_MINUTES * 60_000) } });
  const cfg = getConfig();
  const link = `${cfg.APP_URL.replace(/\/$/, "")}/signin/verify?email=${encodeURIComponent(email)}&token=${token}`;
  const email$ = getEmailProvider();
  try {
    await email$.send({
      to: email,
      subject: "Your StoryStar sign-in link",
      text: `Hello!\n\nClick this link to sign in to StoryStar:\n${link}\n\nIt works once and expires in ${LINK_MINUTES} minutes. If you didn't ask for it, you can ignore this email.`,
      html: brandedHtml({
        preheader: `Your sign-in link. It works once, for ${LINK_MINUTES} minutes.`,
        heading: "Your sign-in link",
        lines: ["Hello! Tap the button to sign in to StoryStar."],
        button: { label: "Sign in to StoryStar", href: link },
        after: [`The link works once and expires in ${LINK_MINUTES} minutes. If you didn't ask for it, you can ignore this email.`, "Button not working? Copy this address into your browser:", { text: link, href: link }],
      }),
      idempotencyKey: hashToken(token).slice(0, 40),
    });
  } catch (err) {
    log.error("Sign-in email failed", { err: errorMessage(err) });
    return { ok: false, message: "We couldn't send the email just now. Please try again in a minute." };
  }
  const devLink = email$.name === "mock" && cfg.NODE_ENV !== "production" ? link : undefined;
  return { ok: true, devLink };
}

/**
 * Uses a link: checks it, marks it used (once, even if clicked twice at the
 * same moment), finds or creates the account, and starts a session.
 * Returns the session token for the cookie.
 */
export async function redeemSignInLink(
  rawEmail: unknown,
  token: string,
  ctx: { ip?: string | null } = {},
): Promise<{ ok: true; sessionToken: string; userId: string; expiresAt: Date } | { ok: false; message: string }> {
  const email = normalizeEmail(rawEmail);
  const expired = { ok: false as const, message: "This sign-in link has expired or was already used. Ask for a new one below." };
  if (!email || !token) return expired;
  const row = await db.loginToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!row || row.email !== email || row.usedAt || row.expiresAt < new Date()) return expired;
  const claimed = await db.loginToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
  if (claimed.count !== 1) return expired;

  const user = (await db.user.findUnique({ where: { email } })) ?? (await createAccount(email, ctx.ip ?? null));
  // New accounts that need approval: tell the admins (once).
  if (user.approval === "pending") await notifyAdminsOfRequest(user);
  const sessionToken = newToken();
  const expiresAt = new Date(Date.now() + getConfig().SESSION_DAYS * 86400_000);
  await db.session.create({ data: { tokenHash: hashToken(sessionToken), userId: user.id, expiresAt } });
  // Tidy up: old links for this email are no longer needed.
  await db.loginToken.deleteMany({ where: { email, OR: [{ usedAt: { not: null } }, { expiresAt: { lt: new Date() } }] } });
  return { ok: true, sessionToken, userId: user.id, expiresAt };
}

/**
 * A brand-new account: its approval is decided (lib/accounts/risk.ts) and logged in the
 * sign-up log, which outlives the account. Two links used at the same moment make one account.
 */
async function createAccount(email: string, ip: string | null) {
  const ipHash = ip ? hashIp(ip) : null;
  const decision = await decideSignup(email, ipHash);
  try {
    return await db.$transaction(async (tx) => {
      const created = await tx.user.create({ data: { email, approval: decision.approval } });
      await recordSignup({ userId: created.id, email, ipHash, decision: decision.decision, reasons: decision.reasons }, tx);
      return created;
    });
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") return db.user.findUniqueOrThrow({ where: { email } });
    throw err;
  }
}

/** Sign-in links are kept this long: past their expiry, and long enough to count toward the links-an-hour limit above. */
export const KEEP_LINKS_MS = Math.max(HOUR, LINK_MINUTES * 60_000);

/**
 * The worker's clean-up (every few minutes): sign-in links older than KEEP_LINKS_MS, used or not, and
 * signed-in browsers whose time is up. Without it, the address of anyone who asked for a link and never
 * used it (or mistyped theirs) would be kept for good. The privacy policy promises "about an hour".
 */
export async function pruneSignInRecords(now = new Date()) {
  const links = await db.loginToken.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - KEEP_LINKS_MS) } } });
  const sessions = await db.session.deleteMany({ where: { expiresAt: { lt: now } } });
  return { links: links.count, sessions: sessions.count };
}

export async function userForSession(sessionToken: string | undefined | null) {
  if (!sessionToken) return null;
  const s = await db.session.findUnique({ where: { tokenHash: hashToken(sessionToken) }, include: { user: true } });
  if (!s || s.expiresAt < new Date() || s.user.deletedAt) return null;
  // Note activity at most once an hour.
  if (Date.now() - s.lastSeenAt.getTime() > 3600_000) await db.session.update({ where: { id: s.id }, data: { lastSeenAt: new Date() } }).catch(() => undefined);
  return s.user;
}

export async function endSession(sessionToken: string | undefined | null) {
  if (sessionToken) await db.session.deleteMany({ where: { tokenHash: hashToken(sessionToken) } });
}
