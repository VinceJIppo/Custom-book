"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { requestSignInLink, redeemSignInLink, redeemSignInCode, endSession, normalizeEmail, type CodeProblem, type SignInResult } from "@/lib/auth/magicLink";
import { SESSION_COOKIE, SIGNIN_EMAIL_COOKIE, sessionCookieOptions, signinEmailCookieOptions, whereAfterSignIn } from "@/lib/auth";
import { safeNextPath, withNext } from "@/lib/auth/next";
import { codeInPath } from "@/lib/coupons/rules";
import { saveCoupon } from "@/lib/coupons/service";
import { errorMessage, log } from "@/lib/log";
import { clientIpFrom } from "@/lib/support/clientIp";
import { db } from "@/lib/db";

export interface SignInState {
  sent?: boolean;
  email?: string;
  message?: string;
  devLink?: string;
  devCode?: string;
}

export interface CodeState {
  message?: string;
  problem?: CodeProblem;
}

export async function requestLinkAction(_prev: SignInState | null, fd: FormData): Promise<SignInState> {
  const email = String(fd.get("email") ?? "");
  const r = await requestSignInLink(email, {
    ip: clientIpFrom(await headers()),
    turnstileToken: String(fd.get("cf-turnstile-response") ?? "") || undefined,
    honeypot: String(fd.get("website") ?? ""),
    // The page the parent was going to (the sign-in page's ?next=, in a hidden field): the link carries it.
    next: fd.get("next"),
  });
  if (!r.ok) return { message: r.message, email };
  // The code box on this browser needs to know which email its code is for, even after a reload.
  const sentTo = normalizeEmail(email);
  if (sentTo) (await cookies()).set(SIGNIN_EMAIL_COOKIE, sentTo, signinEmailCookieOptions());
  return { sent: true, email: sentTo ?? email, devLink: r.devLink, devCode: r.devCode };
}

/** The emailed link's "Sign in" button. A used-up link goes back to the sign-in page, which keeps `next`. */
export async function verifyLinkAction(fd: FormData) {
  const r = await redeemSignInLink(String(fd.get("email") ?? ""), String(fd.get("token") ?? ""), { ip: clientIpFrom(await headers()) });
  if (!r.ok) redirect(withNext(`/signin?error=${encodeURIComponent(r.message)}`, fd.get("next")));
  await signedIn(r, fd.get("next"));
}

/** The code box on the "Check your email" screen: the address comes from this browser's cookie, never the form. */
export async function verifyCodeAction(_prev: CodeState | null, fd: FormData): Promise<CodeState> {
  const email = (await cookies()).get(SIGNIN_EMAIL_COOKIE)?.value;
  const r = await redeemSignInCode(email, fd.get("code"), { ip: clientIpFrom(await headers()) });
  if (!r.ok) return { message: r.message, problem: r.problem };
  return signedIn(r, fd.get("next"));
}

/**
 * The same ending for a link and a code: the session cookie, then `next` (the page the parent was
 * going to) for an approved account that has passed the age check, and the home page for every
 * other (which sends waiting accounts to /pending and new ones to the age check), whereAfterSignIn.
 */
async function signedIn(r: SignInResult, next: unknown): Promise<never> {
  const store = await cookies();
  store.set(SESSION_COOKIE, r.sessionToken, sessionCookieOptions(r.expiresAt));
  store.delete({ name: SIGNIN_EMAIL_COOKIE, path: "/signin" });
  // From a coupon's page: it is saved now, since a new account goes to the age check and never back there.
  const coupon = codeInPath(safeNextPath(next));
  if (coupon) await saveCoupon(r.userId, coupon).catch((err: unknown) => log.warn("Couldn't save a coupon after signing in", { err: errorMessage(err) }));
  const user = await db.user.findUnique({ where: { id: r.userId }, select: { email: true, approval: true, ageConfirmedAt: true, deletedAt: true } });
  redirect(whereAfterSignIn(user, next));
}

export async function signOutAction() {
  const store = await cookies();
  await endSession(store.get(SESSION_COOKIE)?.value);
  store.delete(SESSION_COOKIE);
  redirect("/signin?signedOut=1");
}
