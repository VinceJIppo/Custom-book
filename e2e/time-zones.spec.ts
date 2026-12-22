import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

/**
 * Times in the viewer's own time zone (lib/time). A browser in Arizona and one in Tokyo open the
 * same order: the first page they ever load is drawn by the server in UTC (labelled UTC) and their
 * browser converts it; from the next page on, the server already writes their own time. The
 * estimated arrival is a calendar date and stays Monday, December 28 in both. Credits that came and
 * run out at 1:30 AM UTC show both days on the viewer's own clock (Dec 13 in Arizona, Dec 14 in
 * Tokyo). A traveller whose cookie still says Arizona while the phone is in Tokyo gets the server's
 * Arizona words first, then Tokyo time. No hydration warnings anywhere.
 *
 * The order and the credits are written straight into the database the server uses (DATABASE_URL,
 * else the one in .env.local), so run this with the same DATABASE_URL as the server.
 */

/** A setting from the environment, else from .env.local (as the dev server reads it). */
function setting(name: string): string | undefined {
  if (process.env[name]) return process.env[name];
  try {
    const m = new RegExp(`^${name}=(.*)$`, "m").exec(fs.readFileSync(".env.local", "utf8"));
    return m?.[1].trim().replace(/^"(.*)"$/, "$1") || undefined;
  } catch {
    return undefined;
  }
}

const db = new PrismaClient({ datasourceUrl: setting("DATABASE_URL") });
const EMAIL = setting("SINGLE_USER_EMAIL") ?? "parent@storystar.local";

/** About 1 PM in Arizona on Dec 13 2026, and 5 AM on Dec 14 in Tokyo. */
const PLACED = new Date("2026-12-13T20:00:47Z");
const SHIPPED = new Date("2026-12-16T03:10:00Z");
/**
 * Credits added at 1:30 AM UTC on Dec 14, running out at that moment years later (far ahead, so the
 * lot is still there whenever this runs): the evening of Dec 13 in Arizona, the morning of Dec 14 in Tokyo.
 */
const GRANTED = new Date("2026-12-14T01:30:00Z");
const EXPIRES = new Date("2099-12-14T01:30:00Z");
const ZONES = [
  { zone: "America/Phoenix", placed: "Dec 13, 2026, 1:00 PM", shipped: "Dec 15, 2026, 8:10 PM", listed: "Dec 13, 2026", granted: "Dec 13, 2026", expires: "Dec 13, 2099" },
  { zone: "Asia/Tokyo", placed: "Dec 14, 2026, 5:00 AM", shipped: "Dec 16, 2026, 12:10 PM", listed: "Dec 14, 2026", granted: "Dec 14, 2026", expires: "Dec 14, 2099" },
];
const [PHOENIX, TOKYO] = ZONES;

let orderId = "";
let lotId = "";

test.beforeAll(async () => {
  // The local account (the server makes the same one on the first visit).
  const user = await db.user.upsert({ where: { email: EMAIL }, update: {}, create: { email: EMAIL, name: "Parent" } });
  const lot = await db.creditLot.create({ data: { userId: user.id, kind: "admin", amountUsd: 5, remainingUsd: 5, createdAt: GRANTED, expiresAt: EXPIRES, note: "Time zone test" } });
  lotId = lot.id;
  const order = await db.order.create({
    data: {
      userId: user.id,
      provider: "mock",
      bookTitle: "Time Zone Test Book",
      status: "shipped",
      paidAt: PLACED,
      createdAt: PLACED,
      paymentProvider: "mock",
      paymentRef: `pi_tz_${Date.now()}`,
      estimatedArrival: "2026-12-28",
      statusHistory: [
        { at: PLACED.toISOString(), status: "paid" },
        { at: SHIPPED.toISOString(), status: "shipped" },
      ],
    },
  });
  orderId = order.id;
});

test.afterAll(async () => {
  if (orderId) await db.order.deleteMany({ where: { id: orderId } });
  if (lotId) await db.creditLot.deleteMany({ where: { id: lotId } });
  await db.$disconnect();
});

/** The test's credits on the Credits page: when they came and when they run out (the other project's copy says the same). */
function testLot(page: Page) {
  const expires = page.getByTestId("credit-expiry").locator(`time[datetime="${EXPIRES.toISOString()}"]`).first();
  const granted = page.locator("li", { has: expires }).first().locator(`time[datetime="${GRANTED.toISOString()}"]`);
  return { expires, granted };
}

/** The <time> elements' words for one moment in the server's markup. */
const markupTimes = (markup: string, when: Date) => [...new Set([...markup.matchAll(new RegExp(`<time dateTime="${when.toISOString()}"[^>]*>([^<]*)</time>`, "g"))].map((m) => m[1]))];

/** The local account past its first-visit page. */
async function signedIn(page: Page) {
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
  }
}

/** Console messages about hydration (a server and browser that wrote different words). */
function watchHydration(page: Page): string[] {
  const problems: string[] = [];
  page.on("console", (m) => {
    if (/hydrat|didn't match|did not match/i.test(m.text())) problems.push(m.text());
  });
  page.on("pageerror", (e) => {
    if (/hydrat/i.test(e.message)) problems.push(e.message);
  });
  return problems;
}

for (const z of ZONES) {
  test.describe(`a browser in ${z.zone}`, () => {
    test.use({ timezoneId: z.zone });

    test("sees the order's times in its own zone, from the server from the second page on, and the arrival day unchanged", async ({ page, context }) => {
      test.setTimeout(240_000);
      const problems = watchHydration(page);
      await signedIn(page);
      // The head script told the server this browser's zone.
      expect((await context.cookies()).find((c) => c.name === "ss-tz")?.value).toBe(z.zone);
      // As on the very first page of a first visit: no zone cookie yet.
      await context.clearCookies({ name: "ss-tz" });

      const placed = page.getByTestId("order-placed").locator("time");
      const arrival = page.getByTestId("estimated-arrival");
      const history = page.getByTestId("order-history").locator("time");

      // First load: the server can only write UTC, and says so; the browser shows its own time.
      let res = await page.goto(`/orders/${orderId}`);
      let markup = await res!.text();
      expect(markup).toContain(">Dec 13, 2026, 8:00 PM UTC</time>");
      expect(markup).not.toContain(`>${z.placed}</time>`);
      await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
      await expect(placed).toHaveText(z.placed);
      await expect(history).toHaveText([z.shipped, z.placed]);
      await expect(arrival).toHaveText("Estimated arrival: Monday, December 28");
      expect((await context.cookies()).find((c) => c.name === "ss-tz")?.value).toBe(z.zone);

      // Second load: the server already writes this browser's time, and the browser agrees.
      res = await page.goto(`/orders/${orderId}`);
      markup = await res!.text();
      expect(markup).toContain(`>${z.placed}</time>`);
      expect(markup).not.toContain(" UTC</time>");
      expect(markup).toContain('<time dateTime="2026-12-28">Monday, December 28</time>');
      await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
      await expect(placed).toHaveText(z.placed);
      await expect(history).toHaveText([z.shipped, z.placed]);
      await expect(arrival).toHaveText("Estimated arrival: Monday, December 28");

      // The orders list: the day it was placed, in this zone.
      res = await page.goto("/orders");
      expect(await res!.text()).toContain(`>${z.listed}</time>`);
      await expect(page.getByTestId("order-list").getByRole("link", { name: /Time Zone Test Book/ }).first().locator("time")).toHaveText(z.listed);

      // Credits: the day they came and the day they run out, both on this zone's clock, from the server and in the browser.
      res = await page.goto("/credits");
      markup = await res!.text();
      expect(markupTimes(markup, EXPIRES)).toEqual([z.expires]);
      expect(markupTimes(markup, GRANTED)).toEqual([z.granted]);
      await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
      const lot = testLot(page);
      await expect(lot.expires).toHaveText(z.expires);
      await expect(lot.granted).toHaveText(z.granted);
      await expect(page.getByTestId("credit-expiry").filter({ has: page.locator(`time[datetime="${EXPIRES.toISOString()}"]`) }).first()).toHaveText(`left, expires ${z.expires}`);

      expect(problems).toEqual([]);
    });
  });
}

test.describe("a traveller: the cookie still says Arizona, the phone is in Tokyo", () => {
  test.use({ timezoneId: TOKYO.zone });

  test("gets the server's Arizona words first, then Tokyo time, with no hydration warnings", async ({ page, context, baseURL }) => {
    test.setTimeout(240_000);
    const problems = watchHydration(page);
    await signedIn(page);
    const arizona = async () => {
      await context.clearCookies({ name: "ss-tz" });
      await context.addCookies([{ name: "ss-tz", value: PHOENIX.zone, url: baseURL! }]);
    };

    // The order: drawn by the server in Arizona time (the zone the cookie says), then the browser's own Tokyo time.
    await arizona();
    let res = await page.goto(`/orders/${orderId}`);
    let markup = await res!.text();
    expect(markupTimes(markup, PLACED)).toEqual([PHOENIX.placed]);
    expect(markupTimes(markup, SHIPPED)).toEqual([PHOENIX.shipped]);
    expect(markup).toContain('<time dateTime="2026-12-28">Monday, December 28</time>');
    await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
    await expect(page.getByTestId("order-placed").locator("time")).toHaveText(TOKYO.placed);
    await expect(page.getByTestId("order-history").locator("time")).toHaveText([TOKYO.shipped, TOKYO.placed]);
    await expect(page.getByTestId("estimated-arrival")).toHaveText("Estimated arrival: Monday, December 28");
    // The head script caught the cookie up, so the next page comes from the server in Tokyo time.
    expect((await context.cookies()).find((c) => c.name === "ss-tz")?.value).toBe(TOKYO.zone);

    // The credits: the same, for the day they came and the day they run out.
    await arizona();
    res = await page.goto("/credits");
    markup = await res!.text();
    expect(markupTimes(markup, EXPIRES)).toEqual([PHOENIX.expires]);
    expect(markupTimes(markup, GRANTED)).toEqual([PHOENIX.granted]);
    await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
    const lot = testLot(page);
    await expect(lot.expires).toHaveText(TOKYO.expires);
    await expect(lot.granted).toHaveText(TOKYO.granted);

    expect(problems).toEqual([]);
  });
});
