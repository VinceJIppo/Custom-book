/** What Google asks for to copy a voice (aistudio.google.com/docs/voice-replication, December 2026), for the page and the server. */

/** The id of the admin's own voice beside the ones in READING_VOICES. */
export const OWN_VOICE = "yours";

/** Natural talk in the voice to copy. */
export const TALK_SECONDS = { least: 10, most: 30 };
/** The sentence below takes about 7 seconds. */
export const CONSENT_SECONDS = { least: 3, most: 20 };
/** Said by the same person, word for word, or Google refuses. */
export const CONSENT_SENTENCE = "I am the owner of this voice and I consent to Google using this voice to create a synthetic voice model.";
/** Samples a second Google advises for both recordings. */
export const RECORDING_RATE = 24_000;

/** Something to read for the first recording: the start of the story, up to the end of a sentence, about 20 seconds. */
export function talkText(pages: string[]): string {
  const start = pages.join(" ").split(/\s+/).filter(Boolean).slice(0, 60).join(" ");
  const whole = /^.*[.!?][\u201d\u2019"']?(?=\s|$)/.exec(start)?.[0] ?? "";
  return whole.split(" ").length >= 30 ? whole : start;
}
