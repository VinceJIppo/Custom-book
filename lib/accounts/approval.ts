/**
 * Approving new accounts (NEW_ACCOUNT_APPROVAL "all" or "auto", see lib/accounts/risk.ts).
 * A "pending" account can't make anything that costs money until
 * an admin approves it. Admins (ADMIN_EMAILS) get at most one "accounts are waiting" email an
 * hour, and the parent gets an email when they're approved. An admin can also block any
 * account: it is signed out, its queued work stops, and it stays blocked in every mode.
 */
import crypto from "node:crypto";
import type { Prisma, User } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { adminEmails, isAdminEmail } from "../admin";
import { claimAdminSend, emailAdmins } from "../adminMail";
import { getEmailProvider } from "../providers/registry";
import { errorMessage, log } from "../log";
import { HOUR } from "../rateLimit";
import { stopAccountWork } from "../jobs/aiJobs";
import { isSamplesEmail } from "../samples/account";
import { brandedHtml } from "../email/layout";
export { approvalMode, approvalRequired, isApproved } from "./mode";

const appUrl = () => getConfig().APP_URL.replace(/\/$/, "");

/** Tells the admins a new account is waiting: it joins the next "accounts are waiting" email. */
export async function notifyAdminsOfRequest(user: Pick<User, "id" | "email" | "approval" | "approvalRequestedAt">) {
  if (user.approval !== "pending" || user.approvalRequestedAt) return;
  const claimed = await db.user.updateMany({ where: { id: user.id, approvalRequestedAt: null }, data: { approvalRequestedAt: new Date() } });
  if (claimed.count !== 1) return;
  await sendApprovalDigest();
}

/** The most accounts one email names. The rest are counted in it, then named in the next one. */
const NAMES_PER_EMAIL = 20;

/** Waiting accounts that no sent "accounts are waiting" email has named yet. */
const unreported = { approval: "pending", deletedAt: null, approvalRequestedAt: { not: null }, approvalReportedAt: null } satisfies Prisma.UserWhereInput;

async function sentInLastHour() {
  const last = await db.rateEvent.findFirst({ where: { kind: "admin.approval.email", key: "sent" }, orderBy: { createdAt: "desc" } });
  return !!last && Date.now() - last.createdAt.getTime() < HOUR;
}

/**
 * One "accounts are waiting" email for the admins, at most once an hour. It names the oldest
 * waiting accounts that no earlier email named (up to 20, and says how many more there are).
 * Those accounts are marked as named, and the hour starts, only once at least one admin address
 * accepted the email. So a failed send is tried again on the worker's next run (every few
 * minutes), accounts past the first 20 are named in the next email, and none is ever dropped.
 * Only one caller sends at a time, so sign-ups at the same moment can't each send an email.
 */
export async function sendApprovalDigest(): Promise<boolean> {
  // With nobody to tell, nothing is marked: the accounts are named once ADMIN_EMAILS is set.
  if (!adminEmails().length) return false;
  if (await sentInLastHour()) return false;
  if (!(await db.user.count({ where: unreported, take: 1 }))) return false;
  if (!(await claimAdminSend("admin.approval.email", "digest"))) return false;
  // Another caller may have sent one just before this one claimed the send.
  if (await sentInLastHour()) return false;
  const fresh = await db.user.findMany({ where: unreported, select: { id: true, email: true }, orderBy: [{ approvalRequestedAt: "asc" }, { id: "asc" }], take: NAMES_PER_EMAIL });
  if (!fresh.length) return false;
  const more = (await db.user.count({ where: unreported })) - fresh.length;
  const waiting = await db.user.count({ where: { approval: "pending", deletedAt: null } });
  const link = `${appUrl()}/admin/accounts`;
  const names = fresh.map((u) => u.email).join(", ");
  const line = `New since the last email: ${names}${more > 0 ? ` (and ${more} more not named here)` : ""}. ${waiting} account${waiting === 1 ? " is" : "s are"} waiting in total. (We send at most one of these emails an hour.)`;
  const text = `${line}\n\nApprove or decline: ${link}`;
  // Keyed on the email's own words: if a send that looked failed did get through, the email
  // service drops the retry instead of delivering it twice.
  const digest = crypto.createHash("sha256").update(text).digest("hex").slice(0, 24);
  const delivered = await emailAdmins(
    (to) => ({
      subject: `[StoryStar] ${fresh.length} new account${fresh.length === 1 ? "" : "s"} to approve`,
      text,
      html: brandedHtml({ eyebrow: "Admin", heading: "New accounts to approve", lines: [line], button: { label: "Approve or decline", href: link } }),
      idempotencyKey: `approval-digest-${digest}-${to}`,
    }),
    "Approval digest",
  );
  if (!delivered) return false;
  await db.$transaction([
    db.rateEvent.create({ data: { kind: "admin.approval.email", key: "sent" } }),
    // An account deleted while the email went out keeps no approval history.
    db.user.updateMany({ where: { id: { in: fresh.map((u) => u.id) }, approvalReportedAt: null, deletedAt: null }, data: { approvalReportedAt: new Date() } }),
  ]);
  return true;
}

export type ApprovalResult = { ok: true } | { ok: false; message: string };

/**
 * A blocked account couldn't open its finished books. Before it is let back in, their time to be looked over
 * starts again, so none goes to the printer the minute it is (lib/orders/lookOver.ts).
 */
const lookOverAgain = (userId: string) =>
  db.order.updateMany({ where: { userId, user: { approval: "rejected" }, prepaid: true, printApprovedAt: null, status: "paid" }, data: { approveBy: null, approvalRemindedAt: null } });

/** An admin approves an account: it can now make books. */
export async function approveAccount(admin: Pick<User, "email">, userId: string): Promise<ApprovalResult> {
  if (!isAdminEmail(admin.email)) return { ok: false, message: "Only admins can approve accounts." };
  const [, r] = await db.$transaction([lookOverAgain(userId), db.user.updateMany({ where: { id: userId, approval: { not: "approved" }, deletedAt: null }, data: { approval: "approved" } })]);
  if (r.count !== 1) return { ok: false, message: "That account is already approved or doesn't exist." };
  const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
  try {
    const line = "Good news: your StoryStar account is ready. Sign in to make your first picture book, starring a child you love.";
    await getEmailProvider().send({
      to: user.email,
      subject: "Your StoryStar account is ready",
      text: `${line}\n\n${appUrl()}/signin`,
      html: brandedHtml({ preheader: line, heading: "Your account is ready", lines: [line], button: { label: "Sign in to StoryStar", href: `${appUrl()}/signin` }, signoff: true }),
      idempotencyKey: `approved-${user.id}`,
    });
  } catch (err) {
    log.warn("Approval email failed", { userId, err: errorMessage(err) });
  }
  return { ok: true };
}

/** An admin declines an account. It stays signed out of everything that costs money. */
export async function declineAccount(admin: Pick<User, "email">, userId: string): Promise<ApprovalResult> {
  if (!isAdminEmail(admin.email)) return { ok: false, message: "Only admins can decline accounts." };
  const r = await db.user.updateMany({ where: { id: userId, approval: "pending", deletedAt: null }, data: { approval: "rejected" } });
  return r.count === 1 ? { ok: true } : { ok: false, message: "That account isn't waiting for approval." };
}

/**
 * An admin blocks an account (spending fast, a bot, abuse). It is signed out everywhere, its
 * AI work stops (books being made are marked failed, so they set nothing aside and can be tried
 * again if it's unblocked), it can't start anything that costs money, and its inbox stays
 * declined if it signs up again. Orders and clean-up still run. unblockAccount reverses it.
 */
export async function blockAccount(admin: Pick<User, "email">, userId: string): Promise<ApprovalResult> {
  if (!isAdminEmail(admin.email)) return { ok: false, message: "Only admins can block accounts." };
  const target = await db.user.findUnique({ where: { id: userId }, select: { email: true, deletedAt: true } });
  if (!target || target.deletedAt) return { ok: false, message: "That account doesn't exist." };
  if (isAdminEmail(target.email)) return { ok: false, message: "Admins can't be blocked." };
  if (isSamplesEmail(target.email)) return { ok: false, message: "The sample books' account can't be blocked." };
  await db.$transaction([db.user.update({ where: { id: userId }, data: { approval: "rejected" } }), db.session.deleteMany({ where: { userId } })]);
  await stopAccountWork(userId, "This account was blocked.");
  log.warn("Account blocked", { userId });
  return { ok: true };
}

/** An admin unblocks an account: it can sign in and make things again. No welcome email. */
export async function unblockAccount(admin: Pick<User, "email">, userId: string): Promise<ApprovalResult> {
  if (!isAdminEmail(admin.email)) return { ok: false, message: "Only admins can unblock accounts." };
  const [, r] = await db.$transaction([lookOverAgain(userId), db.user.updateMany({ where: { id: userId, approval: "rejected", deletedAt: null }, data: { approval: "approved" } })]);
  return r.count === 1 ? { ok: true } : { ok: false, message: "That account isn't blocked." };
}

export async function pendingAccounts() {
  return db.user.findMany({ where: { approval: { in: ["pending", "rejected"] }, deletedAt: null }, orderBy: { createdAt: "desc" }, take: 200 });
}
