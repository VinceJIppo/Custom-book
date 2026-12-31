import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";

/**
 * How a parent buys a book (lib/books/paid.ts): choose a story, pay, read the words and approve them, look
 * through the pictures, then "Approve and print". And the same with a coupon that covers all of it.
 *
 * The usual e2e server makes books without buying first, for its admin account, so these run only against
 * a server where the single user is a parent, on a database of its own:
 *   ADMIN_EMAILS=boss@storystar.test PAY_FIRST=true STORY_REVIEW=true AUTO_PRINT_FILES=true npm run dev
 *   E2E_BUY_FIRST=1 npm run e2e -- buy-first --workers=1
 */
test.skip(!process.env.E2E_BUY_FIRST, "Needs a server where books are bought first (see the top of this file).");
test.setTimeout(420_000);

// The coupon is written straight into the database the server uses, as in gift.spec.ts.
const url = process.env.DATABASE_URL ?? /^DATABASE_URL=(.*)$/m.exec(fs.existsSync(".env.local") ? fs.readFileSync(".env.local", "utf8") : "")?.[1].trim().replace(/^"(.*)"$/, "$1");
const db = new PrismaClient({ datasourceUrl: url });
// Straight to buying: the free first pages have a spec of their own (first-pages.spec.ts).
test.beforeEach(async () => void (await db.user.updateMany({ data: { savedCouponId: null, previewsUsed: 1000 } })));
test.afterAll(() => db.$disconnect());

/** SHOTS: a folder to save 390px screenshots of each step in, in both themes. */
const SHOTS = process.env.SHOTS;
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  const size = page.viewportSize()!;
  for (const theme of ["daytime", "bedtime"] as const) {
    await page.setViewportSize({ width: 390, height: 844 });
    // Set by name: without the attribute the site picks bedtime by itself in the evening.
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${theme}.png`), fullPage: true });
  }
  await page.setViewportSize(size);
}

const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const uniqueName = (prefix: string) => prefix + String(Date.now() % 1_000_000).replace(/\d/g, (d) => "abcdefghij"[Number(d)]);

/** A child and a story chosen for them: ends on the page where the book is bought. Returns the book's own page. */
async function chooseStory(page: Page, name: string) {
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
  }
  await page.goto("/children/new");
  await page.locator("input[name=firstName]").fill(name);
  await page.locator("input[name=age]").fill("5");
  await page.locator("input[value=he]").check();
  await page.getByRole("button", { name: "Next: add photos" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Photos of/ })).toBeVisible();
  await page.goto("/");
  await page.getByTestId("child-shelf").filter({ hasText: name }).getByRole("link", { name: "New book" }).click();
  await expect(page.getByTestId("simple-book-form")).toBeVisible();
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  await page.getByTestId("no-additional-characters").check();
  await page.getByTestId("create-book").click();
  await page.waitForURL(/\/books\/\w+\/order/, { timeout: 60_000 });
  await expect(page.getByTestId("buy-first")).toBeVisible();
  return new URL(page.url()).pathname.replace(/\/order$/, "");
}

async function fillAddress(page: Page) {
  await page.locator("input[name=name]").fill("Grandma Rose");
  await page.locator("input[name=street1]").fill("12 Elm Street");
  await page.locator("input[name=city]").fill("Springfield");
  await page.locator("input[name=stateCode]").fill("IL");
  await page.locator("input[name=postcode]").fill("62704");
  await page.locator("input[name=phone]").fill("217-555-0100");
}

/** Reloads until the page has it: the worker writes and draws meanwhile. */
async function reloadUntil(page: Page, testId: string, text: string | RegExp) {
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId(testId)).toContainText(text, { timeout: 3_000 });
  }).toPass({ timeout: 180_000, intervals: [2_000] });
}

test("a book is bought, written, approved and printed", async ({ page }, info) => {
  const tag = info.project.name;
  const name = uniqueName("Otis");
  const book = await chooseStory(page, name);
  // Left and come back to: the book says it is waiting to be bought.
  await page.goto(book);
  await expect(page.getByTestId("unpaid-book")).toBeVisible();
  await shot(page, `${tag}-1-chosen`);
  await page.getByTestId("buy-book").click();

  await expect(page.getByTestId("buy-first")).toContainText("We write the story. You read it and change any words you like.");
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  await fillAddress(page);
  await page.getByTestId("get-prices").click();
  await expect(page.getByTestId("to-make-note")).toContainText("We start writing as soon as you've paid.");
  // Each way says when it gets there, how it travels and whether it can be followed.
  for (const o of await page.getByTestId("shipping-options").locator(".ss-option").all()) await expect(o).toContainText(/Arrives in \d+ to \d+ business days.*on the way once it's printed.*racking/);
  await expect(page.getByRole("radio", { name: /^Ground \$/ })).toHaveAccessibleDescription(/A courier by road/);
  await expect(page.getByTestId("delivery-note")).toContainText("Arrival times are the printer's estimates");
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, `${tag}-2-buy`);
  // A second thought about the address: the prices go, and nothing can be bought for the old one.
  await page.locator("input[name=city]").fill("Chicago");
  await expect(page.getByTestId("checkout")).toHaveCount(0);
  await page.getByTestId("get-prices").click();
  await page.getByTestId("checkout").click();
  await page.getByTestId("mock-pay").click();
  await expect(page.getByTestId("order-waiting")).toBeVisible({ timeout: 60_000 });
  const order = new URL(page.url()).pathname;

  await reloadUntil(page, "order-status", "Story ready to read");
  await expect(page.getByTestId("order-waiting")).toContainText("Your story is written and ready for you to read.");
  // The order goes by the book's own name now.
  await expect(page.getByRole("heading", { level: 1 })).toContainText(name);
  await shot(page, `${tag}-3-story-ready`);
  await page.getByTestId("open-book").click();
  await expect(page.getByTestId("no-refund-note")).toContainText("can't be cancelled for a refund");
  await shot(page, `${tag}-4-read`);
  await page.getByTestId("approve-story").click();

  await expect(page.getByTestId("order-book")).toHaveText("Print my book", { timeout: 240_000 });
  await page.goto(order);
  await expect(page.getByTestId("order-status")).toHaveText("Ready to approve");
  // How long there is to look it over, on the order and on the book itself.
  await expect(page.getByTestId("look-over-by")).toContainText("If you haven't approved it by then, we print it as it is.");
  await shot(page, `${tag}-5-finished`);
  await page.goto(book);
  await expect(page.getByTestId("look-over-by")).toBeVisible();
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, `${tag}-5b-finished-book`);
  await page.goto(`${book}/order`);
  await expect(page.getByTestId("approve-print-button")).toBeVisible({ timeout: 180_000 });
  await shot(page, `${tag}-6-approve`);
  await page.getByRole("checkbox", { name: /ready to print as it is/ }).check();
  await page.getByTestId("approve-print-button").click();
  await page.waitForURL(`**${order}`);
  await expect(page.getByTestId("order-waiting")).toHaveCount(0);
  await reloadUntil(page, "order-status", /With the printer|Printing|Shipped|Delivered/);
});

test("an address abroad and the shipping chosen stay as they were when the checkout stops", async ({ page }, info) => {
  const code = `STAR${Array.from({ length: 8 }, () => "ABCDEFGH23456789"[Math.floor(Math.random() * 16)]).join("")}`;
  const coupon = await db.coupon.create({ data: { code, note: "Aunt June", kind: "amount", amountCents: 500, maxUses: 1 } });
  const book = await chooseStory(page, uniqueName("Milo"));
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  await page.getByTestId("coupon-box").getByText("Have a coupon?").click();
  await page.getByTestId("coupon-code").fill(code);
  await page.getByTestId("coupon-use").click();
  await expect(page.getByTestId("coupon-box")).toContainText("Coupon: $5 off.");

  const country = page.locator("select[name=countryCode]");
  await fillAddress(page);
  await country.selectOption("CA");
  await page.locator("input[name=stateCode]").fill("ON");
  await page.locator("input[name=postcode]").fill("K1A 0B1");
  await page.getByTestId("get-prices").click();
  await expect(page.getByTestId("checkout")).toBeVisible();
  await expect(country).toHaveValue("CA");
  const chosen = page.locator("input[name=shippingLevel]").last();
  const level = await chosen.inputValue();
  await chosen.check();

  // The coupon stops working just before the button is pressed.
  await db.coupon.update({ where: { id: coupon.id }, data: { offAt: new Date() } });
  await page.getByTestId("checkout").click();
  await expect(page.getByRole("alert").filter({ hasText: "Your coupon changed since these prices." })).toBeVisible();
  await expect(page.getByTestId("coupon-box")).toContainText("This coupon has been turned off.");
  await expect(country).toHaveValue("CA");
  await shot(page, `${info.project.name}-10-checkout-stopped`);

  // New prices for the same address, with the same shipping still picked.
  await page.getByTestId("get-prices").click();
  await expect(page.locator(`input[name=shippingLevel][value=${level}]`)).toBeChecked();
  await expect(country).toHaveValue("CA");
  await page.getByTestId("checkout").click();
  await expect(page.getByTestId("mock-pay")).toBeVisible();
  const order = await db.order.findFirstOrThrow({ where: { bookId: book.split("/").pop() } });
  expect(order).toMatchObject({ shippingLevel: level, status: "awaiting_payment" });
  expect(JSON.stringify(order.address)).toContain('"countryCode":"CA"');
});

test("a coupon typed at checkout pays for the whole book", async ({ page }, info) => {
  const tag = info.project.name;
  const code = `STAR${Array.from({ length: 8 }, () => "ABCDEFGH23456789"[Math.floor(Math.random() * 16)]).join("")}`;
  await db.coupon.create({ data: { code, note: "Aunt Rose", kind: "book", shipping: true, maxUses: 1 } });
  await chooseStory(page, uniqueName("Nell"));
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);

  const box = page.getByTestId("coupon-box");
  await box.getByText("Have a coupon?").click();
  await page.getByTestId("coupon-code").fill("STAR-AAAA-AAAA");
  await page.getByTestId("coupon-use").click();
  await expect(box.getByRole("alert")).toContainText("find that coupon");
  await expect(page.getByTestId("coupon-code")).toHaveValue("STAR-AAAA-AAAA");
  await shot(page, `${tag}-7-coupon-wrong`);

  // The address stays as typed while the coupon is changed.
  await fillAddress(page);
  await page.getByTestId("get-prices").click();
  await expect(page.getByTestId("checkout")).toHaveText("Continue to test checkout");
  // Pasted for real: the whole message with the coupon's link, as the admin page sends it, leaves the code alone in the box.
  const shown = `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`;
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate((t) => navigator.clipboard.writeText(t), `Here is a coupon for a picture book starring your child. One free book with shipping. Tap to use it: https://www.storystar-books.com/coupon/${shown}`);
  await page.getByTestId("coupon-code").press("ControlOrMeta+A");
  await page.getByTestId("coupon-code").press("ControlOrMeta+V");
  await expect(page.getByTestId("coupon-code")).toHaveValue(shown);
  await shot(page, `${tag}-7-coupon-pasted`);
  await page.getByTestId("coupon-use").click();
  await expect(box).toContainText("Coupon: One free book with shipping.");
  await expect(page.locator("input[name=street1]")).toHaveValue("12 Elm Street");
  await expect(page.getByTestId("checkout")).toHaveCount(0);
  await page.getByTestId("get-prices").click();
  await expect(page.getByTestId("nothing-to-pay")).toBeVisible();
  await expect(page.getByTestId("checkout")).toHaveText("Place order");
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, `${tag}-8-coupon-free`);

  await page.getByTestId("checkout").click();
  await expect(page.getByTestId("order-waiting")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("order-total")).toHaveText("$0.00");
  await shot(page, `${tag}-9-coupon-order`);
  await expect.poll(async () => (await db.coupon.findUniqueOrThrow({ where: { code }, include: { uses: true } })).uses.filter((u) => u.usedAt).length).toBe(1);
});

test("a test coupon runs an order that never reaches the printer", async ({ page }, info) => {
  const code = `STAR${Array.from({ length: 8 }, () => "ABCDEFGH23456789"[Math.floor(Math.random() * 16)]).join("")}`;
  await db.coupon.create({ data: { code, note: "Me", kind: "test", maxUses: 2 } });
  await chooseStory(page, uniqueName("Wren"));
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  const box = page.getByTestId("coupon-box");
  await box.getByText("Have a coupon?").click();
  await page.getByTestId("coupon-code").fill(code);
  await page.getByTestId("coupon-use").click();
  await expect(box).toContainText("Coupon: Test order. It pays for everything, and nothing is printed or sent.");
  await fillAddress(page);
  await page.getByTestId("get-prices").click();
  await expect(page.getByTestId("nothing-to-pay")).toBeVisible();
  await shot(page, `${info.project.name}-10-test-coupon`);
  await page.getByTestId("checkout").click();
  await expect(page.getByTestId("test-order-note")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("order-total")).toHaveText("$0.00");
  await shot(page, `${info.project.name}-11-test-order`);
  expect(await db.order.findFirstOrThrow({ where: { couponUse: { coupon: { code } } } })).toMatchObject({ provider: "test", status: "paid" });
});
