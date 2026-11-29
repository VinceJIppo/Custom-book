/**
 * Who may use the app, by approval mode (NEW_ACCOUNT_APPROVAL). Kept apart from approval.ts
 * so the credit code can use it without an import loop.
 */
import type { User } from "@prisma/client";
import { getConfig } from "../config";
import { isAdminEmail } from "../admin";

export type ApprovalMode = "all" | "auto" | "off";

export function approvalMode(): ApprovalMode {
  return getConfig().NEW_ACCOUNT_APPROVAL;
}

/** True when some new accounts may wait for review ("all" or "auto"). */
export function approvalRequired() {
  return approvalMode() !== "off";
}

/**
 * True when this account may use the app. Admins always may. An account an admin declined or
 * blocked never may, whatever the mode (switching approval off must not let them back in).
 */
export function isApproved(user: Pick<User, "email" | "approval">) {
  if (isAdminEmail(user.email)) return true;
  if (user.approval === "rejected") return false;
  return approvalMode() === "off" || user.approval === "approved";
}
