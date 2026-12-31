import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

/**
 * Deleting a book from its own page: held up by an unfinished print order, thought better of, then gone.
 * The rules are in tests/delete-book.test.ts. The order is written straight into the database the server
 * uses (DATABASE_URL, else the one in .env.local), as in gift.spec.ts.
 */
const url = process.env.DATABASE_URL ?? /^DATABASE_URL=(.*)$/m.exec(fs.existsSync(".env.local") ? fs.readFileSync(".env.local", "utf8") : "")?.[1].trim().replace(/^"(.*)"$/, "$1");
const db = new PrismaClient({ datasourceUrl: url });
test.afterAll(() => db.$disconnect());

async function bookToRead(page: Page) {
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
  }
  await page.goto("/children/new");
  // Four letters from the time: earlier runs' children stay in the local database.
  const name = `De${[...String(Date.now() % 10_000).padStart(4, "0")].map((d) => "abcdefghij"[Number(d)]).join("")}`;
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

test("a finished book is deleted once its order is done with it, and only after a yes", async ({ page }) => {
  test.setTimeout(150_000);
  const { id, name } = await bookToRead(page);
  const book = await db.book.findUniqueOrThrow({ where: { id } });
  const section = page.getByTestId("delete-book-section");

  // Being printed: the order is named instead of a button.
  const order = await db.order.create({ data: { userId: book.userId, bookId: id, bookTitle: book.title!, provider: "mock", status: "in_production", totalCents: 4000, paidAt: new Date() } });
  await page.reload();
  await expect(page.getByTestId("delete-book-blocked")).toBeHidden();
  await section.getByText("Delete this book").click();
  await expect(page.getByTestId("delete-book-blocked").getByRole("link", { name: book.title! })).toHaveAttribute("href", `/orders/${order.id}`);
  await expect(page.getByTestId("delete-book")).toHaveCount(0);

  await db.order.update({ where: { id: order.id }, data: { status: "delivered" } });
  await page.reload();
  await section.getByText("Delete this book").click();
  page.once("dialog", (d) => {
    expect(d.message()).toContain(book.title!);
    void d.dismiss();
  });
  await page.getByTestId("delete-book").click();
  expect(await db.book.count({ where: { id } })).toBe(1);

  // Ordered again in another tab since this page was drawn: pressed all the same, it stays and names that order.
  await db.order.update({ where: { id: order.id }, data: { status: "in_production" } });
  page.once("dialog", (d) => void d.accept());
  await page.getByTestId("delete-book").click();
  await expect(page.getByTestId("delete-book-blocked")).toContainText("once this order has shipped");
  expect(await db.book.count({ where: { id } })).toBe(1);
  // A checkout that got in while it was being deleted: the reason shows where the button is, and again the next time.
  await db.order.update({ where: { id: order.id }, data: { status: "delivered" } });
  await page.reload();
  await section.getByText("Delete this book").click();
  const files = await db.bookExport.create({ data: { bookId: id, userId: book.userId, productId: "e2e", provider: "mock", sku: "e2e", status: "ready", pageCount: 24, preflightOk: true, contentKey: "e2e" } });
  const unpaid = await db.order.create({ data: { userId: book.userId, exportId: files.id, bookTitle: book.title!, provider: "mock", status: "awaiting_payment", totalCents: 4000 } });
  for (let i = 0; i < 2; i++) {
    page.once("dialog", (d) => void d.accept());
    await page.getByTestId("delete-book").click();
    await expect(page.getByTestId("delete-book-error")).toBeInViewport();
    await expect(page.getByTestId("delete-book")).toBeEnabled();
  }
  await db.order.delete({ where: { id: unpaid.id } });

  page.once("dialog", (d) => void d.accept());
  await page.getByTestId("delete-book").click();
  await expect(page).toHaveURL(/\/\?deleted=book$/);
  await expect(page.getByText("Your book has been deleted.")).toBeVisible();
  await expect(page.getByTestId("child-shelf").filter({ hasText: name })).toContainText("0 books");
  expect(await db.book.count({ where: { id } })).toBe(0);
  // The order stays on record under its title, without a link to the book.
  await page.goto(`/orders/${order.id}`);
  await expect(page.getByRole("heading", { level: 1, name: book.title! })).toBeVisible();
  await expect(page.locator(`a[href^="/books/${id}"]`)).toHaveCount(0);
  await db.order.delete({ where: { id: order.id } });
});

test("a book still being made can be deleted, and another screen following it says it is gone", async ({ page }) => {
  test.setTimeout(150_000);
  const { id } = await bookToRead(page);
  // Being made again, with nothing working on it: the page keeps asking how far it is.
  await db.book.update({ where: { id }, data: { status: "generating" } });
  await page.goto(`/books/${id}`);
  const other = await page.context().newPage();
  await other.goto(`/books/${id}`);
  await expect(other.getByTestId("progress")).toBeVisible();

  await page.getByTestId("delete-book-section").getByText("Delete this book").click();
  await expect(page.getByTestId("delete-book-section")).toContainText("the work stops");
  page.once("dialog", (d) => void d.accept());
  await page.getByTestId("delete-book").click();
  await expect(page.getByText("Your book has been deleted.")).toBeVisible();
  await expect(other.getByRole("heading", { name: "We couldn't find that page" })).toBeVisible({ timeout: 20_000 });
});
