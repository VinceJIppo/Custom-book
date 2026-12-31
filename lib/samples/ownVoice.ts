/**
 * An admin's own voice on /admin/voices: a copy Google makes from two short recordings, which then reads
 * the sample stories there like the other voices, for that admin alone. The recordings are passed on and
 * never stored here. What is kept is Google's name for the copy (SiteState) and the stories it read (with the
 * account's files). Deleting the voice, or the account, deletes the copy at Google and those too.
 */
import { db } from "../db";
import { errorMessage, log } from "../log";
import { getSpeechProvider } from "../providers/registry";
import { wavSeconds } from "../providers/speech/types";
import { getStorage } from "../storage";
import { CONSENT_SECONDS, TALK_SECONDS } from "./ownVoiceRules";

interface Saved {
  /** The provider's name for the copy, used like the name of any other voice. */
  id: string;
  provider: string;
}

const stateKey = (userId: string) => `own-voice:${userId}`;
export const ownVoiceFiles = (userId: string) => `users/${userId}/reading-voice/`;

async function saved(userId: string): Promise<Saved | null> {
  const row = await db.siteState.findUnique({ where: { key: stateKey(userId) }, select: { value: true } });
  return row ? (JSON.parse(row.value) as Saved) : null;
}

/** The provider's name for this admin's voice, or null. One made with another provider can't be used by this one. */
export async function ownVoice(userId: string): Promise<string | null> {
  const own = await saved(userId);
  return own?.provider === getSpeechProvider().name ? own.id : null;
}

export type OwnVoiceResult = { ok: true } | { ok: false; message: string };

const fits = (wav: Buffer, { least, most }: { least: number; most: number }) => {
  const seconds = wavSeconds(wav);
  // The page rounds, and a recorder adds a moment of its own.
  return seconds !== null && seconds >= least - 0.5 && seconds <= most + 0.5;
};

/** Has a copy made of the voice in these two WAV files. The provider checks that both are the same person and that the consent sentence was said. */
export async function copyOwnVoice(userId: string, talk: Buffer, consent: Buffer): Promise<OwnVoiceResult> {
  if (!fits(talk, TALK_SECONDS)) return { ok: false, message: `The first recording has to be ${TALK_SECONDS.least} to ${TALK_SECONDS.most} seconds long. Record it again.` };
  if (!fits(consent, CONSENT_SECONDS)) return { ok: false, message: "The second recording has to be the whole sentence and nothing else. Record it again." };
  if (await ownVoice(userId)) return { ok: false, message: "You already have a voice here. Reload the page to see it." };
  const speech = getSpeechProvider();
  let id: string;
  try {
    id = await speech.copyVoice({ talk, consent });
  } catch (err) {
    log.warn("A copy of an admin's voice couldn't be made", { err: errorMessage(err) });
    return { ok: false, message: `Your voice couldn't be made. ${errorMessage(err).slice(0, 300)}` };
  }
  const value = JSON.stringify({ id, provider: speech.name } satisfies Saved);
  try {
    // One made with another provider is of no more use. Only one can be saved, also when the button is pressed on two devices.
    await db.siteState.deleteMany({ where: { key: stateKey(userId), NOT: { value: { contains: `"provider":"${speech.name}"` } } } });
    await db.siteState.create({ data: { key: stateKey(userId), value } });
  } catch (err) {
    // Nobody could find this copy again, so it doesn't stay at Google.
    await speech.deleteVoice(id).catch((e) => log.error("A copy of an admin's voice was left at the provider", { id, err: errorMessage(e) }));
    log.warn("A copy of an admin's voice couldn't be saved", { err: errorMessage(err) });
    return { ok: false, message: "Your voice couldn't be saved. Reload the page and try again." };
  }
  return { ok: true };
}

/** Deletes the copy at the provider, then what it read and what is known of it. Throws when the provider or storage can't: nothing is forgotten that still exists. */
export async function deleteOwnVoice(userId: string) {
  const own = await saved(userId);
  if (!own) return;
  const speech = getSpeechProvider();
  if (own.provider === speech.name) await speech.deleteVoice(own.id);
  else log.warn("A copy of an admin's voice belongs to a provider that isn't used any more, so it couldn't be deleted there", { provider: own.provider, id: own.id });
  await getStorage().deletePrefix(ownVoiceFiles(userId));
  await db.siteState.deleteMany({ where: { key: stateKey(userId) } });
  // A reading saved in between; one saved after this is removed where it is made (voices.ts).
  await getStorage().deletePrefix(ownVoiceFiles(userId));
}
