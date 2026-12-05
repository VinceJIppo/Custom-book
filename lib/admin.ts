import { getConfig } from "./config";

/** The admins' addresses from ADMIN_EMAILS (comma-separated), as written there. */
export function adminEmails(): string[] {
  return (getConfig().ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
}

/** Admins: ADMIN_EMAILS (comma-separated), or in single-user mode the single user. */
export function isAdminEmail(email: string) {
  const list = adminEmails().map((e) => e.toLowerCase());
  return list.length ? list.includes(email.toLowerCase()) : email === getConfig().SINGLE_USER_EMAIL;
}
