import type { WithUsage } from "../types";

export interface Sound {
  data: Buffer;
  mimeType: "audio/mpeg" | "audio/wav";
  /** How long it plays. */
  seconds: number;
}

export interface SpeechRequest {
  /** Exactly the words to say. */
  text: string;
  /** The provider's own name for the voice. */
  voice: string;
  /** How to say them, in a few words. Never read out. */
  style: string;
}

/** The provider had too many requests. Nothing was made or paid: the same request works later. */
export class SpeechBusyError extends Error {}

/** Reads words aloud in a computer-made voice. The answer is one whole sound file. */
export interface SpeechProvider {
  readonly name: string;
  readonly model: string;
  speak(req: SpeechRequest): Promise<WithUsage<Sound>>;
  /** Copies the voice of an adult who talks in one WAV file and gives permission in the other. Its answer is a name to use as `voice`. */
  copyVoice(recordings: { talk: Buffer; consent: Buffer }): Promise<string>;
  /** Deletes such a copy. One that is gone already is fine. */
  deleteVoice(id: string): Promise<void>;
}

/** Google's speech and the Mock's: 24,000 samples a second, one channel, two bytes each. */
export const SPEECH_RATE = 24_000;

/** Thousands of bits a second an MP3's header can name: MPEG 1, then the lower sample rates (speech). */
const MP3_KBPS = [
  [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
];

/** How long an MP3 plays, from its size and the rate its first frame names (it can start with a title block). Null when it isn't one. */
export function mp3Seconds(mp3: Buffer): number | null {
  // The block's size is in four bytes of seven bits.
  const at = mp3.length > 10 && mp3.toString("latin1", 0, 3) === "ID3" ? 10 + mp3.subarray(6, 10).reduce((n, b) => n * 128 + b, 0) : 0;
  // Eleven bits set, then the version (never 1) and "layer 3".
  if (at + 4 > mp3.length || mp3[at] !== 0xff || (mp3[at + 1] & 0xe6) !== 0xe2 || ((mp3[at + 1] >> 3) & 3) === 1) return null;
  const kbps = MP3_KBPS[((mp3[at + 1] >> 3) & 3) === 3 ? 0 : 1][(mp3[at + 2] >> 4) - 1];
  return kbps ? ((mp3.length - at) * 8) / (kbps * 1000) : null;
}

/** How long a WAV file plays, from its own header and sound data (it can carry other data after the sound). Null when it isn't a WAV file with sound in it. */
export function wavSeconds(wav: Buffer): number | null {
  if (wav.length < 12 || wav.toString("latin1", 0, 4) !== "RIFF" || wav.toString("latin1", 8, 12) !== "WAVE") return null;
  let bytesPerSecond = 0;
  for (let at = 12; at + 8 <= wav.length; ) {
    const kind = wav.toString("latin1", at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    if (kind === "fmt " && at + 20 <= wav.length) bytesPerSecond = wav.readUInt32LE(at + 16);
    if (kind === "data") {
      const seconds = bytesPerSecond ? Math.min(size, wav.length - at - 8) / bytesPerSecond : 0;
      return seconds > 0 ? seconds : null;
    }
    at += 8 + size + (size % 2);
  }
  return null;
}
