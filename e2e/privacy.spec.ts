import { expect, test, type Page } from "@playwright/test";

async function useTheme(page: Page, theme: "daytime" | "bedtime") {
  await page.addInitScript((t) => {
    try {
      localStorage.setItem("ss-theme", t);
    } catch {}
  }, theme);
}

test("a link to the old Photo privacy page lands on the same section of the privacy policy", async ({ page }) => {
  await page.goto("/photo-privacy#deleting");
  await expect(page).toHaveURL(/\/privacy#deleting$/);
  await expect(page.getByRole("heading", { level: 1, name: "Privacy policy" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "How long we keep things and how to delete them" })).toBeInViewport();
});

test("the photo sorter's section, which its permission words link to, opens in place", async ({ page }) => {
  await page.goto("/privacy#family-photos");
  await expect(page.getByRole("heading", { level: 1, name: "Privacy policy" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 3, name: "Adding your family from photos" })).toBeInViewport();
  // The Terms point to the same section.
  await page.goto("/terms#stories-and-pictures-made-with-ai");
  await page.locator("#stories-and-pictures-made-with-ai").getByRole("link", { name: "privacy policy" }).click();
  await expect(page).toHaveURL(/\/privacy#family-photos$/);
  await expect(page.getByRole("heading", { level: 3, name: "Adding your family from photos" })).toBeInViewport();
});

test("the footer's Privacy link and the Terms open the privacy policy", async ({ page }) => {
  await page.goto("/terms");
  await page.getByRole("contentinfo").getByRole("link", { name: "Privacy", exact: true }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole("heading", { level: 1, name: "Privacy policy" })).toBeVisible();

  await page.goto("/terms#privacy-and-children");
  await page.locator("#privacy-and-children").getByRole("link", { name: "privacy policy" }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole("heading", { level: 1, name: "Privacy policy" })).toBeVisible();
});

for (const theme of ["daytime", "bedtime"] as const) {
  test(`${theme}: the footer's Open source link opens the notices, which read well on a phone`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
    await page.setViewportSize({ width: 390, height: 844 });
    await useTheme(page, theme);
    await page.goto("/terms");
    await page.getByRole("contentinfo").getByRole("link", { name: "Open source", exact: true }).click();
    await expect(page).toHaveURL(/\/licenses$/);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(page.getByRole("heading", { level: 1, name: "Open source notices" })).toBeVisible();
    const notice = page.getByTestId("notice").filter({ hasText: "libheif-js" });
    await expect(notice.getByRole("link", { name: "GNU Lesser General Public License, version 3" })).toHaveAttribute("href", "https://www.gnu.org/licenses/lgpl-3.0.html");
    await expect(notice.getByRole("link", { name: "github.com/catdad-experiments/libheif-js" })).toBeVisible();
    for (const h of await page.locator("main").locator("h1, h2").allInnerTexts()) {
      expect(h, h).not.toContain(",");
      expect(h.trim()[0], h).toMatch(/[A-Z]/);
    }
    await expect(page.locator("main .ss-btn--primary")).toHaveCount(0);
    const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
    expect(scroll, "page is wider than the window").toBeLessThanOrEqual(width);
  });

  test(`${theme}: the privacy policy reads well on a phone`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
    await page.setViewportSize({ width: 390, height: 844 });
    await useTheme(page, theme);
    await page.goto("/privacy");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(page.getByRole("heading", { level: 1, name: "Privacy policy" })).toBeVisible();
    // Every heading starts with a capital and has no comma; no em or en dashes anywhere.
    const headings = await page.locator("main").locator("h1, h2, h3").allInnerTexts();
    expect(headings.length).toBeGreaterThan(15);
    for (const h of headings) {
      expect(h, h).not.toContain(",");
      expect(h.trim()[0], h).toMatch(/[A-Z]/);
    }
    expect(await page.locator("main").innerText()).not.toMatch(/[\u2013\u2014]/);
    await expect(page.locator("main .ss-btn--primary")).toHaveCount(0);
    const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
    expect(scroll, "page is wider than the window").toBeLessThanOrEqual(width);
    // The contents list jumps to a section.
    await page.getByRole("navigation", { name: "On this page" }).getByRole("link", { name: "Cookies and browser storage" }).click();
    await expect(page).toHaveURL(/\/privacy#cookies$/);
    await expect(page.getByRole("heading", { level: 2, name: "Cookies and browser storage" })).toBeInViewport();
  });
}
