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
import { db } from "../db";
import type { RecordedUsage } from "../jobs/queue";
import { SAMPLES_EMAIL } from "../samples/account";
import { errorMessage, log } from "../log";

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
}

/** The page as it was before one change, and what changed it. */
export interface RecordChange {
  at: string;
  note: string;
  words: string;
  picture: string | null;
}

export interface RecordPage {
  kind: string;
  number: number | null;
  words: string;
  layout: string;
  picture: string | null;
  status: string;
  /** 0 to 1: how much the people in the picture look like their drawings. */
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
  title: string;
  status: string;
  startedAt: string;
  style: string;
  size: string;
  /** BookOptions, as chosen. */
  options: unknown;
  theme: { id: string; name: string; starter: unknown };
  star: unknown;
  others: unknown;
  /** The drawing each person in it was painted from. */
  drawings: Array<{ name: string; picture: string | null; style: string; round: number; note: string | null }>;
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
  drawings: Array<{ style: string; round: number; note: string | null; status: string; at: string; pictures: string[]; chosen: number | null; described: unknown; error: string | null }>;
  steps: RecordStep[];
}

export type FeedbackRecordData = BookRecord | PersonRecord;

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 1000) : undefined);

function step(j: GenerationJob, page: number | null): RecordStep {
  const usage = (j.usage ?? {}) as RecordedUsage;
  const asked = (j.payload ?? {}) as { note?: unknown; fix?: unknown };
  const seconds = j.startedAt && j.finishedAt ? Math.max(0, Math.round((j.finishedAt.getTime() - j.startedAt.getTime()) / 1000)) : null;
  const draws = (usage.earlierDraws ?? 0) + (usage.imageCalls ?? 0);
  const found = { model: text(usage.model) ?? text(j.provider), draws: draws || undefined, site: usage.site, asked: text(asked.note) ?? text(asked.fix), error: text(j.error) };
  return { type: j.type, page, status: j.status, at: j.createdAt.toISOString(), seconds, tries: j.attempts, ...(JSON.parse(JSON.stringify(found)) as typeof found) };
}

/** The book as it is this moment. Null when it is gone. */
export async function recordOfBook(bookId: string): Promise<BookRecord | null> {
  const book = await db.book.findUnique({
    where: { id: bookId },
    include: { user: { select: { email: true } }, pages: { orderBy: { index: "asc" }, include: { versions: { orderBy: { version: "asc" } } } }, jobs: { orderBy: { createdAt: "asc" } } },
  });
  if (!book) return null;
  const options = (book.options ?? {}) as { starterId?: string };
  const theme = (book.themeSnapshot ?? {}) as { id?: string; name?: string; starters?: Array<{ id: string }> };
  const star = (book.childSnapshot ?? {}) as { firstName?: string; nickname?: string };
  const others = (book.castSnapshot ?? []) as Array<{ name?: string; characterSheetId?: string | null }>;
  const drawn = [{ name: star.nickname || star.firstName || "", sheetId: book.characterSheetId }, ...others.map((o) => ({ name: o.name ?? "", sheetId: o.characterSheetId ?? null }))];
  const sheets = await db.characterSheet.findMany({ where: { id: { in: drawn.flatMap((d) => (d.sheetId ? [d.sheetId] : [])) } } });
  // `draft` is the words half way through being written; what they became is on the pages.
  const { draft: _draft, ...plan } = (book.outline ?? {}) as Record<string, unknown>;
  const numbers = new Map(book.pages.map((p) => [p.id, p.storyNumber]));
  return {
    kind: "book",
    at: new Date().toISOString(),
    sample: book.user.email === SAMPLES_EMAIL,
    title: book.title ?? "",
    status: book.status,
    startedAt: book.createdAt.toISOString(),
    style: book.style,
    size: book.trimSize,
    options,
    theme: { id: theme.id ?? book.themeId, name: theme.name ?? "", starter: theme.starters?.find((s) => s.id === options.starterId) ?? null },
    star,
    others,
    drawings: drawn.flatMap(({ name, sheetId }) => {
      const s = sheets.find((x) => x.id === sheetId);
      const keys = (s?.imageKeys ?? []) as string[];
      return s ? [{ name, picture: keys[s.selectedIndex ?? 0] ?? null, style: s.style, round: s.round, note: s.note }] : [];
    }),
    dedication: book.dedication,
    backBlurb: book.backBlurb,
    cover: book.coverImageKey,
    plan: Object.keys(plan).length ? plan : null,
    pages: book.pages.map((p) => ({
      kind: p.kind,
      number: p.storyNumber,
      words: p.text,
      layout: p.layout,
      picture: p.imageKey,
      status: p.imageStatus,
      score: p.qaScore,
      issues: Array.isArray(p.qaIssues) ? p.qaIssues.filter((i): i is string => typeof i === "string") : [],
      scene: p.scene,
      changes: p.versions.map((v) => ({ at: v.createdAt.toISOString(), note: v.note ?? "", words: v.text, picture: v.imageKey })),
    })),
    pictureChanges: book.pictureChanges,
    storyRewrites: book.storyRewrites,
    steps: book.jobs.map((j) => step(j, j.type === "book.cover" ? 0 : j.pageId ? (numbers.get(j.pageId) ?? null) : null)),
  };
}

/** A person and their drawings as they are this moment. Null when they are gone. */
export async function recordOfPerson(personId: string): Promise<PersonRecord | null> {
  const person = await db.childProfile.findUnique({ where: { id: personId }, include: { characterSheets: { orderBy: { createdAt: "asc" } }, jobs: { where: { bookId: null }, orderBy: { createdAt: "asc" } } } });
  if (!person) return null;
  const { firstName, nickname, kind, relationship, species, age, newborn, pronouns, look, hairLength, babyLook, petLook } = person;
  return {
    kind: "person",
    at: new Date().toISOString(),
    person: { name: firstName, nickname, kind, relationship, species, age, newborn, pronouns, look, hairLength, babyLook, petLook },
    drawings: person.characterSheets
      .filter((s) => s.status !== "deleted")
      .map((s) => ({ style: s.style, round: s.round, note: s.note, status: s.status, at: s.createdAt.toISOString(), pictures: (s.imageKeys as string[]) ?? [], chosen: s.selectedIndex, described: s.bible, error: s.error })),
    steps: person.jobs.map((j) => step(j, null)),
  };
}

/** Keeps the copies with the feedback. Never stops it from being saved: without one it still has its words. */
export async function keepRecords(feedbackId: string, about: { bookIds: string[]; personId?: string | null }): Promise<void> {
  const keep = async (make: () => Promise<FeedbackRecordData | null>, of: { bookId?: string; childId?: string }) => {
    try {
      const data = await make();
      if (!data) return;
      // Starting a sample over deletes the book it was made in. Nobody real is in it, so its copy stays.
      const from = data.kind === "book" && data.sample ? {} : of;
      await db.feedbackRecord.create({ data: { feedbackId, ...from, data: JSON.parse(JSON.stringify(data)) as Prisma.InputJsonValue } });
    } catch (err) {
      log.error("What some feedback is about could not be copied", { feedbackId, err: errorMessage(err) });
    }
  };
  for (const id of about.bookIds) await keep(() => recordOfBook(id), { bookId: id });
  const { personId } = about;
  if (personId) await keep(() => recordOfPerson(personId), { childId: personId });
}
