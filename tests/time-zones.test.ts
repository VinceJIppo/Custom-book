import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement, isValidElement, type ReactElement } from "react";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { calendarDay, FORMATTER_LIMIT, formatCalendarDate, formatMoment, formatMomentUtc, formatterCount, TIME_ZONE_SCRIPT, TZ_COOKIE, validTimeZone } from "@/lib/time/format";
import { logSpend } from "@/lib/cost/siteBudget";
import { expiredNote, getCredits } from "@/lib/credits";
import { getSupportRequest, luluClaimText } from "@/lib/support/service";
import { makeUser, RecordingEmail, resetDb } from "./helpers";

// The pages read the signed-in person from the session; here it's whoever the test says.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("@/lib/auth", () => ({ getOptionalUser: async () => session.user, getCurrentUser: async () => session.user }));
// Needs the browser's app router, which isn't there when a page is rendered on its own.
vi.mock("@/components/AutoRefresh", () => ({ AutoRefresh: () => null }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// The request's cookies: the browser's time zone is whatever the test says (null: no cookie yet).
const jar = vi.hoisted(() => ({ zone: null as string | null }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "ss-tz" && jar.zone !== null ? { name, value: jar.zone } : undefined) }),
}));

import { rememberTimeZone, viewerTimes } from "@/lib/time";
import { accountTimeZones } from "@/lib/time/accounts";
import { browserText, LocalTime } from "@/components/LocalTime";
import { CalendarDate } from "@/components/CalendarDate";
import { CreditsCard } from "@/components/CreditsCard";
import { dateRange } from "@/components/OrderForm";
import { recordWorkerHeartbeat, warnIfWorkerStopped } from "@/lib/jobs/heartbeat";
import OrderPage from "@/app/orders/[id]/page";
import OrdersPage from "@/app/orders/page";
import CreditsPage from "@/app/credits/page";
import ContactPage from "@/app/contact/page";
import AdminOrders from "@/app/admin/orders/page";
import AdminUsers from "@/app/admin/users/page";
import AdminAccounts from "@/app/admin/accounts/page";
import AdminSpend from "@/app/admin/spend/page";
import AdminHealth from "@/app/admin/health/page";

const ADMIN = "owner@storystar.test";
/** About 1 PM in Arizona on Dec 13 2026 (the order in the owner's report), and 5 AM the next day in Tokyo. */
const PLACED = new Date("2026-12-13T20:00:47Z");
/** Far east and far west: the first and the last places on Earth to reach a day. */
const FAR_EAST = "Pacific/Kiritimati"; // UTC+14
const FAR_WEST = "Etc/GMT+12"; // UTC-12

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

/** Runs with the process's own time zone set (a server, or a browser, somewhere else), until fn (or the promise it returns) is done. */
function inZone<T>(zone: string, fn: () => T): T {
  const before = process.env.TZ;
  const restore = () => {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  };
  process.env.TZ = zone;
  let out: T;
  try {
    out = fn();
  } catch (err) {
    restore();
    throw err;
  }
  if (out instanceof Promise) return out.finally(restore) as T;
  restore();
  return out;
}

const html = async (page: Promise<ReactElement>) => renderToStaticMarkup(await page);
const shown = (node: unknown) => renderToStaticMarkup(createElement("p", null, node as ReactElement));
/** The words inside each <time> element, in order. */
const times = (markup: string) => [...markup.matchAll(/<time [^>]*>([^<]*)<\/time>/gi)].map((m) => m[1]);

beforeEach(async () => {
  await resetDb();
  jar.zone = null;
  resetProviders({ email: new MockEmailProvider() });
  setEnv({ ADMIN_EMAILS: ADMIN, CREDITS_ENABLED: "true" });
});
afterEach(() => {
  setEnv({ ADMIN_EMAILS: undefined, CREDITS_ENABLED: undefined });
  resetProviders();
});

describe("the viewer's time zone", () => {
  it("accepts only a zone Intl knows", () => {
    expect(validTimeZone("America/Phoenix")).toBe("America/Phoenix");
    expect(validTimeZone("Asia/Tokyo")).toBe("Asia/Tokyo");
    // A longer IANA name is accepted, under the name Intl itself uses for it.
    expect(validTimeZone("America/Argentina/Buenos_Aires")).toMatch(/^America\/(Argentina\/)?Buenos_Aires$/);
    expect(validTimeZone("Etc/GMT+12")).toBe("Etc/GMT+12");
    expect(validTimeZone("UTC")).toBe("UTC");
    // Intl's own spelling of a zone written in other letter case.
    expect(validTimeZone("america/phoenix")).toBe("America/Phoenix");
    for (const bad of ["Mars/Olympus_Mons", "", " ", "America/Phoenix; path=/", "<script>", "+05:30", "America/" + "x".repeat(80), "Not a zone"]) expect(validTimeZone(bad), bad).toBeNull();
    for (const bad of [undefined, null, 7, {}]) expect(validTimeZone(bad)).toBeNull();
  });

  it("never accepts an offset such as +0530, which Intl itself would take, one zone for every minute", () => {
    for (const bad of ["+0530", "-1200", "+2359", "-0001", "+0000", "+05", "-12", "0530", "_x", "/UTC", "-UTC"]) expect(validTimeZone(bad), bad).toBeNull();
    // Every offset string, from -2359 to +2359: none gets through.
    const accepted = new Set<string>();
    for (const sign of ["+", "-"])
      for (let h = 0; h < 24; h++)
        for (let m = 0; m < 60; m++) {
          const zone = validTimeZone(`${sign}${String(h).padStart(2, "0")}${String(m).padStart(2, "0")}`);
          if (zone) accepted.add(zone);
        }
    expect([...accepted]).toEqual([]);
    // What the cookie can still name is an IANA zone, under the name Intl gives it, never an offset.
    for (const zone of Intl.supportedValuesOf("timeZone")) expect(validTimeZone(zone), zone).toMatch(/^[A-Za-z]/);
  });

  it("keeps only the most recently used formatters, so no cookie can make the server keep thousands", () => {
    const styles = ["dateTime", "dayTime", "date", "time", "zoned"] as const;
    for (const zone of Intl.supportedValuesOf("timeZone")) for (const style of styles) formatMoment(PLACED, zone, style);
    expect(Intl.supportedValuesOf("timeZone").length * styles.length).toBeGreaterThan(FORMATTER_LIMIT);
    expect(formatterCount()).toBeLessThanOrEqual(FORMATTER_LIMIT);
    // A formatter that was let go is made again, with the same words.
    expect(formatMoment(PLACED, "America/Phoenix")).toBe("Dec 13, 2026, 1:00 PM");
    expect(formatMoment(PLACED, "Asia/Tokyo", "date")).toBe("Dec 14, 2026");
    expect(formatCalendarDate("2026-12-28", "long")).toBe("Monday, December 28");
    expect(formatterCount()).toBeLessThanOrEqual(FORMATTER_LIMIT);
  });

  it("writes Arizona (no daylight saving) the same way in winter and summer, and Denver an hour later in summer", () => {
    expect(formatMoment(PLACED, "America/Phoenix")).toBe("Dec 13, 2026, 1:00 PM");
    expect(formatMoment("2026-07-13T20:00:47Z", "America/Phoenix")).toBe("Jul 13, 2026, 1:00 PM");
    expect(formatMoment(PLACED, "America/Denver")).toBe("Dec 13, 2026, 1:00 PM");
    expect(formatMoment("2026-07-13T20:00:47Z", "America/Denver")).toBe("Jul 13, 2026, 2:00 PM");
    // Across the change itself: 1:59 AM, then 3:00 AM (March 8 2026 in the US).
    expect(formatMoment("2026-03-08T08:59:00Z", "America/Denver", "time")).toBe("1:59 AM");
    expect(formatMoment("2026-03-08T09:00:00Z", "America/Denver", "time")).toBe("3:00 AM");
    expect(formatMoment(PLACED, "Asia/Tokyo")).toBe("Dec 14, 2026, 5:00 AM");
    // Every style the pages use, and the email's named zone.
    expect(formatMoment(PLACED, "America/Phoenix", "dayTime")).toBe("Dec 13, 1:00 PM");
    expect(formatMoment(PLACED, "America/Phoenix", "date")).toBe("Dec 13, 2026");
    expect(formatMoment(PLACED, "America/Phoenix", "time")).toBe("1:00 PM");
    expect(formatMoment(PLACED, "America/Phoenix", "zoned")).toBe("Dec 13, 1:00 PM MST");
    expect(formatMoment("2026-07-13T20:00:47Z", "America/Denver", "zoned")).toBe("Jul 13, 2:00 PM MDT");
    // Plain spaces only, whatever this version of Intl puts before PM.
    for (const s of [formatMoment(PLACED, "America/Phoenix"), formatMoment(PLACED, "Asia/Tokyo", "time")]) expect(s).not.toMatch(/[\u00a0\u2009\u202f]/);
    expect(formatMoment("not a date", "America/Phoenix")).toBe("");
  });

  it("before the browser has said its zone, a moment is written in UTC and says so", () => {
    expect(formatMomentUtc(PLACED)).toBe("Dec 13, 2026, 8:00 PM UTC");
    expect(formatMomentUtc(PLACED, "dayTime")).toBe("Dec 13, 8:00 PM UTC");
    expect(formatMomentUtc("nope")).toBe("");
  });

  it("the head script writes the browser's zone to the cookie on every page load, and never throws", () => {
    const run = (cookie: string, protocol = "http:", intl: unknown = Intl) => {
      const writes: string[] = [];
      const document = {
        get cookie() {
          return cookie;
        },
        set cookie(v: string) {
          writes.push(v);
        },
      };
      new Function("document", "location", "Intl", TIME_ZONE_SCRIPT)(document, { protocol }, intl);
      return writes;
    };
    inZone("America/Phoenix", () => {
      expect(run("")).toEqual([`${TZ_COOKIE}=America/Phoenix; path=/; max-age=31536000; samesite=lax`]);
      // Written again even when it already holds this zone: Safari and iPhone browsers keep a cookie a
      // script wrote for at most 7 days, so each visit starts that week again (and the year everywhere else).
      expect(run("storystar_session=abc; ss-tz=America/Phoenix")).toEqual(["ss-tz=America/Phoenix; path=/; max-age=31536000; samesite=lax"]);
      expect(run("ss-tz=Asia/Tokyo; ss-theme=x")).toEqual(["ss-tz=America/Phoenix; path=/; max-age=31536000; samesite=lax"]);
      expect(run("", "https:")).toEqual(["ss-tz=America/Phoenix; path=/; max-age=31536000; samesite=lax; secure"]);
    });
    inZone("Asia/Tokyo", () => expect(run("ss-tz=America/Phoenix")).toEqual(["ss-tz=Asia/Tokyo; path=/; max-age=31536000; samesite=lax"]));
    // A browser whose zone is an offset, or isn't a name at all: nothing is written (the server would ignore it).
    const browserIn = (zone: string | undefined) => ({ DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: zone }) }) });
    for (const zone of ["+05:30", "+0530", "-1200", "America/Phoenix; path=/", "", undefined]) expect(run("", "https:", browserIn(zone)), String(zone)).toEqual([]);
    const broken = {
      get cookie(): string {
        throw new Error("blocked");
      },
      set cookie(_v: string) {
        throw new Error("blocked");
      },
    };
    expect(() => new Function("document", "location", TIME_ZONE_SCRIPT)(broken, { protocol: "https:" })).not.toThrow();
  });
});

describe("moments on the server and in the browser", () => {
  it("with the cookie, the server writes the viewer's zone, and the browser in that zone writes exactly the same words", async () => {
    for (const zone of ["America/Phoenix", "Asia/Tokyo", "America/New_York", FAR_EAST, FAR_WEST]) {
      jar.zone = zone;
      const t = await viewerTimes();
      expect(t.zone).toBe(zone);
      for (const style of ["dateTime", "dayTime", "date", "time"] as const) {
        const el = t.moment(PLACED, style) as ReactElement<{ iso: string; text: string; style: string }>;
        expect(isValidElement(el)).toBe(true);
        expect(el.type).toBe(LocalTime);
        expect(el.props.text).toBe(formatMoment(PLACED, zone, style));
        // The browser's own words (LocalTime's snapshot) in the same zone: nothing changes once it runs.
        expect(inZone(zone, () => browserText(el.props.iso, style))).toBe(el.props.text);
        // The server's markup is those words.
        expect(shown(el)).toBe(`<p><time dateTime="${PLACED.toISOString()}">${el.props.text}</time></p>`);
      }
    }
  });

  it("with no cookie yet (or one that isn't a zone), the server writes UTC labelled UTC and the browser converts it", async () => {
    for (const cookie of [null, "Mars/Olympus_Mons", "America/Phoenix; path=/"]) {
      jar.zone = cookie;
      const t = await viewerTimes();
      expect(t.zone).toBeNull();
      const el = t.moment(PLACED) as ReactElement<{ iso: string; text: string }>;
      expect(shown(el)).toBe(`<p><time dateTime="${PLACED.toISOString()}">Dec 13, 2026, 8:00 PM UTC</time></p>`);
      // What the browser shows once its code runs: its own time, never UTC passed off as local.
      expect(inZone("America/Phoenix", () => browserText(el.props.iso, "dateTime"))).toBe("Dec 13, 2026, 1:00 PM");
      expect(inZone("Asia/Tokyo", () => browserText(el.props.iso, "dateTime"))).toBe("Dec 14, 2026, 5:00 AM");
    }
    // LocalTime on its own (no server words) starts the same way.
    expect(renderToStaticMarkup(createElement(LocalTime, { iso: PLACED.toISOString() }))).toBe(`<time dateTime="${PLACED.toISOString()}">Dec 13, 8:00 PM UTC</time>`);
    // A date that isn't one shows nothing rather than "Invalid Date".
    expect((await viewerTimes()).moment("nope")).toBeNull();
  });

  it("an admin's account keeps the browser's zone for the admin emails, writing only when it changed", async () => {
    const admin = await makeUser(ADMIN);
    const spy = vi.spyOn(db.user, "updateMany");
    try {
      jar.zone = null;
      await rememberTimeZone(admin);
      jar.zone = "Mars/Olympus_Mons";
      await rememberTimeZone(admin);
      jar.zone = "+0530";
      await rememberTimeZone(admin);
      expect(spy).not.toHaveBeenCalled();
      jar.zone = "America/Phoenix";
      await rememberTimeZone(admin);
      expect(spy).toHaveBeenCalledTimes(1);
      const saved = await db.user.findUniqueOrThrow({ where: { id: admin.id } });
      expect(saved.timeZone).toBe("America/Phoenix");
      // The same zone again: no write at all.
      await rememberTimeZone(saved);
      expect(spy).toHaveBeenCalledTimes(1);
      // A phone that travelled: one write.
      jar.zone = "Asia/Tokyo";
      await rememberTimeZone(saved);
      expect(spy).toHaveBeenCalledTimes(2);
      expect((await db.user.findUniqueOrThrow({ where: { id: admin.id } })).timeZone).toBe("Asia/Tokyo");
    } finally {
      spy.mockRestore();
    }
    expect(await accountTimeZones([ADMIN.toUpperCase(), "nobody@example.com"])).toEqual(new Map([[ADMIN, "Asia/Tokyo"]]));
  });

  it("a customer's account never keeps a time zone: no email to a customer shows a clock time", async () => {
    const parent = await makeUser("parent@example.com");
    const spy = vi.spyOn(db.user, "updateMany");
    try {
      for (const zone of ["America/Phoenix", "Asia/Tokyo", null]) {
        jar.zone = zone;
        await rememberTimeZone(parent);
      }
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    expect((await db.user.findUniqueOrThrow({ where: { id: parent.id } })).timeZone).toBeNull();
    // One kept from before (an admin who is no longer one, say) is cleared on their next page.
    const former = await db.user.update({ where: { id: parent.id }, data: { timeZone: "America/Phoenix" } });
    jar.zone = "America/Phoenix";
    await rememberTimeZone(former);
    expect((await db.user.findUniqueOrThrow({ where: { id: parent.id } })).timeZone).toBeNull();
    expect(await accountTimeZones(["parent@example.com"])).toEqual(new Map());
  });

  it("the stopped-worker email gives each admin the time in their own zone, and UTC to an address without one", async () => {
    const email = new RecordingEmail();
    resetProviders({ email });
    setEnv({ ADMIN_EMAILS: `${ADMIN}, second@storystar.test` });
    await db.user.create({ data: { email: ADMIN, timeZone: "America/Phoenix" } });
    await recordWorkerHeartbeat();
    await db.rateEvent.updateMany({ where: { kind: "worker.heartbeat" }, data: { createdAt: PLACED } });
    expect(await warnIfWorkerStopped({ webUpMs: 3_600_000, now: new Date(PLACED.getTime() + 3_600_000) })).toBe(true);
    expect(email.to(ADMIN)[0].text).toContain("The background worker last checked in at Dec 13, 1:00 PM MST, more than 15 minutes ago.");
    expect(email.to(ADMIN)[0].html).toContain("Dec 13, 1:00 PM MST");
    expect(email.to("second@storystar.test")[0].text).toContain("The background worker last checked in at 2026-12-13 20:00 UTC, more than 15 minutes ago.");
  });
});

describe("calendar dates stay on their day", () => {
  it("an arrival date from the printer is the same day in the far east, the far west and on a UTC server", () => {
    for (const zone of [FAR_EAST, FAR_WEST, "UTC", "America/Phoenix", "Asia/Tokyo"]) {
      inZone(zone, () => {
        expect(formatCalendarDate("2026-12-28", "long"), zone).toBe("Monday, December 28");
        expect(formatCalendarDate("2026-12-28", "short"), zone).toBe("Dec 28");
        expect(formatCalendarDate("2026-12-28T23:59:59-08:00", "long"), zone).toBe("Monday, December 28");
        // The shipping options at checkout.
        expect(dateRange("2026-12-28", "2027-01-02"), zone).toBe("Arrives Dec 28 to Jan 2");
        expect(dateRange("2026-12-28", "2026-12-28"), zone).toBe("Arrives Dec 28");
        expect(dateRange(undefined, "2027-01-02"), zone).toBe("Arrives by Jan 2");
        expect(renderToStaticMarkup(createElement(CalendarDate, { day: "2026-12-28", style: "long" }))).toBe('<time dateTime="2026-12-28">Monday, December 28</time>');
      });
    }
    expect(calendarDay("2026-02-31")).toBeNull();
    expect(formatCalendarDate("soon", "long")).toBe("soon");
  });

});

describe("a credit expiry is a moment, on the viewer's own clock", () => {
  it("the home page card gives the viewer's last day, on the same clock as the day the credits came", () => {
    // 1:30 AM UTC on Dec 14: still the evening of Dec 13 in Arizona and the far west, Dec 14 in Tokyo and the far east.
    // The credits are gone from that moment on, so a parent in Arizona has until Dec 13.
    const expiry = new Date("2099-12-14T01:30:00Z");
    const card = (zone: string | null) => renderToStaticMarkup(createElement(CreditsCard, { c: { enabled: true, balanceUsd: 5, lots: [], expiringSoonUsd: 2, nextExpiry: expiry, redeemableUsd: 0 }, zone }));
    const at = `<time dateTime="${expiry.toISOString()}">`;
    expect(card("America/Phoenix")).toContain(`$2.00 expires on ${at}Dec 13, 2099</time>.`);
    expect(card(FAR_WEST)).toContain(`${at}Dec 13, 2099</time>`);
    expect(card("Asia/Tokyo")).toContain(`${at}Dec 14, 2099</time>`);
    expect(card(FAR_EAST)).toContain(`${at}Dec 14, 2099</time>`);
    // Before the browser has said its zone: UTC, labelled UTC, until the browser converts it.
    expect(card(null)).toContain(`${at}Dec 14, 2099 UTC</time>`);
    // The browser in Arizona writes the same words the server wrote with the Arizona cookie: nothing flickers.
    expect(inZone("America/Phoenix", () => browserText(expiry.toISOString(), "date"))).toBe("Dec 13, 2099");
  });
});

describe("pages show moments in the viewer's zone and calendar dates on their day", () => {
  async function shippedOrder(userId: string) {
    return db.order.create({
      data: {
        userId,
        provider: "mock",
        bookTitle: "Oliver and the Stars",
        status: "shipped",
        paidAt: PLACED,
        createdAt: PLACED,
        paymentProvider: "mock",
        paymentRef: "pi_1",
        providerOrderId: "mock-o-1-abc",
        lastCheckedAt: new Date("2026-12-13T20:05:00Z"),
        estimatedArrival: "2026-12-28",
        statusHistory: [
          { at: "2026-12-13T20:00:47.000Z", status: "paid" },
          { at: "2026-12-16T03:10:00.000Z", status: "shipped" },
        ],
      },
    });
  }

  it("the order page: placed, checked and history in the viewer's zone, the estimated arrival on its day", async () => {
    const parent = await makeUser("parent@example.com");
    const order = await shippedOrder(parent.id);
    session.user = parent;
    const render = () => html(OrderPage({ params: Promise.resolve({ id: order.id }), searchParams: Promise.resolve({}) }));

    jar.zone = "America/Phoenix";
    let page = await render();
    expect(page).toMatch(/data-testid="order-placed">Order [A-Z0-9]{8} · placed <time [^>]+>Dec 13, 2026, 1:00 PM<\/time>/);
    expect(page).toContain("· checked <time");
    expect(times(page)).toEqual(["Dec 13, 2026, 1:00 PM", "Monday, December 28", "Dec 13, 1:05 PM", "Dec 15, 2026, 8:10 PM", "Dec 13, 2026, 1:00 PM"]);
    expect(page).toContain('Estimated arrival: <time dateTime="2026-12-28">Monday, December 28</time>');

    jar.zone = "Asia/Tokyo";
    page = await render();
    expect(times(page)).toEqual(["Dec 14, 2026, 5:00 AM", "Monday, December 28", "Dec 14, 5:05 AM", "Dec 16, 2026, 12:10 PM", "Dec 14, 2026, 5:00 AM"]);

    jar.zone = null;
    page = await render();
    expect(times(page)).toEqual(["Dec 13, 2026, 8:00 PM UTC", "Monday, December 28", "Dec 13, 8:05 PM UTC", "Dec 16, 2026, 3:10 AM UTC", "Dec 13, 2026, 8:00 PM UTC"]);

    // The claim text for Lulu (on the admin support page, beside times in the admin's zone) gives the ship day in UTC, and says so.
    const claim = await db.supportRequest.create({ data: { reference: "SS-TZ-0001", email: parent.email, userId: parent.id, category: "damaged", priority: "P2", message: "The cover came bent.", orderId: order.id } });
    expect(await luluClaimText((await getSupportRequest(claim.id))!)).toContain("Shipped on: 2026-12-16 (UTC)");
  });

  it("the orders list, the contact page and the admin orders list", async () => {
    const parent = await makeUser("parent@example.com");
    await shippedOrder(parent.id);
    session.user = parent;
    jar.zone = "Asia/Tokyo";
    expect(times(await html(OrdersPage()))).toEqual(["Dec 14, 2026"]);
    jar.zone = "America/Phoenix";
    expect(times(await html(OrdersPage()))).toEqual(["Dec 13, 2026"]);
    // The contact page's "Where is my order?" answer: the arrival day, in any zone.
    for (const zone of ["Asia/Tokyo", "America/Phoenix"]) {
      jar.zone = zone;
      const contact = await html(ContactPage({ searchParams: Promise.resolve({ topic: "where" }) }));
      expect(contact).toContain('Estimated arrival: <time dateTime="2026-12-28">Monday, December 28</time>');
    }
    session.user = await makeUser(ADMIN);
    jar.zone = "America/Phoenix";
    expect(await html(AdminOrders({ searchParams: Promise.resolve({}) }))).toContain(">Dec 13, 2026, 1:00 PM</time>");
  });

  it("the credits page: when credits came, were used, expire and expired, all on the viewer's own clock", async () => {
    const parent = await makeUser("parent@example.com");
    session.user = parent;
    const came = new Date("2026-12-14T01:30:00Z");
    const expires = new Date("2099-12-14T01:30:00Z");
    await db.creditLot.create({ data: { userId: parent.id, kind: "admin", amountUsd: 5, remainingUsd: 5, createdAt: came, expiresAt: expires } });
    await db.creditEntry.create({ data: { userId: parent.id, kind: "grant", amountUsd: 5, note: "admin", createdAt: came } });
    // Credits that came at 1:30 AM UTC on June 14 and ran out on Dec 14: the history names the day they came.
    const earlier = new Date("2026-06-14T01:30:00Z");
    await db.creditLot.create({ data: { userId: parent.id, kind: "purchase", amountUsd: 3, remainingUsd: 3, createdAt: earlier, expiresAt: new Date("2026-12-14T01:30:00Z") } });
    // A note written before notes named the moment (only the server's UTC day) is shown as it was written.
    await db.creditEntry.create({ data: { userId: parent.id, kind: "expire", amountUsd: -1, note: "Credits from 2026-05-02 expired", createdAt: new Date("2026-11-02T12:00:00Z") } });
    const lotLine = (page: string) => /<li [^>]*>(?:(?!<\/li>).)*Added by StoryStar(?:(?!<\/li>).)*<\/li>/s.exec(page)?.[0] ?? "";
    // The page reads the history while it settles expired credits, so a lot that just ran out is listed from the next look on.
    await getCredits(parent.id);

    jar.zone = "America/Phoenix";
    let page = await html(CreditsPage({ searchParams: Promise.resolve({}) }));
    // Came on the evening of Dec 13 in Arizona, and runs out on the evening of Dec 13 there: the same clock for both.
    expect(times(lotLine(page))).toEqual(["Dec 13, 2026", "Dec 13, 2099"]);
    expect(page).toContain(`left, expires <time dateTime="${expires.toISOString()}">Dec 13, 2099</time>`);
    expect(page).toContain(">Dec 13, 2026</time></td>");
    expect((await db.creditEntry.findFirstOrThrow({ where: { userId: parent.id, kind: "expire", amountUsd: -3 } })).note).toBe(expiredNote(earlier));
    expect(page).toContain(`Credits from <time dateTime="${earlier.toISOString()}">Jun 13, 2026</time> expired`);
    expect(page).toContain("Credits from 2026-05-02 expired");

    jar.zone = "Asia/Tokyo";
    page = await html(CreditsPage({ searchParams: Promise.resolve({}) }));
    expect(times(lotLine(page))).toEqual(["Dec 14, 2026", "Dec 14, 2099"]);
    expect(page).toContain(">Dec 14, 2026</time></td>");
    expect(page).toContain(`Credits from <time dateTime="${earlier.toISOString()}">Jun 14, 2026</time> expired`);

    // Before the browser has said its zone: UTC, labelled UTC, like every other moment.
    jar.zone = null;
    page = await html(CreditsPage({ searchParams: Promise.resolve({}) }));
    expect(times(lotLine(page))).toEqual(["Dec 14, 2026 UTC", "Dec 14, 2099 UTC"]);
  });

  it("admin pages: accounts, customers and site health in the admin's zone, the spend page's days of the server's clock as they are", async () => {
    const admin = await makeUser(ADMIN);
    session.user = admin;
    await db.user.create({ data: { email: "waiting@example.com", approval: "pending", createdAt: PLACED } });
    await db.serverBoot.create({ data: { process: "web", build: "local", startedAt: PLACED } });
    jar.zone = "America/Phoenix";
    expect(await html(AdminAccounts({ searchParams: Promise.resolve({}) }))).toContain("signed up <time");
    expect(times(await html(AdminAccounts({ searchParams: Promise.resolve({}) })))).toEqual(["Dec 13, 2026, 1:00 PM"]);
    const users = await html(AdminUsers({ searchParams: Promise.resolve({}) }));
    expect(users).toContain(`joined <time dateTime="${PLACED.toISOString()}">Dec 13, 2026</time>`);
    const health = await html(AdminHealth({ searchParams: Promise.resolve({}) }));
    expect(health).toMatch(/data-testid="health-boot">(?:(?!<\/li>).)*<time [^>]*>Dec 13, 1:00 PM<\/time>/s);

    // Today and the six days before, each a day of the server's own clock (UTC on the hosting servers)
    // whatever the admin's zone, and labelled by that same clock on a server set to any zone.
    jar.zone = "Asia/Tokyo";
    await logSpend((await makeUser("free@example.com")).id, 1.23, "book.pages");
    for (const serverZone of ["UTC", FAR_EAST, FAR_WEST, "Europe/Berlin", "America/Phoenix"]) {
      await inZone(serverZone, async () => {
        const spend = await html(AdminSpend());
        const days = [...spend.matchAll(/<time dateTime="(\d{4}-\d{2}-\d{2})">([^<]+)<\/time><span class="text-ink-muted">free \$([\d.]+)/g)];
        expect(days, serverZone).toHaveLength(7);
        for (const [, ymd, label] of days) expect(label).toBe(formatCalendarDate(ymd, "weekday"));
        // The first row is today on the server's clock (worked out apart from the page), and holds today's spend.
        expect(days[0][1], serverZone).toBe(new Intl.DateTimeFormat("en-CA", { timeZone: serverZone }).format(new Date()));
        expect(days[0][3], serverZone).toBe("1.23");
        // One row a day, newest first, no day missed or repeated, and nothing spent on the others.
        for (let i = 1; i < 7; i++) {
          expect(Date.parse(days[i - 1][1]) - Date.parse(days[i][1]), serverZone).toBe(86_400_000);
          expect(days[i][3], serverZone).toBe("0.00");
        }
      });
    }
  });
});
