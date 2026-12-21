/**
 * Times on pages, in the viewer's own time zone (lib/time/format.ts says how each kind of time is
 * written). The browser's zone comes from the ss-tz cookie that TIME_ZONE_SCRIPT writes on every
 * page; a cookie that isn't a time zone Intl knows is ignored, like no cookie at all.
 */
import { cache, createElement, type ReactNode } from "react";
import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { LocalTime } from "@/components/LocalTime";
import { db } from "../db";
import { adminEmails } from "../admin";
import { formatMomentFor, TZ_COOKIE, validTimeZone, type MomentStyle } from "./format";

/** The viewer's time zone, or null before their browser has said it (the first page of a first visit) or outside a request. */
export const viewerTimeZone = cache(async (): Promise<string | null> => {
  try {
    return validTimeZone((await cookies()).get(TZ_COOKIE)?.value);
  } catch (err) {
    // Next.js's own signals (this page is dynamic) pass through; anything else is no zone.
    unstable_rethrow(err);
    return null;
  }
});

export interface ViewerTimes {
  /** The viewer's zone, or null before the browser has said it. */
  zone: string | null;
  /**
   * A moment, like "Dec 13, 2026, 1:00 PM" in the viewer's zone: a <time> element the browser keeps
   * in step with its own zone (components/LocalTime). With no zone yet it starts in UTC, labelled
   * UTC, and the browser converts it, so nobody is ever shown UTC as if it were their own time.
   */
  moment(when: Date | string, style?: MomentStyle, className?: string): ReactNode;
}

/** How this request writes moments: `const times = await viewerTimes()`, then `{times.moment(order.createdAt)}`. */
export async function viewerTimes(): Promise<ViewerTimes> {
  const zone = await viewerTimeZone();
  return {
    zone,
    moment(when, style = "dateTime", className) {
      const d = when instanceof Date ? when : new Date(when);
      if (!Number.isFinite(d.getTime())) return null;
      return createElement(LocalTime, { iso: d.toISOString(), style, className, text: formatMomentFor(d, zone, style) });
    },
  };
}

/** Whether this address gets the admin emails (ADMIN_EMAILS), the only emails that show a clock time. */
const getsAdminEmails = (email: string) => adminEmails().some((a) => a.toLowerCase() === email.toLowerCase());

/**
 * Keeps an admin account's time zone (User.timeZone) the same as the browser's, for the admin
 * emails that show a clock time (lib/time/accounts.ts): one small write when the cookie names another
 * zone (a new admin, or a phone that travelled), and nothing at all otherwise. A customer's account
 * never keeps one, since no email to a customer shows a clock time; an account that is no longer
 * an admin has its zone cleared.
 */
export async function rememberTimeZone(user: { id: string; email: string; timeZone: string | null }): Promise<void> {
  const zone = await timeZoneToSave(user);
  if (zone !== undefined) await saveTimeZone(user, zone);
}

/**
 * What rememberTimeZone would write for this account (a zone, or null to clear it), or undefined
 * when nothing changes. It reads the browser's zone (a cookie) only for an admin, and writes nothing,
 * so a page can ask while it renders and save afterwards (saveTimeZone, after the answer is out).
 */
export async function timeZoneToSave(user: { email: string; timeZone: string | null }): Promise<string | null | undefined> {
  if (!getsAdminEmails(user.email)) return user.timeZone !== null ? null : undefined;
  const zone = await viewerTimeZone();
  return !zone || zone === user.timeZone ? undefined : zone;
}

/** Writes what timeZoneToSave found: an admin's zone, or null for an account that keeps none. */
export async function saveTimeZone(user: { id: string }, zone: string | null): Promise<void> {
  if (zone === null) await db.user.updateMany({ where: { id: user.id }, data: { timeZone: null } });
  else await db.user.updateMany({ where: { id: user.id, deletedAt: null }, data: { timeZone: zone } });
}
