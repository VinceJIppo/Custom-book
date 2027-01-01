/**
 * Overnight pictures: every picture of a book goes to the image service's batch
 * queue in one request (about half price, done within a day). When the batch
 * finishes, each picture is handed to the normal picture job, which checks it,
 * enlarges it for print and saves it, without drawing it again.
 * Anything the batch couldn't draw falls back to a normal (full-price) picture.
 */
import type { Book, GenerationJob, Prisma } from "@prisma/client";
import { db } from "../../db";
import { getConfig } from "../../config";
import { log } from "../../log";
import { enqueue, enqueueMany } from "../queue";
import { getImageProvider } from "../../providers/registry";
import { supportsBatch, type BatchImageProvider, type BatchItem, type BatchResult, type BatchState, type ImageProvider } from "../../providers/image/types";
import { afterPaid, PermanentProviderError, sumUsage, type ImageData, type Usage, type WithUsage } from "../../providers/types";
import { recordCost } from "../../spending";
import { getStorage, keys } from "../../storage";
import { COVER_KEY, picturesUnderway } from "../../books/pictures";
import { maybeFinalizeBook } from "./finalize";
import { coverArtArgs, pageArtArgs, prepareIllustration } from "./illustrate";
import type { JobOutcome } from "../types";

/** Batches that haven't finished after this long are treated as expired (Gemini's target is 24 hours). */
export const BATCH_GIVE_UP_HOURS = 30;

interface PollPayload {
  names: string[];
  keys: string[];
  startedAt: string;
}

async function loadBook(job: GenerationJob) {
  const book = job.bookId ? await db.book.findUnique({ where: { id: job.bookId } }) : null;
  if (!book) throw new PermanentProviderError("Book no longer exists");
  return book;
}

/** A picture job for each key (a page id or "cover"), with the payload `extra` gives it. */
function pictureJobs(book: Book, pictureKeys: string[], extra: (key: string) => Record<string, unknown> = () => ({})) {
  return pictureKeys.map((k) =>
    k === COVER_KEY
      ? { type: "book.cover" as const, payload: extra(k) as Prisma.InputJsonValue, opts: { userId: book.userId, bookId: book.id } }
      : { type: "page.illustrate" as const, payload: { ...extra(k), pageId: k } as Prisma.InputJsonValue, opts: { userId: book.userId, bookId: book.id, pageId: k } },
  );
}

/** Full-price pictures for the given keys (page ids or "cover"), e.g. when the batch didn't draw them. One insert for them all. */
async function queueSingles(book: Book, pictureKeys: string[], tx: Prisma.TransactionClient = db) {
  await enqueueMany(pictureJobs(book, pictureKeys), tx);
}

async function waitingKeys(book: Book) {
  const pages = await db.page.findMany({ where: { bookId: book.id, kind: "story", imageStatus: "pending" }, select: { id: true }, orderBy: { index: "asc" } });
  // A parent's own redraw that is being drawn already isn't drawn here too.
  const busy = await picturesUnderway(book.id);
  return [...pages.map((p) => p.id), ...(book.coverImageKey ? [] : [COVER_KEY])].filter((k) => !busy.has(k));
}

/** If the batch can't be sent at all, the book still gets its pictures the normal way. */
export async function batchGaveUp(job: GenerationJob) {
  const book = job.bookId ? await db.book.findUnique({ where: { id: job.bookId } }) : null;
  if (!book) return;
  const pending = job.type === "book.batch.poll" ? (job.payload as unknown as PollPayload).keys : await waitingKeys(book);
  await queueSingles(book, pending);
}

export async function batchHandler(job: GenerationJob): Promise<JobOutcome> {
  const book = await loadBook(job);
  const provider = getImageProvider();
  const pictureKeys = await waitingKeys(book);
  if (!pictureKeys.length) {
    // An earlier batch that failed, tried again after its pictures were drawn another way.
    await maybeFinalizeBook(book.id);
    return { result: { pictures: 0 } };
  }
  if (!supportsBatch(provider)) {
    await queueSingles(book, pictureKeys);
    return { result: { pictures: pictureKeys.length, fallback: "provider has no batch mode" } };
  }

  const items: BatchItem[] = [];
  for (const k of pictureKeys) {
    const args = k === COVER_KEY ? await coverArtArgs(book) : await pageArtArgs(await db.page.findUniqueOrThrow({ where: { id: k }, include: { book: true } }));
    items.push({ key: k, req: (await prepareIllustration(args)).request() });
  }

  let names: string[];
  try {
    names = await provider.submitIllustrationBatch(items, `StoryStar ${book.title ?? book.id}`);
  } catch (err) {
    if (!(err as { permanent?: boolean }).permanent) throw err;
    // The batch service refused (for example, the model has no batch mode): draw them now instead.
    log.warn("Overnight batch refused; drawing pictures now instead", { bookId: book.id, err: String(err) });
    await queueSingles(book, pictureKeys);
    return { result: { pictures: pictureKeys.length, fallback: String(err).slice(0, 200) } };
  }
  const payload: PollPayload = { names, keys: pictureKeys, startedAt: new Date().toISOString() };
  try {
    await enqueue("book.batch.poll", payload as unknown as Prisma.InputJsonValue, {
      userId: book.userId,
      bookId: book.id,
      runAfter: new Date(Date.now() + getConfig().BATCH_POLL_SECONDS * 1000),
    });
  } catch (err) {
    if (await db.book.count({ where: { id: book.id } })) throw err;
    // The book (or its child) was deleted while its pictures were being sent: nobody would ever collect them.
    await stopBatches([{ id: job.id, userId: book.userId, bookId: book.id, payload, unpaid: false }]);
    throw new PermanentProviderError("Book no longer exists");
  }
  return { result: { pictures: pictureKeys.length, batches: names } };
}

export async function batchPollHandler(job: GenerationJob): Promise<JobOutcome> {
  const book = await loadBook(job);
  const payload = job.payload as unknown as PollPayload;
  const provider = getImageProvider();
  if (!supportsBatch(provider)) {
    await queueSingles(book, payload.keys);
    return { result: { fallback: "provider has no batch mode" } };
  }
  const tooOld = Date.now() - new Date(payload.startedAt).getTime() > BATCH_GIVE_UP_HOURS * 3600_000;

  // Each picture is stored as soon as it is decoded, and let go: a whole book's pictures at once
  // took hundreds of MB on the machine the website shares. A picture that can't be stored stops the
  // collection (after the batch is charged, below) and the job tries again.
  const storage = getStorage();
  const drawn = new Set<string>();
  const ready: Array<{ key: string; storageKey: string; usage: Usage }> = [];
  let storeError: unknown = null;
  const store = async (key: string, image: WithUsage<ImageData>) => {
    if (storeError || !payload.keys.includes(key) || drawn.has(key)) return;
    try {
      const ext = image.value.mimeType === "image/png" ? "png" : image.value.mimeType === "image/svg+xml" ? "svg" : "jpg";
      const storageKey = `${keys.bookPrefix(book.userId, book.childId, book.id)}batch/${job.id}-${key}.${ext}`;
      await storage.put(storageKey, image.value.data, image.value.mimeType);
      ready.push({ key, storageKey, usage: image.usage });
      drawn.add(key);
    } catch (err) {
      storeError = err;
    }
  };

  // One batch at a time: a finished batch's answer holds all of its pictures. First each one's
  // state, with nothing decoded, so nothing is stored while one is still being drawn. The last one is
  // collected as it is read, since by then every other batch is known to have finished.
  const statuses: Array<{ state: BatchState; results?: BatchResult[] }> = [];
  for (const [i, name] of payload.names.entries()) {
    const last = i === payload.names.length - 1;
    const status = await provider.getIllustrationBatch(name, last ? { onImage: store } : { images: false });
    statuses.push(status);
    if ((status.state === "pending" || status.state === "running") && !tooOld) {
      // Check again later. Each check is its own short job, so workers are never tied up waiting.
      await enqueue("book.batch.poll", payload as unknown as Prisma.InputJsonValue, {
        userId: book.userId,
        bookId: book.id,
        runAfter: new Date(Date.now() + Math.max(getConfig().BATCH_POLL_SECONDS, 0) * 1000),
      });
      return { result: { waiting: statuses.map((s) => s.state) } };
    }
  }
  // Then the other finished batches' pictures, one batch at a time.
  for (const [i, name] of payload.names.slice(0, -1).entries()) {
    if (statuses[i].state === "succeeded" && !storeError) statuses[i] = await provider.getIllustrationBatch(name, { onImage: store });
  }

  // The batch is paid for at the image service once it has finished, whatever happens to the book
  // next: charged here, when it is collected. The picture jobs below only count each draw.
  // (A retry of this same job after a failure below was already charged, so it isn't charged again.)
  const paid = batchCost(provider.name, statuses);
  const usage = job.costUsd > 0 ? undefined : paid;
  return afterPaid(usage, async () => {
    // A provider that returns its pictures in the results instead (the offline one) has them stored here.
    for (const s of statuses) for (const r of s.results ?? []) if (r.image && s.state === "succeeded") await store(r.key, r.image);
    if (storeError) throw storeError;
    // In the book's own order, whichever batch each picture came back in.
    const place = new Map(payload.keys.map((k, i) => [k, i]));
    ready.sort((a, b) => place.get(a.key)! - place.get(b.key)!);
    const missing = payload.keys.filter((k) => !drawn.has(k));
    const queued = await db.$transaction(async (tx) => {
      // The book (or its child) was deleted while the batch ran: nothing to hand on.
      if (!(await tx.book.findUnique({ where: { id: book.id }, select: { id: true } }))) return false;
      // Already charged above: each picture job counts its draw (MAX_DRAWS_PER_PICTURE) at no cost.
      const predrawn = new Map(ready.map((r) => [r.key, { predrawnKey: r.storageKey, predrawnUsage: { ...r.usage, costUsd: 0, imageCalls: 1 } satisfies Usage }]));
      await enqueueMany([...pictureJobs(book, [...predrawn.keys()], (k) => predrawn.get(k)!), ...pictureJobs(book, missing)], tx);
      return true;
    });
    if (!queued) {
      for (const r of ready) await storage.delete(r.storageKey).catch(() => undefined);
      return { usage, result: { drawn: ready.length, gone: true } };
    }
    if (missing.length) log.warn("Overnight batch missed some pictures; drawing them now", { bookId: book.id, missing: missing.length, states: statuses.map((s) => s.state) });
    return { usage, result: { drawn: ready.length, redrawnNow: missing.length, states: statuses.map((s) => s.state) } };
  });
}

/** What the finished batches cost at the image service (every picture they drew), or undefined. */
function batchCost(provider: string, statuses: Array<{ state: BatchState; results?: BatchResult[] }>): Usage | undefined {
  const parts = statuses.filter((s) => s.state === "succeeded").flatMap((s) => (s.results ?? []).flatMap((r) => (r.image ? [r.image.usage] : r.usage ? [r.usage] : [])));
  if (!parts.length) return undefined;
  return { ...sumUsage(provider, parts), imageCalls: parts.reduce((n, u) => n + (u.imageCalls ?? 1), 0) };
}

/**
 * A batch check that will never run now (its book or account is being deleted) whose batches
 * already finished: the image service bills those pictures anyway, so they are charged here.
 * Best effort: a failure is logged and never blocks the delete.
 */
async function chargeFinishedBatches(poll: { id: string; userId: string; bookId: string | null; payload: unknown }, provider: ImageProvider & BatchImageProvider) {
  const names = (poll.payload as { names?: string[] } | null)?.names ?? [];
  try {
    // One batch at a time, with no picture decoded: only the cost is needed.
    const statuses: Array<{ state: BatchState; results?: BatchResult[] }> = [];
    for (const n of names) statuses.push(await provider.getIllustrationBatch(n, { images: false }));
    const cost = batchCost(provider.name, statuses);
    if (!cost?.costUsd) return;
    await recordCost(poll.userId, cost.costUsd, { bookId: poll.bookId, jobId: poll.id, note: "book.batch.poll (cancelled)" });
    log.info("Charged a finished overnight batch whose book is being deleted", { jobId: poll.id, costUsd: cost.costUsd });
  } catch (err) {
    log.warn("Couldn't check a finished overnight batch before deleting it", { jobId: poll.id, err: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * A job that waits for overnight batches, about to be deleted. `unpaid`: it was still queued, no worker will
 * run it now, and what its batches cost was not charged yet (a check that failed while storing the pictures
 * was: it waits for its next try with the cost on it).
 */
export interface TakenPoll {
  id: string;
  userId: string;
  bookId: string | null;
  payload: unknown;
  unpaid: boolean;
}

/**
 * Takes the matching jobs' batch checks off the queue, so no worker collects (and charges) a batch while
 * stopBatches does. A check already running collects and charges it itself.
 */
export async function takeBatchPolls(where: Prisma.GenerationJobWhereInput, client: Prisma.TransactionClient = db): Promise<TakenPoll[]> {
  const polls = await client.generationJob.findMany({
    where: { AND: [where, { type: "book.batch.poll", status: { in: ["queued", "running"] } }] },
    select: { id: true, userId: true, bookId: true, status: true, payload: true },
  });
  const taken: TakenPoll[] = [];
  for (const { status, ...poll } of polls) {
    const claim = async (more: Prisma.GenerationJobWhereInput) => (await client.generationJob.updateMany({ where: { id: poll.id, status: "queued", ...more }, data: { status: "cancelled" } })).count === 1;
    const unpaid = status === "queued" && (await claim({ costUsd: 0 }));
    if (!unpaid) await claim({});
    taken.push({ ...poll, unpaid });
  }
  return taken;
}

/**
 * Stops the overnight batches these jobs waited for, and deletes them at the image provider. A batch that
 * already finished is charged first (the image service bills it either way). Best effort: a failure
 * is logged and never blocks the delete.
 */
export async function stopBatches(polls: TakenPoll[]): Promise<number> {
  const names = [...new Set(polls.flatMap((j) => (j.payload as { names?: string[] } | null)?.names ?? []))];
  if (!names.length) return 0;
  const provider = getImageProvider();
  if (!supportsBatch(provider)) return 0;
  for (const poll of polls) if (poll.unpaid) await chargeFinishedBatches(poll, provider);
  if (!provider.cancelIllustrationBatch) return 0;
  let cancelled = 0;
  for (const name of names) {
    try {
      await provider.cancelIllustrationBatch(name);
      cancelled++;
    } catch (err) {
      log.warn("Couldn't cancel an overnight batch", { name, err: err instanceof Error ? err.message : String(err) });
    }
  }
  return cancelled;
}

/** Stops the overnight batches of the matching jobs (their book or whole account is being deleted). */
export async function cancelProviderBatches(where: Prisma.GenerationJobWhereInput) {
  return stopBatches(await takeBatchPolls(where));
}
