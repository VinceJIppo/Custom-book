/**
 * Print files and a booklet (for FedEx, and for letter paper at home) for every finished book in the
 * admins' own accounts, made without anyone pressing a button. New files are followed by their booklet on their own (lib/jobs/handlers/
 * export.ts); this pass finds the books that still miss something, because they were finished before
 * booklets existed, were edited, or their files went out of date with a new print design.
 *
 * A print render keeps the small machine busy for minutes and holds up everyone's pictures, so the
 * pass starts one book at a time, only once nobody has made anything for QUIET_MS (someone who draws a
 * character, looks at it and draws it again must not wait behind a render), and rests after each. The worker (scripts/worker.ts) runs it soon after it starts and then every hour. When nothing
 * is missing it only reads.
 *
 * Files or a booklet that fail (storage or the printer was away) are tried again after RETRY_MS. When
 * two books in a row fail, the pass ends: that is an outage, not the books.
 */
import { adminEmails } from "../admin";
import { getConfig } from "../config";
import { db } from "../db";
import { errorMessage, log } from "../log";
import { NOT_BOOK_JOBS, type JobType } from "../jobs/queue";
import { bookletOf, ensurePrintFiles, startBooklet } from "./export";

/** A book changed this recently may still be being edited: it waits for the next pass. */
export const SETTLED_MS = 15 * 60_000;
/** How long nobody may have had anything drawn or written before a book is started. */
export const QUIET_MS = 10 * 60_000;
/** How long a book whose files or booklet failed waits for its next try. */
export const RETRY_MS = 6 * 3600_000;
/** Books in a row that fail before a pass gives up until the next one. */
const MAX_FAILS_IN_A_ROW = 2;
/** The rest after each piece of work, so the website and other people's books get a turn. */
const REST_MS = 60_000;
/** How often a waiting pass looks again for a moment with no job waiting or running. */
const POLL_MS = 15_000;
/** Looks at one book in one pass: files, booklet, done, and a few more in case it changes meanwhile. */
const MAX_LOOKS = 6;

export interface PacketPass {
  /** Finished books looked at. */
  books: number;
  /** Books with print files and a booklet, up to date. */
  ready: number;
  /** Times it had to start something. */
  started: number;
  /** Left for the next pass: changed a moment ago. */
  waiting: number;
  /** Books someone has to look at, with the reason their Print files page gives. */
  problems: Array<{ bookId: string; message: string }>;
  /** False when it ended early: asked to stop, or an outage. */
  done: boolean;
}

/** Jobs nobody is waiting in front of the screen for: looking whether overnight pictures are done, and jobs beside a book (but not its first pages). */
const NOBODY_WAITS: JobType[] = [...NOT_BOOK_JOBS.filter((t) => !t.startsWith("preview.")), "book.batch.poll"];

/**
 * Any job that is running or could start now, a print file or booklet waiting for its next try, or
 * someone's drawing or story that finished a moment ago.
 */
async function queueBusy(): Promise<boolean> {
  const now = Date.now();
  const n = await db.generationJob.count({
    where: {
      OR: [
        { status: "running" },
        { status: "queued", runAfter: { lte: new Date(now) } },
        { status: "queued", type: { in: ["book.export", "export.booklet"] } },
        // runAfter only narrows it to an index's few rows: these jobs are done within minutes of it.
        { status: { in: ["succeeded", "failed"] }, runAfter: { gte: new Date(now - 6 * QUIET_MS) }, finishedAt: { gte: new Date(now - QUIET_MS) }, type: { notIn: NOBODY_WAITS } },
      ],
    },
  });
  return n > 0;
}

type Look = { state: "ready" | "started" | "waiting" } | { state: "problem"; message: string; brokeOff?: boolean };

/** What one book still needs: starts the next piece, or says it is ready, or why it can't be. */
async function lookAt(userId: string, bookId: string): Promise<Look> {
  const settled = { lt: new Date(Date.now() - SETTLED_MS) };
  const book = await db.book.findFirst({ where: { id: bookId, userId, status: "ready", updatedAt: settled, pages: { every: { updatedAt: settled, imageStatus: { not: "pending" } } } }, select: { id: true } });
  if (!book) return { state: "waiting" };
  const retryBefore = new Date(Date.now() - RETRY_MS);
  // Files the printer's check turned down are for the admin to look at: the same book drawn again would be the same files.
  const files = await ensurePrintFiles(userId, bookId, { retryBefore, evenIfRefused: true });
  if (files.state === "making") return { state: "started" };
  if (files.state === "failed") return { state: "problem", message: files.detail ?? files.message, brokeOff: files.brokeOff };
  const exp = await db.bookExport.findUniqueOrThrow({ where: { id: files.exportId } });
  const booklet = await bookletOf(exp);
  if (booklet.state === "ready" && booklet.home) return { state: "ready" };
  if (booklet.state === "making") return { state: "started" };
  // One without its files for home gets them: it was made before there were any, or adding them failed.
  const failed = booklet.state === "failed" ? booklet.message : booklet.state === "ready" ? booklet.homeError : undefined;
  if (failed && exp.updatedAt >= retryBefore) return { state: "problem", message: failed, brokeOff: true };
  const r = await startBooklet(userId, files.exportId);
  return r.ok ? { state: "started" } : { state: "problem", message: r.message };
}

/** One pass over every admin's finished books, newest first. Null when it is switched off or no admin is set. */
export async function makePrintPackets(
  opts: { stopping?: () => boolean; busy?: () => boolean; restMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<PacketPass | null> {
  const emails = adminEmails();
  if (!getConfig().AUTO_PRINT_FILES || !emails.length) return null;
  const stopping = () => !!opts.stopping?.();
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  /** Waits for a moment with nothing else to do. False once it was asked to stop. */
  const quiet = async () => {
    while (!stopping()) {
      if (!opts.busy?.() && !(await queueBusy())) return true;
      await sleep(opts.pollMs ?? POLL_MS);
    }
    return false;
  };

  const books = await db.book.findMany({
    where: { status: "ready", user: { email: { in: [...new Set([...emails, ...emails.map((e) => e.toLowerCase())])] } } },
    select: { id: true, userId: true },
    orderBy: { createdAt: "desc" },
  });
  let failsInARow = 0;
  const pass: PacketPass = { books: books.length, ready: 0, started: 0, waiting: 0, problems: [], done: false };
  for (const { id: bookId, userId } of books) {
    for (let look = 1; ; look++) {
      if (!(await quiet())) return pass;
      const r = await lookAt(userId, bookId).catch((err): Look => ({ state: "problem", message: errorMessage(err) }));
      // Only what failed just now counts, not a book still waiting for its next try.
      if (look > 1) failsInARow = r.state === "problem" && r.brokeOff ? failsInARow + 1 : r.state === "started" ? failsInARow : 0;
      if (r.state === "ready") pass.ready++;
      else if (r.state === "waiting") pass.waiting++;
      else if (r.state === "problem") pass.problems.push({ bookId, message: r.message });
      else if (look < MAX_LOOKS) {
        pass.started++;
        if (look === 1) log.info("Making print files for an admin's book", { bookId, ready: pass.ready, of: books.length });
        // Until what was started is done, and then a rest before the next piece.
        if (!(await quiet())) return pass;
        await sleep(opts.restMs ?? REST_MS);
        continue;
      } else pass.problems.push({ bookId, message: "It kept starting again without finishing." });
      break;
    }
    if (failsInARow >= MAX_FAILS_IN_A_ROW) {
      log.warn("Print files keep failing: the rest of the admins' books wait for the next pass", { ...pass });
      return pass;
    }
  }
  pass.done = true;
  // Said when there was something to do or to fix, not every hour.
  if (pass.started || pass.problems.length) log.info("Print files and booklets for the admins' books", { ...pass });
  return pass;
}
