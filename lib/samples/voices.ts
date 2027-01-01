/**
 * AI voices reading the start of a published sample book, for admins to compare (/admin/voices). What is
 * made here is only for them: the recordings everyone hears are in reading.ts. Only the sample books'
 * words are sent, and their people are made up. Each voice is made once for the words it reads, kept in
 * private storage and played from there for free. An admin can add copies of recorded voices (ownVoice.ts).
 */
import { createHash } from "node:crypto";
import { storyPagesOf, type BookView } from "../books/viewTypes";
import { errorMessage, log } from "../log";
import { getSpeechProvider } from "../providers/registry";
import { recordCost } from "../spending";
import { existsWithin, getStorage } from "../storage";
import { sampleBook } from "./index";
import { ownVoiceFiles, ownVoices } from "./ownVoice";
import { sayable, SAMPLE_VOICE, STYLE, voiceEstimateUsd } from "./reading";

/** Google's own one-word description of each voice, and its name for it. */
const googles = (list: Record<string, string>) => Object.entries(list).map(([voice, about]) => ({ id: voice.toLowerCase(), about, voice }));
/** The ones to start with. */
export const READING_VOICES = googles({ Sulafat: "Warm", Vindemiatrix: "Gentle", Achird: "Friendly", Gacrux: "Mature" });
/** The rest of Google's ready-made voices, to try (its speech-generation page, December 2026), calm ones first. */
export const MORE_VOICES = googles({
  Achernar: "Soft",
  Despina: "Smooth",
  Algieba: "Smooth",
  Callirrhoe: "Easy-going",
  Umbriel: "Easy-going",
  Schedar: "Even",
  Enceladus: "Breathy",
  Zubenelgenubi: "Casual",
  Aoede: "Breezy",
  Leda: "Youthful",
  Autonoe: "Bright",
  Zephyr: "Bright",
  Sadachbia: "Lively",
  Puck: "Upbeat",
  Laomedeia: "Upbeat",
  Fenrir: "Excitable",
  Erinome: "Clear",
  Iapetus: "Clear",
  Sadaltager: "Knowledgeable",
  Charon: "Informative",
  Rasalgethi: "Informative",
  Pulcherrima: "Forward",
  Kore: "Firm",
  Orus: "Firm",
  Alnilam: "Firm",
  Algenib: "Gravelly",
});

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
  const listed = (list: typeof READING_VOICES) => Promise.all(list.map(async ({ id, about, voice }) => ({ id, about, voice, reads: voice === SAMPLE_VOICE, url: await urlOf(keyFor(storyId, voice, script)) })));
  const [voices, more, own] = await Promise.all([
    listed(READING_VOICES),
    listed(MORE_VOICES),
    ownVoices(adminId).then((mine) => Promise.all(mine.map(async ({ key, name, id }) => ({ id: key, name, url: await urlOf(keyFor(storyId, id, script, ownVoiceFiles(adminId, key))) })))),
  ]);
  return { title: book.title, passage, voices, more, own, eachUsd: voiceEstimateUsd(passage) };
}

export type VoiceResult = { ok: true; url: string } | { ok: false; message: string };

/** Voices being made in this process, so pressing twice never pays twice. */
const making = new Map<string, Promise<void>>();

/** `recorded`: which one of the admin's own it is, if it is one. */
async function make(key: string, voice: string, script: string, adminId: string, recorded?: string) {
  const { value, usage } = await getSpeechProvider().speak({ text: script, voice, style: STYLE });
  await recordCost(adminId, usage.costUsd, { note: "voice.sample" });
  await getStorage().put(key, value.data, value.mimeType);
  // Deleted meanwhile: nothing it says is kept.
  if (recorded && !(await ownVoices(adminId)).some((v) => v.key === recorded)) {
    await getStorage().delete(key);
    throw new Error("It was deleted meanwhile.");
  }
}

/** Makes one voice for a story, unless it is there already. `voiceId`: one on the page. */
export async function makeVoice(storyId: string, voiceId: string, adminId: string): Promise<VoiceResult> {
  const book = await sampleBook(storyId);
  if (!book) return { ok: false, message: "This story has no published sample any more. Reload the page." };
  const ready = [...READING_VOICES, ...MORE_VOICES].find((v) => v.id === voiceId)?.voice;
  const own = ready ? undefined : (await ownVoices(adminId)).find((v) => v.key === voiceId);
  const voice = ready ?? own?.id;
  if (!voice) return { ok: false, message: "This voice isn't here any more. Reload the page." };
  const script = scriptOf(passageOf(book));
  const key = keyFor(storyId, voice, script, own && ownVoiceFiles(adminId, own.key));
  try {
    if (!(await getStorage().exists(key))) {
      if (!making.has(key)) making.set(key, make(key, voice, script, adminId, own?.key).finally(() => making.delete(key)));
      await making.get(key);
    }
    return { ok: true, url: await linkTo(key) };
  } catch (err) {
    log.warn("An AI voice sample couldn't be made", { story: storyId, voice: voiceId, err: errorMessage(err) });
    return { ok: false, message: `This voice couldn't be made. ${errorMessage(err).slice(0, 300)}` };
  }
}
