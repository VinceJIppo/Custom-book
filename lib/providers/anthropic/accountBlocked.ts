import Anthropic from "@anthropic-ai/sdk";
import type { AccountBlock, AccountBlockReason } from "../../ai/accountBlocked";

/**
 * Which Anthropic errors mean StoryStar's ACCOUNT is refused, so trying again won't help until
 * the owner fixes it (lib/ai/accountBlocked.ts says what happens then):
 * - 401 authentication_error: the key is wrong or was revoked;
 * - 403 permission_error: the key may not do this;
 * - 402 (billing_error, or a linked organization that can't be billed): no money to spend;
 * - 400 saying the credit balance is too low (how the API says it today), or organization_on_hold;
 * - 429 with a spend limit's error code (enforced_spend_limit_reached, contract_spend_limit_reached),
 *   or a message about the usage or spend limit: the month's limit, not a rate limit;
 * - 404 not_found_error: the model asked for doesn't exist for this account.
 * Ordinary rate limits (a ramp limit too), overloads, 5xx, timeouts and connection errors are
 * moments, never a blocked account: null.
 */
export function anthropicAccountBlock(err: unknown, model?: string): AccountBlock | null {
  if (!(err instanceof Anthropic.APIError)) return null;
  // A connection error, a timeout or an abort has no status and no type: never a block.
  if (err instanceof Anthropic.APIConnectionError || err instanceof Anthropic.APIUserAbortError) return null;
  const reason = blockReason(err);
  if (!reason) return null;
  return {
    reason,
    provider: "anthropic",
    status: typeof err.status === "number" ? err.status : null,
    requestId: err.requestID ?? requestIdIn(err.error),
    message: (err.apiMessage ?? err.message).slice(0, 300),
    ...(model ? { model } : {}),
  };
}

const SPEND_CODES = new Set(["enforced_spend_limit_reached", "contract_spend_limit_reached", "linked_organization_spend_limit_reached"]);
const LOW_CREDIT = /credit balance is too low/i;
const SPEND_WORDS = /\b(usage|spend|spending) limits?\b/i;

function blockReason(err: InstanceType<typeof Anthropic.APIError>): AccountBlockReason | null {
  const status = err.status;
  const type = err.type;
  const code = err.errorCode;
  const said = err.apiMessage ?? "";
  if (code && SPEND_CODES.has(code)) return "spend";
  if (status === 401 || type === "authentication_error") return "key";
  if (status === 403 || type === "permission_error") return "permission";
  if (status === 402 || type === "billing_error") return "credits";
  if (status === 400) {
    if (code === "organization_on_hold") return "on-hold";
    return LOW_CREDIT.test(said) ? "credits" : null;
  }
  if (status === 429) {
    if (code === "ramp_limit_exceeded") return null;
    return SPEND_WORDS.test(said) && !/\brate limit\b/i.test(said) ? "spend" : null;
  }
  if (status === 404 || type === "not_found_error") return "model";
  return null;
}

/** The request id in the error's body, when the headers didn't carry one. */
function requestIdIn(body: unknown): string | null {
  const id = (body as { request_id?: unknown } | null | undefined)?.request_id;
  return typeof id === "string" ? id : null;
}
