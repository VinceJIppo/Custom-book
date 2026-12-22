/**
 * Time limits for work a visitor waits for: a photo check, a word check, a page rewrite. Without
 * them a slow AI service kept the button spinning until the site's front door gave up (about 2
 * minutes) and showed an error that wrongly said nothing had changed, while the work went on,
 * finished and was charged, so parents tried again and paid twice.
 *
 * - whileVisitorWaits: AI calls made inside it get a shorter time limit and fewer tries
 *   (lib/providers/anthropic/client.ts). Story writing in the background keeps its own.
 * - answerWithin: a paid action answers within ACTION_LIMIT_MS. If the work isn't done by then the
 *   visitor is told it is taking longer, and the work finishes on its own: it is saved and charged
 *   once, and while it runs the account's one-at-a-time guards turn away a second try.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { errorMessage, log } from "./log";

export interface VisitorCallLimits {
  /** How long one AI request may take to start answering (the answer then streams in). */
  timeoutMs: number;
  /** Tries again after a failed request (a timeout included). */
  maxRetries: number;
  /** Tries in all when an answer comes back unusable (lib/providers/anthropic/client.ts ClaudeJson). */
  maxAttempts: number;
}

export const VISITOR_CALL: VisitorCallLimits = { timeoutMs: 45_000, maxRetries: 1, maxAttempts: 2 };

const scope = new AsyncLocalStorage<VisitorCallLimits>();

/** Runs `fn` as work a visitor waits for: the AI calls inside it get `limits`. */
export function whileVisitorWaits<T>(fn: () => Promise<T>, limits: VisitorCallLimits = VISITOR_CALL): Promise<T> {
  return scope.run(limits, fn);
}

/** The limits for an AI call made now: set inside whileVisitorWaits, else undefined (background work). */
export function visitorCallLimits(): VisitorCallLimits | undefined {
  return scope.getStore();
}

/** How long a paid action may keep a visitor waiting: well before the site's front door (Cloudflare) gives up on the request. */
export const ACTION_LIMIT_MS = 90_000;

/** What a visitor sees when that time is up. The work may still finish, so they check before trying again. */
export const TAKING_LONGER = "This is taking longer than usual. It may still finish, so reload the page in a minute to check before you try again.";

const LATE = Symbol("late");

/**
 * Runs `work` (as work a visitor waits for) and answers with its result, or with `late` once `ms`
 * have passed. Late work carries on: whatever it saves and charges happens once, as it would
 * have, and how it ended is logged. An error before then is thrown as usual.
 */
export async function answerWithin<T>(label: string, work: () => Promise<T>, late: T, ms = ACTION_LIMIT_MS): Promise<T> {
  const started = Date.now();
  const running = whileVisitorWaits(work);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLate = new Promise<typeof LATE>((resolve) => {
    timer = setTimeout(() => resolve(LATE), Math.max(0, ms));
  });
  try {
    const first = await Promise.race([running, tooLate]);
    if (first !== LATE) return first as T;
  } finally {
    clearTimeout(timer);
  }
  log.warn(`${label} took longer than the visitor can wait; told them, and it carries on`, { ms: Date.now() - started });
  running.then(
    () => log.info(`${label} finished after the visitor was told it was taking longer`, { ms: Date.now() - started }),
    (err) => log.warn(`${label} failed after the visitor was told it was taking longer`, { ms: Date.now() - started, err: errorMessage(err) }),
  );
  return late;
}
