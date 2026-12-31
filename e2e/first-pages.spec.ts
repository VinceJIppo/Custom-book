import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";

/**
 * A book's cover and first two pages, painted for free before it is bought (lib/books/preview.ts): choose a
 * story, see them, buy the book, and find the same words and pictures in it.
 *
 * Runs against the same server as buy-first.spec.ts (see the top of that file), with FREE_PREVIEW=on.
 */
test.skip(!process.env.E2E_BUY_FIRST, "Needs a server where books are bought first (see the top of buy-first.spec.ts).");
test.setTimeout(420_000);

const url = process.env.DATABASE_URL ?? /^DATABASE_URL=(.*)$/m.exec(fs.existsSync(".env.local") ? fs.readFileSync(".env.local", "utf8") : "")?.[1].trim().replace(/^"(.*)"$/, "$1");
const db = new PrismaClient({ datasourceUrl: url });
test.afterAll(() => db.$disconnect());

/** SHOTS: a folder to save screenshots of each step in, in both themes. */
const SHOTS = process.env.SHOTS;
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  for (const theme of ["daytime", "bedtime"] as const) {
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${theme}.png`), fullPage: true });
  }
}
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const uniqueName = (prefix: string) => prefix + String(Date.now() % 1_000_000).replace(/\d/g, (d) => "abcdefghij"[Number(d)]);

/** A child, and the page where a story is chosen for them. */
async function newBookFor(page: Page, name: string) {
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
  }
  await db.user.updateMany({ data: { savedCouponId: null, previewsUsed: 0 } });
  await db.rateEvent.deleteMany({ where: { kind: "preview.retry" } });
  await page.goto("/children/new");
  await page.locator("input[name=firstName]").fill(name);
  await page.locator("input[name=age]").fill("5");
  await page.locator("input[value=he]").check();
  await page.getByRole("button", { name: "Next: add photos" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Photos of/ })).toBeVisible();
  await openForm(page, name);
}
async function openForm(page: Page, name: string) {
  await page.goto("/");
  await page.getByTestId("child-shelf").filter({ hasText: name }).getByRole("link", { name: "New book" }).first().click();
  await expect(page.getByTestId("simple-book-form")).toBeVisible();
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  await page.getByTestId("no-additional-characters").check();
}
const words = (page: Page, n: number) => page.getByTestId(`preview-page-${n}`).locator(".bk-text").first().innerText();

test("the cover and first pages are painted before the book is bought, and are in it afterwards", async ({ page }, info) => {
  const tag = `first-${info.project.name}`;
  const name = uniqueName("Otto");
  await newBookFor(page, name);
  await expect(page.getByTestId("create-next")).toContainText("We write and paint the cover and first two pages for free");
  await expect(page.getByTestId("create-book")).toHaveText("See first pages");
  await shot(page, `${tag}-1-form`);
  await page.getByTestId("create-book").click();

  // Straight to the book, where the steps fill in by themselves: nothing is reloaded here.
  await page.waitForURL(/\/books\/\w+$/, { timeout: 60_000 });
  const book = new URL(page.url()).pathname;
  const unpaid = page.getByTestId("unpaid-book");
  await expect(unpaid).toHaveAttribute("data-preview", /making|ready/);
  await shot(page, `${tag}-2-making`);
  await expect(unpaid).toHaveAttribute("data-preview", "ready", { timeout: 180_000 });
  const title = await page.getByTestId("unpaid-title").innerText();
  await expect(page.getByTestId("preview-cover")).toBeVisible();
  const first = await words(page, 1);
  expect(first.length).toBeGreaterThan(10);
  await expect(page.getByTestId("preview-pages").locator("img")).not.toHaveCount(0);
  await expect(async () => expect(await page.getByTestId("preview-pages").locator("img").evaluateAll((all) => all.every((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0))).toBe(true)).toPass({ timeout: 30_000 });
  expect(await noSideScroll(page)).toBe(true);
  await expect(page.locator(".ss-btn--primary:visible")).toHaveCount(1);
  await shot(page, `${tag}-3-ready`);

  // The bookshelf says so too, with the cover.
  await page.goto("/");
  const shelf = page.getByTestId("child-shelf").filter({ hasText: name });
  await expect(shelf).toContainText("First pages ready");
  await shot(page, `${tag}-4-shelf`);

  await page.goto(book);
  await page.getByTestId("buy-book").click();
  await expect(page.getByTestId("buy-first")).toBeVisible();
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  await page.locator("input[name=name]").fill("Grandma Rose");
  await page.locator("input[name=street1]").fill("12 Elm Street");
  await page.locator("input[name=city]").fill("Springfield");
  await page.locator("input[name=stateCode]").fill("IL");
  await page.locator("input[name=postcode]").fill("62704");
  await page.locator("input[name=phone]").fill("217-555-0100");
  await page.getByTestId("get-prices").click();
  await expect(page.getByTestId("checkout")).toBeVisible();
  await shot(page, `${tag}-5-order`);
  await page.getByTestId("checkout").click();
  await page.getByTestId("mock-pay").click();
  await expect(page.getByTestId("order-waiting")).toBeVisible({ timeout: 60_000 });

  // The rest is written around them.
  await page.goto(book);
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId("approve-story")).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 180_000, intervals: [2_000] });
  await expect(page.getByRole("heading", { level: 1 })).toContainText(title);
  await expect(page.getByTestId("seen-pages")).toContainText("The cover and pages 1 and 2 are painted already");
  await shot(page, `${tag}-6-read`);
  const id = book.split("/").pop()!;
  const preview = await db.bookPreview.findUniqueOrThrow({ where: { bookId: id } });
  await page.getByTestId("approve-story").click();
  await expect(page.getByTestId("order-book")).toHaveText("Print my book", { timeout: 240_000 });
  const made = await db.book.findUniqueOrThrow({ where: { id }, include: { pages: { where: { kind: "story" }, orderBy: { index: "asc" } } } });
  expect(made.coverImageKey).toBe(preview.coverKey);
  expect(made.pages.slice(0, 2).map((p) => p.imageKey)).toEqual([preview.page1Key, preview.page2Key]);
  expect(made.pages[0].text.replace(/\s+/g, " ").trim()).toBe(first.replace(/\s+/g, " ").trim());
});

test("pictures that failed can be tried again, a second book is bought without them, and either can be bought", async ({ page }, info) => {
  const tag = `again-${info.project.name}`;
  const name = uniqueName("Ola");
  await newBookFor(page, name);
  await page.getByTestId("create-book").click();
  await page.waitForURL(/\/books\/\w+$/, { timeout: 60_000 });
  const book = new URL(page.url()).pathname;
  const id = book.split("/").pop()!;
  await expect(page.getByTestId("unpaid-book")).toHaveAttribute("data-preview", "ready", { timeout: 180_000 });
  // As if page 2 were still being painted: what is there is shown, and buying needn't wait for it.
  await db.bookPreview.update({ where: { bookId: id }, data: { page2Key: null, page2WorkingKey: null, readyAt: null } });
  const { userId } = await db.book.findUniqueOrThrow({ where: { id } });
  const slow = await db.generationJob.create({ data: { type: "preview.picture", userId, bookId: id, payload: { bookId: id, which: "page2" }, runAfter: new Date(Date.now() + 3600_000) } });
  await page.reload();
  await expect(page.getByTestId("unpaid-book")).toHaveAttribute("data-preview", "making");
  await expect(page.getByTestId("preview-page-1").locator("img")).toHaveCount(1);
  await expect(page.getByTestId("buy-book")).toBeVisible();
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, `${tag}-0-making`);
  // And as if it could not be painted. The page finds out by itself.
  await db.generationJob.delete({ where: { id: slow.id } });
  await expect(page.getByTestId("unpaid-book")).toHaveAttribute("data-preview", "failed", { timeout: 60_000 });
  await expect(page.getByTestId("preview-failed")).toContainText("Some of these pictures didn't work.");
  await expect(page.getByTestId("buy-book")).toBeVisible();
  await shot(page, `${tag}-1-failed`);
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  await page.getByTestId("preview-again").click();
  await expect(page.getByTestId("unpaid-book")).toHaveAttribute("data-preview", "ready", { timeout: 180_000 });
  await expect(page.getByTestId("preview-page-2").locator("img")).toHaveCount(1);

  // The free one is used: the next book goes straight to buying it, and says why there are none.
  await db.user.updateMany({ data: { previewsUsed: 1000 } });
  await openForm(page, name);
  await expect(page.getByTestId("create-book")).toHaveText("Buy this book");
  await shot(page, `${tag}-2-used-form`);
  await page.getByTestId("create-book").click();
  await page.waitForURL(/\/books\/\w+\/order/, { timeout: 60_000 });
  await page.goto(new URL(page.url()).pathname.replace(/\/order$/, ""));
  await expect(page.getByTestId("unpaid-book")).toHaveAttribute("data-preview", "none");
  await expect(page.getByTestId("preview-why")).toBeVisible();
  await expect(page.getByTestId("preview-start")).toHaveCount(0);
  await shot(page, `${tag}-3-used`);
  // One that still has its free pages can ask for them from the book's own page.
  await db.user.updateMany({ data: { previewsUsed: 0 } });
  await page.reload();
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  await shot(page, `${tag}-4-offer`);
  await page.getByTestId("preview-start").click();
  await expect(page.getByTestId("unpaid-book")).toHaveAttribute("data-preview", "ready", { timeout: 180_000 });
  expect(await noSideScroll(page)).toBe(true);
});
