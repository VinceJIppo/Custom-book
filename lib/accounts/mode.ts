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
 * True when this account may use the app: admins, and approved accounts. In "off" mode new
 * sign-ups are approved straight away, but an account waiting for review (one from before the
 * switch, or one whose bot check couldn't run) still waits, and an account an admin declined or
 * blocked never gets in, whatever the mode.
 */
export function isApproved(user: Pick<User, "email" | "approval">) {
  return isAdminEmail(user.email) || user.approval === "approved";
}
