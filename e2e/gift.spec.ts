import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

/**
 * A digital gift from start to end: wrap a finished book, open the link like someone with no account,
 * read it, then turn the link off. The rules (who may send one, what the page leaves out) are in
 * tests/gift.test.ts. The order is written straight into the database the server uses (DATABASE_URL,
 * else the one in .env.local), as in time-zones.spec.ts.
 */
const url = process.env.DATABASE_URL ?? /^DATABASE_URL=(.*)$/m.exec(fs.existsSync(".env.local") ? fs.readFileSync(".env.local", "utf8") : "")?.[1].trim().replace(/^"(.*)"$/, "$1");
const db = new PrismaClient({ datasourceUrl: url });
test.afterAll(() => db.$disconnect());

async function finishedBook(page: Page) {
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
  }
  await page.goto("/children/new");
  // Eight letters from the time: earlier runs' children stay in the local database, and four letters once gave two the same name.
  const name = `Gi${[...String(Date.now() % 100_000_000).padStart(8, "0")].map((d) => "abcdefghij"[Number(d)]).join("")}`;
  await page.locator("input[name=firstName]").fill(name);
  await page.locator("input[name=age]").fill("4");
  await page.locator("input[value=she]").check();
  await page.getByRole("button", { name: "Next: add photos" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Photos of/ })).toBeVisible();
  await page.getByRole("link", { name: /^← / }).click();
  await page.getByTestId("child-shelf").filter({ hasText: name }).getByRole("link", { name: "New book" }).click();
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  await page.getByTestId("no-additional-characters").check();
  await page.getByTestId("create-book").click();
  await expect(page.getByTestId("print-files")).toBeVisible({ timeout: 60_000 });
  return { id: /\/books\/([^/?#]+)/.exec(page.url())![1], name };
}

test("wrap a book, unwrap it with no account, read it and turn the link off", async ({ page, browser }, info) => {
  test.setTimeout(150_000);
  const { id, name } = await finishedBook(page);
  const book = await db.book.findUniqueOrThrow({ where: { id } });

  // Ordered (the whole checkout is e2e/print.spec.ts): the order page offers it.
  const order = await db.order.create({ data: { userId: book.userId, bookId: id, bookTitle: book.title!, provider: "mock", status: "in_production", totalCents: 4000, paidAt: new Date() } });
  await page.goto(`/orders/${order.id}`);
  await page.getByTestId("order-gift-link").click();
  await expect(page.getByTestId("gift-to-input")).toHaveValue(name);
  await page.getByTestId("gift-from-input").fill("Grandma and Grandpa");
  await page.getByTestId("gift-message-input").fill("Read it under the blankets.");
  await expect(page.getByTestId("gift-printed-input")).toBeChecked();
  await page.getByTestId("gift-save").click();
  const link = await page.getByTestId("gift-url").inputValue();
  await expect(page.getByRole("heading", { name: "Your gift is ready to send" })).toBeFocused();
  expect(link).toMatch(/\/gift\/[\w-]{24}$/);

  // A browser of someone else's, on this project's screen.
  const theirs = await browser.newContext({ viewport: info.project.use.viewport, hasTouch: info.project.use.hasTouch, isMobile: info.project.use.isMobile, storageState: { cookies: [], origins: [] } });
  const gift = await theirs.newPage();
  const errors: string[] = [];
  gift.on("pageerror", (e) => errors.push(e.message));
  const missing: string[] = [];
  gift.on("response", (r) => r.status() >= 400 && missing.push(r.url()));
  await gift.goto(new URL(link).pathname);
  await expect(gift.getByTestId("gift-to")).toHaveText(name);
  await expect(gift.getByTestId("gift")).toHaveAttribute("data-step", "wrapped");
  // Only one thing to press, and nothing of the site's menus.
  await expect(gift.getByRole("banner")).toBeHidden();
  // With the keyboard, the same button stays under the reader's finger from the parcel to the book.
  await expect(gift.getByTestId("gift-open")).toBeEnabled();
  await gift.getByTestId("gift-open").press("Enter");
  await expect(gift.getByTestId("gift")).toHaveAttribute("data-step", "unwrapped", { timeout: 10_000 });
  await expect(gift.getByTestId("gift-open")).toBeFocused();
  await expect(gift.getByTestId("gift-note").first()).toContainText("Read it under the blankets.");
  // The book waiting underneath doesn't turn its pages for a key pressed now (it must still open at page 2).
  await gift.keyboard.press("ArrowRight");
  await expect(gift.getByText("A printed copy is coming in the mail too.").first()).toBeVisible();
  await gift.getByTestId("gift-open").click();
  await expect(gift.getByTestId("gift")).toHaveAttribute("data-step", "reading", { timeout: 10_000 });
  await expect(gift.getByTestId("gift-title")).toBeFocused();
  await expect(gift.getByTestId("gift-title")).toHaveText(book.title!);
  // Open at the first page, not at the cover it was just shown.
  await expect(gift.getByTestId("page-indicator")).toHaveText(/^2 \//);
  expect(await gift.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  // And the parcel can be wrapped up and opened again.
  await gift.getByTestId("gift-again").click();
  await expect(gift.getByTestId("gift")).toHaveAttribute("data-step", "wrapped");
  await expect(gift.getByTestId("gift-open")).toBeFocused();
  expect(errors).toEqual([]);
  expect(missing).toEqual([]);

  // The parent changes the note (same link), then turns the link off.
  await page.getByTestId("gift-change").locator("summary").click();
  await page.getByTestId("gift-message-input").fill("Read it twice.");
  await page.getByTestId("gift-printed-input").uncheck();
  await page.getByTestId("gift-save").click();
  await expect(page.getByTestId("gift-saved")).toContainText("The link is the same as before.");
  await expect(page.getByTestId("gift-printed-input")).not.toBeChecked();
  await expect(page.getByTestId("gift-url")).toHaveValue(link);
  page.once("dialog", (d) => d.accept());
  await page.getByTestId("gift-stop").click();
  await expect(page.getByTestId("gift-off")).toBeVisible();
  const gone = await gift.goto(new URL(link).pathname);
  expect(gone!.status()).toBe(404);
  await expect(gift.getByTestId("gift-gone")).toBeVisible();
  await theirs.close();
});

test("wrap an order's books together, open them one after another from one link, and make a link for another family", async ({ page, browser }, info) => {
  test.setTimeout(240_000);
  const made = [await finishedBook(page), await finishedBook(page)];
  const books = await db.book.findMany({ where: { id: { in: made.map((m) => m.id) } } });
  const [first, second] = made.map((m) => ({ ...m, title: books.find((b) => b.id === m.id)!.title! }));
  const order = await db.order.create({
    data: {
      userId: books[0].userId,
      bookTitle: "Two books",
      provider: "mock",
      status: "in_production",
      totalCents: 8000,
      paidAt: new Date(),
      items: { create: [first, second].map((b, position) => ({ bookId: b.id, bookTitle: b.title, pageCount: 24, quantity: 1, position, productId: "hardcover-8.5" })) },
    },
  });
  await page.goto(`/orders/${order.id}`);
  // A book on its own goes back to the order it was opened from.
  await page.getByTestId("order-gift-each").locator("summary").click();
  await page.getByTestId("order-gift-link").first().click();
  await expect(page.getByTestId("back-link")).toHaveText("← Back to the order");
  await page.getByTestId("back-link").click();
  await page.getByTestId("order-pile-link").click();
  await expect(page.getByTestId("pile-to-input")).toHaveCount(2);
  await expect(page.getByTestId("pile-to-input").first()).toHaveValue(first.name);
  // A name with a comma is refused and nothing typed is lost.
  await page.getByTestId("pile-from-input").fill("Grandma and Grandpa");
  await page.getByTestId("pile-message-input").fill("One present each.");
  await page.getByTestId("pile-to-input").nth(1).fill("Riley, Murph");
  await page.getByTestId("pile-save").click();
  await expect(page.getByRole("alert").filter({ hasText: 'Try "and"' })).toBeInViewport();
  await expect(page.getByTestId("pile-to-input").nth(1)).toBeFocused();
  await expect(page.getByTestId("pile-from-input")).toHaveValue("Grandma and Grandpa");
  await page.getByTestId("pile-to-input").nth(1).fill("Riley and Murph");
  await page.getByTestId("pile-save").click();
  const link = await page.getByTestId("gift-url").inputValue();
  await expect(page.getByRole("heading", { name: "Your presents are ready to send" })).toBeFocused();
  // Every book is in it, so there is nothing left over for another family.
  await expect(page.getByTestId("pile-rest")).toHaveCount(0);
  // The order lists it, and a link for another family starts with nothing ticked.
  await page.getByTestId("back-link").click();
  await expect(page.getByTestId("gift-link-row")).toHaveAccessibleName(`See link for ${first.name} and Riley and Murph`);
  await expect(page.getByTestId("order-pile-link")).toHaveText("Make another link");
  await page.getByTestId("order-pile-link").click();
  await expect(page.getByTestId("pile-to-input")).toHaveCount(0);
  await expect(page.getByTestId("pile-from-input")).toHaveValue("Grandma and Grandpa");
  await page.getByTestId("pile-book").nth(1).getByRole("checkbox").check();
  await page.getByTestId("pile-to-input").fill("Cousin Bo");
  await page.getByTestId("pile-save").click();
  await expect(page.getByRole("heading", { name: "Your present is ready to send" })).toBeFocused();
  const cousins = await page.getByTestId("gift-url").inputValue();
  expect(cousins).not.toBe(link);

  const theirs = await browser.newContext({ viewport: info.project.use.viewport, hasTouch: info.project.use.hasTouch, isMobile: info.project.use.isMobile, storageState: { cookies: [], origins: [] } });
  const gift = await theirs.newPage();
  const errors: string[] = [];
  gift.on("pageerror", (e) => errors.push(e.message));
  const missing: string[] = [];
  gift.on("response", (r) => r.status() >= 400 && missing.push(r.url()));
  await gift.goto(new URL(link).pathname);
  await expect(gift.getByTestId("pile-title")).toHaveText("Two presents to unwrap");
  await expect(gift.getByTestId("gift-note")).toContainText("One present each.");
  const presents = gift.getByTestId("gift-present");
  await expect(presents).toHaveCount(2);
  expect(await gift.evaluate(() => document.querySelector(".gift-stage")!.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  // The first, unwrapped and read, then back for the other.
  await gift.getByRole("link", { name: `For ${first.name} Tap to unwrap` }).click();
  await expect(gift.getByTestId("gift-to")).toHaveText(first.name);
  await gift.getByTestId("gift-open").click();
  await expect(gift.getByTestId("gift")).toHaveAttribute("data-step", "unwrapped", { timeout: 10_000 });
  await gift.getByTestId("gift-open").click();
  await expect(gift.getByTestId("gift-title")).toHaveText(first.title, { timeout: 10_000 });
  await expect(gift.getByTestId("gift-next")).toHaveText("Open another present");
  await gift.getByTestId("gift-next").click();
  // Its paper stays off, even after the page is loaded again; the other is still wrapped.
  await expect(gift.getByRole("link", { name: `For ${first.name} Read the book` })).toBeVisible();
  await gift.reload();
  await expect(gift.getByRole("link", { name: `For ${first.name} Read the book` })).toBeVisible();
  await gift.getByRole("link", { name: "For Riley and Murph Tap to unwrap" }).click();
  await gift.getByTestId("gift-open").click();
  await expect(gift.getByTestId("gift")).toHaveAttribute("data-step", "unwrapped", { timeout: 10_000 });
  await gift.getByTestId("gift-open").click();
  await expect(gift.getByTestId("gift-title")).toHaveText(second.title, { timeout: 10_000 });
  await expect(gift.getByTestId("gift-next")).toHaveText("See the presents");
  await gift.getByTestId("gift-next").click();
  await expect(gift.getByRole("link", { name: "For Riley and Murph Read the book" })).toBeVisible();
  await gift.getByTestId("gift-rewrap").click();
  await expect(presents.filter({ hasText: "Tap to unwrap" })).toHaveCount(2);
  expect(errors).toEqual([]);
  expect(missing).toEqual([]);

  // The other family finds only their own present.
  await gift.goto(new URL(cousins).pathname);
  await expect(gift.getByTestId("pile-title")).toHaveText("A present to unwrap");
  await expect(presents).toHaveCount(1);
  await expect(presents).toContainText("For Cousin Bo");

  // Turned off, both the pile and each present are gone, and the other link still opens.
  await page.goto(`/orders/${order.id}`);
  await page.getByTestId("gift-link-row").first().click();
  await expect(page.getByTestId("gift-url")).toHaveValue(link);
  page.once("dialog", (d) => d.accept());
  await page.getByTestId("pile-stop").click();
  await expect(page.getByTestId("pile-off")).toBeVisible();
  for (const path of ["", "/1"]) expect((await gift.goto(new URL(link).pathname + path))!.status()).toBe(404);
  expect((await gift.goto(new URL(cousins).pathname))!.status()).toBe(200);
  await theirs.close();
});

test("with reduced motion the present opens at once, with nothing moving", async ({ page, browser }, info) => {
  test.skip(info.project.name !== "desktop", "one run is enough");
  test.setTimeout(120_000);
  const { id } = await finishedBook(page);
  const key = "e2e".padEnd(24, String(Date.now()));
  await db.book.update({ where: { id }, data: { shareEnabled: true, shareToken: key, gift: { to: "Aunt Rose", from: "Us", message: "", printed: false } } });
  const ctx = await browser.newContext({ reducedMotion: "reduce" });
  const gift = await ctx.newPage();
  await gift.goto(`/gift/${key}`);
  await gift.getByTestId("gift-open").click();
  await expect(gift.getByTestId("gift")).toHaveAttribute("data-step", "unwrapped", { timeout: 500 });
  await gift.getByTestId("gift-open").press("Enter");
  await expect(gift.getByTestId("gift")).toHaveAttribute("data-step", "reading", { timeout: 500 });
  await ctx.close();
});
