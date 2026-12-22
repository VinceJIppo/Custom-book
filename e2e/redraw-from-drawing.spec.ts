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

for (const theme of ["daytime", "bedtime"] as const) {
  test(`${theme}: a chosen character whose photos were deleted is drawn again with a new outfit`, async ({ page }, info) => {
    // Both browser projects sign in as the same account, whose paid starts go one at a time.
    test.skip(info.project.name !== "desktop", "one run is enough for this flow");
    test.setTimeout(180_000);
    await onboard(page, theme);
    const name = unique("Redo");
    await page.goto("/children/new");
    await page.locator("input[name=firstName]").fill(name);
    await page.locator("input[name=age]").fill("6");
    await page.locator("input[value=he]").check();
    await page.getByRole("button", { name: "Next: add photos" }).click();
    await expect(page.getByRole("heading", { level: 1, name: `Photos of ${name}` })).toBeVisible();
    const photo = await sharp({ create: { width: 600, height: 800, channels: 3, background: "#a07050" } }).jpeg().toBuffer();
    await page.locator("input[name=photos]").setInputFiles({ name: "kid.jpg", mimeType: "image/jpeg", buffer: photo });
    await page.getByLabel(/parent or legal guardian/).check();
    await page.getByRole("button", { name: /^Upload/ }).click();
    await expect(page.getByTestId("approve-0")).toBeVisible({ timeout: 60_000 });

    // Choosing the drawing deletes the photo (the default), and Draw again stays.
    await page.getByTestId("approve-0").click();
    await expect(page.getByTestId("approved-sheet")).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('img[alt="Uploaded photo"]')).toHaveCount(0);
    await expect(page.getByTestId("from-drawing")).toHaveText(new RegExp(`There are no photos of ${name} now, so we draw ${name} from the character you chose`));
    await expect(page.getByTestId("start-sheet")).toBeEnabled();
    await expect(page.getByRole("textbox", { name: "Outfit", exact: true })).toBeVisible();

    // Nothing to change: it says so instead of drawing the same character again.
    await page.getByTestId("start-sheet").click();
    await expect(page.getByRole("alert").filter({ hasText: "Say what should change, or choose an outfit, then draw again." })).toBeVisible();

    await page.getByRole("textbox", { name: "Outfit", exact: true }).fill("a yellow raincoat and red rain boots");
    await page.getByTestId("sheet-note").fill("add a few freckles");
    await page.getByTestId("start-sheet").click();
    await expect(page.getByText("Drawn again with your changes: add a few freckles")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("sheet-draft")).toHaveCount(1, { timeout: 60_000 });
    // The old character stays in use until the new one is chosen.
    await expect(page.getByTestId("approved-sheet")).toHaveCount(1);

    // Choosing the new drawing makes it the character, and it can be changed again the same way.
    await page.getByTestId("approve-0").click();
    await expect(page.getByTestId("sheet-draft")).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByTestId("approved-sheet")).toHaveCount(1);
    await expect(page.getByTestId("from-drawing")).toBeVisible();
    await expect(page.getByTestId("start-sheet")).toBeEnabled();

    const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
    expect(scroll, "page is wider than the window").toBeLessThanOrEqual(width);
  });
}
