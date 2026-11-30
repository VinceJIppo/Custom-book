/**
 * A cost ceiling for one piece of work: one job try in the worker, or one AI call a parent waits
 * for. Every Claude call notes what it spent on the meter of the work it runs in, and before each
 * new try (lib/providers/anthropic/client.ts) the call stops once the work has spent its ceiling.
 * Only new tries are stopped, never one already sent, and every ceiling leaves room for one full
 * try on top of the usual cost (ceilingFor), so the usual retry after a bad or cut-off answer still
 * happens: the most a piece of work can spend is its ceiling plus one try.
 *
 * The meter follows the async work it was opened for (AsyncLocalStorage), so the jobs a worker
 * runs at once and parallel web requests never share one. Outside a meter (scripts, Story Lab)
 * nothing is limited.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { getConfig } from "../config";
import { tokenCostUsd } from "./prices";
import { INPUT_TOKENS, MAX_TOKENS } from "../providers/anthropic/limits";

interface Meter {
  label: string;
  capUsd: number;
  spentUsd: number;
}

const meters = new AsyncLocalStorage<Meter | null>();

/** Runs `fn` under a ceiling of `capUsd` (null: no ceiling, even inside another one). */
export function withCostCeiling<T>(label: string, capUsd: number | null, fn: () => Promise<T>): Promise<T> {
  return meters.run(capUsd == null ? null : { label, capUsd, spentUsd: 0 }, fn);
}

/** Adds a paid call's cost to the meter of the work it runs in (if any). */
export function noteSpend(usd: number) {
  const m = meters.getStore();
  if (m && usd > 0) m.spentUsd += usd;
}

/** The meter, when the work it runs in has spent its ceiling (so no new try may start). */
export function ceilingReached(): Readonly<Meter> | null {
  const m = meters.getStore();
  return m && m.spentUsd >= m.capUsd ? { ...m } : null;
}

/** What the current work has spent so far under its ceiling (0 outside one). */
export function spentUnderCeiling(): number {
  return meters.getStore()?.spentUsd ?? 0;
}

/**
 * The ceiling for work checked or held at `usd`: COST_CEILING_FACTOR times it, and never less than
 * `usd` plus one full try of the work's largest call (`oneTry`, see oneTryUsd). A cut-off answer
 * uses all of its room, so a ceiling below one full try would stop the usual retry after it.
 */
export function ceilingFor(usd: number, oneTry = 0): number {
  return Math.round(Math.max(usd * getConfig().COST_CEILING_FACTOR, usd + oneTry) * 1e6) / 1e6;
}

/**
 * The most one try of a call can cost: all of its room for the answer and thinking (`maxTokens`)
 * and its high-side input (`inputTokens`), at `model`'s price (lib/providers/anthropic/limits.ts).
 */
export function oneTryUsd(model: string | undefined, maxTokens: number, inputTokens: number): number {
  // An unnamed model is priced like the most expensive one (lib/cost/prices.ts).
  return tokenCostUsd(model ?? "", { inputTokens, outputTokens: maxTokens });
}

/** The most one try of a story call can cost, at STORY_MODEL's price. */
export function storyTryUsd(maxTokens: number, inputTokens: number): number {
  return oneTryUsd(getConfig().STORY_MODEL, maxTokens, inputTokens);
}

/** The ceiling for one picture or photo check by `model` usually costing `checkUsd`. */
export function checkCeilingUsd(model: string | undefined, checkUsd: number): number {
  return ceilingFor(checkUsd, oneTryUsd(model, MAX_TOKENS.check, INPUT_TOKENS.check));
}
