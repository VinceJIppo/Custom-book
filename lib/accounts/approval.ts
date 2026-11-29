/**
 * Approving new accounts (NEW_ACCOUNT_APPROVAL "all" or "auto", see lib/accounts/risk.ts).
 * A "pending" account can't make anything that costs money and gets no welcome credits until
 * an admin approves it. Admins (ADMIN_EMAILS) get at most one "accounts are waiting" email an
 * hour, and the parent gets an email when they're approved. An admin can also block any
 * account: it is signed out, its queued work stops, and it stays blocked in every mode.
 */
import type { User } from "@prisma/client";
import { db } from "../db";
import { getConfig } from "../config";
import { isAdminEmail } from "../admin";
import { getEmailProvider } from "../providers/registry";
import { ensureSignupCredits } from "../credits";
import { errorMessage, log } from "../log";
import { HOUR } from "../rateLimit";
import { stopAccountWork } from "../jobs/aiJobs";
export { approvalMode, approvalRequired, isApproved } from "./mode";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const appUrl = () => getConfig().APP_URL.replace(/\/$/, "");

function adminEmails() {
  return (getConfig().ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
}

/** Tells the admins a new account is waiting: it joins the next "accounts are waiting" email. */
export async function notifyAdminsOfRequest(user: Pick<User, "id" | "email" | "approval" | "approvalRequestedAt">) {
  if (user.approval !== "pending" || user.approvalRequestedAt) return;
  const claimed = await db.user.updateMany({ where: { id: user.id, approvalRequestedAt: null }, data: { approvalRequestedAt: new Date() } });
  if (claimed.count !== 1) return;
  await sendApprovalDigest();
}

/**
 * One "accounts are waiting" email for the admins, at most once an hour, listing everyone new
 * since the last one. The worker calls this every few minutes too, so an account that signs up
 * just after an email still gets reported once the hour is up, and none is ever dropped.
 */
export async function sendApprovalDigest(): Promise<boolean> {
  const last = await db.rateEvent.findFirst({ where: { kind: "admin.approval.email", key: "sent" }, orderBy: { createdAt: "desc" } });
  if (last && Date.now() - last.createdAt.getTime() < HOUR) return false;
  // Counters are kept two days, so with none, look back that far.
  const since = last?.createdAt ?? new Date(Date.now() - 2 * 86400_000);
  const fresh = await db.user.findMany({ where: { approval: "pending", deletedAt: null, approvalRequestedAt: { gt: since } }, select: { email: true }, orderBy: { approvalRequestedAt: "asc" }, take: 20 });
  if (!fresh.length) return false;
  await db.rateEvent.create({ data: { kind: "admin.approval.email", key: "sent" } });
  const waiting = await db.user.count({ where: { approval: "pending", deletedAt: null } });
  const link = `${appUrl()}/admin/accounts`;
  const names = fresh.map((u) => u.email).join(", ");
  const line = `New since the last email: ${names}. ${waiting} account${waiting === 1 ? " is" : "s are"} waiting in total. (We send at most one of these emails an hour.)`;
  for (const to of adminEmails()) {
    try {
      await getEmailProvider().send({
        to,
        subject: `[StoryStar] ${fresh.length} new account${fresh.length === 1 ? "" : "s"} to approve`,
        text: `${line}\n\nApprove or decline: ${link}`,
        html: `<p>${esc(line)}</p><p><a href="${link}">Approve or decline</a></p>`,
        idempotencyKey: `approval-digest-${since.toISOString()}-${to}`,
      });
    } catch (err) {
      log.warn("Approval digest email failed", { err: errorMessage(err) });
    }
  }
  return true;
}

export type ApprovalResult = { ok: true } | { ok: false; message: string };

/** An admin approves an account: it can now make books and gets its welcome credits. */
export async function approveAccount(admin: Pick<User, "email">, userId: string): Promise<ApprovalResult> {
  if (!isAdminEmail(admin.email)) return { ok: false, message: "Only admins can approve accounts." };
  const r = await db.user.updateMany({ where: { id: userId, approval: { not: "approved" }, deletedAt: null }, data: { approval: "approved" } });
  if (r.count !== 1) return { ok: false, message: "That account is already approved or doesn't exist." };
  const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
  await ensureSignupCredits(user.id);
  try {
    const line = "Good news: your StoryStar account is ready. Sign in to make your first picture book, starring your child.";
    await getEmailProvider().send({
      to: user.email,
      subject: "Your StoryStar account is ready",
      text: `${line}\n\n${appUrl()}/signin`,
      html: `<p>${esc(line)}</p><p><a href="${appUrl()}/signin">Sign in to StoryStar</a></p>`,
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
 * AI work stops (books being made are marked failed, so they hold no credits and can be tried
 * again if it's unblocked), it can't start anything that costs money, and its inbox stays
 * declined if it signs up again. Orders and clean-up still run. unblockAccount reverses it.
 */
export async function blockAccount(admin: Pick<User, "email">, userId: string): Promise<ApprovalResult> {
  if (!isAdminEmail(admin.email)) return { ok: false, message: "Only admins can block accounts." };
  const target = await db.user.findUnique({ where: { id: userId }, select: { email: true, deletedAt: true } });
  if (!target || target.deletedAt) return { ok: false, message: "That account doesn't exist." };
  if (isAdminEmail(target.email)) return { ok: false, message: "Admins can't be blocked." };
  await db.$transaction([db.user.update({ where: { id: userId }, data: { approval: "rejected" } }), db.session.deleteMany({ where: { userId } })]);
  await stopAccountWork(userId, "This account was blocked.");
  log.warn("Account blocked", { userId });
  return { ok: true };
}

/** An admin unblocks an account: it can sign in and make things again. No welcome email. */
export async function unblockAccount(admin: Pick<User, "email">, userId: string): Promise<ApprovalResult> {
  if (!isAdminEmail(admin.email)) return { ok: false, message: "Only admins can unblock accounts." };
  const r = await db.user.updateMany({ where: { id: userId, approval: "rejected", deletedAt: null }, data: { approval: "approved" } });
  return r.count === 1 ? { ok: true } : { ok: false, message: "That account isn't blocked." };
}

export async function pendingAccounts() {
  return db.user.findMany({ where: { approval: { in: ["pending", "rejected"] }, deletedAt: null }, orderBy: { createdAt: "desc" }, take: 200 });
}
