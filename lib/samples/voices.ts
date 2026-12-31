/**
 * AI voices reading the start of a published sample book, for admins to listen to (/admin/voices).
 * Nothing here reaches customers: the Read button still uses the voice in the reader's own phone or
 * computer. Only the sample books' words are sent, and their people are made up. Each voice is made
 * once for the words it reads, kept in private storage and played from there for free.
 */
import { createHash } from "node:crypto";
import { storyPagesOf, type BookView } from "../books/viewTypes";
import { errorMessage, log } from "../log";
import { geminiSpeechUsd } from "../providers/gemini/speech";
import { getSpeechProvider } from "../providers/registry";
import { recordCost } from "../spending";
import { existsWithin, getStorage } from "../storage";
import { sampleBook } from "./index";

/** Google's own one-word description of each voice, and its name for it. */
export const READING_VOICES = [
  { id: "sulafat", about: "Warm", voice: "Sulafat" },
  { id: "vindemiatrix", about: "Gentle", voice: "Vindemiatrix" },
  { id: "achird", about: "Friendly", voice: "Achird" },
  { id: "gacrux", about: "Mature", voice: "Gacrux" },
] as const;
export type ReadingVoiceId = (typeof READING_VOICES)[number]["id"];
export const READING_VOICE_IDS = READING_VOICES.map((v) => v.id) as [ReadingVoiceId, ...ReadingVoiceId[]];

const STYLE = "warm and gentle, speaking slowly";
/** Enough words to judge a voice by (about 40 seconds): whole pages from the first one until there are this many. */
const ENOUGH_WORDS = 70;
/** A link outlasts an afternoon with the page open. */
const LINK_SECONDS = 6 * 3600;

const countWords = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** The title and the first pages of a book, as one piece each. */
export function passageOf(book: Pick<BookView, "title" | "pages">): string[] {
  const said = [`${book.title}.`];
  let words = 0;
  for (const p of storyPagesOf(book)) {
    if (words >= ENOUGH_WORDS) break;
    const page = p.words.trim();
    if (page) said.push(page);
    words += countWords(page);
  }
  return said;
}

/** What the voice is given: a pause where each page turns. Marks that mean something to Google's voices are taken out of the words. */
export const scriptOf = (passage: string[]) => passage.map((p) => p.replace(/[<>|]/g, " ")).join("\n<long pause>\n");

/** About what one voice costs, read slowly (100 words a minute, on the high side). Nothing for the Mock's tones. */
export function voiceEstimateUsd(passage: string[]): number {
  if (getSpeechProvider().name === "mock") return 0;
  const text = passage.join(" ");
  return geminiSpeechUsd((countWords(text) / 100) * 60, text.length);
}

/** The words, the voice, how it is read and the model all make the name, so a change to any of them is a new sound. */
function keyFor(storyId: string, voice: string, script: string): string {
  const { name, model } = getSpeechProvider();
  return `voice-samples/${storyId}/${createHash("sha256").update(JSON.stringify([name, model, voice, STYLE, script])).digest("hex").slice(0, 32)}.wav`;
}

const linkTo = (key: string) => getStorage().signedUrl(key, LINK_SECONDS);

/** What is read for a story and each voice, with a link to play the ones already made (as far as storage can say in time). Null when the story has no published sample. */
export async function voiceSamples(storyId: string) {
  const book = await sampleBook(storyId);
  if (!book) return null;
  const passage = passageOf(book);
  const script = scriptOf(passage);
  const voices = await Promise.all(
    READING_VOICES.map(async ({ id, about, voice }) => {
      const key = keyFor(storyId, voice, script);
      return { id, about, voice, url: (await existsWithin(key)) ? await linkTo(key) : null };
    }),
  );
  return { title: book.title, passage, voices, eachUsd: voiceEstimateUsd(passage) };
}

export type VoiceResult = { ok: true; url: string } | { ok: false; message: string };

/** Voices being made in this process, so pressing twice never pays twice. */
const making = new Map<string, Promise<void>>();

async function make(key: string, voice: string, script: string, adminId: string) {
  const { value, usage } = await getSpeechProvider().speak({ text: script, voice, style: STYLE });
  await recordCost(adminId, usage.costUsd, { note: "voice.sample" });
  await getStorage().put(key, value, "audio/wav");
}

/** Makes one voice for a story, unless it is there already. */
export async function makeVoice(storyId: string, voiceId: ReadingVoiceId, adminId: string): Promise<VoiceResult> {
  const book = await sampleBook(storyId);
  if (!book) return { ok: false, message: "This story has no published sample any more. Reload the page." };
  const { voice } = READING_VOICES.find((v) => v.id === voiceId)!;
  const script = scriptOf(passageOf(book));
  const key = keyFor(storyId, voice, script);
  try {
    if (!(await getStorage().exists(key))) {
      if (!making.has(key)) making.set(key, make(key, voice, script, adminId).finally(() => making.delete(key)));
      await making.get(key);
    }
    return { ok: true, url: await linkTo(key) };
  } catch (err) {
    log.warn("An AI voice sample couldn't be made", { story: storyId, voice, err: errorMessage(err) });
    return { ok: false, message: `This voice couldn't be made. ${errorMessage(err).slice(0, 300)}` };
  }
}
