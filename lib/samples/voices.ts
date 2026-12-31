/**
 * AI voices reading the start of a published sample book, for admins to compare (/admin/voices). What is
 * made here is only for them: the recordings everyone hears are in reading.ts. Only the sample books'
 * words are sent, and their people are made up. Each voice is made once for the words it reads, kept in
 * private storage and played from there for free. An admin can add a copy of their own voice (ownVoice.ts).
 */
import { createHash } from "node:crypto";
import { storyPagesOf, type BookView } from "../books/viewTypes";
import { errorMessage, log } from "../log";
import { getSpeechProvider } from "../providers/registry";
import { recordCost } from "../spending";
import { existsWithin, getStorage } from "../storage";
import { sampleBook } from "./index";
import { ownVoice, ownVoiceFiles } from "./ownVoice";
import { OWN_VOICE } from "./ownVoiceRules";
import { sayable, SAMPLE_VOICE, STYLE, voiceEstimateUsd } from "./reading";

/** Google's own one-word description of each voice, and its name for it. */
export const READING_VOICES = [
  { id: "sulafat", about: "Warm", voice: "Sulafat" },
  { id: "vindemiatrix", about: "Gentle", voice: "Vindemiatrix" },
  { id: "achird", about: "Friendly", voice: "Achird" },
  { id: "gacrux", about: "Mature", voice: "Gacrux" },
] as const;
export type ReadingVoiceId = (typeof READING_VOICES)[number]["id"] | typeof OWN_VOICE;
export const READING_VOICE_IDS = [OWN_VOICE, ...READING_VOICES.map((v) => v.id)] as [ReadingVoiceId, ...ReadingVoiceId[]];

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

/** What the voice is given: a pause where each page turns. */
export const scriptOf = (passage: string[]) => passage.map(sayable).join("\n<long pause>\n");

/** The words, the voice, how it is read and the model all make the name, so a change to any of them is a new sound. */
function keyFor(storyId: string, voice: string, script: string, folder = "voice-samples/"): string {
  const { name, model } = getSpeechProvider();
  return `${folder}${storyId}/${createHash("sha256").update(JSON.stringify([name, model, voice, STYLE, script])).digest("hex").slice(0, 32)}`;
}

const linkTo = (key: string) => getStorage().signedUrl(key, LINK_SECONDS);

/** What is read for a story and each voice, with a link to play the ones already made (as far as storage can say in time). Null when the story has no published sample. */
export async function voiceSamples(storyId: string, adminId: string) {
  const book = await sampleBook(storyId);
  if (!book) return null;
  const passage = passageOf(book);
  const script = scriptOf(passage);
  const urlOf = async (key: string) => ((await existsWithin(key)) ? await linkTo(key) : null);
  const own = await ownVoice(adminId);
  const voices = await Promise.all(READING_VOICES.map(async ({ id, about, voice }) => ({ id, about, voice, reads: voice === SAMPLE_VOICE, url: await urlOf(keyFor(storyId, voice, script)) })));
  return { title: book.title, passage, voices, own: own ? { url: await urlOf(keyFor(storyId, own, script, ownVoiceFiles(adminId))) } : null, eachUsd: voiceEstimateUsd(passage) };
}

export type VoiceResult = { ok: true; url: string } | { ok: false; message: string };

/** Voices being made in this process, so pressing twice never pays twice. */
const making = new Map<string, Promise<void>>();

async function make(key: string, voice: string, script: string, adminId: string) {
  const { value, usage } = await getSpeechProvider().speak({ text: script, voice, style: STYLE });
  await recordCost(adminId, usage.costUsd, { note: "voice.sample" });
  await getStorage().put(key, value.data, value.mimeType);
  // Deleted meanwhile: nothing it says is kept.
  if (key.startsWith(ownVoiceFiles(adminId)) && (await ownVoice(adminId)) !== voice) {
    await getStorage().delete(key);
    throw new Error("Your voice was deleted meanwhile.");
  }
}

/** Makes one voice for a story, unless it is there already. */
export async function makeVoice(storyId: string, voiceId: ReadingVoiceId, adminId: string): Promise<VoiceResult> {
  const book = await sampleBook(storyId);
  if (!book) return { ok: false, message: "This story has no published sample any more. Reload the page." };
  const own = voiceId === OWN_VOICE;
  const voice = own ? await ownVoice(adminId) : READING_VOICES.find((v) => v.id === voiceId)!.voice;
  if (!voice) return { ok: false, message: "Your voice isn't here any more. Reload the page." };
  const script = scriptOf(passageOf(book));
  const key = keyFor(storyId, voice, script, own ? ownVoiceFiles(adminId) : undefined);
  try {
    if (!(await getStorage().exists(key))) {
      if (!making.has(key)) making.set(key, make(key, voice, script, adminId).finally(() => making.delete(key)));
      await making.get(key);
    }
    return { ok: true, url: await linkTo(key) };
  } catch (err) {
    log.warn("An AI voice sample couldn't be made", { story: storyId, voice: voiceId, err: errorMessage(err) });
    return { ok: false, message: `This voice couldn't be made. ${errorMessage(err).slice(0, 300)}` };
  }
}
