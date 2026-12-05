/** Shared provider types. No provider-specific code belongs here. */

export interface Usage {
  provider: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  imageCalls?: number;
  attempts?: number;
  costUsd: number;
}

export interface WithUsage<T> {
  value: T;
  usage: Usage;
}

export interface ImageData {
  data: Buffer;
  mimeType: string;
  width: number;
  height: number;
}

/** Thrown for failures that retrying will not fix (bad input, refusal, policy). */
export class PermanentProviderError extends Error {
  readonly permanent = true;
  constructor(message: string) {
    super(message);
    this.name = "PermanentProviderError";
  }
}

/** A provider refused the site's own keys: a setup problem for the owner, never the customer's fault. */
export class ProviderAuthError extends PermanentProviderError {
  constructor(message: string) {
    super(message);
    this.name = "ProviderAuthError";
  }
}

/**
 * The site's own settings stop this call (live keys while live orders are off). Also a setup
 * problem for the owner, so it is handled like refused keys: customers get a plain message.
 */
export class ProviderSetupError extends ProviderAuthError {
  constructor(message: string) {
    super(message);
    this.name = "ProviderSetupError";
  }
}

/**
 * The AI service refused the request itself (its safety systems). Permanent, and its message is
 * written for parents, so the places a parent waits on may show it as it is.
 */
export class RefusalError extends PermanentProviderError {
  readonly forParents = true;
  constructor(message = "The AI service declined this request. Try different wording or a different theme.") {
    super(message);
    this.name = "RefusalError";
  }
}

/**
 * Thrown before a new try of an AI call once the work it belongs to has spent its cost ceiling
 * (lib/cost/ceiling.ts). Permanent, so the job is not tried again, and written for parents.
 */
export class CostCeilingError extends PermanentProviderError {
  readonly forParents = true;
  constructor(
    readonly label: string,
    readonly capUsd: number,
    readonly spentUsd: number,
  ) {
    super("This took much longer than usual, so we stopped it to keep costs down. Please try again with shorter or simpler wording.");
    this.name = "CostCeilingError";
  }
}

/**
 * Thrown when a provider refuses a request because its idempotency key was already used for a
 * request with different content. So an earlier request with that key did reach the provider.
 * Permanent: retrying with the same key gets the same answer.
 */
export class IdempotencyKeyReusedError extends PermanentProviderError {
  constructor(message: string) {
    super(message);
    this.name = "IdempotencyKeyReusedError";
  }
}

export function sumUsage(provider: string, parts: Usage[]): Usage {
  const total: Usage = { provider, costUsd: 0 };
  for (const p of parts) {
    total.model = p.model ?? total.model;
    total.inputTokens = (total.inputTokens ?? 0) + (p.inputTokens ?? 0);
    total.outputTokens = (total.outputTokens ?? 0) + (p.outputTokens ?? 0);
    total.cacheReadTokens = (total.cacheReadTokens ?? 0) + (p.cacheReadTokens ?? 0);
    total.cacheWriteTokens = (total.cacheWriteTokens ?? 0) + (p.cacheWriteTokens ?? 0);
    total.imageCalls = (total.imageCalls ?? 0) + (p.imageCalls ?? 0);
    total.costUsd += p.costUsd;
  }
  total.attempts = parts.length;
  total.costUsd = Math.round(total.costUsd * 1e6) / 1e6;
  return total;
}

/** What a failed call still cost (the provider bills failed tries too), or undefined if nothing. */
export function costOf(err: unknown): Usage | undefined {
  const u = (err as { usage?: Usage } | null | undefined)?.usage;
  return u && u.costUsd > 0 ? u : undefined;
}

/**
 * Adds the cost of calls that already returned (`spent`) to the cost a failed call carries, so
 * whoever charges the error charges everything the work spent. `spent` must only hold calls that
 * returned, never the failing call itself, so nothing is counted twice. A thrown non-Error is
 * wrapped in an Error; the error keeps its class and its permanent flag. Returns the error to rethrow.
 */
export function addCost(err: unknown, spent: Usage | Array<Usage | undefined> | undefined): Error {
  const e = err instanceof Error ? err : new Error(String(err));
  const parts = (Array.isArray(spent) ? spent : [spent]).filter((u): u is Usage => !!u && (u.costUsd > 0 || (u.imageCalls ?? 0) > 0));
  if (!parts.length) return e;
  const own = (e as { usage?: Usage }).usage;
  const all = own ? [own, ...parts] : parts;
  const total = sumUsage(all[0].provider, all);
  // Each part may already be a sum of several tries.
  total.attempts = all.reduce((n, u) => n + (u.attempts ?? 1), 0);
  (e as { usage?: Usage }).usage = total;
  return e;
}

/** Runs the work that follows a paid call; if it throws, the error carries what the call cost. */
export async function afterPaid<T>(spent: Usage | Array<Usage | undefined> | undefined, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw addCost(err, spent);
  }
}
