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
      test.setTimeout(180_000);
      // A freshly started development server still has to build the report route: the two reports below
      // would then wait for it together and be saved in either order.
      await page.request.post("/api/client-report", { data: "" });
      // Every code file 404s, as after a deploy replaced them (the stylesheet still loads).
      await page.route("**/_next/static/**", (route) => (route.request().resourceType() === "script" ? route.fulfill({ status: 404, body: "" }) : route.fallback()));
      // Every report the browser sends.
      const reports: Array<Record<string, unknown>> = [];
      page.on("request", (r) => {
        if (r.url().endsWith("/api/client-report") && r.method() === "POST") reports.push(JSON.parse(r.postData() ?? "{}"));
      });
      // The order things happen in the tab, kept across its reload: each report as the page builds
      // it (just before sendBeacon) and each time a page goes away. The network can show a beacon and
      // the reload's request in either order, so the order is read here.
      await page.addInitScript(() => {
        const note = (s: string) => {
          try {
            sessionStorage.setItem("e2e-order", `${sessionStorage.getItem("e2e-order") ?? ""}${s} `);
          } catch {}
        };
        const stringify = JSON.stringify;
        JSON.stringify = function (value: unknown, ...rest: unknown[]) {
          const v = value as { kind?: unknown; why?: unknown } | null;
          if (v && typeof v === "object" && typeof v.kind === "string" && typeof v.why === "string") note(`report:${v.kind}`);
          return (stringify as (...args: unknown[]) => string)(value, ...rest);
        } as typeof JSON.stringify;
        addEventListener("pagehide", () => note("pagehide"));
      });
      // When the note shows, a small report says why (for the server log and /admin/health).
      const report = page.waitForRequest((r) => r.url().endsWith("/api/client-report") && r.method() === "POST" && JSON.parse(r.postData() ?? "{}").kind === "stuck", { timeout: 30_000 });
      await page.goto("/welcome");
      const note = page.getByTestId("code-note");
      await expect(note).toBeVisible({ timeout: 20_000 });
      const sent = JSON.parse((await report).postData() ?? "{}");
      expect(sent).toMatchObject({ kind: "stuck", why: "failed" });
      // The page's own path (the local account is sent on from /welcome), with no query string.
      expect(sent.path).toBe(new URL(page.url()).pathname);
      expect(sent.failed.length).toBeGreaterThan(0);
      expect(JSON.stringify(sent)).not.toContain("?");
      // What the page looked like, to find the cause: none of its code ran, and nothing had replaced it.
      expect(sent.marks).toContain("start:none");
      expect((sent.marks as string[]).filter((m) => /error|mixed|ran-before|no-theme|cf:/.test(m))).toEqual([]);
      expect(sent.errors).toEqual([]);
      // No deploymentId on a development server, so no build on the code files.
      expect(sent.pageBuild).toBe("");
      // It reloaded once on its own first (the marker is set only when it reloads), and not again.
      const marker = await page.evaluate(() => sessionStorage.getItem("ss-code-retry"));
      expect(marker).toMatch(/^\d+-[a-z0-9]+$/);
      // Before that reload it sent a "retry" report, then the reloaded page sent the "stuck" one.
      const retry = reports.find((r) => r.kind === "retry");
      expect(retry).toMatchObject({ kind: "retry", why: "failed", pageBuild: "" });
      expect((retry?.failed as string[]).length).toBeGreaterThan(0);
      // Both carry the tab's marker, so the note is tied to this tab's reload, not to someone else's.
      expect(retry?.tab).toBe(marker);
      expect(sent.tab).toBe(marker);
      // In that order, and the page going away sent no "stuck" report of its own.
      expect(((await page.evaluate(() => sessionStorage.getItem("e2e-order"))) ?? "").trim()).toBe("report:retry pagehide report:stuck");
      expect(reports.map((r) => r.kind).sort()).toEqual(["retry", "stuck"]);
      await expect(note).toContainText("This page didn't finish loading.");
      await expectNoSideScroll(page);
      // Once the code is back, Reload brings the page to life and the note goes away.
      await page.unroute("**/_next/static/**");
      await note.getByRole("button", { name: "Reload" }).click();
      await expect(page.locator("html")).toHaveAttribute("data-code", "ready", { timeout: 30_000 });
      await expect(note).toBeHidden();
      // The report shows on /admin/health (the local account is an admin, once it has said it's a
      // grown-up on a fresh development database), newest first, in plain words, with the reload before it.
      if (new URL(page.url()).pathname === "/welcome") {
        await page.getByLabel("I am 18 or older.").check();
        await page.getByRole("button", { name: "Continue" }).click();
        await page.waitForURL((u) => u.pathname !== "/welcome");
      }
      // A freshly started development server can make other page loads reload themselves too (it is
      // still building its code), so this tab's note is found by its words, not assumed to be newest.
      let mine = -1;
      await expect(async () => {
        await page.goto("/admin/health");
        const texts = await page.getByTestId("health-report").allTextContents();
        mine = texts.findIndex((t) => t.includes(sent.path) && t.includes("A code file didn't load") && !t.includes("reloaded itself"));
        expect(mine).toBeGreaterThanOrEqual(0);
        // Newest first: the reload that came before it is the next row.
        expect(texts[mine + 1]).toContain("A code file didn't load, so the page reloaded itself");
      }).toPass({ timeout: 90_000 });
      await expect(page.getByTestId("health-report").nth(mine)).toContainText("Code files");
      await expect(page.getByTestId("health-report").nth(mine)).toContainText("None of the page's code had started");
      // The reload didn't help (its own tab sent a note), and the counts say so.
      await expect(page.getByText(/reloads? didn't help \(a note followed\)/).first()).toBeVisible();
      await expect(page.getByTestId("health-boot").first()).toBeVisible();
      await expectNoSideScroll(page);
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

test("a form pressed before the page's code has arrived keeps what was typed, and works once it has", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "one project is enough");
  test.setTimeout(120_000);
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
  }
  // A slow connection: the page is there, its code files are not.
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  await page.route("**/_next/static/**", async (route) => {
    if (route.request().resourceType() === "script") await arrived;
    await route.fallback();
  });
  await page.goto("/children/new", { waitUntil: "commit" });
  const name = page.locator("input[name=firstName]");
  await name.fill("Marigold");
  await expect(page.getByRole("button", { name: "Next: add photos" })).toBeDisabled();
  // Enter in the box, or a button that doesn't wait, sends the form too.
  await page.locator("form", { has: name }).evaluate((form: HTMLFormElement) => {
    form.noValidate = true;
    form.requestSubmit();
  });
  await page.waitForTimeout(500);
  expect(new URL(page.url()).search).toBe("");
  await expect(name).toHaveValue("Marigold");
  arrive();
  await expect(page.getByRole("button", { name: "Next: add photos" })).toBeEnabled({ timeout: 60_000 });
  await expect(name).toHaveValue("Marigold");
});
