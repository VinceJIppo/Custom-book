/**
 * Feedback from the people testing the site. A tester (User.testerAt) has a Send feedback button on
 * every page and is asked three short questions (./rules.ts); an admin adds what people said some other
 * way, and sorts it all on /admin/feedback. It stays on the site, and is never emailed, because a
 * screenshot can show a child's name and face.
 */
import type { Feedback, Order, Prisma, User } from "@prisma/client";
import { userPrefix } from "../accounts/deleteAccount";
import { db } from "../db";
import { normalizeEvidencePhoto, PhotoProblem } from "../images/process";
import { hideGiftKey } from "../books/giftLink";
import { errorMessage, log } from "../log";
import { dayIsOver } from "../orders/delivery";
import { isTestOrder } from "../orders/status";
import { HOUR, hit } from "../rateLimit";
import { deviceSummary } from "../siteHealth/describe";
import { getStorage } from "../storage";
import { containsCardNumber, redactSignInLinks } from "../support/service";
import { aboutPage, askedAbout, FEEDBACK_STATUSES, isKind, isStatus, MAX_SCREENSHOTS, MESSAGE_MAX, NAME_MAX, NOTE_MAX, QUESTIONS, type FeedbackKind, type FeedbackStatus, type Question } from "./rules";

/** A parcel nobody said has arrived is taken as there this long after its day, since many are a little late. */
const LATE_MS = 3 * 24 * HOUR;

/** One tester can send this many an hour: far more than anyone writes, and few enough to stop a runaway form. */
const MAX_PER_HOUR = 40;

export type FeedbackField = "kind" | "message" | "photos" | "who";
/** `lost`: screenshots that couldn't be stored. The words are saved all the same. */
export type FeedbackResult = { ok: true; id: string; lost?: number } | { ok: false; message: string; field?: FeedbackField };

const no = (message: string, field?: FeedbackField): FeedbackResult => ({ ok: false, message, field });

/** What was typed, ready to keep, or what is wrong with it. */
function readMessage(raw: string): { text: string } | { problem: string } {
  const text = redactSignInLinks(raw.replace(/\r\n/g, "\n").trim());
  if (!text) return { problem: "Write a few words first." };
  if (text.length > MESSAGE_MAX) return { problem: `Please keep it under ${MESSAGE_MAX} characters.` };
  if (containsCardNumber(text)) return { problem: "That looks like a card number. Please take it out: we never need one." };
  return { text };
}

/** The screenshots as they are kept: upright JPEGs with nothing hidden in them (no place, no camera). */
async function readScreenshots(files: Buffer[]): Promise<{ shots: Buffer[] } | { problem: string }> {
  const sent = files.filter((f) => f.length > 0);
  if (sent.length > MAX_SCREENSHOTS) return { problem: `Please choose up to ${MAX_SCREENSHOTS} pictures.` };
  const shots: Buffer[] = [];
  for (const f of sent) {
    try {
      shots.push((await normalizeEvidencePhoto(f, { keepTall: true })).data);
    } catch (err) {
      return { problem: err instanceof PhotoProblem ? err.message : "One of the pictures couldn't be read. Please try a different one." };
    }
  }
  return { shots };
}

/** Saves the words first, then the screenshots in the folder of `owner`, so they go when that account does. */
async function save(data: Prisma.FeedbackUncheckedCreateInput, shots: Buffer[], owner: string): Promise<{ ok: true; id: string; lost: number }> {
  const { id } = await db.feedback.create({ data: { ...data, appVersion: process.env.RENDER_GIT_COMMIT?.slice(0, 12) ?? null }, select: { id: true } });
  const keys: string[] = [];
  for (const [i, shot] of shots.entries()) {
    const key = `${userPrefix(owner)}feedback/${id}/${i + 1}.jpg`;
    try {
      await getStorage().put(key, shot, "image/jpeg");
      keys.push(key);
    } catch (err) {
      log.error("A feedback screenshot could not be stored", { feedbackId: id, err: errorMessage(err) });
    }
  }
  if (keys.length) await db.feedback.update({ where: { id }, data: { photoKeys: keys } });
  return { ok: true, id, lost: shots.length - keys.length };
}

/** Their own book and order, or nothing: an address can name anybody's. */
async function theirs(userId: string, about: { bookId?: string; orderId?: string }): Promise<{ bookId: string | null; orderId: string | null }> {
  const [book, order] = await Promise.all([
    about.bookId ? db.book.findFirst({ where: { id: about.bookId, userId }, select: { id: true } }) : null,
    about.orderId ? db.order.findFirst({ where: { id: about.orderId, userId }, select: { id: true } }) : null,
  ]);
  return { bookId: book?.id ?? null, orderId: order?.id ?? null };
}

/** A page's address on this site as it may be kept: no question mark onwards, and a gift's key left out. */
const readPath = (raw: string | undefined) => (raw?.startsWith("/") && !raw.startsWith("//") ? hideGiftKey(raw.split(/[?#]/)[0]).slice(0, 200) : "");

const TOO_MANY = "That's a lot in one hour, and we have it all. Please send the rest a little later.";
const NOT_A_TESTER = "This account isn't testing the site any more, so this wasn't sent. You can still write to us from Contact us.";

export interface SentFeedback {
  user: Pick<User, "id" | "testerAt">;
  kind: unknown;
  message: string;
  path?: string;
  userAgent?: string | null;
  photos?: Buffer[];
}

/** From the Send feedback button. The page, their book or order, and the kind of phone are filled in for them. */
export async function sendFeedback(input: SentFeedback): Promise<FeedbackResult> {
  if (!input.user.testerAt) return no(NOT_A_TESTER);
  if (!isKind(input.kind)) return no("Choose what it is.", "kind");
  const message = readMessage(input.message);
  if ("problem" in message) return no(message.problem, "message");
  if (!(await hit("feedback.send", input.user.id, MAX_PER_HOUR, HOUR))) return no(TOO_MANY);
  const read = await readScreenshots(input.photos ?? []);
  if ("problem" in read) return no(read.problem, "photos");
  const path = readPath(input.path);
  const about = await theirs(input.user.id, aboutPage(path));
  return save({ userId: input.user.id, kind: input.kind, source: "button", message: message.text, path, ...about, device: deviceSummary(input.userAgent ?? "") }, read.shots, input.user.id);
}

/** Whether to ask this account one of the three questions: testers only, and never one they answered or skipped. */
export async function shouldAsk(user: Pick<User, "id" | "testerAt">, question: Question, id: string): Promise<boolean> {
  if (!user.testerAt) return false;
  return !(await db.askedQuestion.findUnique({ where: { userId_about: { userId: user.id, about: askedAbout(question, id) } }, select: { id: true } }));
}

/** The question to ask on an order's page, if any: how reading it went once it has arrived, or else how ordering went. */
export async function questionForOrder(user: Pick<User, "id" | "testerAt">, order: Pick<Order, "id" | "userId" | "provider" | "status" | "paidAt" | "estimatedArrival">): Promise<Question | null> {
  if (!user.testerAt || order.userId !== user.id || !order.paidAt) return null;
  // Some carriers never say a parcel arrived. Nothing arrives from a test order.
  const arrived = order.status === "delivered" || (order.status === "shipped" && !!order.estimatedArrival && dayIsOver(order.estimatedArrival, new Date(Date.now() - LATE_MS)));
  if (arrived && !isTestOrder(order) && (await shouldAsk(user, "arrived", order.id))) return "arrived";
  return (await shouldAsk(user, "order", order.id)) ? "order" : null;
}

/** An answer to one of the questions, or `skip`. Either way it isn't asked again. `id`: the book or the order it is about. */
export async function answerQuestion(input: { user: Pick<User, "id" | "testerAt">; question: Question; id: string; skip: boolean; message: string; userAgent?: string | null }): Promise<FeedbackResult> {
  const { user, question, id } = input;
  if (!user.testerAt) return no(NOT_A_TESTER);
  const about = await theirs(user.id, question === "story" ? { bookId: id } : { orderId: id });
  const found = about.bookId ?? about.orderId;
  if (!found) return no(question === "story" ? "That book isn't here any more." : "That order isn't here any more.");
  if (!input.skip) {
    const message = readMessage(input.message);
    if ("problem" in message) return no(message.problem, "message");
    if (!(await hit("feedback.send", user.id, MAX_PER_HOUR, HOUR))) return no(TOO_MANY);
    await save(
      { userId: user.id, kind: QUESTIONS[question].kind, source: question, message: message.text, path: question === "story" ? `/books/${found}` : `/orders/${found}`, ...about, device: deviceSummary(input.userAgent ?? "") },
      [],
      user.id,
    );
  }
  const asked = { userId: user.id, about: askedAbout(question, found) };
  await db.askedQuestion.upsert({ where: { userId_about: asked }, create: asked, update: {} });
  return { ok: true, id: found };
}

/** An admin adds what someone said in person or by text. `who`: a name, or the email of their account. */
export async function addFeedback(admin: Pick<User, "id">, input: { who: string; kind: unknown; message: string; photos?: Buffer[] }): Promise<FeedbackResult> {
  const who = input.who.replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
  if (!who) return no("Write who said it.", "who");
  // An address is only kept as the account it belongs to, so it goes when that account does.
  const account = who.includes("@") ? await db.user.findFirst({ where: { email: who.toLowerCase(), deletedAt: null }, select: { id: true } }) : null;
  if (who.includes("@") && !account) return no("No account uses that email. Write their name instead.", "who");
  if (!isKind(input.kind)) return no("Choose what it is.", "kind");
  const message = readMessage(input.message);
  if ("problem" in message) return no(message.problem, "message");
  const read = await readScreenshots(input.photos ?? []);
  if ("problem" in read) return no(read.problem, "photos");
  return save({ userId: account?.id ?? null, saidBy: account ? "" : who, kind: input.kind, source: "admin", message: message.text }, read.shots, account?.id ?? admin.id);
}

/** Everything the admin's pages show of one, with the ones said to be the same. */
const SHOWN = {
  user: { select: { email: true } },
  book: { select: { id: true, title: true } },
  order: { select: { id: true, bookTitle: true } },
} satisfies Prisma.FeedbackInclude;
const WITH_REPEATS = { ...SHOWN, repeats: { include: SHOWN, orderBy: { createdAt: "asc" } } } satisfies Prisma.FeedbackInclude;
export type ShownFeedback = Prisma.FeedbackGetPayload<{ include: typeof SHOWN }>;
export type FeedbackWithRepeats = Prisma.FeedbackGetPayload<{ include: typeof WITH_REPEATS }>;

/** One person, however often they said it. A name typed twice is the same person. */
const person = (f: Pick<Feedback, "id" | "userId" | "saidBy">) => f.userId ?? (f.saidBy ? `name:${f.saidBy.toLowerCase()}` : `one:${f.id}`);
/** How many different people raised it. */
export const peopleWho = (f: FeedbackWithRepeats) => new Set([f, ...f.repeats].map(person)).size;

/** The admin's list reads this many at most; past it, the page says so. */
export const BOARD_LIMIT = 500;

/** What was said, each thing once: what most people raised first, then the newest. */
export async function feedbackBoard(status: FeedbackStatus | "all"): Promise<{ rows: FeedbackWithRepeats[]; counts: Record<FeedbackStatus, number>; total: number }> {
  const where: Prisma.FeedbackWhereInput = { sameAsId: null, ...(status === "all" ? {} : { status }) };
  const [found, groups] = await Promise.all([
    db.feedback.findMany({ where, include: WITH_REPEATS, orderBy: { createdAt: "desc" }, take: BOARD_LIMIT }),
    db.feedback.groupBy({ by: ["status"], where: { sameAsId: null }, _count: { _all: true } }),
  ]);
  const counts = Object.fromEntries(FEEDBACK_STATUSES.map((s) => [s, groups.find((g) => g.status === s)?._count._all ?? 0])) as Record<FeedbackStatus, number>;
  const total = status === "all" ? groups.reduce((n, g) => n + g._count._all, 0) : counts[status];
  // A stable sort: the newest stays first among those raised by as many people.
  return { rows: found.sort((a, b) => peopleWho(b) - peopleWho(a)), counts, total };
}

export const getFeedback = (id: string): Promise<FeedbackWithRepeats | null> => db.feedback.findUnique({ where: { id }, include: WITH_REPEATS });

/** The others it could be the same as: every one that stands on its own, newest first. */
export async function couldBeSame(id: string): Promise<Array<{ id: string; message: string; status: string }>> {
  return db.feedback.findMany({ where: { sameAsId: null, id: { not: id } }, orderBy: { createdAt: "desc" }, take: BOARD_LIMIT, select: { id: true, message: true, status: true } });
}

export const screenshotUrls = (f: Pick<Feedback, "photoKeys">): Promise<string[]> => Promise.all(((f.photoKeys as string[]) ?? []).map((k) => getStorage().signedUrl(k, 3600)));

/**
 * Sorts one: what it is, what is done with it, a private note, and which other one says the same. One
 * put with another is counted there and takes its status, along with any put with it before.
 */
export async function sortFeedback(id: string, input: { kind?: unknown; status?: unknown; adminNote?: string; sameAsId?: string }): Promise<FeedbackResult> {
  const note = input.adminNote?.trim().slice(0, NOTE_MAX);
  return db.$transaction(async (tx) => {
    const f = await tx.feedback.findUnique({ where: { id }, select: { id: true, sameAsId: true } });
    if (!f) return no("That feedback isn't here any more.");
    const own: Prisma.FeedbackUncheckedUpdateInput = { ...(isKind(input.kind) ? { kind: input.kind as FeedbackKind } : {}), ...(note === undefined ? {} : { adminNote: note }) };
    const leadId = input.sameAsId === undefined ? f.sameAsId : input.sameAsId || null;
    if (leadId) {
      const lead = leadId === id ? null : await tx.feedback.findUnique({ where: { id: leadId }, select: { status: true, sameAsId: true } });
      if (!lead || lead.sameAsId) return no("The one you picked isn't in the list any more. Pick another.");
      await tx.feedback.updateMany({ where: { sameAsId: id }, data: { sameAsId: leadId, status: lead.status } });
      await tx.feedback.update({ where: { id }, data: { ...own, sameAsId: leadId, status: lead.status } });
      return { ok: true, id } as const;
    }
    const status = isStatus(input.status) ? { status: input.status } : {};
    await tx.feedback.update({ where: { id }, data: { ...own, ...status, sameAsId: null } });
    await tx.feedback.updateMany({ where: { sameAsId: id }, data: status });
    return { ok: true, id } as const;
  });
}

/** Deletes one for good, with its screenshots. The ones put with it stand on their own again. */
export async function deleteFeedback(id: string): Promise<boolean> {
  const f = await db.feedback.findUnique({ where: { id }, select: { photoKeys: true } });
  if (!f) return false;
  for (const key of (f.photoKeys as string[]) ?? []) await getStorage().delete(key);
  await db.feedback.deleteMany({ where: { id } });
  return true;
}
