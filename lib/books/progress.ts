import { db } from "../db";
import { NOT_BOOK_JOBS } from "../jobs/queue";

export type StepState = "waiting" | "working" | "done" | "failed";

export interface BookProgress {
  steps: Array<{ id: string; label: string; state: StepState; detail?: string }>;
  illustrations: { done: number; failed: number; total: number };
  failedJobs: number;
  costUsd: number;
  /** Pictures are waiting in the overnight (batch) queue. */
  overnight?: boolean;
  /** "story": the words are being written (pictures come after approval). */
  phase?: "story" | "pictures";
  /** The story idea in one line, shown as soon as the plan is made. */
  premise?: string;
  percent: number;
  /** Admins only: why jobs failed, grouped, with a plain-English hint. */
  problems?: Array<{ count: number; hint: string; detail: string }>;
}

/** Turns a provider error into advice an admin can act on. */
export function explainFailure(error: string): string {
  const e = error.toLowerCase();
  if (/longer than usual|cost ceiling/.test(e))
    return "This step cost much more than usual (the AI kept answering at great length or kept getting it wrong), so it stopped at its cost ceiling and was charged for what it used. Click Try again, which starts a fresh ceiling. If real books keep stopping here, raise COST_CEILING_FACTOR (2 by default) and restart the worker.";
  if (/credit|prepay|billing|balance|payment required|402/.test(e)) return "The image or story service is out of credits or has no billing set up. Add credits (Gemini: aistudio.google.com/billing; Anthropic: console.anthropic.com), then click Try again.";
  // Anthropic's monthly spend limit answers 429 too ("You have reached your specified API usage limits"): checked first, as a lower concurrency won't help.
  if (/usage limits?|spend(ing)? limit|spend_limit/.test(e)) return "Anthropic's monthly spend limit is reached. Raise it in the Anthropic Console (Limits), or wait until it resets, then click Try again.";
  if (/429|resource_exhausted|quota|rate limit|too many requests/.test(e)) return "Too many requests at once for your account's limit. Set WORKER_CONCURRENCY=1 in .env.local, restart, then click Try again.";
  if (/401|403|api key|permission|unauthenticated|invalid.*key/.test(e)) return "The API key was refused. Check the key in .env.local (GEMINI_API_KEY or ANTHROPIC_API_KEY) and restart.";
  if (/safety|blocked|refus|declined|prohibited/.test(e)) return "The service declined this picture or text for safety reasons. Try again, or change the page note or theme wording.";
  if (/timeout|timed out|econnreset|fetch failed|network|503|502|500|overloaded|unavailable/.test(e)) return "The service was busy or unreachable for a moment. Click Try again in a few minutes.";
  return "See the detail below. Click Try again; if it keeps failing, send the detail to support.";
}

function stateOf(jobs: Array<{ status: string }>): StepState {
  if (!jobs.length) return "waiting";
  if (jobs.some((j) => j.status === "succeeded")) return "done";
  if (jobs.every((j) => j.status === "failed")) return "failed";
  if (jobs.some((j) => j.status === "running")) return "working";
  return "working";
}

/** What progress needs of a book its caller has already read: then only the jobs are read here. */
export type KnownBook = { status: string; outline: unknown; coverImageKey: string | null; pages: Array<{ kind: string; imageStatus: string }> };

/**
 * Plain-English progress for the live progress panel. Pass `book` when the caller has just read it
 * (the book page, the status route): the book and its pages aren't read again.
 */
export async function getBookProgress(bookId: string, expectedStoryPages: number, opts: { withProblems?: boolean; book?: KnownBook } = {}): Promise<BookProgress> {
  const known = opts.book;
  const [book, jobs, pages] = await Promise.all([
    known ?? db.book.findUnique({ where: { id: bookId }, select: { status: true, outline: true, coverImageKey: true } }),
    db.generationJob.findMany({ where: { bookId, type: { notIn: NOT_BOOK_JOBS } }, orderBy: { createdAt: "asc" }, select: { type: true, status: true, costUsd: true, error: true, attempts: true, maxAttempts: true, createdAt: true } }),
    known ? known.pages.filter((p) => p.kind === "story") : db.page.findMany({ where: { bookId, kind: "story" }, select: { imageStatus: true } }),
  ]);
  const of = (t: string) => jobs.filter((j) => j.type === t);
  // A rewritten story runs these again: only the latest run counts.
  const latest = (t: string) => of(t).slice(-1);
  const outline = stateOf(latest("book.outline"));
  const text = stateOf(latest("book.pages"));
  // One painted before the book was bought (lib/books/preview.ts) has no job of the book's own.
  const cover = !of("book.cover").length && book?.coverImageKey ? "done" : stateOf(latest("book.cover"));
  const draft = (book?.outline ?? null) as { premise?: string; drafting?: string } | null;
  const premise = draft?.premise || undefined;
  const pictureJobs = jobs.some((j) => ["page.illustrate", "book.cover", "book.batch", "book.artdirect", "book.set", "book.check"].includes(j.type));
  if (!pictureJobs && book && (book.status === "generating" || book.status === "story_review" || book.status === "failed")) {
    // Writing the words: the parent reads them before any picture is drawn.
    const stage = draft?.drafting ?? (text === "done" ? "done" : outline === "done" ? "writing" : "planning");
    const order = ["planning", "writing", "editing", "polishing", "done"];
    const at = Math.max(0, order.indexOf(stage));
    const st = (i: number): StepState => (text === "failed" || outline === "failed") && at === i ? "failed" : at > i || book.status === "story_review" ? "done" : at === i ? "working" : "waiting";
    const steps = [
      { id: "outline", label: "Planning the story and how it begins", state: outline === "done" ? "done" : outline === "failed" ? "failed" : "working", detail: outline === "done" ? undefined : "about a minute" },
      { id: "pages", label: "Writing every page", state: outline !== "done" ? "waiting" : st(1), detail: at === 1 ? "about a minute" : undefined },
      { id: "edit", label: "Our editor polishes it", state: outline !== "done" ? "waiting" : at >= 2 ? (book.status === "story_review" ? "done" : st(Math.min(at, 3))) : "waiting", detail: at >= 2 && book.status !== "story_review" ? "under a minute" : undefined },
      { id: "ready", label: "Ready for you to read", state: book.status === "story_review" ? "done" : "waiting" },
    ] as BookProgress["steps"];
    const percent = book.status === "story_review" ? 100 : Math.round(((outline === "done" ? 1 : 0.15) + at * 0.85) / 4.5 * 100);
    return {
      steps,
      illustrations: { done: 0, failed: 0, total: 0 },
      failedJobs: jobs.filter((j) => j.status === "failed").length,
      costUsd: Math.round(jobs.reduce((s2, j) => s2 + j.costUsd, 0) * 10000) / 10000,
      percent: Math.min(97, percent),
      problems: opts.withProblems ? groupProblems(jobs.filter((j) => j.status === "failed" && j.error).map((j) => j.error!)) : undefined,
      phase: "story",
      premise,
    };
  }
  const total = pages.length;
  // A flagged picture is finished too: the parent decides whether to keep it.
  const done = pages.filter((p) => p.imageStatus === "ready" || p.imageStatus === "flagged").length;
  const failed = pages.filter((p) => p.imageStatus === "failed").length;
  const art: StepState = total === 0 ? "waiting" : done + failed === total ? (failed ? "failed" : "done") : "working";
  // One that only waits for something else (putBack in lib/jobs/queue.ts) has used none of its tries.
  const retrying = jobs.find((j) => j.status === "queued" && j.error && j.attempts > 0);
  const steps = [
    { id: "outline", label: "Planning the story", state: outline },
    { id: "pages", label: "Writing every page", state: text },
    { id: "art", label: "Painting the pictures", state: art, detail: total ? `${done} of ${total}${failed ? `, ${failed} need another try` : ""}` : undefined },
    { id: "cover", label: "Making the cover", state: cover },
  ];
  const planning = jobs.some((j) => j.type === "book.artdirect" && (j.status === "queued" || j.status === "running"));
  if (planning && art === "working") steps[2].detail = "Planning each picture from your story...";
  const setting = jobs.some((j) => j.type === "book.set" && (j.status === "queued" || j.status === "running"));
  if (setting) steps[2].detail = "Painting the places, clothes and characters every page will match";
  const overnight = jobs.some((j) => (j.type === "book.batch" || j.type === "book.batch.poll") && (j.status === "queued" || j.status === "running"));
  if (overnight) steps[2].detail = "Overnight: usually a few hours, always within a day";
  // The look at the whole book after the last picture (lib/jobs/handlers/bookCheck.ts), and the few redraws it asks for.
  const check = (book?.outline ?? null) as { bookCheckKey?: unknown; bookCheck?: { redrawn?: unknown } | null } | null;
  const checking = jobs.some((j) => j.type === "book.check" && (j.status === "queued" || j.status === "running"));
  // A switch to someone's current drawing (lib/books/currentDrawing.ts): its pictures, not the check's.
  const swap = (book?.outline as { drawingSwitch?: { at?: unknown; name?: unknown } | null } | null)?.drawingSwitch;
  const swapAt = typeof swap?.at === "string" ? new Date(swap.at) : null;
  // Only the switch's own pictures, queued with it: never a later cover or whole-book redraw.
  const swapping = !!swapAt && jobs.some((j) => (j.type === "page.illustrate" || j.type === "book.cover") && (j.status === "queued" || j.status === "running") && j.createdAt >= swapAt && j.createdAt.getTime() - swapAt.getTime() < 60_000);
  if (checking) {
    steps[2].state = "working";
    steps[2].detail = "Looking at all the pictures together so each page follows the one before";
  } else if (swapping) {
    steps[2].detail = typeof swap?.name === "string" ? `Redrawing the pictures with ${swap.name}'s current drawing` : "Redrawing the pictures with the current drawing";
  } else if (Array.isArray(check?.bookCheck?.redrawn) && check.bookCheck.redrawn.length && pages.some((p) => p.imageStatus === "pending")) {
    steps[2].detail = "Redrawing a few pictures so they match the pages around them";
  }
  if (retrying) steps[steps.findIndex((s) => s.state === "working") >= 0 ? steps.findIndex((s) => s.state === "working") : 0].detail = "Hit a snag, retrying automatically...";
  // The whole-book check counts as one unit for books whose plans carry its key.
  const checkUnit = typeof check?.bookCheckKey === "string" && !!check.bookCheckKey;
  const units = 2 + Math.max(total, expectedStoryPages) + 1 + (checkUnit ? 1 : 0);
  const finished = (outline === "done" ? 1 : 0) + (text === "done" ? 1 : 0) + done + failed + (cover === "done" || cover === "failed" ? 1 : 0) + (checkUnit && check?.bookCheck ? 1 : 0);
  return {
    steps,
    illustrations: { done, failed, total },
    failedJobs: jobs.filter((j) => j.status === "failed").length,
    overnight,
    phase: "pictures",
    premise,
    costUsd: Math.round(jobs.reduce((s, j) => s + j.costUsd, 0) * 10000) / 10000,
    percent: Math.round((finished / Math.max(units, 1)) * 100),
    problems: opts.withProblems ? groupProblems(jobs.filter((j) => j.status === "failed" && j.error).map((j) => j.error!)) : undefined,
  };
}

function groupProblems(errors: string[]) {
  const groups = new Map<string, { count: number; detail: string }>();
  for (const e of errors) {
    const detail = e.replace(/\s+/g, " ").slice(0, 300);
    const key = detail.slice(0, 80);
    const g = groups.get(key);
    if (g) g.count++;
    else groups.set(key, { count: 1, detail });
  }
  return [...groups.values()].map((g) => ({ ...g, hint: explainFailure(g.detail) })).sort((a, b) => b.count - a.count).slice(0, 4);
}
