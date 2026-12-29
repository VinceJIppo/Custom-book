import { expect, test, type Page } from "@playwright/test";

/** Letters only (names take no digits). */
const uniqueName = (prefix: string) => prefix + String(Date.now() % 1_000_000).replace(/\d/g, (d) => "abcdefghij"[Number(d)]);

/** A child and a finished book for them; returns on the book's page. */
async function finishedBook(page: Page, name: string) {
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
  }
  await page.goto("/children/new");
  await page.locator("input[name=firstName]").fill(name);
  await page.locator("input[name=age]").fill("5");
  await page.locator("input[value=she]").check();
  await page.getByRole("button", { name: "Next: add photos" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Photos of/ })).toBeVisible();
  await page.goto("/");
  await page.getByTestId("child-shelf").filter({ hasText: name }).getByRole("link", { name: "New book" }).click();
  await expect(page.getByTestId("simple-book-form")).toBeVisible();
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  await page.getByTestId("no-additional-characters").check();
  for (let tries = 0; ; tries++) {
    await page.getByTestId("create-book").click();
    if (await page.waitForURL(/\/books\/\w+$/, { timeout: 30_000 }).then(() => true, () => false)) break;
    if (tries >= 3) throw new Error("The book didn't start");
    await page.waitForTimeout(5_000);
  }
  await expect(page.getByTestId("change-title")).toBeVisible({ timeout: 180_000 });
}

test("change a book's title and the words on its cover", async ({ page }, info) => {
  test.setTimeout(240_000);
  const name = uniqueName("Titlekid");
  await finishedBook(page, name);
  await page.getByTestId("change-title").click();
  await expect(page).toHaveURL(/\/edit#title-and-cover$/);
  const form = page.getByTestId("title-cover-form");
  await expect(form).toBeVisible();
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);

  // A comma is refused, the words stay as typed, and the box says why.
  await page.getByTestId("title-input").fill(`${name}, the brave`);
  await page.getByTestId("save-title-cover").click();
  await expect(form).toContainText("never have a comma");
  await expect(page.getByTestId("title-input")).toHaveValue(`${name}, the brave`);

  await page.getByTestId("title-input").fill(`${name.toLowerCase()} and the night garden`);
  await page.getByTestId("cover-line-input").fill(`for ${name} from Grandma`);
  await page.getByTestId("save-title-cover").click();
  await expect(page.getByTestId("title-cover-saved")).toBeVisible();
  // Saved with a capital first letter, and the cover preview shows the new words.
  await expect(page.getByTestId("title-input")).toHaveValue(`${name} and the night garden`);
  const cover = page.getByTestId("cover-preview");
  await expect(cover).toContainText(`${name} and the night garden`);
  await expect(cover).toContainText(`for ${name} from Grandma`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Edit ${name} and the night garden`);

  // Fits a phone in both themes.
  if (info.project.name === "desktop") {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const theme of ["daytime", "bedtime"]) {
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      await page.getByTestId("title-and-cover").screenshot({ path: `test-results/title-cover-${theme}.png` });
    }
    await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
  }

  // The book page shows the new title.
  await page.getByRole("link", { name: /Back to the flipbook/ }).click();
  await expect(page.getByTestId("book-title")).toHaveText(`${name} and the night garden`);
});
