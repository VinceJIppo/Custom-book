import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";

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

/** A unique, letters-only name for this run. */
const unique = (prefix: string) => `${prefix}${`${Date.now() % 100000}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`;
const photo = (color: string) => sharp({ create: { width: 600, height: 800, channels: 3, background: color } }).jpeg().toBuffer();

for (const theme of ["daytime", "bedtime"] as const) {
  test(`${theme}: a drawing left unticked stays unticked after the others are used`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
    test.setTimeout(150_000);
    await onboard(page, theme);
    const kid = unique("Ivy");
    const dad = unique("Dad");
    await page.goto("/people/new");
    const rows = page.getByTestId("family-row");
    await rows.nth(0).getByRole("button", { name: "Girl" }).click();
    await rows.nth(0).locator("input[name^=firstName_]").fill(kid);
    await rows.nth(0).getByRole("button", { name: "5 years old" }).click();
    await rows.nth(0).locator("input[type=file]").setInputFiles({ name: "ivy.jpg", mimeType: "image/jpeg", buffer: await photo("#a07050") });
    await page.getByTestId("add-someone").click();
    await rows.nth(1).getByRole("button", { name: "Dad" }).click();
    await rows.nth(1).locator("input[name^=firstName_]").fill(dad);
    await rows.nth(1).locator("input[type=file]").setInputFiles({ name: "dad.jpg", mimeType: "image/jpeg", buffer: await photo("#806040") });
    await expect(rows.nth(1).getByRole("button", { name: "Remove photo" })).toBeVisible();
    await page.locator("input[name=consent]").check();
    await page.getByTestId("save-family").click();

    // The drawings come in on the same page, below what was saved.
    await expect(page.getByTestId("family-characters")).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/people\/new\?people=/);
    await expect(page.getByTestId("use-all")).toHaveText("Use these 2", { timeout: 90_000 });
    await expect(page.getByText(`Uses the drawing of ${kid} and ${dad}.`)).toBeVisible();
    // Leave Dad out for now: only Ivy's drawing is used.
    const cards = page.getByTestId("ready-draft");
    await cards.filter({ hasText: dad }).getByRole("checkbox", { name: "Use this one" }).uncheck();
    await expect(page.getByTestId("use-all")).toHaveText("Use this drawing");
    await page.getByTestId("use-all").click();

    // Ivy is used; Dad's drawing is still here, and still unticked.
    await expect(page.getByTestId("ready-draft")).toHaveCount(1, { timeout: 30_000 });
    await expect(cards.filter({ hasText: dad }).getByRole("checkbox", { name: "Use this one" })).not.toBeChecked();
    await expect(page.getByTestId("use-all")).toHaveText("Tick a drawing to use it");
    await expect(page.locator(".ss-btn--primary")).toHaveCount(1);
    const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
    expect(scroll, "page is wider than the window").toBeLessThanOrEqual(width);
  });
}
