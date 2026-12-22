/**
 * When the AI service refuses StoryStar's own account: the key was revoked, the credit balance is
 * too low, the spend limit is reached, the model is gone. Trying again won't help until the owner
 * fixes it, so nobody should be told to "try again in a few minutes" or be shown "Check again".
 *
 * The provider marks such an error (lib/providers/anthropic/accountBlocked.ts reads Anthropic's,
 * and lib/providers/anthropic/client.ts marks and reports every one). This module, which knows no
 * provider:
 * - says what a visitor sees instead (PHOTO_CHECKS_PAUSED, WORD_CHECKS_PAUSED, AI_PAUSED: calm, no retry),
 * - remembers the block in the database (SiteState "ai.blocked"), so Site health shows it and the
 *   website and the worker share it across restarts,
 * - emails the admins the first time, then at most once every 6 hours for each reason while it
 *   continues (lib/adminMail.ts alertAccountBlocked),
 * - and clears it after the next AI call that gets an answer (noteAiAnswered).
 */
import { db } from "../db";
import { errorMessage, log } from "../log";

/** Why the AI service refused the account. */
export type AccountBlockReason = "key" | "permission" | "credits" | "spend" | "model" | "on-hold";

export interface AccountBlock {
  reason: AccountBlockReason;
  /** The AI service ("anthropic"). */
  provider: string;
  /** The HTTP status, or null for an error inside an answer that had started. */
  status: number | null;
  /** The service's id for the refused request, for its support (Anthropic's request-id). */
  requestId: string | null;
  /** What the service said, at most 300 characters. */
  message: string;
  /** The model the call asked for. */
  model?: string;
}

/** What a parent sees when a photo check can't run because the account is blocked. */
export const PHOTO_CHECKS_PAUSED = "We can't check photos right now because of a problem on our side. We've been told and are fixing it. Nothing is wrong with your photo, so please try it again later.";
/** What a parent sees when a word check can't run because the account is blocked. The words are refused for now, never let through unchecked. */
export const WORD_CHECKS_PAUSED = "We can't check those words right now because of a problem on our side. We've been told and are fixing it. Nothing was saved yet, so please try again later.";
/** Anything else a parent waits on (a page rewrite, a theme draft). */
export const AI_PAUSED = "This isn't working right now because of a problem on our side. We've been told and are fixing it. Please try again later.";

const MARK = "accountBlock";

/** Marks `err` as an account-blocked error (not enumerable, so it never lands in a log line twice). Returns `err`. */
export function markAccountBlocked<E>(err: E, block: AccountBlock): E {
  if (err && typeof err === "object") Object.defineProperty(err, MARK, { value: block, enumerable: false, configurable: true });
  return err;
}

/** The block an error was marked with, or null for every other error. */
export function accountBlockOf(err: unknown): AccountBlock | null {
  if (!err || typeof err !== "object") return null;
  const b = (err as Record<string, unknown>)[MARK] as AccountBlock | undefined;
  return b && typeof b.reason === "string" ? b : null;
}

// ---------------------------------------------------------------- remembered in the database

/** The SiteState key that holds the block while it lasts. */
export const AI_BLOCKED_STATE = "ai.blocked";

/** The block as remembered: since when (this reason), and when it was last seen. */
export interface AiBlockedState extends AccountBlock {
  since: string;
  lastAt: string;
}

function parseState(value: string | undefined | null): AiBlockedState | null {
  if (!value) return null;
  try {
    const s = JSON.parse(value) as AiBlockedState;
    return s && typeof s.reason === "string" && typeof s.since === "string" ? s : null;
  } catch {
    return null;
  }
}

/** The block while it lasts (Site health), else null. */
export async function aiBlockedState(): Promise<AiBlockedState | null> {
  const row = await db.siteState.findUnique({ where: { key: AI_BLOCKED_STATE }, select: { value: true } });
  return parseState(row?.value);
}

/** This process recorded or saw the block, so the next answer clears it at once (else it looks at most once a minute). */
let blockedHere = false;
let lastLook = 0;
/** How often a process that hasn't seen the block itself looks whether another one recorded it. */
export const CLEAR_LOOK_MS = 60_000;

/**
 * Records an account-blocked error: the block in SiteState (since stays the time this reason was
 * first seen), then the admins' email when one is due. Never throws: the visitor's answer and the
 * job's own failure come first.
 */
export async function noteAccountBlocked(block: AccountBlock, now = new Date()): Promise<void> {
  let since = now;
  try {
    const prev = await aiBlockedState();
    if (prev && prev.reason === block.reason) since = new Date(prev.since);
    const state: AiBlockedState = { ...block, since: since.toISOString(), lastAt: now.toISOString() };
    const value = JSON.stringify(state);
    await db.siteState.upsert({ where: { key: AI_BLOCKED_STATE }, create: { key: AI_BLOCKED_STATE, value }, update: { value } });
    blockedHere = true;
    if (!prev || prev.reason !== block.reason) log.error(`The AI service refused StoryStar's account (${block.reason})`, { provider: block.provider, status: block.status, requestId: block.requestId, message: block.message, model: block.model });
  } catch (err) {
    log.warn("Couldn't record that the AI service refused the account", { reason: block.reason, err: errorMessage(err) });
  }
  try {
    // Loaded here: lib/adminMail.ts reaches the providers, and the providers call this module.
    const [{ alertAccountBlocked }, { afterAnswer }] = await Promise.all([import("../adminMail"), import("../afterAnswer")]);
    // Sent once the answer has gone out (in the worker and in tests: at once, not waited for), so an
    // email service that is slow or hangs never holds up the parent's photo or word check, or the job.
    afterAnswer(() => {
      const sent: Promise<unknown> = alertAccountBlocked(block, since, now)
        .catch((err) => log.warn("Couldn't email the admins that the AI service refused the account", { reason: block.reason, err: errorMessage(err) }))
        .finally(() => sending.delete(sent));
      sending.add(sent);
      return sent;
    });
  } catch (err) {
    log.warn("Couldn't email the admins that the AI service refused the account", { reason: block.reason, err: errorMessage(err) });
  }
}

/** The admins' emails noteAccountBlocked has started and that haven't finished. */
const sending = new Set<Promise<unknown>>();

/** Resolves once every admins' email noteAccountBlocked started has finished (tests). */
export async function accountBlockEmailsSettled(): Promise<void> {
  while (sending.size) await Promise.all([...sending]);
}

/**
 * An AI call got an answer: the account works again, so a recorded block goes. A missing model is
 * only cleared by an answer from that same model (another model answering says nothing about it).
 * Only a call sent after the last refusal clears it (`startedAt`): one sent before it (a long story
 * still being written when the key was revoked) says nothing about the account now. Cheap: unless
 * this process saw the block, it looks at most once a minute. Never throws.
 */
export async function noteAiAnswered(model?: string, startedAt?: Date, now = Date.now()): Promise<void> {
  if (!blockedHere && now - lastLook < CLEAR_LOOK_MS) return;
  lastLook = now;
  try {
    const row = await db.siteState.findUnique({ where: { key: AI_BLOCKED_STATE }, select: { value: true } });
    blockedHere = false;
    if (!row) return;
    const s = parseState(row.value);
    if (s?.reason === "model" && s.model && model && s.model !== model) return;
    if (s && startedAt && startedAt.getTime() < new Date(s.lastAt).getTime()) {
      // Sent before the last refusal: keep looking on the next answer, as this process knows of the block.
      blockedHere = true;
      return;
    }
    // Only the block that was read: one recorded meanwhile (a call refused just now) stays.
    const gone = await db.siteState.deleteMany({ where: { key: AI_BLOCKED_STATE, value: row.value } });
    if (gone.count) log.info("The AI service answered again: the account block is cleared", { reason: s?.reason, since: s?.since });
  } catch (err) {
    log.warn("Couldn't clear the AI service's account block", { err: errorMessage(err) });
  }
}

/** Forgets what this process saw (tests). */
export function resetAccountBlockMemory() {
  blockedHere = false;
  lastLook = 0;
}

/**
 * Takes back the newest of this hour's checks the account was counted for (the rate event the
 * inline guard wrote for a check that then couldn't run because the account was blocked), so a
 * parent isn't held to the hourly limit for our problem. A word check at a zero balance also used
 * one of the day's few unfunded checks (lib/cost/inlineGuard.ts), written just after it: that one
 * comes back too. Admins are never counted, so there is nothing to take for them. Never throws.
 */
export async function giveBackCheck(kind: "photo.check" | "moderation.check", userId: string): Promise<void> {
  try {
    const last = await db.rateEvent.findFirst({ where: { kind, key: userId, createdAt: { gte: new Date(Date.now() - 3600_000) } }, orderBy: { createdAt: "desc" }, select: { id: true, createdAt: true } });
    if (!last) return;
    await db.rateEvent.deleteMany({ where: { id: last.id } });
    if (kind === "moderation.check") {
      const unfunded = await db.rateEvent.findFirst({ where: { kind: "moderation.unfunded", key: userId, createdAt: { gte: last.createdAt } }, orderBy: { createdAt: "desc" }, select: { id: true } });
      if (unfunded) await db.rateEvent.deleteMany({ where: { id: unfunded.id } });
    }
  } catch (err) {
    log.warn("Couldn't give back a check that didn't run", { kind, err: errorMessage(err) });
  }
}

// ---------------------------------------------------------------- in words, for admins

/** What happened, in one line (the email's subject, Site health's reason). */
export const BLOCK_WHAT: Record<AccountBlockReason, string> = {
  key: "Anthropic refused StoryStar's API key",
  permission: "Anthropic says StoryStar's API key isn't allowed to do this",
  credits: "Anthropic says the credit balance is too low",
  spend: "Anthropic's spend limit is reached",
  model: "Anthropic can't find the model StoryStar asks for",
  "on-hold": "Anthropic has put StoryStar's account on hold",
};

/** How to fix it. */
export const BLOCK_FIX: Record<AccountBlockReason, string> = {
  key: "Make a new API key in the Anthropic Console (console.anthropic.com, API keys), then put it in ANTHROPIC_API_KEY in Render (Environment) for the website, and for the worker too if you run two services, and save. Render restarts them with the new key.",
  permission: "In the Anthropic Console, check that this key's workspace may use the Messages API and the model, or make a new API key and put it in ANTHROPIC_API_KEY in Render (Environment).",
  credits: "Add credits in the Anthropic Console (Plans and Billing). Turning on auto reload there keeps it from running out again.",
  spend: "Raise the spend limit in the Anthropic Console (Limits), or wait until it resets (Anthropic's message below may say when).",
  model: "Check STORY_MODEL and VISION_MODEL in Render (Environment) against the models your Anthropic account can use.",
  "on-hold": "Look for an email from Anthropic about your account, and contact Anthropic support from the Console.",
};

/** What stops while it lasts. */
export const BLOCK_AFFECTS = "Photo checks, word checks, new stories, story rewrites and the checks of new pictures stop until it is fixed. Parents see a short note that it isn't working because of a problem on our side and to try again later, and they aren't charged for it. A book being made may stop partway: Try again on it works once this is fixed.";
