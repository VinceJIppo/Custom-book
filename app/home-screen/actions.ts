"use server";

import { cookies } from "next/headers";
import { TIPS_COOKIE, TIPS_HIDDEN, tipsCookieOptions } from "@/lib/homeScreen/tips";

/**
 * "Hide this tip": the ss-tips cookie, for about a year, so no "put StoryStar on your home screen"
 * tip shows again in this browser (lib/homeScreen/tips.ts). Setting a cookie in an action makes
 * Next.js draw the page again, so the tip goes at once. Signed out too: it is about this browser.
 */
export async function hideHomeScreenTipsAction(): Promise<void> {
  (await cookies()).set(TIPS_COOKIE, TIPS_HIDDEN, tipsCookieOptions());
}
