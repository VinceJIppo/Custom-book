/**
 * Who may start paid AI work, and the record of what it cost.
 *
 * A parent buys a book before it is written (lib/books/paid.ts), so a book's own work is paid for by its
 * order. Before that they can draw their characters: every account that hasn't bought anything has
 * FREE_ACCOUNT_USD of that in all, and all of them together share FREE_DAILY_BUDGET_USD a day.
 * Every cost goes in the spend log (lib/cost/siteBudget.ts). Admins and the sample books (lib/samples) are recorded but never blocked.
 */
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { isAdminEmail } from "../admin";
import { isHouseAccount } from "../samples/account";
import { log } from "../log";
import { wasDeletedBefore } from "../accounts/deleted";
import { isApproved } from "../accounts/mode";
import { inboxHadEarlierAccount } from "../accounts/signupLog";
import { freeBudgetProblem, logSpend } from "../cost/siteBudget";
import { isPayer } from "../payments/payer";
import { heldUsd } from "./hold";

type Tx = Prisma.TransactionClient;

/** Records the actual cost of API calls (a finished or failed job, or an inline call). Never loses the work because of bookkeeping. */
export async function recordCost(userId: string, costUsd: number, opts: { bookId?: string | null; jobId?: string; note: string }, tx?: Tx) {
  if (!(costUsd > 0)) return;
  try {
    await logSpend(userId, costUsd, opts.note, tx);
  } catch (err) {
    log.error("Could not log spend", { userId, costUsd, err: String(err) });
  }
}

/**
 * What an account that hasn't bought anything may still spend on drawings (USD), or null when no such
 * limit applies (an admin, the samples account, a paying customer, or buying first switched off). It counts every drawing and
 * check the account ever cost, from the spend log, so deleting drawings never brings any back. An account whose
 * email or inbox had one before gets half, so signing up again isn't a way around it.
 */
export async function freeAllowanceLeft(user: { id: string; email: string }): Promise<number | null> {
  const cfg = getConfig();
  if (!cfg.PAY_FIRST || isHouseAccount(user.email) || (await isPayer(user.id))) return null;
  const [spent, held, again] = await Promise.all([
    // A book's own work is paid for by its order, or was made before books were bought first, and the
    // first pages of a book have a limit of their own (lib/books/preview.ts).
    db.spendLog.aggregate({ where: { userId: user.id, NOT: [{ kind: { startsWith: "book." } }, { kind: { startsWith: "page." } }, { kind: { startsWith: "preview." } }] }, _sum: { costUsd: true } }),
    heldUsd(user.id, { previews: false }),
    wasDeletedBefore(user.email).then((d) => d || inboxHadEarlierAccount(user.id, user.email)),
  ]);
  return Math.max(0, cfg.FREE_ACCOUNT_USD * (again ? 0.5 : 1) - (spent._sum.costUsd ?? 0) - held);
}

export const ALLOWANCE_USED = "You've used all the free drawings that come with a new account. Buy a book with a character you've drawn and you can draw more.";

/**
 * Null when the user can start work estimated at `estimateUsd`, else a friendly
 * message. Admins are never blocked.
 */
export async function spendProblem(userId: string, estimateUsd: number): Promise<string | null> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, email: true, approval: true } });
  if (!user || isHouseAccount(user.email)) return null;
  if (!isApproved(user)) return approvalProblem(user.approval);
  // The site's daily budget for accounts that haven't paid.
  const budget = await freeBudgetProblem(user, estimateUsd);
  if (budget) return budget;
  const left = await freeAllowanceLeft(user);
  return left !== null && left < Math.max(estimateUsd, 0.01) ? ALLOWANCE_USED : null;
}

/** Null unless this account isn't allowed to start paid work at all (waiting for approval, or blocked). Admins always are. */
export async function accountProblem(userId: string): Promise<string | null> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, email: true, approval: true } });
  return !user || isAdminEmail(user.email) || isApproved(user) ? null : approvalProblem(user.approval);
}

export function approvalProblem(approval: string): string {
  return approval === "rejected" ? "This account can't make new books. If you think that's a mistake, please contact us." : "Your account is waiting for approval. We'll email you as soon as it's ready.";
}
