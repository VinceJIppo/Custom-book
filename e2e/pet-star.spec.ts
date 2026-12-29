import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { FAMILY_EXTRAS_LIVE } from "../lib/features";

// A phone-sized window in both themes. The desktop project runs it once at 390 by 844.
test.use({ viewport: { width: 390, height: 844 } });

async function onboard(page: Page, theme: "daytime" | "bedtime") {
  await page.addInitScript((t) => {
    try {
      localStorage.setItem("ss-theme", t);
    } catch {}
  }, theme);
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
  }
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

async function expectNoSideScroll(page: Page) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll, "page is wider than the window").toBeLessThanOrEqual(width);
}

/** A unique, letters-only name for this run. */
const unique = (prefix: string) => `${prefix}${`${Date.now() % 100000}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`;

for (const theme of ["daytime", "bedtime"] as const) {
  test(`${theme}: the family dog stars in its own long adventure`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
    test.skip(!FAMILY_EXTRAS_LIVE, "pets are switched off in lib/features.ts");
    test.setTimeout(240_000);
    await onboard(page, theme);
    const dog = unique("Rex");

    // The dog is added and drawn, and its drawing is used.
    await page.goto("/people/new?add=pet");
    const row = page.getByTestId("family-row").first();
    await row.getByRole("button", { name: "Dog" }).click();
    await row.locator("input[name^=firstName_]").fill(dog);
    const photo = await sharp({ create: { width: 600, height: 800, channels: 3, background: "#b08850" } }).jpeg().toBuffer();
    await row.locator("input[type=file]").setInputFiles({ name: "rex.jpg", mimeType: "image/jpeg", buffer: photo });
    await expect(row.getByRole("button", { name: "Remove photo" })).toBeVisible();
    await page.getByTestId("save-family").click();
    const own = await page.getByTestId("family-summary").getByRole("link", { name: `Open ${dog}’s page` }).getAttribute("href", { timeout: 30_000 });
    // The drawing comes in on the same page, and is used there.
    await expect(page.getByTestId("use-all")).toHaveText("Use this drawing", { timeout: 90_000 });
    await page.getByTestId("use-all").click();
    await expect(page.getByRole("heading", { level: 2, name: "Your family is ready" })).toBeVisible({ timeout: 30_000 });

    // The dog's page offers a book starring the dog, as well as joining a child's book.
    await page.goto(own!);
    await expect(page.getByRole("link", { name: `or add ${dog} to a child's book` })).toBeVisible();
    await expectNoSideScroll(page);
    await page.getByTestId("pet-star-book").click();

    // Only the stories made for pets: the long saga, with the family at home as optional parts.
    await expect(page.getByRole("heading", { level: 1, name: `A new book starring ${dog}` })).toBeVisible();
    await expect(page.getByTestId("story-long-way-home")).toBeVisible();
    await expect(page.getByTestId("story-snow-house")).toHaveCount(0);
    await expect(page.getByText("This story has a part for a grown-up and a child if you add them. Stories work better with at least one adult")).toBeVisible();
    await expect(page.getByText("Who is the story mostly about?")).toHaveCount(0);
    await expect(page.locator(".ss-btn--primary")).toHaveCount(1);
    await expectNoSideScroll(page);
    await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
    await page.getByTestId("no-additional-characters").check();
    await page.getByTestId("create-book").click();

    // The book is written with the dog as the star.
    await expect(page).toHaveURL(/\/books\/\w+$/);
    // The address changes while the loading screen shows: wait for the book page itself first.
    await expect(page.getByTestId("book-title")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("progress")).toBeHidden({ timeout: 120_000 });
    await expect(page.getByText(`starring ${dog}`, { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: new RegExp(dog) }).first()).toBeVisible();
    await expectNoSideScroll(page);

    // Home gives the dog a shelf of its own, with its book.
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 2, name: dog })).toBeVisible();
    await expectNoSideScroll(page);
  });
}
