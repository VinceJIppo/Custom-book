import type { WithUsage } from "../types";

export interface SpeechRequest {
  /** Exactly the words to say. */
  text: string;
  /** The provider's own name for the voice. */
  voice: string;
  /** How to say them, in a few words. Never read out. */
  style: string;
}

/** Reads words aloud in a computer-made voice. The answer is a whole WAV file. */
export interface SpeechProvider {
  readonly name: string;
  readonly model: string;
  speak(req: SpeechRequest): Promise<WithUsage<Buffer>>;
}

/** Google's speech and the Mock's: 24,000 samples a second, one channel, two bytes each. */
export const SPEECH_RATE = 24_000;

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
