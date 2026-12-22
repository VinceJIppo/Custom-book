/**
 * What stays behind after a parent deletes their account, and how a new account
 * with the same email is recognised. Kept separate from the delete itself so the
 * credit and sign-up code can use it without pulling in the whole delete.
 */
import crypto from "node:crypto";
import { db } from "../db";

/** Deleted accounts get an address that can never receive mail or sign in. */
export const DELETED_EMAIL_DOMAIN = "deleted.invalid";

export function deletedEmailFor(userId: string) {
  return `deleted-${userId}@${DELETED_EMAIL_DOMAIN}`;
}

export function isDeletedEmail(email: string) {
  return email.toLowerCase().endsWith(`@${DELETED_EMAIL_DOMAIN}`);
}

/** One-way hash of an email: lets us recognise the address later without keeping it. */
export function deletedEmailHash(email: string) {
  return crypto.createHash("sha256").update(`storystar:deleted-account:${email.trim().toLowerCase()}`).digest("hex");
}

/** True when an earlier account with this email was deleted. */
export async function wasDeletedBefore(email: string) {
  return (await db.user.count({ where: { deletedEmailHash: deletedEmailHash(email), deletedAt: { not: null } } })) > 0;
}

/** True when an earlier account with this email was declined by an admin and then deleted. */
export async function wasDeclinedBefore(email: string) {
  return (await db.user.count({ where: { deletedEmailHash: deletedEmailHash(email), deletedAt: { not: null }, approval: "rejected" } })) > 0;
}
