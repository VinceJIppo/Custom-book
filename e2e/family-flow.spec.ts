import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { photosAsText } from "./photosAsText";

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
    await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
  }
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

async function expectNoSideScroll(page: Page) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll, "page is wider than the window").toBeLessThanOrEqual(width);
}

const unique = (prefix: string) => `${prefix}${`${Date.now() % 100000}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`;
const photo = (color: string) => sharp({ create: { width: 800, height: 1000, channels: 3, background: color } }).jpeg().toBuffer();

for (const theme of ["daytime", "bedtime"] as const) {
  test(`${theme}: family members go from photos to characters on one page`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
    test.setTimeout(240_000);
    const allAsText = await photosAsText(page);
    await onboard(page, theme);

    // The menu goes to the family page.
    await page.getByRole("button", { name: "Open menu" }).click();
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Add family members" }).click();
    await expect(page).toHaveURL(/\/people\/new$/);

    const papa = unique(theme === "daytime" ? "Papa" : "Papb");
    const nana = unique(theme === "daytime" ? "Nana" : "Nanb");
    const rows = page.getByTestId("family-row");
    await rows.nth(0).getByRole("button", { name: "Grandpa" }).click();
    await rows.nth(0).locator("input[name^=firstName_]").fill(papa);
    // Several photos of one person at once, and one more after.
    await rows.nth(0).locator("input[type=file]").setInputFiles([
      { name: "papa1.jpg", mimeType: "image/jpeg", buffer: await photo("#a07050") },
      { name: "papa2.jpg", mimeType: "image/jpeg", buffer: await photo("#906040") },
    ]);
    await expect(rows.nth(0).getByRole("button", { name: /Remove photo/ })).toHaveCount(2);
    await rows.nth(0).locator("input[type=file]").setInputFiles({ name: "papa3.jpg", mimeType: "image/jpeg", buffer: await photo("#805030") });
    await expect(rows.nth(0).getByRole("button", { name: /Remove photo/ })).toHaveCount(3);
    // Three is the most: no more "Add another photo".
    await expect(rows.nth(0).getByText("Add another photo")).toHaveCount(0);
    await expect(rows.nth(0).getByText("That's 3 photos, the most we use.")).toBeVisible();
    await page.getByTestId("add-someone").click();
    await rows.nth(1).getByRole("button", { name: "Grandma" }).click();
    await rows.nth(1).locator("input[name^=firstName_]").fill(nana);
    await page.locator("input[name=consent]").check();
    await expectNoSideScroll(page);
    await page.getByTestId("save-family").click();

    // The same page takes everyone the rest of the way: Papa's drawing comes in, Nana needs photos.
    const characters = page.getByTestId("family-characters");
    await expect(characters).toBeVisible({ timeout: 60_000 });
    await expect(page).toHaveURL(/\/people\/new\?people=/);
    await expect(page.getByTestId("family-summary")).toContainText(`Started drawing ${papa}.`);
    const needs = characters.getByTestId("family-needs").getByRole("listitem").filter({ hasText: nana });
    await expect(needs).toContainText(`Add photos of ${nana} and we start drawing straight away.`);
    await expect(page.locator(".ss-btn--primary")).toHaveCount(1);
    await expectNoSideScroll(page);

    // Nana's photo, added right here, starts her drawing here too.
    await needs.locator("input[name=photos]").setInputFiles({ name: "nana.jpg", mimeType: "image/jpeg", buffer: await photo("#c09070") });
    const consent = needs.locator("input[name=consent]");
    if (await consent.count()) await consent.check();
    await needs.getByRole("button", { name: /^Upload/ }).click();
    await expect(characters.getByTestId("family-needs")).toHaveCount(0, { timeout: 60_000 });

    // Both drawings are used with one tap, and the page shows the family.
    await expect(page.getByTestId("use-all")).toHaveText("Use these 2", { timeout: 90_000 });
    await expect(page.locator(".ss-btn--primary")).toHaveCount(1);
    await page.screenshot({ path: info.outputPath(`family-flow-${theme}.png`), fullPage: true });
    await page.getByTestId("use-all").click();
    await expect(page.getByRole("heading", { level: 2, name: "Your family is ready" })).toBeVisible({ timeout: 30_000 });
    // Papa's three with the family, and Nana's on her own.
    allAsText(4);
    await expect(page.getByTestId("family-portraits").getByRole("listitem")).toHaveCount(2);
    await expect(page).toHaveURL(/\/people\/new\?/);
    await expect(page.locator(".ss-btn--primary")).toHaveCount(1);
    await expectNoSideScroll(page);

    // Reloading keeps the characters (the form doesn't come back empty above them).
    await page.reload();
    await expect(page.getByRole("heading", { level: 2, name: "Your family is ready" })).toBeVisible();
    await expect(page.getByTestId("family-row")).toHaveCount(0);

    // The menu's "Add family members" opens an empty form again, not this view.
    await page.getByRole("button", { name: "Open menu" }).click();
    await page.getByRole("link", { name: "Add family members" }).click();
    await expect(page).toHaveURL(/\/people\/new$/);
    await expect(page.getByTestId("family-row")).toHaveCount(1);
    await expect(page.getByTestId("family-summary")).toHaveCount(0);
    await expect(page.getByTestId("family-characters")).toHaveCount(0);
  });
}
