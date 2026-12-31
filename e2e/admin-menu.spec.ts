import { expect, test, type Page } from "@playwright/test";

// The admin's way around: the menu's Admin group on a phone, and the nav's Admin link to the hub
// (/admin) on a wide screen. The local single-user account is an admin (lib/admin.ts: with
// ADMIN_EMAILS empty, the single user is the admin). Parents see no change (tests/admin-menu.test.ts).

const ADMIN_LINKS = ["All admin pages", "Users", "Story counts", "New accounts", "All orders", "Coupons", "FedEx booklets", "Home printing", "Sample books", "Reading voices", "Support", "Feedback", "AI spend", "Site health", "Themes"];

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
  // The menu button works only once the header's code runs.
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
}

const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const menuButton = (page: Page) => page.locator(".ss-menu-btn");
const adminGroup = (page: Page) => page.getByRole("group", { name: "Admin" });

/** Every link in the open Admin group shows, at least 44px tall and inside the window. */
async function expectGroupShows(page: Page, width: number) {
  const group = adminGroup(page);
  await expect(group).toBeVisible();
  await expect(group.getByText("Admin", { exact: true })).toBeVisible();
  for (const label of ADMIN_LINKS) {
    const link = group.getByRole("link", { name: label, exact: true });
    await expect(link).toBeVisible();
    const box = (await link.boundingBox())!;
    expect(box.height, label).toBeGreaterThanOrEqual(44);
    expect(box.x + box.width, label).toBeLessThanOrEqual(width);
  }
  // The nav's own Admin link gives way to the group in the panel, and Themes and Support are only in the group.
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(nav.getByRole("link", { name: "Admin", exact: true })).toBeHidden();
  await expect(nav.getByRole("link", { name: "Support", exact: true })).toHaveCount(1);
  await expect(nav.getByRole("link", { name: "Themes", exact: true })).toHaveCount(1);
  expect(await noSideScroll(page)).toBe(true);
}

for (const theme of ["daytime", "bedtime"] as const) {
  test(`on a phone in ${theme} the menu's Admin group opens Users and Site health`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await onboard(page, theme);
    await expect(adminGroup(page)).toBeHidden();
    await page.getByRole("button", { name: "Open menu" }).click();
    await expectGroupShows(page, 390);
    await page.screenshot({ path: `test-results/admin-menu-${theme}.png`, fullPage: true });

    // A tap on Users opens it and closes the menu.
    await adminGroup(page).getByRole("link", { name: "Users", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/users$/);
    await expect(page.getByRole("heading", { level: 1, name: "Customers" })).toBeVisible();
    await expect(adminGroup(page)).toBeHidden();
    await expect(menuButton(page)).toHaveAttribute("aria-expanded", "false");
    expect(await noSideScroll(page)).toBe(true);

    // By keyboard: open the menu from its button, step back into the panel to Site health, and go.
    await menuButton(page).focus();
    await page.keyboard.press("Enter");
    await expect(adminGroup(page)).toBeVisible();
    const health = adminGroup(page).getByRole("link", { name: "Site health", exact: true });
    for (let i = 0; i < 12 && !(await health.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Shift+Tab");
    await expect(health).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/admin\/health$/);
    await expect(page.getByRole("heading", { level: 1, name: "System check" })).toBeVisible();
    await expect(adminGroup(page)).toBeHidden();

    // Each admin page links back to the hub.
    await page.getByTestId("back-to-admin").click();
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByRole("heading", { level: 1, name: "Admin" })).toBeVisible();
    await expect(page.getByTestId("admin-pages").getByRole("link")).toHaveCount(ADMIN_LINKS.length - 1);
    expect(await noSideScroll(page)).toBe(true);
    await page.screenshot({ path: `test-results/admin-hub-${theme}.png`, fullPage: true });
  });
}

test("on a wide screen the nav's Admin link opens the hub, and each card opens its page with a way back", async ({ page }) => {
  test.setTimeout(420_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await onboard(page, "daytime");
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(menuButton(page)).toBeHidden();
  await expect(page.getByTestId("admin-menu")).toBeHidden();
  await expect(nav.getByRole("link", { name: "Themes", exact: true })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: "Support", exact: true })).toHaveCount(0);
  await nav.getByRole("link", { name: "Admin", exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole("heading", { level: 1, name: "Admin" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Admin", exact: true })).toHaveAttribute("aria-current", "page");
  const cards = page.getByTestId("admin-pages");
  const pages: Array<[label: string, url: RegExp, h1: string]> = [
    ["Users", /\/admin\/users$/, "Customers"],
    ["New accounts", /\/admin\/accounts$/, "New accounts"],
    ["All orders", /\/admin\/orders$/, "All orders"],
    ["Support", /\/admin\/support$/, "Support requests"],
    ["Feedback", /\/admin\/feedback$/, "Feedback"],
    ["AI spend", /\/admin\/spend$/, "AI spend"],
    ["Site health", /\/admin\/health$/, "System check"],
    ["Themes", /\/themes$/, "Themes"],
  ];
  for (const [label, url, h1] of pages) {
    await cards.getByRole("link", { name: new RegExp(`^${label} `) }).click();
    await expect(page).toHaveURL(url);
    await expect(page.getByRole("heading", { level: 1, name: h1, exact: true })).toBeVisible();
    await page.getByTestId("back-to-admin").click();
    await expect(page).toHaveURL(/\/admin$/);
  }
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "bedtime"));
  await page.screenshot({ path: "test-results/admin-hub-wide-bedtime.png", fullPage: true });
});

test("the admin's header fits at every width: the nav in one line, or folded into the menu with its Admin group", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await onboard(page, "daytime");
  for (const width of [390, 760, 761, 900, 1000, 1140, 1141, 1280, 1361, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await noSideScroll(page), `${width}`).toBe(true);
    if (await menuButton(page).isVisible()) {
      await menuButton(page).click();
      await expectGroupShows(page, width);
      await page.keyboard.press("Escape");
      await expect(adminGroup(page)).toBeHidden();
    } else {
      // Inline: every item on one line, ending before the theme button.
      const { tops, right, toggleLeft } = await page.evaluate(() => {
        const nav = document.getElementById("main-nav")!;
        const items = [...nav.children].flatMap((el) => (getComputedStyle(el).display === "contents" ? [...el.children] : [el])).filter((el) => getComputedStyle(el).display !== "none");
        const boxes = items.map((el) => el.getBoundingClientRect());
        return { tops: boxes.map((b) => Math.round(b.top + b.height / 2)), right: Math.max(...boxes.map((b) => b.right)), toggleLeft: document.querySelector(".ss-theme-toggle")!.getBoundingClientRect().left };
      });
      expect(Math.max(...tops) - Math.min(...tops), `${width}: one line`).toBeLessThanOrEqual(2);
      expect(right, `${width}: before the theme button`).toBeLessThanOrEqual(toggleLeft);
      await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Admin", exact: true })).toBeVisible();
      await expect(adminGroup(page)).toBeHidden();
    }
  }
});
