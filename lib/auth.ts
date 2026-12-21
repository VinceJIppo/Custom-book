import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "./db";
import { getConfig } from "./config";
import { LINK_MINUTES, userForSession } from "./auth/magicLink";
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
 * session (email mode) the visitor is sent to the sign-in page.
 */
export const getCurrentUser = cache(async () => {
  const user = await getOptionalUser();
  if (!user) redirect("/signin");
  // Accounts waiting for approval can't use anything that costs money.
  if (!isApproved(user)) redirect("/pending");
  return user;
});

export async function requireUser() {
  return getCurrentUser();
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
