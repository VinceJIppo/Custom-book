/**
 * What some feedback is about, copied as it was when it was sent: a book with its words, the choices it was
 * made from, the plan, the checks and every step of making it, or a person with their drawings. The book
 * itself moves on (its words are edited, its pictures painted again, its old steps emptied by
 * lib/jobs/housekeeping.ts), so without a copy nobody could tell later what a tester saw, or why it came out
 * that way. An admin reads it on /admin/feedback (lib/feedback/making.ts puts it in words).
 *
 * A copy holds what the book holds: a child's name, age and looks, never their photos. It is deleted with
 * the book or the person (FeedbackRecord in the schema).
 */
import type { GenerationJob, Prisma } from "@prisma/client";
import { openingBook, openingPage, readOpening } from "../books/opening";
import { pageOf, type PreviewPicture } from "../books/preview";
import { buildBookView } from "../books/view";
import type { BookView, PageView } from "../books/viewTypes";
import { db } from "../db";
import type { RecordedUsage } from "../jobs/queue";
import { SAMPLES_EMAIL } from "../samples/account";
import { storyOf } from "../samples";
import { screenUrl } from "../images/screen";
import { getStorage } from "../storage";
import { errorMessage, log } from "../log";

/** The jobs that make a book or a character, in plain words. The rest (looking after an order, cleaning up) say nothing about how it came out. */
export const STEP_NAMES: Record<string, string> = {
  "preview.words": "Wrote the title and first pages, before it was bought",
  "preview.picture": "Painted a picture of the first pages, before it was bought",
  "book.outline": "Planned the story",
  "book.pages": "Wrote the words and edited them",
  "page.revise": "Rewrote words when asked",
  "book.artdirect": "Planned the pictures",
  "book.set": "Drew the places, clothes and characters the pages copy",
  "book.batch": "Sent the pictures to the overnight queue",
  "book.batch.poll": "Looked for the overnight pictures",
  "book.cover": "Painted the cover",
  "page.illustrate": "Painted the picture",
  "page.edit": "Changed the picture",
  "book.check": "Compared all the pictures",
  "book.export": "Made the print files",
  "export.validate": "Had the print files checked",
  "character.sheet": "Drew the character",
  "character.bible": "Described the drawing",
};
const MAKING = { type: { in: Object.keys(STEP_NAMES) } };

/** One step of making it. */
export interface RecordStep {
  type: string;
  /** The story page it was for, 0 for the cover, null for the whole book. */
  page: number | null;
  status: string;
  at: string;
  /** From its start to its end. */
  seconds: number | null;
  tries: number;
  model?: string;
  /** Pictures drawn, over all its tries. */
  draws?: number;
  /** The version of StoryStar that did it. */
  site?: string;
  /** What was asked for: a tester's own note, or what a check wanted fixed. */
  asked?: string;
  error?: string;
  /** What it made was thrown away because the old picture was better, or it changed nothing. */
  outcome?: "kept" | "unchanged";
  /** How often it was done in a row, for looking in on the overnight pictures. */
  times?: number;
  /** The set of drawings it was for. */
  drawing?: string;
}

/** The page as it was before one change, and what changed it. */
export interface RecordChange {
  at: string;
  /** Its number, which "Restored version 2" goes by. */
  version: number;
  note: string;
  words: string;
  picture: string | null;
}

export interface RecordPage {
  kind: string;
  number: number | null;
  /** The number it was written as, when it has been moved since. */
  wasNumber?: number;
  words: string;
  layout: string;
  picture: string | null;
  status: string;
  /** 0 to 1, from the picture check: the lower of how well it looks like the drawings and how well it shows the words. */
  score: number | null;
  issues: string[];
  /** The picture's plan (Scene in lib/schemas/story.ts). */
  scene: unknown;
  changes: RecordChange[];
}

export interface BookRecord {
  kind: "book";
  at: string;
  /** One of our own sample books. */
  sample: boolean;
  /** An admin picked the book later, so it is as it was then and not when it was said. */
  picked?: boolean;
  /** For a published sample: what happened since to the book it was made in, so only the words and pictures are what they read. "replanned": all its pictures were planned and drawn again. */
  published?: "changed" | "replanned" | "gone";
  title: string;
  status: string;
  /** "" when that isn't known any more. */
  startedAt: string;
  style: string;
  size: string;
  /** BookOptions, as chosen. */
  options: unknown;
  theme: { id: string; name: string; starter: unknown };
  star: unknown;
  others: unknown;
  /** The drawing each person in it was painted from. */
  drawings: Array<{ name: string; picture: string | null; style: string; round: number }>;
  dedication: string | null;
  backBlurb: string | null;
  cover: string | null;
  /** The plan, the editor's notes, the picture plans and the check of all the pictures (Book.outline). */
  plan: unknown;
  pages: RecordPage[];
  pictureChanges: number;
  storyRewrites: number;
  steps: RecordStep[];
}

export interface PersonRecord {
  kind: "person";
  at: string;
  /** Who they are and how they look in words, as their page has it. */
  person: { name: string; nickname: string | null; kind: string; relationship: string | null; species: string | null; age: number; newborn: boolean; pronouns: string; look: string | null; hairLength: string | null; babyLook: unknown; petLook: unknown };
  drawings: Array<{ id: string; style: string; round: number; note: string | null; status: string; at: string; pictures: string[]; chosen: number | null; described: unknown; error: string | null }>;
  steps: RecordStep[];
}

export type FeedbackRecordData = BookRecord | PersonRecord;

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 1000) : undefined);

function step(j: GenerationJob, page: number | null): RecordStep {
  const usage = (j.usage ?? {}) as RecordedUsage;
  // A rewrite is recorded as done even when it failed, with why in its payload (lib/spending/spend.ts).
  const asked = (j.payload ?? {}) as { note?: unknown; fix?: unknown; failed?: unknown; unchanged?: unknown; sheetId?: unknown };
  const failed = text(asked.failed);
  const outcome: RecordStep["outcome"] = (j.result as { kept?: unknown } | null)?.kept ? "kept" : asked.unchanged ? "unchanged" : undefined;
  const seconds = j.startedAt && j.finishedAt ? Math.max(0, Math.round((j.finishedAt.getTime() - j.startedAt.getTime()) / 1000)) : null;
  const draws = (usage.earlierDraws ?? 0) + (usage.imageCalls ?? 0);
  const found = { model: text(usage.model) ?? text(j.provider), draws: draws || undefined, site: usage.site, asked: text(asked.note) ?? text(asked.fix), error: failed ?? text(j.error), outcome, drawing: text(asked.sheetId) };
  return { type: j.type, page, status: failed ? "failed" : j.status, at: j.createdAt.toISOString(), seconds, tries: j.attempts, ...(JSON.parse(JSON.stringify(found)) as typeof found) };
}

/** Looking in on the overnight pictures every few minutes is one step, however long they took. */
function folded(steps: RecordStep[]): RecordStep[] {
  const out: RecordStep[] = [];
  for (const s of steps) {
    const last = out.at(-1);
    const same = last && s.type === "book.batch.poll" && last.type === s.type && s.status === "succeeded" && last.status === s.status;
    if (same) out[out.length - 1] = { ...last, seconds: null, times: (last.times ?? 1) + 1 };
    else out.push(s);
  }
  return out;
}

/** The page a picture of the first pages is for (0: the cover), while its job still says: old jobs are emptied (lib/jobs/housekeeping.ts). */
const firstPage = (payload: unknown) => {
  const which = (payload as { which?: PreviewPicture } | null)?.which;
  return which ? (pageOf(which) ?? 0) : null;
};

/** The book as it is this moment, with only the steps done by `until`. Null when it is gone. */
export async function recordOfBook(bookId: string, until?: Date): Promise<BookRecord | null> {
  const book = await db.book.findUnique({
    where: { id: bookId },
    include: { user: { select: { email: true } }, preview: true, pages: { orderBy: { index: "asc" }, include: { versions: { orderBy: { version: "asc" } } } }, jobs: { where: { ...MAKING, ...(until ? { finishedAt: { lte: until } } : {}) }, orderBy: { createdAt: "asc" } } },
  });
  if (!book) return null;
  const options = (book.options ?? {}) as { starterId?: string };
  const theme = (book.themeSnapshot ?? {}) as { id?: string; name?: string; starters?: Array<{ id: string }> };
  const star = (book.childSnapshot ?? {}) as { firstName?: string; nickname?: string };
  const others = (book.castSnapshot ?? []) as Array<{ name?: string; characterSheetId?: string | null }>;
  const drawn = [{ name: star.nickname || star.firstName || "", sheetId: book.characterSheetId }, ...others.map((o) => ({ name: o.name ?? "", sheetId: o.characterSheetId ?? null }))];
  const sheets = await db.characterSheet.findMany({ where: { id: { in: drawn.flatMap((d) => (d.sheetId ? [d.sheetId] : [])) } } });
  // With no pages of its own yet, what there is to see is what was painted before it was bought (lib/books/preview.ts).
  const row = book.pages.length ? null : book.preview;
  const opening = readOpening(row?.opening);
  const drawnAs = (key: string | null) => ({ imageKey: key, imageStatus: key ? "ready" : "pending" });
  const pages = opening ? opening.pages.map((p) => ({ ...openingPage(book, p, drawnAs(p.pageNumber === 1 ? row!.page1Key : row!.page2Key)), versions: [] })) : book.pages;
  // `draft` is the words half way through being written; what they became is on the pages.
  const { draft: _draft, ...plan } = (book.outline ?? (opening ? openingBook(book, opening).outline : {})) as Record<string, unknown>;
  const numbers = new Map(book.pages.map((p) => [p.id, p.storyNumber]));
  return {
    kind: "book",
    at: new Date().toISOString(),
    sample: book.user.email === SAMPLES_EMAIL,
    title: book.title ?? opening?.title ?? "",
    status: book.status,
    startedAt: book.createdAt.toISOString(),
    style: book.style,
    size: book.trimSize,
    options,
    theme: { id: theme.id ?? book.themeId, name: theme.name ?? "", starter: theme.starters?.find((s) => s.id === options.starterId) ?? null },
    star,
    others,
    drawings: drawn.flatMap(({ name, sheetId }) => {
      const s = sheets.find((x) => x.id === sheetId && x.status !== "deleted");
      const keys = (s?.imageKeys ?? []) as string[];
      return s ? [{ name, picture: keys[s.selectedIndex ?? 0] ?? null, style: s.style, round: s.round }] : [];
    }),
    dedication: book.dedication,
    backBlurb: book.backBlurb,
    cover: book.coverImageKey ?? row?.coverKey ?? null,
    plan: Object.keys(plan).length ? plan : null,
    pages: pages.map((p) => ({
      kind: p.kind,
      number: p.storyNumber,
      ...(p.firstNumber !== null && p.firstNumber !== p.storyNumber ? { wasNumber: p.firstNumber } : {}),
      words: p.text,
      layout: p.layout,
      picture: p.imageKey,
      status: p.imageStatus,
      score: p.qaScore,
      issues: Array.isArray(p.qaIssues) ? p.qaIssues.filter((i): i is string => typeof i === "string") : [],
      scene: p.scene,
      changes: p.versions.map((v) => ({ at: v.createdAt.toISOString(), version: v.version, note: v.note ?? "", words: v.text, picture: v.imageKey })),
    })),
    pictureChanges: book.pictureChanges,
    storyRewrites: book.storyRewrites,
    steps: folded(book.jobs.map((j) => step(j, j.type === "book.cover" ? 0 : j.type === "preview.picture" ? firstPage(j.payload) : j.pageId ? (numbers.get(j.pageId) ?? null) : null))),
  };
}

/**
 * What a picture of a published sample is stored as. Publishing it again or taking it down leaves the files a
 * copy names (isSampleCopied), whatever happens to the book they came from. Never its public address: once the sample is
 * published again, that leads to the new picture.
 */
const storedAs = (address: string | null | undefined) => address?.replace(/^\//, "") ?? null;

/** Without the plans for its pictures. */
function withoutPicturePlans(plan: unknown): unknown {
  const { set: _set, coverScene: _cover, bookCheck: _check, ...rest } = (plan ?? {}) as Record<string, unknown>;
  return rest;
}

/**
 * A published sample as everyone reads it: the words and pictures are the published ones. How it was made comes
 * from its book (lib/samples/publish.ts), if that is still there: the steps up to the day it was published, and
 * the plan as it is now. The book's pages are matched by the words they had that day, in case they were moved since.
 */
export async function recordOfSample(storyId: string): Promise<BookRecord | null> {
  const published = await db.sampleBook.findUnique({ where: { storyId } });
  if (!published) return null;
  const book = await db.book.findUnique({ where: { id: published.bookId }, include: { pages: { orderBy: { index: "asc" } } } });
  const now = book && (await recordOfBook(book.id, published.publishedAt));
  const view = published.view as unknown as Partial<BookView>;
  const day = published.publishedAt.toISOString();
  const as = {
    kind: "book" as const,
    at: new Date().toISOString(),
    sample: true,
    title: published.title,
    status: "ready",
    backBlurb: view.backBlurb ?? null,
    cover: storedAs(view.cover?.imageUrl),
  };
  const pages = (view.pages ?? []).filter((p) => p.half !== "right");
  const page = (p: PageView) => ({ kind: p.kind, number: p.storyNumber, words: p.text, layout: p.layout, picture: storedAs(p.imageUrl), status: "ready", score: null, issues: [], scene: null, changes: [] });
  if (!now) {
    return {
      ...as,
      published: "gone",
      startedAt: "",
      style: view.style ?? "",
      size: view.trim?.id ?? "",
      options: { readingLevel: view.readingLevel },
      theme: { id: "", name: view.themeName ?? "", starter: storyOf(storyId)?.starter ?? null },
      star: { firstName: view.childName },
      others: [],
      drawings: [],
      dedication: null,
      plan: null,
      pages: pages.map(page),
      pictureChanges: 0,
      storyRewrites: 0,
      steps: [],
    };
  }
  const same = (await buildBookView(book, { resolveUrl: async () => "" })).contentKey === published.contentKey;
  const replanned = String((now.plan as { wholeRedraw?: { at?: unknown } } | null)?.wholeRedraw?.at ?? "") > day;
  const then = (x: RecordPage) => x.changes.find((c) => c.at > day) ?? x;
  const numbers = new Map<number, number>();
  const kept = pages.map((p): RecordPage => {
    const was = p.storyNumber === null ? undefined : (now.pages.find((x) => x.number !== null && !numbers.has(x.number) && then(x).words === p.text) ?? now.pages.find((x) => x.number === p.storyNumber));
    if (!was || was.number === null || p.storyNumber === null) return page(p);
    numbers.set(was.number, p.storyNumber);
    const first = was.wasNumber ?? was.number;
    const mine = page(p);
    const { picture } = then(was);
    return {
      ...mine,
      ...(first === p.storyNumber ? {} : { wasNumber: first }),
      // What the check said of a picture that is still there.
      ...(then(was) === was ? { status: was.status, score: was.score, issues: was.issues } : {}),
      scene: replanned ? null : was.scene,
      // The published picture has a file of its own: before a change of only the words it was the same one.
      changes: was.changes.filter((c) => c.at <= day).map((c) => (c.picture === picture ? { ...c, picture: mine.picture } : c)),
    };
  });
  return {
    ...now,
    ...as,
    ...(replanned ? { published: "replanned" as const } : same ? {} : { published: "changed" as const }),
    plan: replanned ? withoutPicturePlans(now.plan) : now.plan,
    pages: kept,
    steps: now.steps.map((s) => (s.page ? { ...s, page: numbers.get(s.page) ?? s.page } : s)),
  };
}

/** A person and their drawings as they are this moment. Null when they are gone. */
export async function recordOfPerson(personId: string): Promise<PersonRecord | null> {
  const person = await db.childProfile.findUnique({ where: { id: personId }, include: { characterSheets: { orderBy: { createdAt: "asc" } }, jobs: { where: { bookId: null, ...MAKING }, orderBy: { createdAt: "asc" } } } });
  if (!person) return null;
  const { firstName, nickname, kind, relationship, species, age, newborn, pronouns, look, hairLength, babyLook, petLook } = person;
  return {
    kind: "person",
    at: new Date().toISOString(),
    person: { name: firstName, nickname, kind, relationship, species, age, newborn, pronouns, look, hairLength, babyLook, petLook },
    drawings: person.characterSheets
      .filter((s) => s.status !== "deleted")
      .map((s) => ({ id: s.id, style: s.style, round: s.round, note: s.note, status: s.status, at: s.createdAt.toISOString(), pictures: (s.imageKeys as string[]) ?? [], chosen: s.selectedIndex, described: s.bible, error: s.error })),
    steps: person.jobs.map((j) => step(j, null)),
  };
}

/** The link to a picture in a copy, for as long as someone may take to read the page. A published sample's pictures are small already. */
export const pictureOf = async (key: string | null | undefined): Promise<string | null> => (!key ? null : key.startsWith("samples/") ? getStorage().signedUrl(key, 3600) : screenUrl(key, 3600));

/** Whether a copy holds pictures of this published version of a sample (samplePicturePrefix), so they stay when it is replaced or taken down. Nobody can open them on the site any more. */
export async function isSampleCopied(prefix: string): Promise<boolean> {
  // Only a sample's copies belong to no book or person.
  const rows = await db.feedbackRecord.findMany({ where: { bookId: null, childId: null }, select: { data: true } });
  return rows.some(({ data }) => {
    const { cover, pages } = data as unknown as BookRecord;
    return [cover, ...pages.map((p) => p.picture)].some((key) => key?.startsWith(prefix));
  });
}

/** Whether a tester wrote about this book: a cover that is replaced is then kept, as a page's earlier pictures always are. It goes with the book. */
export const isWrittenAbout = async (bookId: string): Promise<boolean> => (await db.feedback.count({ where: { OR: [{ bookId }, { records: { some: { bookId } } }] } })) > 0;

/** The drawings of someone that a tester wrote about, chosen or not. They go with the drawing or the person. */
export async function writtenAboutDrawings(personId: string): Promise<Set<string>> {
  const rows = await db.feedbackRecord.findMany({ where: { childId: personId }, select: { data: true } });
  return new Set(rows.flatMap((r) => ((r.data as unknown as PersonRecord).drawings ?? []).flatMap((d) => d.pictures)));
}

/** Takes one set of drawings that is being deleted out of the copies about that person, and a copy with none left goes too. */
export async function forgetDrawing(tx: Prisma.TransactionClient, personId: string, sheetId: string): Promise<void> {
  for (const row of await tx.feedbackRecord.findMany({ where: { childId: personId }, select: { id: true, data: true } })) {
    const data = row.data as unknown as PersonRecord;
    const drawings = (data.drawings ?? []).filter((d) => d.id !== sheetId);
    if (drawings.length === data.drawings?.length) continue;
    if (drawings.length) await tx.feedbackRecord.update({ where: { id: row.id }, data: { data: { ...data, drawings, steps: data.steps.filter((s) => s.drawing !== sheetId) } as unknown as Prisma.InputJsonValue } });
    else await tx.feedbackRecord.delete({ where: { id: row.id } });
  }
}

/** Keeps the copies with the feedback. Never stops it from being saved: without one it still has its words. `sampleOf`: a published sample's story. */
export async function keepRecords(feedbackId: string, about: { bookIds?: string[]; personId?: string | null; sampleOf?: string | null; picked?: boolean }): Promise<void> {
  const keep = async (make: () => Promise<FeedbackRecordData | null>, of: { bookId?: string; childId?: string }) => {
    try {
      const data = await make();
      if (!data) return;
      // Starting a sample over deletes the book it was made in. Nobody real is in it, so its copy stays.
      const from = data.kind === "book" && data.sample ? {} : of;
      const kept = about.picked ? { ...data, picked: true } : data;
      await db.feedbackRecord.create({ data: { feedbackId, ...from, data: JSON.parse(JSON.stringify(kept)) as Prisma.InputJsonValue } });
    } catch (err) {
      log.error("What some feedback is about could not be copied", { feedbackId, err: errorMessage(err) });
    }
  };
  for (const id of about.bookIds ?? []) await keep(() => recordOfBook(id), { bookId: id });
  const { personId, sampleOf } = about;
  if (sampleOf) await keep(() => recordOfSample(sampleOf), {});
  if (personId) await keep(() => recordOfPerson(personId), { childId: personId });
}
