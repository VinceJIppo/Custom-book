/**
 * The sign-up log (SignupEvent): one row per new account, kept after the account is deleted.
 * It answers "has this inbox had an account before?", "was it declined?" and "how many
 * accounts came from this network, or were approved without review, today?".
 */
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { log } from "../log";
import { emailKeyHash } from "./emailKey";
import { isDeletedEmail, wasDeclinedBefore } from "./deleted";

export type SignupDecisionKind = "auto" | "approved" | "pending" | "rejected";

export async function recordSignup(
  data: { userId: string; email: string; ipHash: string | null; decision: SignupDecisionKind; reasons: string[] },
  tx: Prisma.TransactionClient = db,
) {
  await tx.signupEvent.create({
    data: { userId: data.userId, emailKeyHash: emailKeyHash(data.email), ipHash: data.ipHash, decision: data.decision, reasons: data.reasons },
  });
}

/** True when an earlier account (live or deleted) used the same inbox (Gmail dots and "+tags" ignored). */
export async function inboxHadEarlierAccount(userId: string, email: string): Promise<boolean> {
  await backfillSignupEvents();
  const mine = await db.signupEvent.findFirst({ where: { userId }, orderBy: { createdAt: "asc" } });
  return (
    (await db.signupEvent.count({
      where: { emailKeyHash: emailKeyHash(email), userId: { not: userId }, ...(mine ? { createdAt: { lt: mine.createdAt } } : {}) },
    })) > 0
  );
}

/** True when an account with this inbox was declined or blocked by an admin (even if deleted since). */
export async function inboxWasDeclined(email: string): Promise<boolean> {
  if (await wasDeclinedBefore(email)) return true;
  await backfillSignupEvents();
  const ids = (await db.signupEvent.findMany({ where: { emailKeyHash: emailKeyHash(email) }, select: { userId: true } })).map((e) => e.userId);
  if (!ids.length) return false;
  return (await db.user.count({ where: { id: { in: ids }, approval: "rejected" } })) > 0;
}

let backfill: Promise<void> | null = null;

/**
 * Accounts made before the sign-up log existed get a row (once per process), so "same inbox"
 * matching covers them too. Deleted accounts can't be added: their address is gone (their
 * exact-address hash still blocks repeat welcome credits).
 */
export function backfillSignupEvents(): Promise<void> {
  backfill ??= (async () => {
    const logged = new Set((await db.signupEvent.findMany({ select: { userId: true } })).map((e) => e.userId));
    const users = await db.user.findMany({ where: { deletedAt: null }, select: { id: true, email: true, approval: true, createdAt: true } });
    const missing = users.filter((u) => !logged.has(u.id) && !isDeletedEmail(u.email));
    for (const u of missing) {
      await db.signupEvent.create({
        data: { userId: u.id, emailKeyHash: emailKeyHash(u.email), decision: u.approval === "approved" ? "approved" : u.approval === "rejected" ? "rejected" : "pending", createdAt: u.createdAt },
      });
    }
    if (missing.length) log.info("Sign-up log filled in for earlier accounts", { accounts: missing.length });
  })().catch((err) => {
    backfill = null;
    throw err;
  });
  return backfill;
}

/** For tests (the database is emptied between them). */
export function resetSignupBackfill() {
  backfill = null;
}
