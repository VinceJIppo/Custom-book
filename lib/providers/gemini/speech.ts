/**
 * Google Gemini speech adapter, raw HTTP against the Interactions API. Checked against
 * ai.google.dev / aistudio.google.com docs (speech-generation, models, pricing) and one real answer
 * on 2026-12-31:
 *   POST https://generativelanguage.googleapis.com/v1beta/interactions (speech is in v1beta only)
 *   body: { model, input: [{type:"user_input", content:[{type:"text", text, annotations:[{type:"speech_metadata", style}]}]}],
 *           response_format: {type:"audio", mime_type, bit_rate}, generation_config: {speech_config:[{voice}]}, store }
 *   output: steps[] -> type "model_output" -> content[] -> {type:"audio", mime_type, data}, and usage
 * The text is said word for word; the style is only followed, never said. It is asked for as a small MP3,
 * which Google's reference lists for every voice model (not tried with a real key yet). If that is refused
 * it is asked for as the default, which was tried: a whole WAV file (24 kHz, mono, 16-bit), six times the
 * size, with Google's "made with AI" note after the sound.
 *
 * Copying a voice (voice-replication page and the API's own description, an admin copied one with it on 2027-01-01):
 *   POST /v1beta/voices { store: true, voice: { model, type:"replicated", display_name, replicated: { source_audio, consent_audio } } }
 *   with each audio { mime_type, data }; the answer's `id` (voice_...) is used as a voice. DELETE /v1beta/voices/{id}.
 *
 * Google's terms don't allow the Gemini API in a site "directed towards or ... likely to be accessed
 * by individuals under the age of 18": see PROVIDERS.md before using it anywhere else.
 */
import { mp3Seconds, SpeechBusyError, wavSeconds, type Sound, type SpeechProvider, type SpeechRequest } from "../speech/types";
import { PermanentProviderError, type WithUsage } from "../types";
import { GEMINI_ENDPOINT } from "./image";

const VOICES_ENDPOINT = GEMINI_ENDPOINT.replace(/interactions$/, "voices");

/** Google's best voice model for stories. gemini-3.8-flash-lite-tts takes the same request for a third less. */
export const GEMINI_SPEECH_MODEL = "gemini-3.8-flash-tts";

/** USD per million tokens from January 1, 2027 (half that before), and how many tokens a second of sound is. */
export const GEMINI_SPEECH_PRICE = { textIn: 1, audioOut: 18, tokensPerSecond: 25 };

/** A voice sounds the same at this size, and a page of a story is about 150 KB. */
const MP3 = { mime_type: "audio/mp3", bit_rate: 64_000 };

/** What sound of this length costs, with the words it was made from (about 4 letters a token). */
export function geminiSpeechUsd(seconds: number, letters: number): number {
  const { textIn, audioOut, tokensPerSecond } = GEMINI_SPEECH_PRICE;
  return Math.round(seconds * tokensPerSecond * audioOut + (letters / 4) * textIn) / 1e6;
}

/** What Google says is wrong, in its own words when it gives any. */
async function refusal(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  let said = "";
  try {
    said = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? "";
  } catch {}
  return `Google answered (HTTP ${res.status}): ${(said || text).slice(0, 250)}`;
}

export interface GeminiSpeechOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class GeminiSpeechProvider implements SpeechProvider {
  readonly name = "gemini";
  readonly model = GEMINI_SPEECH_MODEL;
  /** False once Google refused an MP3 and gave the same words as a WAV. */
  private mp3 = true;

  constructor(private readonly opts: GeminiSpeechOptions) {}

  buildBody({ text, voice, style }: SpeechRequest, mp3 = this.mp3) {
    return {
      model: this.model,
      input: [{ type: "user_input", content: [{ type: "text", text, annotations: [{ type: "speech_metadata", style }] }] }],
      response_format: { type: "audio", ...(mp3 ? MP3 : {}) },
      generation_config: { speech_config: [{ voice }] },
      store: false,
    };
  }

  private ask(req: SpeechRequest, mp3: boolean) {
    return (this.opts.fetchImpl ?? fetch)(GEMINI_ENDPOINT, {
      method: "POST",
      headers: { "x-goog-api-key": this.opts.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify(this.buildBody(req, mp3)),
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 180_000),
    });
  }

  /** Google keeps the copy in our project under the name it answers with: it is kept until a year without use, and can be deleted. */
  async copyVoice({ talk, consent }: { talk: Buffer; consent: Buffer }): Promise<string> {
    const wav = (data: Buffer) => ({ mime_type: "audio/wav", data: data.toString("base64") });
    const res = await (this.opts.fetchImpl ?? fetch)(VOICES_ENDPOINT, {
      method: "POST",
      headers: { "x-goog-api-key": this.opts.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ store: true, voice: { model: this.model, type: "replicated", display_name: "Reading voice", replicated: { source_audio: wav(talk), consent_audio: wav(consent) } } }),
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 180_000),
    });
    if (!res.ok) throw new PermanentProviderError(await refusal(res));
    const { id } = (await res.json()) as { id?: string };
    if (!id) throw new PermanentProviderError("Google answered without a voice.");
    return id;
  }

  async deleteVoice(id: string): Promise<void> {
    const res = await (this.opts.fetchImpl ?? fetch)(`${VOICES_ENDPOINT}/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { "x-goog-api-key": this.opts.apiKey },
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 30_000),
    });
    if (!res.ok && res.status !== 404) throw new Error(await refusal(res));
  }

  async speak(req: SpeechRequest): Promise<WithUsage<Sound>> {
    let res = await this.ask(req, this.mp3);
    if (res.status === 400 && this.mp3) {
      // A refused request costs nothing.
      res = await this.ask(req, false);
      if (res.ok) this.mp3 = false;
    }
    if (!res.ok) {
      const msg = `Gemini speech request failed (HTTP ${res.status}): ${(await res.text().catch(() => "")).slice(0, 300)}`;
      // 429 and 5xx are worth trying again; other client errors will fail again.
      if (res.status === 429) throw new SpeechBusyError(msg);
      if (res.status >= 500) throw new Error(msg);
      throw new PermanentProviderError(msg);
    }
    const json = (await res.json()) as { steps?: Array<{ type: string; content?: Array<{ type: string; data?: string }> }>; usage?: { total_input_tokens?: number; total_output_tokens?: number } };
    const sound = (json.steps ?? []).flatMap((s) => (s.type === "model_output" ? (s.content ?? []) : [])).findLast((c) => c.type === "audio" && c.data);
    const data = Buffer.from(sound?.data ?? "", "base64");
    const wav = wavSeconds(data);
    const seconds = wav ?? mp3Seconds(data);
    if (seconds === null) {
      // Something else than the MP3 that was asked for: the next try asks for the format that is known to work.
      if (data.length) this.mp3 = false;
      throw new Error("Gemini answered without any sound.");
    }
    return {
      value: { data, mimeType: wav === null ? "audio/mpeg" : "audio/wav", seconds },
      usage: { provider: this.name, model: this.model, inputTokens: json.usage?.total_input_tokens, outputTokens: json.usage?.total_output_tokens, costUsd: geminiSpeechUsd(seconds, req.text.length) },
    };
  }
}
