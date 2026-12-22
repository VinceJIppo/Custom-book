import { expect, test, type Page } from "@playwright/test";

/** The local account past its first-visit page. */
async function signedIn(page: Page) {
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
  }
}

/** A child with a unique name, and a finished book for them; returns on the book's page. */
async function finishedBook(page: Page, name: string) {
  await signedIn(page);
  const shelf = page.getByTestId("child-shelf").filter({ hasText: name });
  if (!(await shelf.count())) {
    await page.goto("/children/new");
    await page.locator("input[name=firstName]").fill(name);
    await page.locator("input[name=age]").fill("5");
    await page.locator("input[value=he]").check();
    await page.getByRole("button", { name: "Next: add photos" }).click();
    await expect(page.getByRole("heading", { level: 1, name: /Photos of/ })).toBeVisible();
    await page.goto("/");
  }
  await page.getByTestId("child-shelf").filter({ hasText: name }).getByRole("link", { name: "New book" }).click();
  // The form's code must be running before its button does anything.
  await expect(page.getByTestId("simple-book-form")).toBeVisible();
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  // The local account is shared by the test projects running side by side: when another book is
  // still starting, the form asks to wait a moment and try again.
  for (let tries = 0; ; tries++) {
    await page.getByTestId("create-book").click();
    const started = await page.waitForURL(/\/books\/\w+$/, { timeout: 30_000 }).then(() => true, () => false);
    if (started) break;
    if (tries >= 3 || !(await page.getByText("still starting your last request").count())) throw new Error("The book didn't start");
    await page.waitForTimeout(5_000);
  }
  // The local worker makes one thing at a time, so a print-file job ahead of the book can hold it up.
  await expect(page.getByTestId("add-to-cart")).toBeVisible({ timeout: 180_000 });
}

/** The local account's cart starts empty (an earlier run may have left books in it). */
async function emptyCart(page: Page) {
  await page.goto("/cart");
  while (await page.getByTestId("cart-remove").count()) {
    const left = await page.getByTestId("cart-remove").count();
    await page.getByTestId("cart-remove").first().click();
    await expect(page.getByTestId("cart-remove")).toHaveCount(left - 1);
  }
  await expect(page.getByTestId("cart-empty")).toBeVisible();
}

/** A name no other run has used (names take letters only). */
const uniqueName = (prefix: string) => prefix + String(Date.now() % 1_000_000).replace(/\d/g, (d) => "abcdefghij"[Number(d)]);

/** The header's Cart link (inside the menu when the nav is folded up at this width). */
const cartLink = (page: Page, n?: number) => page.locator("#main-nav").getByRole("link", { name: n ? new RegExp(`^Cart \\(${n}\\)$`) : /^Cart \(/, includeHidden: true });

const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test("a clear Make a new book button tops My books and characters", async ({ page }) => {
  await finishedBook(page, uniqueName("Mako"));
  await page.goto("/");
  const make = page.getByTestId("make-new-book");
  await expect(make).toBeVisible();
  await expect(make).toHaveClass(/ss-btn--primary/);
  // It comes before the shelves, and it's the only primary button there.
  const makeTop = (await make.boundingBox())!.y;
  const shelfTop = (await page.getByTestId("child-shelf").first().boundingBox())!.y;
  expect(makeTop).toBeLessThan(shelfTop);
  await expect(page.locator("main .ss-btn--primary")).toHaveCount(1);
  expect(await noSideScroll(page)).toBe(true);
  await make.click();
  await expect(page).toHaveURL(/\/books\/new$/);
  await expect(page.getByRole("heading", { level: 1, name: "Whose book is it?" })).toBeVisible();
});

test("two books in the cart: one checkout, shipped together, every book on the order", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "one run is enough for this long flow; the phone layout is checked below");
  test.setTimeout(1_500_000);
  const name = uniqueName("Cartkid");
  await signedIn(page);
  await emptyCart(page);
  // Both books first: adding one to the cart starts its print files, which the second would wait behind.
  await finishedBook(page, name);
  const first = page.url();
  await finishedBook(page, name);
  const second = page.url();
  await page.goto(first);
  await page.getByTestId("add-to-cart").click();
  await expect(page).toHaveURL(/\/cart\?added=/, { timeout: 30_000 });
  await expect(page.getByTestId("cart-added")).toContainText("to your cart");
  await expect(cartLink(page, 1)).toHaveCount(1);

  await page.goto(second);
  await page.getByTestId("add-to-cart").click();
  await expect(page.getByTestId("cart-line")).toHaveCount(2, { timeout: 30_000 });
  await expect(cartLink(page, 2)).toHaveCount(1);

  // Two copies of the second book.
  const secondLine = page.getByTestId("cart-line").nth(1);
  await secondLine.getByTestId("cart-more").click();
  await expect(secondLine.getByTestId("cart-quantity")).toHaveText("2 copies");
  await expect(page.getByTestId("cart-count")).toContainText("3 books, shipped together");

  // The print files are made for each book, one after the other (minutes each on a dev machine);
  // then the cart can be checked out.
  await expect(page.getByTestId("get-prices")).toBeVisible({ timeout: 900_000 });
  await page.locator("input[name=name]").fill("Grandma Rose");
  await page.locator("input[name=street1]").fill("12 Elm Street");
  await page.locator("input[name=city]").fill("Springfield");
  await page.locator("input[name=stateCode]").fill("IL");
  await page.locator("input[name=postcode]").fill("62704");
  await page.locator("input[name=phone]").fill("217-555-0100");
  await page.getByTestId("get-prices").click();
  const options = page.getByTestId("shipping-options");
  await expect(options).toContainText("Ground");
  await options.getByText("Ground", { exact: true }).click();
  const lines = page.getByTestId("price-lines");
  await expect(lines).toContainText("Shipping (all books together)");
  await expect(lines).toContainText("(2 copies)");
  await expect(lines.locator("dt", { hasText: /^Book: / })).toHaveCount(2);
  // The local account is the admin: it buys at cost.
  await expect(page.getByTestId("at-cost")).toBeVisible();

  for (const theme of ["daytime", "bedtime"]) {
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    await page.screenshot({ path: `test-results/cart-${theme}.png`, fullPage: true });
  }
  await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));

  const useCredits = page.locator("input[name=useCredits]");
  if ((await useCredits.count()) && (await useCredits.isChecked())) await useCredits.uncheck();
  await page.getByTestId("checkout").click();
  await page.getByTestId("mock-pay").click();
  await expect(page.getByTestId("order-books")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("order-book")).toHaveCount(2);
  await expect(page.getByTestId("order-book").nth(1)).toContainText("2 copies");
  await expect(page.getByTestId("order-status")).toContainText("With the printer", { timeout: 30_000 });

  // Paid: the books left the cart.
  await expect(cartLink(page)).toHaveCount(0);
  await page.goto("/cart");
  await expect(page.getByTestId("cart-empty")).toBeVisible();
});

test("the cart fits a phone in both themes", async ({ page }, info) => {
  // The cart belongs to the one local account: one project at a time uses it.
  test.skip(info.project.name !== "desktop", "sized to a phone below");
  test.setTimeout(180_000);
  await finishedBook(page, uniqueName("Phonecart"));
  await page.getByTestId("add-to-cart").click();
  await expect(page.getByTestId("cart-line").first()).toBeVisible({ timeout: 30_000 });
  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ["daytime", "bedtime"]) {
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    expect(await noSideScroll(page)).toBe(true);
    await expect(page.getByTestId("cart-more").first()).toBeVisible();
  }
  await page.screenshot({ path: "test-results/cart-phone-bedtime.png", fullPage: true });
  await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
  await emptyCart(page);
});
