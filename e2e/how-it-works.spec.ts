import { expect, test } from "@playwright/test";

// A phone-sized window. The desktop project runs it once at 390 by 844.
test.use({ viewport: { width: 390, height: 844 } });

for (const theme of ["daytime", "bedtime"] as const) {
  test(`${theme}: a signed-in parent can open How it works`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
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
    // Signed in, the home page is their books and characters; the footer's How it works still shows how it works.
    await page.getByRole("contentinfo").getByRole("link", { name: "How it works" }).click();
    await expect(page).toHaveURL(/\/how-it-works#how$/);
    await expect(page.getByRole("heading", { name: "From one photo to a book on their nightstand" })).toBeInViewport();
    // Its buttons start a book (never the sign-in page).
    await expect(page.getByTestId("landing-start")).toHaveAttribute("href", "/books/new");
    await expect(page.locator(".ss-btn--primary")).toHaveCount(1);
    const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
    expect(scroll, "page is wider than the window").toBeLessThanOrEqual(width);
  });
}
