import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect, unstable_rethrow } from "next/navigation";
import type { User } from "@prisma/client";
import { db } from "./db";
import { getConfig } from "./config";
import { LINK_MINUTES, userForSession } from "./auth/magicLink";
import { NEXT_PATH_HEADER, safeNextPath, signInPathFor } from "./auth/next";
import { isApproved } from "./accounts/approval";

export const SESSION_COOKIE = "storystar_session";
/**
 * The address a sign-in email just went to, so this browser's code box knows which email the code
 * is for without the address in the page's address (app/signin). It is set when the email is asked
 * for and lasts as long as the code, so it survives the page reloading while the person reads the
 * email in another app (iPhones often reload a Home Screen app when you come back to it).
 */
export const SIGNIN_EMAIL_COOKIE = "storystar_signin";

/** "email" (magic-link sign-in) or "single" (no sign-in; your own computer only). */
export function authMode(): "single" | "email" {
  const c = getConfig();
  if (c.AUTH_MODE !== "auto") return c.AUTH_MODE;
  return c.NODE_ENV === "production" ? "email" : "single";
}

/** The signed-in parent, or null. */
export const getOptionalUser = cache(async () => {
  if (authMode() === "single") {
    const email = getConfig().SINGLE_USER_EMAIL;
    return db.user.upsert({ where: { email }, update: {}, create: { email, name: "Parent" } });
  }
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return userForSession(token);
});

/**
 * The signed-in parent. Everything is scoped by this user's id. Without a
 * session (email mode) the visitor is sent to the sign-in page, which brings
 * them back to this page afterwards (signInHref).
 */
export const getCurrentUser = cache(async () => {
  const user = await getOptionalUser();
  if (!user) redirect(await signInHref());
  // Accounts waiting for approval can't use anything that costs money.
  if (!isApproved(user)) redirect("/pending");
  return user;
});

export async function requireUser() {
  return getCurrentUser();
}

/**
 * The sign-in page for this request: /signin?next=<the path and query asked for>, which proxy.ts
 * passes on in NEXT_PATH_HEADER, so signing in comes back here (lib/auth/next.ts). Plain /signin
 * when there's no such page (the home page, /api, a path that isn't safe, or outside a request).
 */
export async function signInHref(): Promise<string> {
  let asked: string | null = null;
  try {
    asked = (await headers()).get(NEXT_PATH_HEADER);
  } catch (err) {
    // Next.js's own signals pass through; outside a request there's nowhere to come back to.
    unstable_rethrow(err);
  }
  return signInPathFor(asked);
}

/**
 * Where a link or a code signs in to: `next` (the page that sent the parent to sign in, when
 * safeNextPath allows it) only for an account that may use the app and has confirmed it is 18 or
 * older. Every other account goes to the home page, as before, which sends a waiting or blocked one
 * to /pending and a new one to the age check: `next` never skips either.
 */
export function whereAfterSignIn(user: Pick<User, "email" | "approval" | "ageConfirmedAt" | "deletedAt"> | null | undefined, next: unknown): string {
  const path = safeNextPath(next);
  if (!path || !user || user.deletedAt || !isApproved(user) || !user.ageConfirmedAt) return "/";
  return path;
}

export function sessionCookieOptions(expiresAt: Date) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: getConfig().APP_URL.startsWith("https://"),
    path: "/",
    expires: expiresAt,
  };
}

/** Only this site's sign-in pages get it, its page's scripts can't read it, and it ends with the code. */
export function signinEmailCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: getConfig().APP_URL.startsWith("https://"),
    path: "/signin",
    maxAge: LINK_MINUTES * 60,
  };
}
