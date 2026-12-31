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
import { enqueue, retryJob } from "../jobs/queue";
import type { JobOutcome } from "../jobs/types";
import { geminiSpeechUsd } from "../providers/gemini/speech";
import { getSpeechProvider } from "../providers/registry";
import type { Sound } from "../providers/speech/types";
import { afterPaid, PermanentProviderError, sumUsage, type Usage } from "../providers/types";
import { getStorage } from "../storage";
import { samplesUser } from "./account";
import { hasSample, STORY_ID } from "./index";
import type { SampleResult } from "./make";

/** Google's "Friendly" voice, which the site's owner chose. A new voice or style here means new recordings. */
export const SAMPLE_VOICE = "Achird";
export const STYLE = "warm and gentle, speaking slowly";

/** Pages asked for at once: Google limits how many a minute, and books can be read side by side. */
const AT_ONCE = 2;
/** A minute with too many requests is waited out (backoffMs), and each try goes on from the pages already there. */
const TRIES = 8;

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
  const jobs = await db.generationJob.findMany({ where: { id: { in: books.map((b) => b.job) } }, select: { id: true, status: true, error: true } });
  return books.map(({ id, clips, has, ...b }) => {
    const job = jobs.find((j) => j.id === b.job);
    const at = has ? "read" : job?.status === "queued" || job?.status === "running" ? "making" : job?.status === "failed" ? "stopped" : "none";
    return { storyId: id, at, problem: at === "stopped" ? (job?.error ?? null) : null, usd: voiceEstimateUsd(clips.map((c) => c.words)) };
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
  try {
    await enqueue("sample.voice", { storyId, version }, { userId: user.id, id, maxAttempts: TRIES });
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err;
    await retryJob(id, user.id);
  }
}

/** The button: one published sample, or every one that has no recordings yet. */
export async function readSamples(storyId?: string): Promise<SampleResult> {
  for (const r of await sampleReadings(storyId)) if (r.at === "none" || r.at === "stopped") await readSample(r.storyId);
  return { ok: true };
}

/** A sound much shorter or longer than its words take is a page that was cut off, or a voice that ran on. Every new one costs money, so after a few tries an admin decides. */
function checkLength({ seconds }: Sound, words: string, tries: number) {
  const n = countWords(words);
  if (seconds >= n / 5 && seconds <= 15 + n * 1.5) return;
  const problem = `The voice took ${Math.round(seconds)} seconds for ${n} words ("${words.slice(0, 40)}").`;
  throw tries < 3 ? new Error(problem) : new PermanentProviderError(problem);
}

/** Makes every recording that isn't there yet, then gives them all to the published book at once: it is never read by two voices. */
export async function sampleVoiceHandler(job: GenerationJob): Promise<JobOutcome> {
  const { storyId, version } = job.payload as { storyId: string; version: string };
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
  const work = async () => {
    for (let c = todo.shift(); c && !problems.length; c = todo.shift()) {
      try {
        const key = keyOf(storyId, c.file);
        if (await storage.exists(key)) continue;
        const { value, usage } = await speech.speak({ text: c.words, voice: SAMPLE_VOICE, style: STYLE });
        spent.push(usage);
        checkLength(value, c.words, job.attempts);
        await storage.put(key, value.data, value.mimeType);
      } catch (err) {
        problems.push(err);
      }
    }
  };
  return afterPaid(spent, async () => {
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    if (problems.length) throw problems[0];
    await db.sampleBook.updateMany({ where: { storyId, version }, data: { view: { ...view, voice: voiceOf(storyId, clips) } as unknown as Prisma.InputJsonValue } });
    return { usage: spent.length ? sumUsage(speech.name, spent) : undefined, result: { recordings: clips.length, made: spent.length } };
  });
}

/** A recording of a story whose sample is public now, or null for anything else. One of words that changed since stays in storage: it is small and nobody in it is real. */
export async function publishedRecording(storyId: string, file: string) {
  if (!STORY_ID.test(storyId) || !FILE.test(file)) return null;
  if (!(await hasSample(storyId)) && !(await db.sampleBook.count({ where: { storyId } }))) return null;
  return getStorage().get(keyOf(storyId, file));
}
