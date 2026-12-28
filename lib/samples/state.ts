/** Where a story's sample book stands, for the admin's page and for what that page watches (lib/watch/stamps.ts). */
import type { Book, Page, SampleDraft } from "@prisma/client";
import { getBookProgress, type BookProgress, type StepState } from "../books/progress";
import { NOT_WHOLE, picturesMissing } from "../books/missing";
import { waitsToBeRead } from "../books/readFirst";
import { getConfig } from "../config";
import { db } from "../db";
import { DEFAULT_STORY_LENGTH, type PictureSpeed } from "../schemas/book";
import { SAMPLES_EMAIL } from "./account";
import { peopleIn, SAMPLE_PEOPLE } from "./people";

export type SampleStage =
  /** No made-up people yet (people.ts): only its placeholder. */
  | "unchosen"
  /** Nothing made yet. */
  | "ready"
  | "making"
  /** Its words are written and wait for an admin to read them (app/books/[id]): nothing is painted before that. */
  | "reading"
  | "stopped"
  | "finished";

export interface SampleState {
  at: SampleStage;
  draft: SampleDraft | null;
  book: (Book & { pages: Page[] }) | null;
  /** Jobs on their way for it, before and after there is a book. */
  live: Array<{ id: string; type: string; pageId: string | null }>;
}

const LIVE = ["queued", "running"];

/** One round's jobs (make.ts) have fixed ids, so the next one can't be queued twice. */
export const stepIds = (round: string) => `smp_${round}_`;

/** The speed of a round started with "Make all samples", which goes straight on to its pictures. Undefined for one made on its own, to be read first. */
export async function startedStraight(round: string): Promise<PictureSpeed | undefined> {
  const last = await db.generationJob.findFirst({ where: { id: { startsWith: stepIds(round) } }, orderBy: { createdAt: "desc" }, select: { payload: true } });
  return (last?.payload as { straight?: PictureSpeed } | undefined)?.straight;
}

/** A finished book whose cover is being drawn again is set back to "generating" until the new one is there. */
const coverRedraw = (book: Pick<Book, "status" | "outline">) => book.status === "generating" && !!(book.outline as { coverRedraw?: unknown } | null)?.coverRedraw;

/** `drawing`: one of its pages is waiting for a picture. An admin can draw a missing one on its own, which leaves the book "ready". */
const stageOf = (book: Pick<Book, "status" | "outline">, whole: boolean, drawing: boolean): SampleStage =>
  whole && (book.status === "ready" || coverRedraw(book)) ? "finished" : book.status === "generating" || (book.status === "ready" && drawing) ? "making" : book.status === "story_review" ? "reading" : "stopped";

/** Every story's stage at once, for the list of samples. A story with no draft isn't in it. */
export async function sampleStages(): Promise<Map<string, SampleStage>> {
  const drafts = await db.sampleDraft.findMany();
  const mine = { id: { in: drafts.map((d) => d.bookId).filter((id): id is string => !!id) }, user: { email: SAMPLES_EMAIL } };
  const [books, partial] = await Promise.all([db.book.findMany({ where: mine, select: { id: true, status: true, outline: true } }), db.book.findMany({ where: { ...mine, ...NOT_WHOLE }, select: { id: true, pages: { where: { kind: "story", imageStatus: "pending" }, select: { id: true }, take: 1 } } })]);
  const missing = new Map(partial.map((b) => [b.id, b.pages.length > 0]));
  return new Map(
    drafts.map((d) => {
      const book = books.find((b) => b.id === d.bookId);
      return [d.storyId, book ? stageOf(book, !missing.has(book.id), !!missing.get(book.id)) : d.bookId || d.problem ? "stopped" : "making"];
    }),
  );
}

export async function sampleState(storyId: string): Promise<SampleState> {
  const draft = await db.sampleDraft.findUnique({ where: { storyId } });
  if (!draft) return { at: SAMPLE_PEOPLE[storyId] ? "ready" : "unchosen", draft: null, book: null, live: [] };
  const [book, live] = await Promise.all([
    draft.bookId ? db.book.findFirst({ where: { id: draft.bookId, user: { email: SAMPLES_EMAIL } }, include: { pages: { orderBy: { index: "asc" } } } }) : null,
    db.generationJob.findMany({
      where: { status: { in: LIVE }, OR: [{ id: { startsWith: stepIds(draft.round) } }, ...(draft.bookId ? [{ bookId: draft.bookId }] : [])] },
      select: { id: true, type: true, pageId: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  // Before there is a book, a sample with no job left (one was lost) has stopped too.
  if (!book) return { at: !draft.bookId && !draft.problem && live.length ? "making" : "stopped", draft, book, live };
  return { at: stageOf(book, !(await picturesMissing(book.id)), book.pages.some((p) => p.kind === "story" && p.imageStatus === "pending")), draft, book, live };
}

/** The cover or a page of a finished sample is being drawn again. */
export const redrawing = ({ at, book, live }: SampleState) => at === "finished" && (book?.status === "generating" || !!book?.pages.some((p) => p.imageStatus === "pending") || live.some((j) => j.type === "book.cover"));

/** The steps to show while it is made: its people first, then the book page's own steps. */
export async function sampleProgress(storyId: string, { at, draft, book }: SampleState): Promise<Pick<BookProgress, "steps" | "percent" | "problems">> {
  const ids = (draft?.people ?? []) as string[];
  const saved = new Map((await db.childProfile.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, nickname: true, characterSheets: { where: { status: "approved" }, select: { id: true }, take: 1 } } })).map((c) => [c.id, c]));
  // Whoever is in this one: people.ts can name others since.
  const people = ids.length ? ids.flatMap((id) => saved.get(id) ?? []).map((c) => c.nickname ?? c.firstName) : SAMPLE_PEOPLE[storyId] ? peopleIn(SAMPLE_PEOPLE[storyId]).map((p) => p.nickname ?? p.name) : [];
  const count = book ? people.length : ids.filter((id) => saved.get(id)?.characterSheets.length).length;
  const rest: StepState = at === "stopped" ? "failed" : "working";
  const first: BookProgress["steps"] = people.map((name, i) => ({ id: `person-${i}`, label: `Drawing ${name}`, state: i < count ? "done" : i === count ? rest : "waiting" }));
  const later = (label: string, id: string) => ({ id, label, state: "waiting" as const });
  // Made with all the others, it goes on to its pictures by itself.
  const review = book ? waitsToBeRead(book) : getConfig().STORY_REVIEW && !(draft && (await startedStraight(draft.round)));
  if (!book) return { steps: [...first, later("Planning the story", "outline"), later("Writing every page", "pages"), ...(review ? [later("Ready for you to read", "ready")] : []), later("Painting the pictures", "art"), later("Making the cover", "cover")], percent: Math.round((count / Math.max(people.length, 1)) * 10), problems: undefined };
  const p = await getBookProgress(book.id, (book.options as { length?: number }).length ?? DEFAULT_STORY_LENGTH, { withProblems: true, book });
  const story = p.phase === "story";
  return {
    steps: [...first, ...p.steps.filter((s) => review || s.id !== "ready"), ...(story ? [later("Painting the pictures", "art"), later("Making the cover", "cover")] : [])],
    percent: Math.round(story ? 10 + p.percent * 0.2 : 30 + p.percent * 0.7),
    problems: p.problems,
  };
}
