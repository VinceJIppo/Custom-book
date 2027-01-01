/**
 * The voices an admin recorded on /admin/voices: their own, or another adult's who records it there
 * themselves. Each is a copy Google makes from two short recordings, which then reads the sample stories
 * there like the other voices, for that admin alone. The recordings are passed on and never stored here.
 * What is kept is each copy's name here and at Google (SiteState) and the stories it read (with the
 * account's files). Deleting a voice, or the account, deletes the copy at Google and those too.
 */
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { errorMessage, log } from "../log";
import { getSpeechProvider } from "../providers/registry";
import { wavSeconds } from "../providers/speech/types";
import { getStorage } from "../storage";
import { CONSENT_SECONDS, OWN_VOICES_MOST, TALK_SECONDS, VOICE_NAME_MOST } from "./ownVoiceRules";

interface Saved {
  /** Its id on the page. */
  key: string;
  /** What the admin calls it. */
  name: string;
  /** The provider's name for the copy, used like the name of any other voice. */
  id: string;
  provider: string;
}

const stateKey = (userId: string) => `own-voice:${userId}`;
/** The first one, from when an admin could have only one, was saved without a key and a name. */
const FIRST = { key: "yours", name: "Your voice" };
export const ownVoiceFiles = (userId: string, key: string) => `users/${userId}/reading-voice${key === FIRST.key ? "" : `-${key}`}/`;

const read = (value: string): Saved[] => {
  const v = JSON.parse(value) as Saved[] | Pick<Saved, "id" | "provider">;
  return Array.isArray(v) ? v : [{ ...FIRST, ...v }];
};

async function saved(userId: string): Promise<Saved[]> {
  const row = await db.siteState.findUnique({ where: { key: stateKey(userId) }, select: { value: true } });
  return row ? read(row.value) : [];
}

/** Saves the list as `edit` makes it from the latest one, also when two devices change it at once. Null leaves it alone. */
async function change(userId: string, edit: (voices: Saved[]) => Saved[] | null): Promise<Saved[] | null> {
  const key = stateKey(userId);
  for (let tries = 0; tries < 8; tries++) {
    const row = await db.siteState.findUnique({ where: { key }, select: { value: true } });
    const next = edit(row ? read(row.value) : []);
    if (!next) return null;
    const value = JSON.stringify(next);
    if (row) {
      const mine = { key, value: row.value };
      const { count } = next.length ? await db.siteState.updateMany({ where: mine, data: { value } }) : await db.siteState.deleteMany({ where: mine });
      if (count) return next;
    } else {
      if (!next.length) return next;
      try {
        await db.siteState.create({ data: { key, value } });
        return next;
      } catch (err) {
        if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
      }
    }
  }
  throw new Error("The list of voices kept changing.");
}

/** This admin's voices, oldest first. One made with another provider can't be used by this one. */
export async function ownVoices(userId: string): Promise<Saved[]> {
  const { name } = getSpeechProvider();
  return (await saved(userId)).filter((v) => v.provider === name);
}

export type OwnVoiceResult = { ok: true; voice: { id: string; name: string } } | { ok: false; message: string };
export type DeletedResult = { ok: true } | { ok: false; message: string };

const fits = (wav: Buffer, { least, most }: { least: number; most: number }) => {
  const seconds = wavSeconds(wav);
  // The page rounds, and a recorder adds a moment of its own.
  return seconds !== null && seconds >= least - 0.5 && seconds <= most + 0.5;
};

/** Why a voice with this name can't be added to these, or nothing. */
function refusal(voices: Saved[], name: string): string {
  if (voices.length >= OWN_VOICES_MOST) return `You have ${OWN_VOICES_MOST} recorded voices, which is the most this page keeps. Delete one first.`;
  if (voices.some((v) => v.name.toLowerCase() === name.toLowerCase())) return `You already have a voice called ${name}. Give this one another name.`;
  return "";
}

/** Has a copy made of the voice in these two WAV files. The provider checks that both are the same person and that the consent sentence was said. */
export async function copyOwnVoice(userId: string, called: string, talk: Buffer, consent: Buffer): Promise<OwnVoiceResult> {
  const name = called.trim().replace(/\s+/g, " ").slice(0, VOICE_NAME_MOST).trim();
  if (!name) return { ok: false, message: "Give this voice a name first." };
  if (!fits(talk, TALK_SECONDS)) return { ok: false, message: `The first recording has to be ${TALK_SECONDS.least} to ${TALK_SECONDS.most} seconds long. Record it again.` };
  if (!fits(consent, CONSENT_SECONDS)) return { ok: false, message: "The second recording has to be the whole sentence and nothing else. Record it again." };
  const no = refusal(await ownVoices(userId), name);
  if (no) return { ok: false, message: no };
  const speech = getSpeechProvider();
  let id: string;
  try {
    id = await speech.copyVoice({ talk, consent });
  } catch (err) {
    log.warn("A copy of an admin's voice couldn't be made", { err: errorMessage(err) });
    return { ok: false, message: `This voice couldn't be made. ${errorMessage(err).slice(0, 300)}` };
  }
  const voice: Saved = { key: crypto.randomUUID().slice(0, 8), name, id, provider: speech.name };
  let why = "This voice couldn't be saved. Reload the page and try again.";
  try {
    const list = await change(userId, (all) => {
      // Made on two devices at once, the second may not fit any more.
      const no = refusal(all.filter((v) => v.provider === speech.name), name);
      if (no) why = no;
      return no ? null : [...all, voice];
    });
    if (list) return { ok: true, voice: { id: voice.key, name } };
  } catch (err) {
    log.warn("A copy of an admin's voice couldn't be saved", { err: errorMessage(err) });
  }
  // Nobody could find this copy again, so it doesn't stay at Google.
  await speech.deleteVoice(id).catch((e) => log.error("A copy of an admin's voice was left at the provider", { id, err: errorMessage(e) }));
  return { ok: false, message: why };
}

/** Deletes the copy at the provider, then what it read and what is known of it. Throws when the provider or storage can't: nothing is forgotten that still exists. */
export async function deleteOwnVoice(userId: string, key: string) {
  const own = (await saved(userId)).find((v) => v.key === key);
  if (!own) return;
  const speech = getSpeechProvider();
  if (own.provider === speech.name) await speech.deleteVoice(own.id);
  else log.warn("A copy of an admin's voice belongs to a provider that isn't used any more, so it couldn't be deleted there", { provider: own.provider, id: own.id });
  await getStorage().deletePrefix(ownVoiceFiles(userId, key));
  await change(userId, (all) => all.filter((v) => v.key !== key));
  // A reading saved in between; one saved after this is removed where it is made (voices.ts).
  await getStorage().deletePrefix(ownVoiceFiles(userId, key));
}

/** Every one, for an account that is deleted. At the same time, as the provider may be slow to answer, and one that can't be deleted never keeps the others. */
export async function deleteOwnVoices(userId: string) {
  const done = await Promise.allSettled((await saved(userId)).map(({ key }) => deleteOwnVoice(userId, key)));
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
}
