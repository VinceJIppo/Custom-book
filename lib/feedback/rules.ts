/**
 * Feedback from the people testing the site (lib/feedback/service.ts): what it can be about, what is
 * done with it, and the three short questions testers are asked. No server code here, so the browser's
 * forms use it too.
 */

export const FEEDBACK_KINDS = ["problem", "confusing", "idea", "loved"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const KIND_LABELS: Record<FeedbackKind, string> = { problem: "Problem", confusing: "Confusing", idea: "Idea", loved: "Loved it" };
export const isKind = (v: unknown): v is FeedbackKind => (FEEDBACK_KINDS as readonly unknown[]).includes(v);

export const FEEDBACK_STATUSES = ["new", "planned", "fixed", "not_now"] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];
export const STATUS_LABELS: Record<FeedbackStatus, string> = { new: "New", planned: "Planned", fixed: "Fixed", not_now: "Not now" };
export const isStatus = (v: unknown): v is FeedbackStatus => (FEEDBACK_STATUSES as readonly unknown[]).includes(v);

export const MESSAGE_MAX = 2000;
export const NOTE_MAX = 2000;
export const NAME_MAX = 80;
export const MAX_SCREENSHOTS = 3;

/** The three short questions. Each can be skipped, and is never asked twice (askedAbout). */
export const QUESTIONS = {
  /** While they read the story, and again while its pictures are painted: once for each book. */
  story: { ask: "Did any page not make sense?", hint: "Tell us which page, and what was odd about it.", kind: "confusing" },
  /** On their first order's page: once for each tester, as the next order tells us less. */
  order: { ask: "Where did you get stuck or have to guess?", hint: "Anything from choosing a story to paying. Small things count.", kind: "confusing" },
  /** On the order's page once it has arrived: once for each order. */
  arrived: { ask: "What did your child do when you read it?", hint: "What they said, where they laughed or when they lost interest.", kind: "loved" },
} as const satisfies Record<string, { ask: string; hint: string; kind: FeedbackKind }>;
export type Question = keyof typeof QUESTIONS;
export const isQuestion = (v: unknown): v is Question => typeof v === "string" && Object.hasOwn(QUESTIONS, v);

/** What an answered or skipped question is remembered by (AskedQuestion.about). `id`: the book or the order it is about. */
export const askedAbout = (q: Question, id: string) => (q === "order" ? "order" : `${q}:${id}`);

/** How it reached us, for the admin's page. */
export const sourceLabel = (source: string) => (isQuestion(source) ? `Asked: ${QUESTIONS[source].ask}` : source === "admin" ? "Added by an admin" : "Send feedback button");

/** The book or the order a page is about, from its address. Whether it is theirs is checked before it is kept. */
export function aboutPage(path: string): { bookId?: string; orderId?: string } {
  const id = /^\/(books|orders)\/([a-z0-9]{20,40})(?:\/|$)/.exec(path);
  return !id ? {} : id[1] === "books" ? { bookId: id[2] } : { orderId: id[2] };
}

const PAGES: ReadonlyArray<[RegExp, string]> = [
  [/^\/$/, "Bookshelf"],
  [/^\/books\/new/, "Making a new book"],
  [/^\/books\/[^/]+\/order/, "Checkout"],
  [/^\/books\/[^/]+\/gift/, "Sending a gift link"],
  [/^\/books\/[^/]+\/print/, "Print files"],
  [/^\/books\/[^/]+\/(edit|pages)/, "Changing a book"],
  [/^\/books\/[^/]+/, "A book"],
  [/^\/orders\/[^/]+\/gift/, "Sending a gift link"],
  [/^\/orders\/[^/]+/, "An order"],
  [/^\/orders/, "Orders"],
  [/^\/(cart|checkout)/, "Cart and checkout"],
  [/^\/people/, "Adding family members"],
  [/^\/family\/photos/, "Adding family from photos"],
  [/^\/(children|pets|family)/, "Family and characters"],
  [/^\/gift\//, "Opening a gift"],
  [/^\/(examples|samples)/, "Sample books"],
  [/^\/coupon/, "A coupon"],
  [/^\/contact/, "Contact us"],
  [/^\/account/, "Account"],
  [/^\/(admin|themes)/, "Admin"],
];
/** A page's address in plain words, or the address itself. */
export const pageName = (path: string) => PAGES.find(([at]) => at.test(path))?.[1] ?? path;

/** The start of what was said, on one line. */
export function gist(message: string, max: number): string {
  const line = message.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 3).trimEnd()}...` : line;
}
