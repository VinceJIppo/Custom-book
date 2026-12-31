import type { WithUsage } from "../types";
import { SPEECH_RATE, type Sound, type SpeechProvider, type SpeechRequest } from "./types";

/** A soft one-second tone in place of a voice, so everything around it works with no key. Each voice has its own pitch. */
export class MockSpeechProvider implements SpeechProvider {
  readonly name = "mock";
  readonly model = "mock";

  async speak({ voice }: SpeechRequest): Promise<WithUsage<Sound>> {
    const pitch = 220 + ([...voice].reduce((n, c) => n + c.charCodeAt(0), 0) % 12) * 20;
    const sound = Buffer.alloc(SPEECH_RATE * 2);
    for (let i = 0; i < SPEECH_RATE; i++) sound.writeInt16LE(Math.round(3000 * Math.sin(Math.PI * (i / SPEECH_RATE)) * Math.sin((2 * Math.PI * pitch * i) / SPEECH_RATE)), i * 2);
    const head = Buffer.alloc(44);
    head.write("RIFF", 0, "latin1");
    head.writeUInt32LE(36 + sound.length, 4);
    head.write("WAVEfmt ", 8, "latin1");
    head.writeUInt32LE(16, 16);
    head.writeUInt16LE(1, 20);
    head.writeUInt16LE(1, 22);
    head.writeUInt32LE(SPEECH_RATE, 24);
    head.writeUInt32LE(SPEECH_RATE * 2, 28);
    head.writeUInt16LE(2, 32);
    head.writeUInt16LE(16, 34);
    head.write("data", 36, "latin1");
    head.writeUInt32LE(sound.length, 40);
    return { value: { data: Buffer.concat([head, sound]), mimeType: "audio/wav", seconds: 1 }, usage: { provider: this.name, model: this.model, costUsd: 0 } };
  }
}
