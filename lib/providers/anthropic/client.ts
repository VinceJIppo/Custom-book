import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import { addCost, CostCeilingError, RefusalError, sumUsage, type ImageData, type Usage, type WithUsage } from "../types";
import { tokenCostUsd } from "../../cost/prices";
import { ceilingReached, noteSpend } from "../../cost/ceiling";
import { log } from "../../log";
import { visitorCallLimits } from "../../visitorWait";
import { markAccountBlocked, noteAccountBlocked, noteAiAnswered } from "../../ai/accountBlocked";
import { EFFORTS, type Effort } from "./effort";
import { anthropicAccountBlock } from "./accountBlocked";

/**
 * Shared Claude caller for every Anthropic-backed feature: one request shape,
 * structured JSON output, Zod validation, and retry-with-feedback.
 * This folder is the only place allowed to import the Anthropic SDK.
 */

export type UserContent = Anthropic.Beta.Messages.BetaContentBlockParam[] | string;

export interface ModelCallResult {
  text: string;
  stopReason: string | null;
  model: string;
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
}

/** The single function that talks to the API. Injected in tests. */
export type ModelCaller = (args: {
  system: string;
  content: UserContent;
  format: JsonFormat;
  maxTokens: number;
  /** Overrides the default reasoning effort for this call. */
  effort?: Effort;
  /** Overrides ClaudeOptions.fallbacks for this call (photo checks pass false). */
  fallbacks?: boolean;
}) => Promise<ModelCallResult>;

export interface JsonFormat {
  type: "json_schema";
  schema: Record<string, unknown>;
}

/**
 * The JSON schema to send, WITHOUT the SDK's built-in parser: with it, the SDK
 * throws on a cut-off or malformed answer before our retry-with-feedback loop
 * can see the stop reason and try again.
 */
export function jsonFormat(wire: z.ZodType): JsonFormat {
  const { type, schema } = betaZodOutputFormat(wire as Parameters<typeof betaZodOutputFormat>[0]);
  return { type, schema };
}

export type { Effort } from "./effort";

export interface ClaudeOptions {
  model: string;
  effort: Effort;
  fallbacks: boolean;
  apiKey?: string;
  maxAttempts?: number;
  caller?: ModelCaller;
}

export function realCaller(opts: ClaudeOptions): ModelCaller {
  const client = new Anthropic({ apiKey: opts.apiKey, maxRetries: 2 });
  return async ({ system, content, format, maxTokens, effort, fallbacks }) => {
    // Streaming avoids HTTP timeouts on long outputs. Server-side fallbacks
    // re-run a refused request on a fallback model inside the same call.
    // A call a visitor waits for (lib/visitorWait.ts) gives up sooner when the service doesn't start
    // answering, and tries once more instead of twice; background work keeps the SDK's 10 minutes.
    const limits = visitorCallLimits();
    const stream = client.beta.messages.stream(
      {
        model: opts.model,
        max_tokens: maxTokens,
        system,
        messages: [{ role: "user", content }],
        output_config: { format, effort: effort ?? opts.effort },
        ...((fallbacks ?? opts.fallbacks) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      },
      limits ? { timeout: limits.timeoutMs, maxRetries: limits.maxRetries } : undefined,
    );
    const msg = await stream.finalMessage();
    const text = msg.content
      .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    if (msg.stop_reason === "refusal") log.warn("The AI service declined a request", { category: msg.stop_details?.category ?? null });
    return { text, stopReason: msg.stop_reason, model: msg.model, usage: msg.usage };
  };
}

export function imageBlock(img: ImageData): Anthropic.Beta.Messages.BetaContentBlockParam {
  return {
    type: "image",
    source: { type: "base64", media_type: img.mimeType as "image/png" | "image/jpeg" | "image/webp" | "image/gif", data: img.data.toString("base64") },
  };
}

export class ClaudeJson {
  readonly name = "anthropic";
  private readonly call: ModelCaller;
  private readonly maxAttempts: number;

  constructor(private readonly opts: ClaudeOptions) {
    this.maxAttempts = opts.maxAttempts ?? 3;
    this.call = opts.caller ?? realCaller(opts);
  }

  get model() {
    return this.opts.model;
  }

  private toUsage(r: ModelCallResult): Usage {
    const u = {
      inputTokens: r.usage.input_tokens,
      outputTokens: r.usage.output_tokens,
      cacheReadTokens: r.usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: r.usage.cache_creation_input_tokens ?? 0,
    };
    return { provider: this.name, model: r.model, ...u, costUsd: tokenCostUsd(r.model || this.opts.model, u) };
  }

  /**
   * Calls the model, parses JSON, validates with `schema` and `extraCheck`, and
   * retries with the list of problems when the output is not usable.
   */
  async generate<T>(opts: {
    label: string;
    system: string;
    build: (problems?: string[]) => UserContent;
    wire: z.ZodType;
    schema: z.ZodType<T>;
    extraCheck?: (v: T) => string[];
    /**
     * Quality problems worth one more try (for example over-long verse lines).
     * Unlike extraCheck, these get one retry at most, and then the answer is accepted.
     */
    softCheck?: (v: T) => string[];
    maxTokens: number;
    /** Reasoning effort for this step (defaults to the configured STORY_EFFORT). */
    effort?: Effort;
    /**
     * Whether a cut-off answer makes the next try think one level less (the default). Checks that
     * must stay as careful as they are (the picture and photo checks) keep their level and get
     * room to answer instead.
     */
    lowerEffortOnCutOff?: boolean;
    /** Overrides ClaudeOptions.fallbacks for this call (photo checks pass false). */
    fallbacks?: boolean;
  }): Promise<WithUsage<T>> {
    const usages: Usage[] = [];
    let problems: string[] | undefined;
    let softRetries = 0;
    let effort = opts.effort;
    // A visitor waiting gets fewer tries (lib/visitorWait.ts).
    const maxAttempts = Math.min(this.maxAttempts, visitorCallLimits()?.maxAttempts ?? Infinity);
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      // The work this call belongs to may have spent its ceiling (lib/cost/ceiling.ts): no new try then.
      const stop = ceilingReached();
      if (stop) {
        log.warn(`${opts.label}: cost ceiling reached, no new try`, { attempt, label: stop.label, capUsd: stop.capUsd, spentUsd: stop.spentUsd });
        throw addCost(new CostCeilingError(stop.label, stop.capUsd, stop.spentUsd), usages);
      }
      let res: ModelCallResult;
      // When this try was sent: only an answer to a try sent after the last refusal clears a recorded block.
      const startedAt = new Date();
      try {
        res = await this.call({
          system: opts.system,
          content: opts.build(problems),
          format: jsonFormat(opts.wire),
          maxTokens: opts.maxTokens,
          effort,
          ...(opts.fallbacks === undefined ? {} : { fallbacks: opts.fallbacks }),
        });
      } catch (err) {
        // StoryStar's account refused (a revoked key, no credits, the spend limit, a missing model):
        // marked, so callers answer calmly and don't try again, and recorded and emailed once
        // (lib/ai/accountBlocked.ts). Every Anthropic call comes through here.
        const block = anthropicAccountBlock(err, this.opts.model);
        if (block) {
          markAccountBlocked(err, block);
          await noteAccountBlocked(block);
        }
        // A try that fails to connect after paid tries still owes those tries.
        throw addCost(err, usages);
      }
      // An answer: the account works, so a recorded block clears (cheap: a look at most once a minute).
      await noteAiAnswered(this.opts.model, startedAt);
      const cost = this.toUsage(res);
      usages.push(cost);
      noteSpend(cost.costUsd);
      if (res.stopReason === "refusal") {
        const err = new RefusalError();
        (err as Error & { usage?: Usage }).usage = sumUsage(this.name, usages);
        throw err;
      }
      if (res.stopReason === "max_tokens") {
        problems = ["The answer was cut off because it was too long. Keep every field concise."];
        // The next try thinks one level less, so it has room left to answer.
        if (opts.lowerEffortOnCutOff !== false) effort = lowerEffort(effort ?? this.opts.effort);
        log.warn(`${opts.label}: cut off at max tokens`, { attempt, nextEffort: effort });
        continue;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(res.text);
      } catch {
        problems = ["The answer was not valid JSON."];
        log.warn(`${opts.label}: invalid JSON`, { attempt });
        continue;
      }
      const parsed = opts.schema.safeParse(raw);
      if (!parsed.success) {
        problems = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
        log.warn(`${opts.label}: schema problems`, { attempt, problems });
        continue;
      }
      const extra = opts.extraCheck?.(parsed.data) ?? [];
      if (extra.length) {
        problems = extra;
        log.warn(`${opts.label}: content problems`, { attempt, problems });
        continue;
      }
      const soft = opts.softCheck?.(parsed.data) ?? [];
      // At most one extra try for quality problems: each try costs a full call.
      if (soft.length && attempt < maxAttempts && softRetries < 1) {
        softRetries++;
        problems = soft;
        log.warn(`${opts.label}: quality problems, trying again`, { attempt, problems: soft.slice(0, 3) });
        continue;
      }
      return { value: parsed.data, usage: sumUsage(this.name, usages) };
    }
    // Stopped early because a visitor waits: if the work's ceiling is spent too, the next try would
    // have stopped on it, so the answer is that final one (not "try again", which would cost the same).
    const spent = maxAttempts < this.maxAttempts ? ceilingReached() : null;
    if (spent) throw addCost(new CostCeilingError(spent.label, spent.capUsd, spent.spentUsd), usages);
    const err = new Error(`${opts.label} failed after ${maxAttempts} attempts: ${(problems ?? []).join("; ")}`);
    (err as Error & { usage?: Usage }).usage = sumUsage(this.name, usages);
    throw err;
  }
}

/** One reasoning level below `e` (the lowest stays where it is). */
export function lowerEffort(e: Effort): Effort {
  return EFFORTS[Math.max(0, EFFORTS.indexOf(e) - 1)];
}

export function retryNote(problems?: string[]) {
  if (!problems?.length) return "";
  return `\nYour previous answer had these problems. Fix all of them:\n- ${problems.join("\n- ")}`;
}
