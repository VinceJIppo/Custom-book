/**
 * The published sample books read aloud: one recording for each page and cover, made once by the worker
 * ("sample.voice", sampleVoiceHandler) and played by the Read button (components/flipbook/readAloud.ts) for
 * everyone who opens the sample. An admin starts it for the ones that have none; publishing a sample starts
 * it by itself. Until all of a book's recordings are there, and in every customer's own book, the button
 * uses the voice of the phone or computer. Only the sample books' words are sent to Google, and their
 * people are made up. Google's age rule for these voices is in PROVIDERS.md.
 */
import { createHash } from "node:crypto";
import type { GenerationJob, Prisma } from "@prisma/client";
import { wordsAt, type BookView, type Spot } from "../books/viewTypes";
import { db } from "../db";
import { enqueue } from "../jobs/queue";
import { NotYetError, type JobOutcome } from "../jobs/types";
import { geminiSpeechUsd } from "../providers/gemini/speech";
import { getSpeechProvider } from "../providers/registry";
import { SpeechBusyError, type Sound } from "../providers/speech/types";
import { afterPaid, PermanentProviderError, sumUsage, type Usage } from "../providers/types";
import { getStorage } from "../storage";
import { samplesUser } from "./account";
import { hasSample, STORY_ID } from "./index";
import type { SampleResult } from "./make";

/** Google's "Friendly" voice, which the site's owner chose. A new voice or style here means new recordings. */
export const SAMPLE_VOICE = "Achird";
export const STYLE = "warm and gentle, speaking slowly";

/** Pages asked for at once. Google limits how many a minute, so one book is recorded at a time. */
const AT_ONCE = 2;
/** How long a book waits before it looks again whether it is its turn. */
const TURN_MS = 30_000;
/** Each try goes on from the pages already there. */
const TRIES = 8;
/** Google saying "too many requests" isn't a failed try. The waits in a row that brought no page grow to an hour, and this many cover a used-up day. */
const BUSY_WAITS = 30;
/** Times one page is made when its length is wrong. Every one costs money, so after these an admin decides. */
const TAKES = 3;

const hash = (of: unknown[]) => createHash("sha256").update(JSON.stringify(of)).digest("hex").slice(0, 32);
const countWords = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** Marks that mean something to Google's voices are taken out of the words. */
export const sayable = (words: string) => words.replace(/[<>|]/g, " ").trim();

/** About what reading this aloud costs, at 120 words a minute (the slowest of four real voices). Nothing for the Mock's tones. */
export function voiceEstimateUsd(words: string[]): number {
  if (getSpeechProvider().name === "mock") return 0;
  const text = words.join(" ");
  return geminiSpeechUsd(countWords(text) * 0.5, text.length);
}

interface Clip {
  spot: Spot;
  words: string;
  /** Named after its words and how they are said, so a page that didn't change keeps its recording when the sample is published again. */
  file: string;
}

const FILE = /^[0-9a-f]{32}$/;
const keyOf = (storyId: string, file: string) => `samples/${storyId}/voice/${file}`;
const urlOf = (storyId: string, file: string) => `/samples/${storyId}/voice/${file}`;

/** Everything in a book that is read aloud. */
export function clipsOf(book: BookView): Clip[] {
  const { name, model } = getSpeechProvider();
  return (["front", ...book.pages.map((p) => p.number), "back"] satisfies Spot[]).flatMap((spot) => {
    const words = sayable(wordsAt(book, spot));
    return words ? [{ spot, words, file: hash([name, model, SAMPLE_VOICE, STYLE, words]) }] : [];
  });
}

const voiceOf = (storyId: string, clips: Clip[]) => Object.fromEntries(clips.map((c) => [c.spot, urlOf(storyId, c.file)]));

/** One job for a version and the recordings it needs, so it can't be queued twice. */
const jobId = (storyId: string, version: string, clips: Clip[]) => `vox_${storyId}_${hash([version, ...clips.map((c) => c.file)])}`;

export interface SampleReading {
  storyId: string;
  at: "none" | "making" | "stopped" | "read";
  /** Why making them stopped. */
  problem: string | null;
  /** Being made, and waiting because Google had too many requests. */
  waiting: boolean;
  /** About what making its recordings costs. */
  usd: number;
}

/** Where the recordings of the published samples (or of one) stand. Empty on a copy of the site without Google's voices: tones instead of words would be worse than the phone's own voice. */
export async function sampleReadings(storyId?: string): Promise<SampleReading[]> {
  if (getSpeechProvider().name === "mock") return [];
  const rows = await db.sampleBook.findMany({ where: storyId ? { storyId } : {}, select: { storyId: true, version: true, view: true } });
  const books = rows.map(({ storyId: id, version, view: json }) => {
    const view = json as unknown as BookView;
    const clips = clipsOf(view);
    return { id, clips, job: jobId(id, version, clips), has: clips.every((c) => view.voice?.[c.spot] === urlOf(id, c.file)) };
  });
  const jobs = await db.generationJob.findMany({ where: { id: { in: books.map((b) => b.job) } }, select: { id: true, status: true, error: true, payload: true } });
  return books.map(({ id, clips, has, ...b }) => {
    const job = jobs.find((j) => j.id === b.job);
    const at = has ? "read" : job?.status === "queued" || job?.status === "running" ? "making" : job?.status === "failed" ? "stopped" : "none";
    return { storyId: id, at, problem: at === "stopped" ? (job?.error ?? null) : null, waiting: at === "making" && !!(job?.payload as { busy?: number } | undefined)?.busy, usd: voiceEstimateUsd(clips.map((c) => c.words)) };
  });
}

/** Has a published sample read aloud, once however often it is asked. One that stopped goes on from where it was. */
export async function readSample(storyId: string) {
  if (getSpeechProvider().name === "mock") return;
  const row = await db.sampleBook.findUnique({ where: { storyId }, select: { version: true, view: true } });
  if (!row) return;
  const { version } = row;
  const id = jobId(storyId, version, clipsOf(row.view as unknown as BookView));
  const user = await samplesUser();
  const payload = { storyId, version };
  try {
    await enqueue("sample.voice", payload, { userId: user.id, id, maxAttempts: TRIES });
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err;
    // Also one that was done, for a book that has since been given another voice's recordings: its own are still there.
    await db.generationJob.updateMany({ where: { id, status: { notIn: ["queued", "running"] } }, data: { status: "queued", payload, attempts: 0, error: null, runAfter: new Date(), finishedAt: null } });
  }
}

/** The button: one published sample, or every one that has no recordings yet. */
export async function readSamples(storyId?: string): Promise<SampleResult> {
  for (const r of await sampleReadings(storyId)) if (r.at === "none" || r.at === "stopped") await readSample(r.storyId);
  return { ok: true };
}

/** A sound much shorter or longer than its words take is a page that was cut off, or a voice that ran on. */
function wrongLength({ seconds }: Sound, words: string): string | null {
  const n = countWords(words);
  return seconds >= n / 5 && seconds <= 15 + n * 1.5 ? null : `The voice took ${Math.round(seconds)} seconds for ${n} words ("${words.slice(0, 40)}").`;
}

/** Whether another book is being recorded. Of two that started together, the later one waits. */
async function othersTurn(job: GenerationJob) {
  const others = await db.generationJob.findMany({ where: { type: "sample.voice", status: "running", id: { not: job.id }, lockedUntil: { gt: new Date() } }, select: { id: true, startedAt: true } });
  const started = (j: { startedAt: Date | null }) => j.startedAt?.getTime() ?? 0;
  return others.some((o) => started(o) < started(job) || (started(o) === started(job) && o.id < job.id));
}

/** Makes every recording that isn't there yet, then gives them all to the published book at once: it is never read by two voices. */
export async function sampleVoiceHandler(job: GenerationJob): Promise<JobOutcome> {
  const { storyId, version, busy = 0 } = job.payload as { storyId: string; version: string; busy?: number };
  if (await othersTurn(job)) throw new NotYetError(TURN_MS, { storyId, version, busy });
  const row = await db.sampleBook.findFirst({ where: { storyId, version }, select: { view: true } });
  if (!row) return { result: { skipped: "published again or taken down" } };
  const view = row.view as unknown as BookView;
  const clips = clipsOf(view);
  const speech = getSpeechProvider();
  const storage = getStorage();
  const spent: Usage[] = [];
  // Words said twice in a book are recorded once.
  const todo = [...new Map(clips.map((c) => [c.file, c])).values()];
  const problems: unknown[] = [];
  let made = 0;
  const work = async () => {
    for (let c = todo.shift(); c && !problems.length; c = todo.shift()) {
      try {
        const key = keyOf(storyId, c.file);
        if (await storage.exists(key)) continue;
        for (let take = 1; ; take++) {
          // Published again or taken down meanwhile: nobody would hear the rest, so nothing more is bought.
          if (!(await db.sampleBook.count({ where: { storyId, version } }))) return void todo.splice(0);
          const { value, usage } = await speech.speak({ text: c.words, voice: SAMPLE_VOICE, style: STYLE });
          spent.push(usage);
          const problem = wrongLength(value, c.words);
          if (!problem) {
            await storage.put(key, value.data, value.mimeType);
            made++;
            break;
          }
          if (take === TAKES) throw new PermanentProviderError(problem);
        }
      } catch (err) {
        problems.push(err);
      }
    }
  };
  return afterPaid(spent, async () => {
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    const busyNow = made ? 0 : busy;
    const [problem] = problems;
    // One that will fail again is told first: waiting wouldn't help it.
    const failed = problems.find((p) => !(p instanceof SpeechBusyError));
    if (failed) throw failed;
    if (problem instanceof SpeechBusyError && busyNow < BUSY_WAITS) throw new NotYetError(Math.min(60, 2 ** busyNow) * 60_000, { storyId, version, busy: busyNow + 1 }, problem.message);
    if (problem) throw problem;
    await db.sampleBook.updateMany({ where: { storyId, version }, data: { view: { ...view, voice: voiceOf(storyId, clips) } as unknown as Prisma.InputJsonValue } });
    return { usage: spent.length ? sumUsage(speech.name, spent) : undefined, result: { recordings: clips.length, made } };
  });
}

/** A link to a recording of a story whose sample is public now, or null for anything else. One of words that changed since stays in storage: it is small and nobody in it is real. */
export async function publishedRecording(storyId: string, file: string): Promise<string | null> {
  if (!STORY_ID.test(storyId) || !FILE.test(file)) return null;
  if (!(await hasSample(storyId)) && !(await db.sampleBook.count({ where: { storyId } }))) return null;
  return getStorage().signedUrl(keyOf(storyId, file), 3600);
}
