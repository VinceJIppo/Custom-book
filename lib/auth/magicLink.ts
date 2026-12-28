/**
 * Email sign-in, with a link or a 6-digit code from the same email. No passwords.
 *
 * - A link holds a random 256-bit token; the DB stores only its SHA-256 hash.
 * - The same email carries a 6-digit code (crypto.randomInt, every value from 000000 to 999999
 *   equally likely) for browsers the link can't reach: StoryStar added to an iPhone's Home Screen
 *   is its own installed app (app/manifest.ts), signed in apart from Safari, and email links always
 *   open in Safari. The row keeps only an HMAC of the code, keyed with the server's signing secret.
 * - The link and the code are one sign-in: they last 15 minutes and using either uses up both.
 * - The link opens a page with a "Sign in" button (a POST), because email
 *   scanners often open links automatically and would otherwise use them up.
 * - Asking for a link looks the same whether or not the email has an account, so
 *   nobody can probe for accounts (except when a sign-up limit below is reached).
 *   At most 5 emails per address per hour.
 * - Guessing a code (redeemSignInCode): only the newest email's code works, and every try, right
 *   or wrong, counts against each of these, all kept apart from the emails so they can't be reset:
 *   - each code: 5 tries;
 *   - each address: 25 tries an hour (5 emails' worth) and 50 a day;
 *   - each account: 50 tries since it last signed in. Then its codes stay off, however long
 *     someone waits, until it signs in with a link; the owner gets an email saying so, and the
 *     admins hear the first time it happens each day;
 *   - each network: SIGNIN_CODE_TRIES_PER_NETWORK_PER_HOUR;
 *   - the whole site: SIGNIN_CODE_TRIES_PER_HOUR, every address and network together. Past it,
 *     codes pause until the hour's count drops (links still work) and the admins hear.
 *   Every address gets a code, admins' included, under the same limits. Codes are off only in
 *   production without STORAGE_SIGNING_SECRET (signInCodesOn): then emails have the link only.
 *   Worst cases: one account can be guessed at most 50 times between two of its owner's sign-ins
 *   and 50 times a day (a 50 in 1,000,000, or 1 in 20,000, chance); across the whole site, however
 *   many addresses and networks are used, at most SIGNIN_CODE_TRIES_PER_HOUR guesses an hour
 *   (100 by default: a 1 in 10,000 chance an hour that any account at all is guessed).
 * - Bots: a hidden trap field, Cloudflare Turnstile when it's set up, and for emails
 *   with no account yet, limits per network and across the whole site.
 * - A new account's approval is decided when its first link or code is used (lib/accounts/risk.ts).
 * - Sessions: a random token in an httpOnly cookie; the DB stores its hash. A code starts
 *   exactly the session a link does (startSession).
 * - The link carries `next`, the page the parent was going to when sign-in was asked for (lib/auth/next.ts),
 *   so the browser it opens in lands there too. It is never stored.
 */
import { notifyAdminsOfRequest } from "../accounts/approval";
import { decideSignup } from "../accounts/risk";
import { recordSignup } from "../accounts/signupLog";
import { emailKeyHash } from "../accounts/emailKey";
import { checkTurnstile, hashIp, turnstileEnabled } from "../security/turnstile";
import { claim, DAY, hit, HOUR } from "../rateLimit";
import crypto from "node:crypto";
import { z } from "zod";
import { db } from "../db";
import { getConfig } from "../config";
import { getEmailProvider } from "../providers/registry";
import { errorMessage, log } from "../log";
import { isDeletedEmail } from "../accounts/deleted";
import { isSamplesEmail } from "../samples/account";
import { brandedHtml } from "../email/layout";
import { emailAdminsOnce } from "../adminMail";
import { withNext } from "./next";

export const LINK_MINUTES = 15;
const MAX_LINKS_PER_HOUR = 5;
/** Tries one code allows, right or wrong. After them it stops working (its link still works). */
export const MAX_CODE_TRIES = 5;
/**
 * Code tries per address per hour, all its codes together: every email it may get in an hour,
 * each tried the most times. Counted in RateEvent, not on the email rows, so nothing that
 * deletes or replaces rows (a new email, a sign-in tidying old ones) gives an address more.
 */
export const MAX_CODE_TRIES_PER_EMAIL_PER_HOUR = MAX_LINKS_PER_HOUR * MAX_CODE_TRIES;
/** Code tries per address per day: the hourly limit starting over each hour never gives more. */
export const MAX_CODE_TRIES_PER_EMAIL_PER_DAY = 2 * MAX_CODE_TRIES_PER_EMAIL_PER_HOUR;
/**
 * Code tries per account since it last signed in (User.signinCodeTries). At this many its codes
 * stay off until it signs in with a link, which only the person reading its email can do.
 */
export const MAX_CODE_TRIES_PER_ACCOUNT = 2 * MAX_CODE_TRIES_PER_EMAIL_PER_HOUR;
export const CODE_DIGITS = 6;
/** The codeHash of an email sent while codes are off (signInCodesOn): no code ever matches it. */
export const NO_CODE = "none";
/** Next to every code, in the email: a code read out to a caller is the classic way in. */
export const NEVER_SHARE = "Never share this code with anyone. StoryStar will never call, text or email to ask for it.";

export function hashToken(token: string) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function newToken() {
  return crypto.randomBytes(32).toString("base64url");
}

/** A sign-in code: 6 digits from the operating system's secure random source, each of the million equally likely. */
export function newSignInCode(): string {
  return crypto.randomInt(0, 10 ** CODE_DIGITS).toString().padStart(CODE_DIGITS, "0");
}

/**
 * What the row keeps instead of the code: an HMAC keyed with the server's signing secret (a key
 * of its own, made from it), over the address and the code. With only a million codes, a plain
 * hash would be undone in a moment by anyone holding a copy of the database; without the key it can't be.
 */
export function hashSignInCode(email: string, code: string): string {
  const key = crypto.createHmac("sha256", getConfig().storageSigningSecret).update("storystar:signin-code-key:v1").digest();
  return crypto.createHmac("sha256", key).update(`${email}\n${code}`).digest("hex");
}

/** The code as typed, with spaces and dashes taken out; null unless that leaves exactly 6 digits. */
export function normalizeSignInCode(input: unknown): string | null {
  const code = String(input ?? "").replace(/[\s-]/g, "");
  return /^\d{6}$/.test(code) ? code : null;
}

let warnedCodesOff = false;

/**
 * Whether sign-in emails carry a code (AppConfig.signinCodesOn): off only in production without
 * STORAGE_SIGNING_SECRET, which keys the codes' hashes. Then the site still starts, the emails
 * have only the link, the sign-in page shows no code box, and this logs an error once a process.
 */
export function signInCodesOn(): boolean {
  const on = getConfig().signinCodesOn;
  if (!on && !warnedCodesOff) {
    warnedCodesOff = true;
    log.error("Sign-in codes are off: set STORAGE_SIGNING_SECRET to turn them on. Sign-in links still work.");
  }
  return on;
}

/** "123456" as people read it: "123 456". */
export function formatSignInCode(code: string) {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

const EmailSchema = z.string().trim().toLowerCase().email().max(254);

export function normalizeEmail(input: unknown): string | null {
  const r = EmailSchema.safeParse(input);
  // The placeholder address of a deleted account can never sign in, nor can the sample books' own account.
  return r.success && !isDeletedEmail(r.data) && !isSamplesEmail(r.data) ? r.data : null;
}

export type LinkResult = { ok: true; devLink?: string; devCode?: string } | { ok: false; message: string };

/** Where the request came from, for the bot checks. */
export interface LinkContext {
  ip?: string | null;
  turnstileToken?: string;
  /** The hidden trap field people never see; bots fill it in. */
  honeypot?: string;
  /** Where to land after signing in (the sign-in page's ?next=): the link carries it when it is safe (lib/auth/next.ts). */
  next?: unknown;
}

/** Emails a sign-in link and code. Returns them only for the offline mock in development. */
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
  const code = signInCodesOn() ? newSignInCode() : null;
  await db.loginToken.create({ data: { email, tokenHash: hashToken(token), codeHash: code ? hashSignInCode(email, code) : NO_CODE, expiresAt: new Date(Date.now() + LINK_MINUTES * 60_000) } });
  const cfg = getConfig();
  const link = withNext(`${cfg.APP_URL.replace(/\/$/, "")}/signin/verify?email=${encodeURIComponent(email)}&token=${token}`, ctx.next);
  const email$ = getEmailProvider();
  try {
    await email$.send({ to: email, ...(code ? linkAndCodeEmail(link, code) : linkOnlyEmail(link)), idempotencyKey: hashToken(token).slice(0, 40) });
  } catch (err) {
    log.error("Sign-in email failed", { err: errorMessage(err) });
    return { ok: false, message: "We couldn't send the email just now. Please try again in a minute." };
  }
  const dev = email$.name === "mock" && cfg.NODE_ENV !== "production";
  return { ok: true, devLink: dev ? link : undefined, devCode: dev && code ? code : undefined };
}

/** The sign-in email: the link, then the code with a line saying never to share it. */
function linkAndCodeEmail(link: string, code: string) {
  return {
    subject: "Your StoryStar sign-in link and code",
    text: `Hello!\n\nClick this link to sign in to StoryStar:\n${link}\n\nOr type this code on the sign-in page instead of using the link, for example in StoryStar on your phone's Home Screen:\n${formatSignInCode(code)}\n\n${NEVER_SHARE}\n\nThe link and the code work once (using one uses up the other) and expire in ${LINK_MINUTES} minutes. If you didn't ask for them, you can ignore this email.`,
    html: brandedHtml({
      preheader: `Tap the button, or type the 6-digit code on the sign-in page. They work once, for ${LINK_MINUTES} minutes.`,
      heading: "Your sign-in link and code",
      lines: ["Hello! Tap the button to sign in to StoryStar."],
      button: { label: "Sign in to StoryStar", href: link },
      code: { intro: "Or type this code on the sign-in page instead of tapping the link, for example in StoryStar on your phone's Home Screen:", value: code, note: NEVER_SHARE },
      after: [
        `The link and the code work once (using one uses up the other) and expire in ${LINK_MINUTES} minutes. If you didn't ask for them, you can ignore this email.`,
        "Button not working? Copy this address into your browser:",
        { text: link, href: link },
      ],
    }),
  };
}

/** The sign-in email while codes are off (signInCodesOn): the link only. */
function linkOnlyEmail(link: string) {
  return {
    subject: "Your StoryStar sign-in link",
    text: `Hello!\n\nClick this link to sign in to StoryStar:\n${link}\n\nIt works once and expires in ${LINK_MINUTES} minutes. If you didn't ask for it, you can ignore this email.`,
    html: brandedHtml({
      preheader: `Your sign-in link. It works once, for ${LINK_MINUTES} minutes.`,
      heading: "Your sign-in link",
      lines: ["Hello! Tap the button to sign in to StoryStar."],
      button: { label: "Sign in to StoryStar", href: link },
      after: [
        `The link works once and expires in ${LINK_MINUTES} minutes. If you didn't ask for it, you can ignore this email.`,
        "Button not working? Copy this address into your browser:",
        { text: link, href: link },
      ],
    }),
  };
}

export type SignInResult = { ok: true; sessionToken: string; userId: string; expiresAt: Date };

/** Why a code didn't sign in. Each has its own message (CODE_MESSAGES). */
export type CodeProblem = "format" | "wrong" | "expired" | "tries" | "network" | "email" | "locked" | "paused";

export const CODE_MESSAGES: Record<CodeProblem, string> = {
  format: "Enter the 6-digit code from your email.",
  wrong: "That code isn't right. Check it against the newest email from us and try again.",
  expired: "That code has expired or was already used. Ask for a new email to get a new code.",
  tries: "That code was tried too many times, so it no longer works. Ask for a new email to get a new code.",
  network: "Too many codes have been tried from your network in the last hour. Please try again later, or tap the link in your email instead.",
  email: "Too many codes have been tried for this email in the last hour. Tap the link in your newest email instead, or try again in an hour.",
  // The same words for an address's day limit and an account's limit, so neither says whether the address has an account.
  locked: "Too many codes have been tried for this email, so codes for it are off for now. Tap the link in your newest email to sign in, and codes will work again after that.",
  paused: "Sign-in codes are paused for a little while. Tap the link in your email to sign in instead.",
};

/** A wrong code, saying how many tries that code has left. */
export function wrongCodeMessage(triesLeft: number) {
  return `${CODE_MESSAGES.wrong} ${triesLeft === 1 ? "1 try" : `${triesLeft} tries`} left.`;
}

/**
 * Uses a sign-in code: the 6 digits from the newest email to this address (only the newest: each
 * guess is checked against one code, so asking for more emails never gives more chances per
 * guess). Every try, right or wrong, counts toward the limits in the header (the network's, the
 * address's hour and day, the whole site's, the account's and the code's 5), each written before
 * the code is compared, so tries sent at the same moment count each other. The comparison takes
 * the same time however close a guess is. A right code uses up its email's link too, and starts
 * the same session the link would.
 */
export async function redeemSignInCode(
  rawEmail: unknown,
  rawCode: unknown,
  ctx: { ip?: string | null } = {},
): Promise<SignInResult | { ok: false; problem: CodeProblem; message: string }> {
  const fail = (problem: CodeProblem, message = CODE_MESSAGES[problem]) => ({ ok: false as const, problem, message });
  // Codes are off (no signing secret): no email has one, so nothing is counted or compared.
  if (!signInCodesOn()) return fail("paused");
  const code = normalizeSignInCode(rawCode);
  if (!code) return fail("format");
  const email = normalizeEmail(rawEmail);
  if (!email) return fail("expired");
  const cfg = getConfig();
  if (!(await hit("signin.code.network", hashIp(ctx.ip || "unknown"), cfg.SIGNIN_CODE_TRIES_PER_NETWORK_PER_HOUR, HOUR))) return fail("network");
  const row = await db.loginToken.findFirst({ where: { email }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  const now = new Date();
  if (!row?.codeHash || row.usedAt || row.expiresAt <= now) return fail("expired");
  // An account whose codes are off answers before anything is counted, so waiting never helps.
  const account = await db.user.findUnique({ where: { email }, select: { id: true, signinCodeTries: true } });
  if (account && account.signinCodeTries >= MAX_CODE_TRIES_PER_ACCOUNT) return fail("locked");
  const inbox = emailKeyHash(email);
  if (!(await hit("signin.code.email", inbox, MAX_CODE_TRIES_PER_EMAIL_PER_HOUR, HOUR))) return fail("email");
  if (!(await hit("signin.code.email.day", inbox, MAX_CODE_TRIES_PER_EMAIL_PER_DAY, DAY))) return fail("locked");
  // Last of the counters, so only tries that will really be compared use up the site's.
  if (!(await hit("signin.code.all", "all", cfg.SIGNIN_CODE_TRIES_PER_HOUR, HOUR))) {
    await alertCodesPaused(cfg.SIGNIN_CODE_TRIES_PER_HOUR);
    return fail("paused");
  }
  // Take one of the code's tries before comparing: only MAX_CODE_TRIES can ever be taken.
  const live = { id: row.id, usedAt: null, expiresAt: { gt: now } };
  const took = await db.loginToken.updateMany({ where: { ...live, codeTries: { lt: MAX_CODE_TRIES } }, data: { codeTries: { increment: 1 } } });
  if (took.count !== 1) {
    const latest = await db.loginToken.findUnique({ where: { id: row.id } });
    return fail(!latest || latest.usedAt || latest.expiresAt <= new Date() ? "expired" : "tries");
  }
  // And one of the account's, the same way, so only MAX_CODE_TRIES_PER_ACCOUNT are ever compared.
  if (account) {
    const counted = await db.user.updateMany({ where: { id: account.id, signinCodeTries: { lt: MAX_CODE_TRIES_PER_ACCOUNT } }, data: { signinCodeTries: { increment: 1 } } });
    if (counted.count !== 1) return fail("locked");
  }
  const expected = Buffer.from(row.codeHash, "hex");
  const given = Buffer.from(hashSignInCode(email, code), "hex");
  const right = row.codeHash !== NO_CODE && expected.length === given.length && crypto.timingSafeEqual(expected, given);
  if (!right) {
    if (account) {
      const triedNow = (await db.user.findUnique({ where: { id: account.id }, select: { signinCodeTries: true } }))?.signinCodeTries ?? 0;
      if (triedNow >= MAX_CODE_TRIES_PER_ACCOUNT) await codesTurnedOff(account.id, email);
    }
    const tries = (await db.loginToken.findUnique({ where: { id: row.id }, select: { codeTries: true } }))?.codeTries ?? MAX_CODE_TRIES;
    const left = MAX_CODE_TRIES - tries;
    return left > 0 ? fail("wrong", wrongCodeMessage(left)) : fail("tries");
  }
  // One sign-in for the link and the code: whichever claims the row first wins.
  const claimed = await db.loginToken.updateMany({ where: live, data: { usedAt: new Date() } });
  if (claimed.count !== 1) return fail("expired");
  return startSession(email, ctx.ip ?? null, "code");
}

const dayStamp = () => new Date().toISOString().slice(0, 10);
const appUrl = () => getConfig().APP_URL.replace(/\/$/, "");

/**
 * The whole site's code tries for the hour are used up: tells the admins, at most once a day.
 * Never in the way of the answer: a failure here is only logged.
 */
async function alertCodesPaused(limit: number) {
  const day = dayStamp();
  const line = `${limit} sign-in codes were tried in the last hour across the whole site, so codes are paused until the hour's count drops. Sign-in links still work. It could be a busy hour, or someone guessing codes for many addresses. If busy hours pause codes for real parents, raise SIGNIN_CODE_TRIES_PER_HOUR in your hosting settings (Render, Environment). You hear about this at most once a day.`;
  try {
    await emailAdminsOnce({
      kind: "admin.alert",
      key: `${day}:signin-codes-paused`,
      windowMs: DAY,
      what: "Admin alert",
      summary: "Sign-in codes are paused",
      meta: { limit },
      build: (to) => ({
        subject: "[StoryStar] Sign-in codes are paused",
        text: line,
        html: brandedHtml({ eyebrow: "Admin alert", heading: "Sign-in code alert", lines: [{ text: "Sign-in codes are paused", strong: true }, line] }),
        idempotencyKey: `alert-${day}-signin-codes-paused-${to}`,
      }),
    });
  } catch (err) {
    log.error("Sign-in code alert failed", { err: errorMessage(err) });
  }
}

/**
 * An account's codes just turned off (MAX_CODE_TRIES_PER_ACCOUNT wrong tries since it last signed
 * in): the owner gets an email saying so (at most once a day), and the admins hear the first time
 * it happens to any account each day. Never in the way of the answer: a failure is only logged.
 */
async function codesTurnedOff(userId: string, email: string) {
  try {
    if (await claim("signin.code.notice", userId, DAY)) {
      const signin = `${appUrl()}/signin`;
      await getEmailProvider().send({
        to: email,
        subject: "Sign-in codes are off for your StoryStar account",
        text: `Hello!\n\nSomeone typed a lot of wrong sign-in codes for your StoryStar account, so we've turned codes off for it. None of them was right.\n\nTo sign in, ask for a sign-in email at ${signin} and tap the link in it. Codes will work again after that.\n\nIf it was you, that's all you need to do. ${NEVER_SHARE}`,
        html: brandedHtml({
          heading: "Sign-in codes are off for now",
          lines: [
            "Someone typed a lot of wrong sign-in codes for your StoryStar account, so we've turned codes off for it. None of them was right.",
            "To sign in, ask for a sign-in email and tap the link in it. Codes will work again after that.",
          ],
          button: { label: "Sign in", href: signin },
          after: [`If it was you, that's all you need to do. ${NEVER_SHARE}`],
        }),
        idempotencyKey: `signin-codes-off-${userId}-${dayStamp()}`,
      });
    }
    const day = dayStamp();
    const line = `Sign-in codes for ${email} were turned off after ${MAX_CODE_TRIES_PER_ACCOUNT} wrong tries since it last signed in. We've emailed the account's owner, and its sign-in link still works. This is the first account today: you hear about this at most once a day, however many more follow.`;
    await emailAdminsOnce({
      kind: "admin.alert",
      key: `${day}:signin-codes-off`,
      windowMs: DAY,
      what: "Admin alert",
      summary: "Sign-in codes turned off for an account",
      meta: { userId },
      build: (to) => ({
        subject: "[StoryStar] Sign-in codes turned off for an account",
        text: line,
        html: brandedHtml({ eyebrow: "Admin alert", heading: "Sign-in code alert", lines: [{ text: "Sign-in codes turned off for an account", strong: true }, line] }),
        idempotencyKey: `alert-${day}-signin-codes-off-${to}`,
      }),
    });
  } catch (err) {
    log.error("Sign-in code notice failed", { err: errorMessage(err) });
  }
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
): Promise<SignInResult | { ok: false; message: string }> {
  const email = normalizeEmail(rawEmail);
  const expired = { ok: false as const, message: "This sign-in link has expired or was already used. Ask for a new one below." };
  if (!email || !token) return expired;
  const row = await db.loginToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!row || row.email !== email || row.usedAt || row.expiresAt < new Date()) return expired;
  const claimed = await db.loginToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
  if (claimed.count !== 1) return expired;
  return startSession(email, ctx.ip ?? null, "link");
}

/**
 * After a link or a code: finds or creates the account and starts a session, the same for both.
 * Blocked and waiting accounts get a session too: the pages send them to /pending, which says why.
 * Any sign-in starts the account's count of code tries again. A link (only the inbox's reader has
 * one) also clears the address's code limits, so codes that were off work again straight away.
 */
async function startSession(email: string, ip: string | null, via: "link" | "code"): Promise<SignInResult> {
  const user = (await db.user.findUnique({ where: { email } })) ?? (await createAccount(email, ip));
  if (user.signinCodeTries) await db.user.updateMany({ where: { id: user.id }, data: { signinCodeTries: 0 } });
  if (via === "link") await db.rateEvent.deleteMany({ where: { kind: { in: ["signin.code.email", "signin.code.email.day"] }, key: emailKeyHash(email) } });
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
 * sign-up log, which outlives the account. Two links (or a link and a code) used at the same
 * moment make one account.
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

/**
 * Sign-in emails' rows (the address, the link's hash, the code's hash and its tries) are kept this
 * long: past their expiry, and long enough to count toward the emails-an-hour limit above.
 */
export const KEEP_LINKS_MS = Math.max(HOUR, LINK_MINUTES * 60_000);

/**
 * The worker's clean-up (every few minutes): sign-in emails' rows older than KEEP_LINKS_MS, used or not
 * (each whole row goes, so its code's hash and tries go with its link), and signed-in browsers whose time
 * is up. Without it, the address of anyone who asked for a link and never used it (or mistyped theirs)
 * would be kept for good. The privacy policy promises "about an hour".
 */
export async function pruneSignInRecords(now = new Date()) {
  const links = await db.loginToken.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - KEEP_LINKS_MS) } } });
  const sessions = await db.session.deleteMany({ where: { expiresAt: { lt: now } } });
  return { links: links.count, sessions: sessions.count };
}

export async function userForSession(sessionToken: string | undefined | null) {
  if (!sessionToken) return null;
  const s = await db.session.findUnique({ where: { tokenHash: hashToken(sessionToken) }, include: { user: true } });
  if (!s || s.expiresAt < new Date() || s.user.deletedAt || isSamplesEmail(s.user.email)) return null;
  // Note activity at most once an hour.
  if (Date.now() - s.lastSeenAt.getTime() > 3600_000) await db.session.update({ where: { id: s.id }, data: { lastSeenAt: new Date() } }).catch(() => undefined);
  return s.user;
}

export async function endSession(sessionToken: string | undefined | null) {
  if (sessionToken) await db.session.deleteMany({ where: { tokenHash: hashToken(sessionToken) } });
}
