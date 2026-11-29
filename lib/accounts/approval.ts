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
import { hit, HOUR } from "../rateLimit";
export { approvalMode, approvalRequired, isApproved } from "./mode";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const appUrl = () => getConfig().APP_URL.replace(/\/$/, "");

function adminEmails() {
  return (getConfig().ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
}

/**
 * Tells the admins a new account is waiting (each account once). At most one email an hour,
 * so a burst of sign-ups can't fill the inbox: the email says how many are waiting in all.
 */
export async function notifyAdminsOfRequest(user: Pick<User, "id" | "email" | "approval" | "approvalRequestedAt">) {
  if (user.approval !== "pending" || user.approvalRequestedAt) return;
  const claimed = await db.user.updateMany({ where: { id: user.id, approvalRequestedAt: null }, data: { approvalRequestedAt: new Date() } });
  if (claimed.count !== 1) return;
  if (!(await hit("admin.approval.email", "all", 1, HOUR))) return;
  const waiting = await db.user.count({ where: { approval: "pending", deletedAt: null } });
  const link = `${appUrl()}/admin/accounts`;
  const line = `${user.email} signed up and is waiting for approval. ${waiting} account${waiting === 1 ? " is" : "s are"} waiting in total. (We email at most once an hour.)`;
  for (const to of adminEmails()) {
    try {
      await getEmailProvider().send({
        to,
        subject: `[StoryStar] New account to approve: ${user.email}`,
        text: `${line}\n\nApprove or decline: ${link}`,
        html: `<p>${esc(line)}</p><p><a href="${link}">Approve or decline</a></p>`,
        idempotencyKey: `approval-request-${user.id}-${to}`,
      });
    } catch (err) {
      log.warn("Approval request email failed", { userId: user.id, err: errorMessage(err) });
    }
  }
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
 * queued work is stopped, it can't start anything that costs money, and its inbox stays
 * declined if it signs up again. approveAccount unblocks it.
 */
export async function blockAccount(admin: Pick<User, "email">, userId: string): Promise<ApprovalResult> {
  if (!isAdminEmail(admin.email)) return { ok: false, message: "Only admins can block accounts." };
  const target = await db.user.findUnique({ where: { id: userId }, select: { email: true, deletedAt: true } });
  if (!target || target.deletedAt) return { ok: false, message: "That account doesn't exist." };
  if (isAdminEmail(target.email)) return { ok: false, message: "Admins can't be blocked." };
  await db.$transaction([
    db.user.update({ where: { id: userId }, data: { approval: "rejected" } }),
    db.session.deleteMany({ where: { userId } }),
    db.generationJob.updateMany({ where: { userId, status: "queued" }, data: { status: "failed", error: "This account was blocked." } }),
  ]);
  log.warn("Account blocked", { userId });
  return { ok: true };
}

export async function pendingAccounts() {
  return db.user.findMany({ where: { approval: { in: ["pending", "rejected"] }, deletedAt: null }, orderBy: { createdAt: "desc" }, take: 200 });
}
