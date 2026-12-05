/**
 * What happens to a brand-new account, by approval mode (NEW_ACCOUNT_APPROVAL):
 *
 * - Declined or blocked before (this inbox, in any of its spellings, even if deleted since):
 *   stays declined, in every mode.
 * - "off": approved.  "all": waits for an admin.
 * - "auto": approved straight away unless something looks off, in which case it waits for an
 *   admin with the reasons shown on /admin/accounts: a throwaway email service, an inbox that
 *   already had an account, several accounts from one network today, the free budget used
 *   up, or today's auto-approve limit reached. Nobody is turned away: at worst they wait.
 */
import { getConfig } from "../config";
import { isAdminEmail } from "../admin";
import { db } from "../db";
import { approvalMode } from "./mode";
import { emailKeyHash, isThrowawayEmail } from "./emailKey";
import { inboxWasDeclined, type SignupDecisionKind } from "./signupLog";
import { freeBudgetUsedUp, startOfToday } from "../cost/siteBudget";
import { DAY, HOUR, hit, recent } from "../rateLimit";

export interface SignupDecision {
  approval: "approved" | "pending" | "rejected";
  decision: SignupDecisionKind;
  reasons: string[];
}

export async function decideSignup(email: string, ipHash: string | null): Promise<SignupDecision> {
  if (isAdminEmail(email)) return { approval: "approved", decision: "approved", reasons: [] };
  if (await inboxWasDeclined(email)) return { approval: "rejected", decision: "rejected", reasons: ["Declined or blocked before"] };
  const mode = approvalMode();
  // A note from lib/auth/magicLink.ts (its window there must stay within this look-back minus the link's life).
  const unchecked = (await recent("signin.unchecked", emailKeyHash(email), 2 * HOUR, 1)) > 0;
  if (mode === "off") {
    return unchecked ? { approval: "pending", decision: "pending", reasons: ["The bot check couldn't run when the link was sent"] } : { approval: "approved", decision: "approved", reasons: [] };
  }

  const cfg = getConfig();
  // In "all" mode everyone waits; the same checks are shown to the admin as hints.
  const reasons: string[] = [];
  if (isThrowawayEmail(email)) reasons.push("Throwaway email service");
  if (await db.signupEvent.count({ where: { emailKeyHash: emailKeyHash(email) } })) reasons.push("Same inbox as another account");
  if (ipHash) {
    const fromNetwork = await db.signupEvent.count({ where: { ipHash, createdAt: { gte: new Date(Date.now() - DAY) }, decision: { in: ["auto", "approved"] } } });
    if (fromNetwork >= cfg.SIGNUP_MAX_PER_NETWORK_PER_DAY) reasons.push(`${fromNetwork} accounts from this network in the last day`);
  }
  if (mode === "all") return { approval: "pending", decision: "pending", reasons };
  if (await freeBudgetUsedUp()) reasons.push("Today's budget for free accounts is used up");
  // Cloudflare's bot check couldn't run when the link was asked for: an admin takes a look.
  if (unchecked) reasons.push("The bot check couldn't run when the link was sent");
  const autoToday = await db.signupEvent.count({ where: { decision: "auto", createdAt: { gte: startOfToday() } } });
  if (autoToday >= cfg.SIGNUP_AUTO_APPROVE_PER_DAY) reasons.push(`Today's limit of ${cfg.SIGNUP_AUTO_APPROVE_PER_DAY} automatic approvals is reached`);
  if (reasons.length) return { approval: "pending", decision: "pending", reasons };
  // Reserve a slot first and count after (lib/rateLimit.ts), so links used at the same moment
  // count each other and can't all slip under the network and daily limits.
  if (ipHash && !(await hit("signup.auto.network", ipHash, cfg.SIGNUP_MAX_PER_NETWORK_PER_DAY, DAY))) {
    return { approval: "pending", decision: "pending", reasons: ["Several accounts from this network in the last day"] };
  }
  if (!(await hit("signup.auto.day", startOfToday().toISOString(), cfg.SIGNUP_AUTO_APPROVE_PER_DAY, DAY))) {
    return { approval: "pending", decision: "pending", reasons: [`Today's limit of ${cfg.SIGNUP_AUTO_APPROVE_PER_DAY} automatic approvals is reached`] };
  }
  return { approval: "approved", decision: "auto", reasons: [] };
}
