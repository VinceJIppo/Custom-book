/**
 * Feedback from the people testing the site (lib/feedback/service.ts): what it can be about, what is
 * done with it, and the short questions testers are asked. No server code here, so the browser's
 * forms use it too.
 */
import { hideGiftKey } from "../books/giftLink";

export const FEEDBACK_KINDS = ["problem", "confusing", "idea", "loved"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const KIND_LABELS: Record<FeedbackKind, string> = { problem: "Problem", confusing: "Confusing", idea: "Idea", loved: "Loved it" };
export const isKind = (v: unknown): v is FeedbackKind => (FEEDBACK_KINDS as readonly unknown[]).includes(v);

/** Which part of StoryStar it is about, so what is said about the stories and the pictures can be read on its own. */
export const FEEDBACK_ABOUT = ["story", "pictures", "site", "print"] as const;
export type FeedbackAbout = (typeof FEEDBACK_ABOUT)[number];
export const ABOUT_LABELS: Record<FeedbackAbout, string> = { story: "The story", pictures: "The pictures", site: "The website", print: "The printed book" };
export const isAbout = (v: unknown): v is FeedbackAbout => (FEEDBACK_ABOUT as readonly unknown[]).includes(v);

/** A page of a story as a form offers it: its number, 0 for the cover, and how its words begin. */
export interface StoryPageChoice {
  number: number;
  words: string;
}
export const pageLabel = (n: number) => (n === 0 ? "The cover" : `Page ${n}`);

/** Something that happened in the tester's browser before they wrote: a page they opened, or an error there. */
export interface TrailStep {
  at: string;
  path?: string;
  error?: string;
}
/** How many of those are kept. */
export const TRAIL_MAX = 15;

export const FEEDBACK_STATUSES = ["new", "planned", "fixed", "not_now"] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];
export const STATUS_LABELS: Record<FeedbackStatus, string> = { new: "New", planned: "Planned", fixed: "Fixed", not_now: "Not now" };
export const isStatus = (v: unknown): v is FeedbackStatus => (FEEDBACK_STATUSES as readonly unknown[]).includes(v);

export const MESSAGE_MAX = 2000;
export const NOTE_MAX = 2000;
/** What an admin adds to the email that says it is fixed. */
export const FIXED_NOTE_MAX = 300;
export const NAME_MAX = 80;
export const MAX_SCREENSHOTS = 3;

/** The short questions. Each can be skipped, and is never asked twice (askedAbout). `of`: what it is asked about. */
export const QUESTIONS = {
  /** While they read the story, and again while its pictures are painted: once for each book. */
  story: { ask: "Did any page not make sense?", hint: "Tell us which page, and what was odd about it.", kind: "confusing", about: "story", of: "book" },
  /** Under the finished book: once for each book. */
  pictures: { ask: "Does anything look wrong in the pictures?", hint: "Someone who doesn't look like themselves, or a picture that doesn't match its words.", kind: "problem", about: "pictures", of: "book" },
  /** On their first order's page: once for each tester, as the next order tells us less. */
  order: { ask: "Where did you get stuck or have to guess?", hint: "Anything from choosing a story to paying. Small things count.", kind: "confusing", about: "site", of: "order" },
  /** On the order's page once it has arrived: once for each order. */
  arrived: { ask: "What did your child do when you read it?", hint: "What they said, where they laughed or when they lost interest.", kind: "loved", about: "story", of: "order" },
} as const satisfies Record<string, { ask: string; hint: string; kind: FeedbackKind; about: FeedbackAbout; of: "book" | "order" }>;
export type Question = keyof typeof QUESTIONS;
export const isQuestion = (v: unknown): v is Question => typeof v === "string" && Object.hasOwn(QUESTIONS, v);

/** What an answered or skipped question is remembered by (AskedQuestion.about). `id`: the book or the order it is about. */
export const askedAbout = (q: Question, id: string) => (q === "order" ? "order" : `${q}:${id}`);

/** How it reached us, for the admin's page. */
export const sourceLabel = (source: string) => (isQuestion(source) ? `Asked: ${QUESTIONS[source].ask}` : source === "admin" ? "Added by an admin" : "Send feedback button");

/** What a page is about, from its address. Whether it is theirs is checked before it is kept. */
export interface PageAbout {
  bookId?: string;
  /** One page of that book, on the page where it is changed. */
  pageId?: string;
  orderId?: string;
  /** A child, a grown-up or a pet. */
  personId?: string;
  /** The story whose sample book it is. */
  sampleOf?: string;
}
export function aboutPage(path: string): PageAbout {
  const id = /^\/(books|orders|children|people|pets)\/([a-z0-9]{20,40})(?:\/(?:pages\/([a-z0-9]{20,40}))?|$)/.exec(path);
  if (id?.[1] === "books") return { bookId: id[2], ...(id[3] ? { pageId: id[3] } : {}) };
  if (id) return id[1] === "orders" ? { orderId: id[2] } : { personId: id[2] };
  const printed = /^\/print\/([a-z0-9]{20,40})$/.exec(path);
  if (printed) return { bookId: printed[1] };
  const sample = /^\/examples\/([a-z0-9-]{1,80})$/.exec(path);
  return sample ? { sampleOf: sample[1] } : {};
}

/** What someone on this page is most likely writing about. Null where it could be more than one thing, so the form asks. */
export const likelyAbout = (path: string): FeedbackAbout | null => (Object.keys(aboutPage(path)).length ? null : "site");

/** A page's address on this site as it may be kept: no question mark onwards, and a gift's key left out. */
export const keptPath = (raw: string | undefined) => (raw?.startsWith("/") && !raw.startsWith("//") ? hideGiftKey(raw.split(/[?#]/)[0]).slice(0, 200) : "");

const PAGES: ReadonlyArray<[RegExp, string]> = [
  [/^\/$/, "Bookshelf"],
  [/^\/books\/new/, "Making a new book"],
  [/^\/books\/[^/]+\/order/, "Checkout"],
  [/^\/books\/[^/]+\/gift/, "Sending a gift link"],
  [/^\/books\/[^/]+\/print/, "Print files"],
  [/^\/print\//, "Print layout preview"],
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

/** Which part of StoryStar it is about, and which page of the story: "The pictures, page 4". */
export const aboutOf = (f: { about: string; storyPage: number | null }) => [ABOUT_LABELS[f.about as FeedbackAbout] ?? f.about, f.storyPage !== null && pageLabel(f.storyPage).toLowerCase()].filter(Boolean).join(", ");

/** Where they were, in a few words: the page, and the book or order it was about. */
export const whereOf = (f: { path: string; book: { title: string | null } | null; order: { bookTitle: string } | null }) => [f.path && pageName(f.path), f.book?.title || f.order?.bookTitle].filter(Boolean).join(": ");

/** The page of the story in view: its number, 0 for the cover, both when two lie open, or null when it is none of them. */
export type StoryPageInView = number | [number, number] | null;

/** The start of what was said, on one line. */
export function gist(message: string, max: number): string {
  const line = message.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 3).trimEnd()}...` : line;
}
