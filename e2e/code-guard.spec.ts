import { expect, test, type Page } from "@playwright/test";

// A phone-sized window in both themes. The desktop project runs it once at 390 by 844.
test.use({ viewport: { width: 390, height: 844 } });

async function expectNoSideScroll(page: Page) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll, "page is wider than the window").toBeLessThanOrEqual(width);
}

for (const theme of ["daytime", "bedtime"] as const) {
  test.describe(`${theme}: a page whose code never starts`, () => {
    test.beforeEach(async ({ page }, info) => {
      test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
      await page.addInitScript((t) => {
        try {
          localStorage.setItem("ss-theme", t);
        } catch {}
      }, theme);
    });

    test("a working page never shows the note", async ({ page }) => {
      await page.goto("/welcome");
      await expect(page.locator("html")).toHaveAttribute("data-code", "ready", { timeout: 30_000 });
      await expect(page.getByTestId("code-note")).toBeHidden();
    });

    test("reloads once when its code is missing after a deploy, then says so with a Reload button", async ({ page }) => {
      // Every code file 404s, as after a deploy replaced them (the stylesheet still loads).
      await page.route("**/_next/static/**", (route) => (route.request().resourceType() === "script" ? route.fulfill({ status: 404, body: "" }) : route.fallback()));
      // When the note shows, a small report says why (for the server log).
      const report = page.waitForRequest((r) => r.url().endsWith("/api/client-report") && r.method() === "POST", { timeout: 30_000 });
      await page.goto("/welcome");
      const note = page.getByTestId("code-note");
      await expect(note).toBeVisible({ timeout: 20_000 });
      const sent = JSON.parse((await report).postData() ?? "{}");
      expect(sent).toMatchObject({ kind: "code-stuck", why: "failed" });
      // The page's own path (the local account is sent on from /welcome), with no query string.
      expect(sent.path).toBe(new URL(page.url()).pathname);
      expect(sent.failed.length).toBeGreaterThan(0);
      expect(JSON.stringify(sent)).not.toContain("?");
      // It reloaded once on its own first (the marker is set only when it reloads), and not again.
      expect(await page.evaluate(() => sessionStorage.getItem("ss-code-retry"))).toMatch(/^\d+$/);
      await expect(note).toContainText("This page didn't finish loading.");
      await expectNoSideScroll(page);
      // Once the code is back, Reload brings the page to life and the note goes away.
      await page.unroute("**/_next/static/**");
      await note.getByRole("button", { name: "Reload" }).click();
      await expect(page.locator("html")).toHaveAttribute("data-code", "ready", { timeout: 30_000 });
      await expect(note).toBeHidden();
    });

    test("waits for code that is still downloading on a slow connection, without the note", async ({ page }) => {
      test.setTimeout(120_000);
      // One code file takes 35 seconds to arrive, longer than the old 25-second limit.
      let held = false;
      await page.route("**/_next/static/chunks/**", async (route) => {
        if (!held && route.request().resourceType() === "script") {
          held = true;
          await new Promise((r) => setTimeout(r, 35_000));
        }
        await route.fallback();
      });
      const reports: string[] = [];
      page.on("request", (r) => {
        if (r.url().endsWith("/api/client-report")) reports.push(r.postData() ?? "");
      });
      await page.goto("/welcome", { waitUntil: "commit" });
      await page.waitForTimeout(30_000);
      await expect(page.getByTestId("code-note")).toBeHidden();
      await expect(page.locator("html")).toHaveAttribute("data-code", "ready", { timeout: 60_000 });
      await expect(page.getByTestId("code-note")).toBeHidden();
      expect(reports).toEqual([]);
    });
  });
}
