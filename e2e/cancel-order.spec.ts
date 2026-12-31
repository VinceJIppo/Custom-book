import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";

/**
 * Admin: a coupon that only makes test orders, and stopping an order before it is printed. The rules are in
 * tests/test-coupon-orders.test.ts; the orders are written straight into the server's database, as in gift.spec.ts.
 */
const url = process.env.DATABASE_URL ?? /^DATABASE_URL=(.*)$/m.exec(fs.existsSync(".env.local") ? fs.readFileSync(".env.local", "utf8") : "")?.[1].trim().replace(/^"(.*)"$/, "$1");
const db = new PrismaClient({ datasourceUrl: url });
test.afterAll(() => db.$disconnect());

/** SHOTS: a folder to save 390px screenshots in, in both themes. */
async function shot(page: Page, name: string) {
  if (!process.env.SHOTS) return;
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ["daytime", "bedtime"] as const) {
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(process.env.SHOTS, `${name}-${theme}.png`), fullPage: true });
  }
  await page.setViewportSize(size);
}
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

/** The local account's first visit goes through the welcome page. */
test.beforeEach(async ({ page }) => {
  await page.goto("/");
  if (!page.url().includes("/welcome")) return;
  await page.getByLabel("I am 18 or older.").check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
});

test("a test coupon is made and says what it does", async ({ page }, info) => {
  const note = `Me ${info.project.name} ${Date.now()}`;
  await page.goto("/admin/coupons");
  const form = page.getByTestId("coupon-form");
  await form.getByLabel("Who is it for?").fill(note);
  await form.getByRole("radio", { name: /Test order/ }).check();
  await form.getByLabel(/How many test orders/).fill("3");
  await shot(page, `${info.project.name}-coupon-form`);
  await page.getByTestId("make-coupon").click();
  const share = page.getByTestId("coupon-share");
  await expect(share).toContainText(`For ${note}: Test order.`);
  await page.goto(new URL(await share.getByTestId("gift-url").inputValue()).pathname);
  await expect(page.getByTestId("coupon")).toContainText("Nothing is printed or sent.");
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, `${info.project.name}-coupon-link`);
});

test("an admin cancels an order before it is printed", async ({ page }, info) => {
  const user = await db.user.findFirstOrThrow({ where: { ageConfirmedAt: { not: null }, email: { not: "samples@storystar.invalid" } }, orderBy: { createdAt: "asc" } });
  const title = `The Paper Kite ${info.project.name} ${Date.now()}`;
  const paid = { userId: user.id, bookTitle: title, status: "paid", totalCents: 3500, couponCents: 3500, paidAt: new Date(), paymentProvider: "coupon", prepaid: true };
  const [real, trial] = [await db.order.create({ data: { ...paid, provider: "lulu", paymentRef: `coupon-a${Date.now()}` } }), await db.order.create({ data: { ...paid, provider: "test", paymentRef: `coupon-b${Date.now()}` } })];

  await page.goto("/admin/orders");
  const rows = page.locator("tr").filter({ hasText: title });
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: "Test order" })).toHaveCount(1);
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, `${info.project.name}-admin-orders`);

  await page.goto(`/orders/${trial.id}`);
  await expect(page.getByTestId("test-order-note")).toContainText("This is a test order, so nothing is printed or sent.");
  await shot(page, `${info.project.name}-test-order`);

  await page.goto(`/orders/${real.id}`);
  await expect(page.getByTestId("test-order-note")).toHaveCount(0);
  await expect(page.getByTestId("cancel-order-admin")).toContainText("It hasn't gone to the printer yet.");
  await shot(page, `${info.project.name}-cancel`);
  const asked: string[] = [];
  page.once("dialog", (d) => (asked.push(d.message()), d.dismiss()));
  await page.getByTestId("cancel-order").click();
  expect(asked[0]).toContain("It won't be printed or sent. Their coupon can be used again unless it has expired.");
  expect((await db.order.findUniqueOrThrow({ where: { id: real.id } })).status).toBe("paid");
  page.once("dialog", (d) => d.accept());
  await page.getByTestId("cancel-order").click();
  await expect(page.getByTestId("order-cancelled")).toContainText(`Order ${real.id.slice(-8).toUpperCase()} is cancelled. It won't be printed or sent.`);
  await expect(rows.filter({ hasText: "Cancelled" })).toHaveCount(1);
  await shot(page, `${info.project.name}-cancelled-list`);
  await page.goto(`/orders/${real.id}`);
  await expect(page.getByTestId("cancelled-note")).toBeVisible();
  await expect(page.getByTestId("order-status")).toHaveText("Cancelled");
  await expect(page.getByTestId("cancel-order")).toHaveCount(0);
  await shot(page, `${info.project.name}-cancelled`);
  await db.order.deleteMany({ where: { bookTitle: title } });
});
