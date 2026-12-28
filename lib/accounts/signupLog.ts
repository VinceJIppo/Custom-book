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
import { isSamplesEmail } from "../samples/account";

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
  const ids = (await db.signupEvent.findMany({ where: { emailKeyHash: emailKeyHash(email) }, select: { userId: true } })).map((e) => e.userId);
  if (!ids.length) return false;
  return (await db.user.count({ where: { id: { in: ids }, approval: "rejected" } })) > 0;
}

let backfill: Promise<void> | null = null;

/**
 * Accounts made before the sign-up log existed get a row, so "same inbox" matching covers them
 * too. Runs each time the worker starts, never while someone waits. Reads users in pages and only
 * adds the missing rows. Deleted accounts can't be added: their address is gone (their exact-address
 * hash still blocks a second full free allowance).
 */
export function backfillSignupEvents(): Promise<void> {
  backfill ??= (async () => {
    let added = 0;
    let cursor: string | undefined;
    for (;;) {
      const users = await db.user.findMany({
        where: { deletedAt: null },
        select: { id: true, email: true, approval: true, createdAt: true },
        orderBy: { id: "asc" },
        take: 500,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      if (!users.length) break;
      cursor = users[users.length - 1].id;
      const logged = new Set((await db.signupEvent.findMany({ where: { userId: { in: users.map((u) => u.id) } }, select: { userId: true } })).map((e) => e.userId));
      for (const u of users) {
        if (logged.has(u.id) || isDeletedEmail(u.email) || isSamplesEmail(u.email)) continue;
        try {
          await db.signupEvent.create({
            data: { userId: u.id, emailKeyHash: emailKeyHash(u.email), decision: u.approval === "approved" ? "approved" : u.approval === "rejected" ? "rejected" : "pending", createdAt: u.createdAt },
          });
          added++;
        } catch (err) {
          // Logged at the same moment by a sign-up or another process: one row per account.
          if ((err as { code?: string }).code !== "P2002") throw err;
        }
      }
    }
    if (added) log.info("Sign-up log filled in for earlier accounts", { accounts: added });
  })().catch((err) => {
    backfill = null;
    throw err;
  });
  return backfill;
}

/** Network codes are only needed for about a week (the 24-hour limit and the admin page's 7 days). */
export async function thinSignupLog() {
  await db.signupEvent.updateMany({ where: { ipHash: { not: null }, createdAt: { lt: new Date(Date.now() - 8 * 86400_000) } }, data: { ipHash: null } });
}

/** For tests (the database is emptied between them). */
export function resetSignupBackfill() {
  backfill = null;
}
