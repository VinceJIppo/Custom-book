/**
 * Feedback from the people testing the site. A tester (User.testerAt) has a Send feedback button on
 * every page and is asked a few short questions (./rules.ts); an admin adds what people said some other
 * way, and sorts it all on /admin/feedback. Each keeps a copy of the book or the drawings it is about
 * (./record.ts). Those copies and the screenshots stay on the site and are never emailed, because they show a
 * child's name and face. The words of a problem are emailed to the support inbox (./notify.ts).
 */
import type { Feedback, Order, Prisma, User } from "@prisma/client";
import { userPrefix } from "../accounts/deleteAccount";
import { afterAnswer } from "../afterAnswer";
import { db } from "../db";
import { normalizeEvidencePhoto, PhotoProblem } from "../images/process";
import { errorMessage, log } from "../log";
import { dayIsOver } from "../orders/delivery";
import { isTestOrder } from "../orders/status";
import { HOUR, hit } from "../rateLimit";
import { deviceSummary } from "../siteHealth/describe";
import { getStorage } from "../storage";
import { containsCardNumber, redactSignInLinks } from "../support/service";
import { readOpening } from "../books/opening";
import { storyPagesOf } from "../books/viewTypes";
import { sampleBook } from "../samples";
import { bookEditor } from "../samples/editor";
import { emailProblem } from "./notify";
import { keepRecords } from "./record";
import {
  aboutPage,
  askedAbout,
  FEEDBACK_STATUSES,
  isAbout,
  isKind,
  isStatus,
  keptPath,
  MAX_SCREENSHOTS,
  MESSAGE_MAX,
  NAME_MAX,
  NOTE_MAX,
  QUESTIONS,
  TRAIL_MAX,
  type FeedbackAbout,
  type FeedbackStatus,
  type PageAbout,
  type Question,
  type StoryPageChoice,
  type TrailStep,
} from "./rules";

/** A parcel nobody said has arrived is taken as there this long after its day, since many are a little late. */
const LATE_MS = 3 * 24 * HOUR;

/** One tester can send this many an hour: far more than anyone writes, and few enough to stop a runaway form. */
const MAX_PER_HOUR = 40;

export type FeedbackField = "kind" | "about" | "message" | "photos" | "who";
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

/** Saves the words first, then a copy of what they are about, then the screenshots in the folder of `owner`, so they go when that account does. */
async function save(data: Prisma.FeedbackUncheckedCreateInput, shots: Buffer[], owner: string, also: { personId?: string | null; sampleOf?: string | null } = {}): Promise<{ ok: true; id: string; lost: number }> {
  const { id } = await db.feedback.create({ data: { ...data, appVersion: process.env.RENDER_GIT_COMMIT?.slice(0, 12) ?? null }, select: { id: true } });
  await keepRecords(id, { bookIds: also.sampleOf ? [] : data.bookId ? [data.bookId] : data.orderId ? await booksOf(data.orderId) : [], ...also });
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

/** The books in an order that are still there. */
async function booksOf(orderId: string): Promise<string[]> {
  const order = await db.order.findUnique({ where: { id: orderId }, select: { bookId: true, items: { select: { bookId: true } } } });
  return [...new Set([order?.bookId, ...(order?.items ?? []).map((i) => i.bookId)].filter((x): x is string => !!x))];
}

interface Theirs {
  /** For a sample, the book it was made in, while that is still there. */
  bookId: string | null;
  orderId: string | null;
  personId: string | null;
  sampleOf: string | null;
}
/**
 * Their own book, order or person, or a sample book, which is everyone's to read. For an admin also a sample
 * that isn't published yet. Nothing otherwise: an address can name anybody's.
 */
async function theirs(user: Pick<User, "id" | "email">, about: PageAbout): Promise<Theirs> {
  const userId = user.id;
  const [book, sample, order, person] = await Promise.all([
    about.bookId ? db.book.findFirst({ where: { id: about.bookId, userId: (await bookEditor(user, about.bookId)).id }, select: { id: true } }) : null,
    about.sampleOf ? db.sampleBook.findUnique({ where: { storyId: about.sampleOf }, select: { bookId: true } }) : null,
    about.orderId ? db.order.findFirst({ where: { id: about.orderId, userId }, select: { id: true } }) : null,
    about.personId ? db.childProfile.findFirst({ where: { id: about.personId, userId }, select: { id: true } }) : null,
  ]);
  // What a sample was copied from may be gone since.
  const source = sample && (await db.book.findUnique({ where: { id: sample.bookId }, select: { id: true } }));
  return { bookId: book?.id ?? source?.id ?? null, orderId: order?.id ?? null, personId: person?.id ?? null, sampleOf: !book && sample ? about.sampleOf! : null };
}

/** The book being read in a page's reader: its own id, or "sample-<story>" for a sample book (lib/samples/publish.ts). */
const readerAbout = (ref: string | undefined): PageAbout => (!ref ? {} : ref.startsWith("sample-") ? { sampleOf: ref.slice(7) } : { bookId: ref });

/** The page of the story it is about: the one they picked, or the one they were changing. Null when the book has no such page. */
async function storyPage({ bookId, sampleOf }: Pick<Theirs, "bookId" | "sampleOf">, picked: string | undefined, pageId: string | undefined): Promise<number | null> {
  if (!bookId && !sampleOf) return null;
  if (picked === "0") return 0;
  if (picked === "all") return null;
  const n = /^\d{1,3}$/.test(picked ?? "") ? Number(picked) : null;
  if (sampleOf) return storyPagesOf({ pages: (await sampleBook(sampleOf))?.pages ?? [] }).find((p) => p.number === n)?.number ?? null;
  if (n === null && !pageId) return null;
  const page = await db.page.findFirst({ where: { bookId: bookId!, kind: "story", ...(n === null ? { id: pageId } : { storyNumber: n }) }, select: { storyNumber: true } });
  return page?.storyNumber ?? (n !== null && (await firstPages(bookId!)).some((p) => p.storyNumber === n) ? n : null);
}

/** The pages of a book that has only those painted before it was bought (lib/books/preview.ts). */
async function firstPages(bookId: string): Promise<Array<{ id: string; storyNumber: number; text: string }>> {
  const row = await db.bookPreview.findFirst({ where: { bookId, book: { pages: { none: {} } } }, select: { opening: true } });
  return (readOpening(row?.opening)?.pages ?? []).map((p) => ({ id: "", storyNumber: p.pageNumber, text: p.text }));
}

/** The story's pages for a form to offer, for a book page of theirs whose words are written. */
export async function pagesToPick(user: Pick<User, "id" | "email">, path: string): Promise<{ ref: string; pages: StoryPageChoice[]; page: number | null } | null> {
  const { bookId, pageId } = aboutPage(path);
  if (!bookId) return null;
  const owner = (await bookEditor(user, bookId)).id;
  const own = await db.page.findMany({ where: { bookId, kind: "story", book: { userId: owner } }, orderBy: { index: "asc" }, select: { id: true, storyNumber: true, text: true } });
  const pages = own.length || !(await db.book.count({ where: { id: bookId, userId: owner } })) ? own : await firstPages(bookId);
  // Where one page is changed, that is the one.
  return pages.length ? { ref: bookId, pages: pageChoices(pages), page: pages.find((p) => p.id === pageId)?.storyNumber ?? null } : null;
}
export const pageChoices = (pages: Array<{ storyNumber: number | null; text: string }>): StoryPageChoice[] => pages.flatMap((p) => (p.storyNumber === null ? [] : [{ number: p.storyNumber, words: p.text }]));

/** What happened in their browser before they wrote (components/feedback/trail.ts), as far as it reads right. */
function readTrail(raw: string | undefined): TrailStep[] {
  try {
    const steps = JSON.parse(raw || "[]") as unknown;
    if (!Array.isArray(steps)) return [];
    return steps.slice(-TRAIL_MAX).flatMap((s: Partial<Record<keyof TrailStep, unknown>> | null) => {
      const at = new Date(String(s?.at));
      const path = keptPath(typeof s?.path === "string" ? s.path : undefined);
      const error = typeof s?.error === "string" ? redactSignInLinks(s.error).slice(0, 200) : "";
      return Number.isNaN(at.getTime()) || !(path || error) ? [] : [{ at: at.toISOString(), ...(error ? { error } : { path }) }];
    });
  } catch {
    return [];
  }
}

/** "iPhone Safari, 390 x 844, Bedtime": what they use, how big its window is and how the site looks on it. */
function readDevice(userAgent: string | null | undefined, screen: string | undefined): string {
  const seen = /^(\d{2,5})x(\d{2,5})( app)?( bedtime)?$/.exec(screen ?? "");
  return [deviceSummary(userAgent ?? ""), ...(seen ? [`${seen[1]} x ${seen[2]}`, seen[3] && "from the home screen", seen[4] && "Bedtime"] : [])].filter(Boolean).join(", ");
}

const TOO_MANY = "That's a lot in one hour, and we have it all. Please send the rest a little later.";
const NOT_A_TESTER = "This account isn't testing the site any more, so this wasn't sent. You can still write to us from Contact us.";

/** What a form's own code fills in for them. */
export interface SentWith {
  userAgent?: string | null;
  /** The size of the window and how it looks, like "390x844 bedtime". */
  screen?: string;
  /** TrailStep[] as JSON. */
  trail?: string;
}

export interface SentFeedback extends SentWith {
  user: Pick<User, "id" | "email" | "testerAt">;
  kind: unknown;
  about: unknown;
  message: string;
  path?: string;
  /** The book open in the page's reader, and the page of its story they picked. */
  reading?: string;
  storyPage?: string;
  photos?: Buffer[];
}

/**
 * From the Send feedback button. The page, their book, order or person, and the kind of phone are filled in
 * for them, and a copy is kept of the book or the drawings as they saw them.
 */
export async function sendFeedback(input: SentFeedback): Promise<FeedbackResult> {
  if (!input.user.testerAt) return no(NOT_A_TESTER);
  if (!isKind(input.kind)) return no("Choose what it is.", "kind");
  if (!isAbout(input.about)) return no("Choose what it is about.", "about");
  const message = readMessage(input.message);
  if ("problem" in message) return no(message.problem, "message");
  if (!(await hit("feedback.send", input.user.id, MAX_PER_HOUR, HOUR))) return no(TOO_MANY);
  const read = await readScreenshots(input.photos ?? []);
  if ("problem" in read) return no(read.problem, "photos");
  const path = keptPath(input.path);
  const page = aboutPage(path);
  const about = await theirs(input.user, { ...readerAbout(input.reading), ...page });
  const saved = await save(
    {
      userId: input.user.id,
      kind: input.kind,
      about: input.about,
      source: "button",
      message: message.text,
      path,
      bookId: about.bookId,
      orderId: about.orderId,
      storyPage: await storyPage(about, input.storyPage, page.pageId),
      device: readDevice(input.userAgent, input.screen),
      trail: readTrail(input.trail) as unknown as Prisma.InputJsonValue,
    },
    read.shots,
    input.user.id,
    about,
  );
  if (saved.ok && input.kind === "problem") afterAnswer(() => emailProblem(saved.id));
  return saved;
}

/** Whether to ask this account one of the short questions: testers only, and never one they answered or skipped. */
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
export async function answerQuestion(input: SentWith & { user: Pick<User, "id" | "email" | "testerAt">; question: Question; id: string; skip: boolean; message: string; storyPage?: string }): Promise<FeedbackResult> {
  const { user, question, id } = input;
  const { kind, about, of } = QUESTIONS[question];
  if (!user.testerAt) return no(NOT_A_TESTER);
  const its = await theirs(user, of === "book" ? { bookId: id } : { orderId: id });
  const { bookId, orderId } = its;
  const found = bookId ?? orderId;
  if (!found) return no(`That ${of} isn't here any more.`);
  if (!input.skip) {
    const message = readMessage(input.message);
    if ("problem" in message) return no(message.problem, "message");
    if (!(await hit("feedback.send", user.id, MAX_PER_HOUR, HOUR))) return no(TOO_MANY);
    const saved = await save(
      {
        userId: user.id,
        kind,
        about,
        source: question,
        message: message.text,
        path: `/${of}s/${found}`,
        bookId,
        orderId,
        storyPage: await storyPage(its, input.storyPage, undefined),
        device: readDevice(input.userAgent, input.screen),
        trail: readTrail(input.trail) as unknown as Prisma.InputJsonValue,
      },
      [],
      user.id,
    );
    if (saved.ok && kind === "problem") afterAnswer(() => emailProblem(saved.id));
  }
  const asked = { userId: user.id, about: askedAbout(question, found) };
  await db.askedQuestion.upsert({ where: { userId_about: asked }, create: asked, update: {} });
  return { ok: true, id: found };
}

/** An admin adds what someone said in person or by text. `who`: a name, or the email of their account. */
export async function addFeedback(admin: Pick<User, "id">, input: { who: string; kind: unknown; about: unknown; message: string; photos?: Buffer[] }): Promise<FeedbackResult> {
  const who = input.who.replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
  if (!who) return no("Write who said it.", "who");
  // An address is only kept as the account it belongs to, so it goes when that account does.
  const account = who.includes("@") ? await db.user.findFirst({ where: { email: who.toLowerCase(), deletedAt: null }, select: { id: true } }) : null;
  if (who.includes("@") && !account) return no("No account uses that email. Write their name instead.", "who");
  if (!isKind(input.kind)) return no("Choose what it is.", "kind");
  if (!isAbout(input.about)) return no("Choose what it is about.", "about");
  const message = readMessage(input.message);
  if ("problem" in message) return no(message.problem, "message");
  const read = await readScreenshots(input.photos ?? []);
  if ("problem" in read) return no(read.problem, "photos");
  return save({ userId: account?.id ?? null, saidBy: account ? "" : who, kind: input.kind, about: input.about, source: "admin", message: message.text }, read.shots, account?.id ?? admin.id);
}

/** Everything the admin's pages show of one, with the ones said to be the same. */
const SHOWN = {
  user: { select: { email: true, testerAt: true } },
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

/** What was said, each thing once: what most people raised first, then the newest. `about`: only what is about that. */
export async function feedbackBoard(status: FeedbackStatus | "all", about?: FeedbackAbout): Promise<{ rows: FeedbackWithRepeats[]; counts: Record<FeedbackStatus, number>; total: number }> {
  const every: Prisma.FeedbackWhereInput = { sameAsId: null, ...(about ? { about } : {}) };
  const where: Prisma.FeedbackWhereInput = { ...every, ...(status === "all" ? {} : { status }) };
  const [found, groups] = await Promise.all([
    db.feedback.findMany({ where, include: WITH_REPEATS, orderBy: { createdAt: "desc" }, take: BOARD_LIMIT }),
    db.feedback.groupBy({ by: ["status"], where: every, _count: { _all: true } }),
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

/** The copies kept with one, the oldest first. */
export const recordsOf = (feedbackId: string) => db.feedbackRecord.findMany({ where: { feedbackId }, orderBy: { createdAt: "asc" } });

/** The books it could be about, for one an admin added from someone with an account. */
export async function booksToPick(f: Pick<Feedback, "source" | "userId">): Promise<Array<{ id: string; title: string | null }>> {
  if (f.source !== "admin" || !f.userId) return [];
  return db.book.findMany({ where: { userId: f.userId, status: { notIn: ["draft", "unpaid"] } }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, title: true } });
}

/** Says which of their books something an admin added is about ("" for none), and keeps a copy of it as it is now in place of any other. */
export async function giveBook(id: string, bookId: string): Promise<FeedbackResult> {
  const f = await db.feedback.findUnique({ where: { id } });
  if (!f) return no("That feedback isn't here any more.");
  if (f.source !== "admin" || (f.bookId ?? "") === bookId) return { ok: true, id };
  if (bookId && !(await booksToPick(f)).some((b) => b.id === bookId)) return no("Saved, but that book isn't in their list any more. Pick another.");
  // Of two presses at once, one keeps the copy.
  const mine = await db.$transaction(async (tx) => {
    const { count } = await tx.feedback.updateMany({ where: { id, bookId: f.bookId }, data: { bookId: bookId || null } });
    if (count) await tx.feedbackRecord.deleteMany({ where: { feedbackId: id } });
    return count > 0;
  });
  if (mine && bookId) await keepRecords(id, { bookIds: [bookId], picked: true });
  return { ok: true, id };
}

/**
 * Sorts one: what it is and is about, what is done with it, a private note, and which other one says the
 * same. One put with another is counted there and takes its status, along with any put with it before. When
 * that other one is gone, the rest is saved all the same: a note may have taken a while to write. Whoever was
 * told it is fixed can be told again after it turned out not to be.
 */
export async function sortFeedback(id: string, input: { kind?: unknown; about?: unknown; status?: unknown; adminNote?: string; sameAsId?: string }): Promise<FeedbackResult> {
  const note = input.adminNote?.trim().slice(0, NOTE_MAX);
  const as = (status: string) => ({ status, ...(status === "fixed" ? {} : { fixedToldAt: null, fixedNote: "" }) });
  return db.$transaction(async (tx) => {
    const f = await tx.feedback.findUnique({ where: { id }, select: { id: true, sameAsId: true } });
    if (!f) return no("That feedback isn't here any more.");
    const own: Prisma.FeedbackUncheckedUpdateInput = { ...(isKind(input.kind) ? { kind: input.kind } : {}), ...(isAbout(input.about) ? { about: input.about } : {}), ...(note === undefined ? {} : { adminNote: note }) };
    const leadId = input.sameAsId === undefined ? f.sameAsId : input.sameAsId || null;
    if (leadId) {
      const lead = leadId === id ? null : await tx.feedback.findUnique({ where: { id: leadId }, select: { status: true, sameAsId: true } });
      if (!lead || lead.sameAsId) {
        const status = !f.sameAsId && isStatus(input.status) ? as(input.status) : {};
        await tx.feedback.update({ where: { id }, data: { ...own, ...status } });
        await tx.feedback.updateMany({ where: { sameAsId: id }, data: status });
        return no("The rest is saved, but the one you picked under Same as isn't in the list any more. Pick another.");
      }
      await tx.feedback.updateMany({ where: { sameAsId: id }, data: { sameAsId: leadId, ...as(lead.status) } });
      await tx.feedback.update({ where: { id }, data: { ...own, sameAsId: leadId, ...as(lead.status) } });
      return { ok: true, id } as const;
    }
    const status = isStatus(input.status) ? as(input.status) : {};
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
