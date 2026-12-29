import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

/**
 * Times in the viewer's own time zone (lib/time). A browser in Arizona and one in Tokyo open the
 * same order: the first page they ever load is drawn by the server in UTC (labelled UTC) and their
 * browser converts it; from the next page on, the server already writes their own time. The
 * estimated arrival is a calendar date and stays Monday, December 28 in both.
 * A traveller whose cookie still says Arizona while the phone is in Tokyo gets the server's
 * Arizona words first, then Tokyo time. No hydration warnings anywhere.
 *
 * The order is written straight into the database the server uses (DATABASE_URL,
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
const ZONES = [
  { zone: "America/Phoenix", placed: "Dec 13, 2026, 1:00 PM", shipped: "Dec 15, 2026, 8:10 PM", listed: "Dec 13, 2026" },
  { zone: "Asia/Tokyo", placed: "Dec 14, 2026, 5:00 AM", shipped: "Dec 16, 2026, 12:10 PM", listed: "Dec 14, 2026" },
];
const [PHOENIX, TOKYO] = ZONES;

let orderId = "";

test.beforeAll(async () => {
  // The local account (the server makes the same one on the first visit).
  const user = await db.user.upsert({ where: { email: EMAIL }, update: {}, create: { email: EMAIL, name: "Parent" } });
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
      // December 28 is a Monday again in 2037, still to come whenever this runs.
      estimatedArrival: "2037-12-28",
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
  await db.$disconnect();
});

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
      expect(markup).toContain('<time dateTime="2037-12-28">Monday, December 28</time>');
      await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
      await expect(placed).toHaveText(z.placed);
      await expect(history).toHaveText([z.shipped, z.placed]);
      await expect(arrival).toHaveText("Estimated arrival: Monday, December 28");

      // The orders list: the day it was placed, in this zone.
      res = await page.goto("/orders");
      expect(await res!.text()).toContain(`>${z.listed}</time>`);
      await expect(page.getByTestId("order-list").getByRole("link", { name: /Time Zone Test Book/ }).first().locator("time")).toHaveText(z.listed);

      expect(problems).toEqual([]);
    });
  });
}

test("an order past its arrival date: late with the printer, neutral once shipped, on a phone and in both themes", async ({ page }) => {
  await signedIn(page);
  const wasDue = (await db.order.findUniqueOrThrow({ where: { id: orderId } })).estimatedArrival;
  await page.setViewportSize({ width: 390, height: 850 });
  for (const status of ["in_production", "shipped"]) {
    await db.order.update({ where: { id: orderId }, data: { status, estimatedArrival: "2020-12-28" } });
    await page.goto(`/orders/${orderId}`);
    const words = page.getByTestId(status === "shipped" ? "expected-by" : "late-order");
    await expect(words).toContainText("by Monday, December 28");
    await expect(page.getByTestId("late-order")).toHaveCount(status === "shipped" ? 0 : 1);
    await expect(page.getByTestId("estimated-arrival")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    for (const theme of ["daytime", "bedtime"]) {
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      await page.screenshot({ path: `test-results/late-${status}-${theme}.png` });
    }
  }
  // Shipped and still not there: the link opens the questions about a missing order.
  await page.getByTestId("expected-by").getByRole("link", { name: "Tell us" }).click();
  await page.waitForURL((u) => u.pathname === "/contact" && u.searchParams.get("topic") === "where" && u.searchParams.get("order") === orderId);
  await db.order.update({ where: { id: orderId }, data: { status: "shipped", estimatedArrival: wasDue } });
});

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
    const res = await page.goto(`/orders/${orderId}`);
    const markup = await res!.text();
    expect(markupTimes(markup, PLACED)).toEqual([PHOENIX.placed]);
    expect(markupTimes(markup, SHIPPED)).toEqual([PHOENIX.shipped]);
    expect(markup).toContain('<time dateTime="2037-12-28">Monday, December 28</time>');
    await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
    await expect(page.getByTestId("order-placed").locator("time")).toHaveText(TOKYO.placed);
    await expect(page.getByTestId("order-history").locator("time")).toHaveText([TOKYO.shipped, TOKYO.placed]);
    await expect(page.getByTestId("estimated-arrival")).toHaveText("Estimated arrival: Monday, December 28");
    // The head script caught the cookie up, so the next page comes from the server in Tokyo time.
    expect((await context.cookies()).find((c) => c.name === "ss-tz")?.value).toBe(TOKYO.zone);

    expect(problems).toEqual([]);
  });
});
