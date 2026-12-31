/**
 * Google Gemini speech adapter, raw HTTP against the Interactions API. Checked against
 * ai.google.dev / aistudio.google.com docs (speech-generation, models, pricing) and one real answer
 * on 2026-12-31:
 *   POST https://generativelanguage.googleapis.com/v1beta/interactions (speech is in v1beta only)
 *   body: { model, input: [{type:"user_input", content:[{type:"text", text, annotations:[{type:"speech_metadata", style}]}]}],
 *           response_format: {type:"audio"}, generation_config: {speech_config:[{voice}]}, store }
 *   output: steps[] -> type "model_output" -> content[] -> {type:"audio", mime_type:"audio/wav", data}, and usage
 * The text is said word for word; the style is only followed, never said. The answer is a whole WAV
 * file (24 kHz, mono, 16-bit) with Google's "made with AI" note after the sound.
 *
 * Google's terms don't allow the Gemini API in a site "directed towards or ... likely to be accessed
 * by individuals under the age of 18", so nothing customers can open uses this (PROVIDERS.md).
 */
import { wavSeconds, type SpeechProvider, type SpeechRequest } from "../speech/types";
import { PermanentProviderError, type WithUsage } from "../types";
import { GEMINI_ENDPOINT } from "./image";

/** Google's best voice model for stories. gemini-3.8-flash-lite-tts takes the same request for a third less. */
export const GEMINI_SPEECH_MODEL = "gemini-3.8-flash-tts";

/** USD per million tokens from January 1, 2027 (half that before), and how many tokens a second of sound is. */
export const GEMINI_SPEECH_PRICE = { textIn: 1, audioOut: 18, tokensPerSecond: 25 };

/** What sound of this length costs, with the words it was made from (about 4 letters a token). */
export function geminiSpeechUsd(seconds: number, letters: number): number {
  const { textIn, audioOut, tokensPerSecond } = GEMINI_SPEECH_PRICE;
  return Math.round(seconds * tokensPerSecond * audioOut + (letters / 4) * textIn) / 1e6;
}

export interface GeminiSpeechOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class GeminiSpeechProvider implements SpeechProvider {
  readonly name = "gemini";
  readonly model = GEMINI_SPEECH_MODEL;

  constructor(private readonly opts: GeminiSpeechOptions) {}

  buildBody({ text, voice, style }: SpeechRequest) {
    return {
      model: this.model,
      input: [{ type: "user_input", content: [{ type: "text", text, annotations: [{ type: "speech_metadata", style }] }] }],
      response_format: { type: "audio" },
      generation_config: { speech_config: [{ voice }] },
      store: false,
    };
  }

  async speak(req: SpeechRequest): Promise<WithUsage<Buffer>> {
    const res = await (this.opts.fetchImpl ?? fetch)(GEMINI_ENDPOINT, {
      method: "POST",
      headers: { "x-goog-api-key": this.opts.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify(this.buildBody(req)),
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 180_000),
    });
    if (!res.ok) {
      const msg = `Gemini speech request failed (HTTP ${res.status}): ${(await res.text().catch(() => "")).slice(0, 300)}`;
      // 429 and 5xx are worth trying again; other client errors will fail again.
      if (res.status === 429 || res.status >= 500) throw new Error(msg);
      throw new PermanentProviderError(msg);
    }
    const json = (await res.json()) as { steps?: Array<{ type: string; content?: Array<{ type: string; data?: string }> }>; usage?: { total_input_tokens?: number; total_output_tokens?: number } };
    const sound = (json.steps ?? []).flatMap((s) => (s.type === "model_output" ? (s.content ?? []) : [])).findLast((c) => c.type === "audio" && c.data);
    const wav = Buffer.from(sound?.data ?? "", "base64");
    const seconds = wavSeconds(wav);
    if (seconds === null) throw new PermanentProviderError("Gemini answered without any sound.");
    return {
      value: wav,
      usage: { provider: this.name, model: this.model, inputTokens: json.usage?.total_input_tokens, outputTokens: json.usage?.total_output_tokens, costUsd: geminiSpeechUsd(seconds, req.text.length) },
    };
  }
}
