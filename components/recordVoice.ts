import { wavFile } from "@/lib/audio/wav";
import { RECORDING_RATE } from "@/lib/samples/ownVoiceRules";

/** Why a recording couldn't be started or used, in words for the person who made it. */
export class RecordingProblem extends Error {}

export interface Recording {
  wav: Uint8Array<ArrayBuffer>;
  seconds: number;
}

/** A recording that is running. `done` settles however it ends: with stop(), or because the phone took the microphone away. */
export interface Running {
  stop: () => void;
  done: Promise<Blob>;
}

/** Starts recording the microphone. The browser asks the person first. */
export async function startRecording(): Promise<Running> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") throw new RecordingProblem("This browser can't record. Open this page in Safari or Chrome.");
  let stream: MediaStream;
  try {
    // As the voice really sounds: what makes calls clearer would change it.
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false } });
  } catch (err) {
    const name = (err as Error).name;
    if (name === "NotAllowedError") throw new RecordingProblem("The microphone is off for this site. Allow it in your browser's settings, then try again.");
    if (name === "NotFoundError") throw new RecordingProblem("No microphone was found.");
    throw new RecordingProblem("The microphone didn't start. Close other apps that use it, then try again.");
  }
  const letGo = () => stream.getTracks().forEach((t) => t.stop());
  try {
    const recorder = new MediaRecorder(stream);
    const parts: Blob[] = [];
    recorder.ondataavailable = (e) => void parts.push(e.data);
    const done = new Promise<Blob>((resolve) => {
      recorder.onstop = () => {
        // The microphone's light goes off, and an iPhone plays through its speaker again.
        letGo();
        resolve(new Blob(parts, { type: recorder.mimeType }));
      };
    });
    recorder.start();
    return { stop: () => recorder.state !== "inactive" && recorder.stop(), done };
  } catch {
    letGo();
    throw new RecordingProblem("The recording didn't start. Reload the page and try again.");
  }
}

/** Quieter than this at its loudest, there is no voice in it. */
const SILENCE = 0.02;

/** What was recorded as the WAV file Google asks for, at most `most` seconds of it. */
export async function readRecording(blob: Blob, most: number): Promise<Recording> {
  let sound: AudioBuffer;
  try {
    // Decoding for a sound at this rate also changes it to this rate.
    sound = await new OfflineAudioContext(1, 1, RECORDING_RATE).decodeAudioData(await blob.arrayBuffer());
  } catch {
    throw new RecordingProblem("This recording couldn't be read. Record it again.");
  }
  const sides = Array.from({ length: sound.numberOfChannels }, (_, i) => sound.getChannelData(i));
  const samples = new Float32Array(Math.min(sound.length, most * sound.sampleRate)).map((_, i) => sides.reduce((sum, s) => sum + s[i], 0) / sides.length);
  if (!samples.some((s) => Math.abs(s) > SILENCE)) throw new RecordingProblem("We couldn't hear you. Hold the phone closer and record it again.");
  return { wav: wavFile(samples, sound.sampleRate), seconds: samples.length / sound.sampleRate };
}
