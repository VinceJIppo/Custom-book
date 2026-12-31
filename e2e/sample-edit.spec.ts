import { expect, test, type Page } from "@playwright/test";

// An admin makes a story's sample book, changes it with the same pages as a parent's book, publishes it and
// takes it down again. Where STORY_REVIEW is on (the live site), its words are read before the pictures; the
// server Playwright starts has it off, so run this on your own server with STORY_REVIEW=true to see that part.
// The local single-user account is the admin. SHOTS: a folder for screenshots.
test.use({ viewport: { width: 390, height: 844 } });

const SHOTS = process.env.SHOTS;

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

for (const [theme, story] of [["daytime", "lumas-glow"], ["bedtime", "before-the-tide"]] as const) {
  test(`${theme}: an admin edits a sample book like a parent's, then publishes it`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
    test.setTimeout(240_000);
    page.on("dialog", (d) => d.accept());
    const look = async (what: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${what} is wider than the window`).toBe(true);
      expect(await page.locator(".ss-btn--primary:visible").count(), `${what} has one primary button`).toBeLessThanOrEqual(1);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${theme}-${what}.png`, fullPage: true });
    };
    await onboard(page, theme);

    // The list offers to make every sample at once while some were never made (not pressed here: it makes 19 books).
    await page.goto("/admin/samples");
    await look("samples");
    if ((await page.getByTestId("make-all-samples").count()) > 0) {
      const box = page.getByTestId("all-overnight");
      await expect(page.getByTestId("make-all-samples")).toBeEnabled();
      await box.check();
      await expect(box).toBeChecked();
    }

    const home = `/admin/samples/${story}`;
    await page.goto(home);
    // Made by an earlier run on this server: from nothing again.
    await page.getByTestId("make-sample").or(page.getByTestId("start-sample-over")).first().click();
    await expect(page.getByTestId("sample-progress")).toBeVisible({ timeout: 30_000 });
    const read = page.getByTestId("read-sample-story");
    const edit = page.getByTestId("edit-sample");
    await expect(read.or(edit)).toBeVisible({ timeout: 120_000 });
    if (await read.isVisible()) {
      await look("sample-to-read");
      await read.click();
      await expect(page.getByTestId("story-review")).toBeVisible();
      await page.getByTestId("edit-page-1").click();
      const first = page.getByTestId("review-page-1");
      await first.getByRole("textbox").fill("Nobody else heard the tiny knock.");
      await first.getByRole("button", { name: "Save", exact: true }).click();
      await expect(first).toContainText("Saved.");
      await look("sample-story");
      await page.getByTestId("approve-story").click();
      await page.waitForURL(`**${home}`);
      await expect(edit).toBeVisible({ timeout: 120_000 });
    }
    await expect(page.getByTestId("publish-sample")).toBeEnabled();
    await look("sample-finished");

    // The title and cover words.
    await edit.click();
    await expect(page.getByTestId("sample-note")).toBeVisible();
    await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
    const title = `The lantern at ${theme}`;
    await page.getByTestId("title-input").fill(title);
    await page.getByTestId("save-title-cover").click();
    await expect(page.getByTestId("title-cover-saved")).toBeVisible();
    await look("sample-edit");

    // One page's words and picture, which the page follows until it is drawn.
    await page.getByTestId("edit-page-card").nth(1).getByRole("link", { name: /Page 2/ }).click();
    await page.getByTestId("page-text").fill("The lantern hummed a small warm tune.");
    await page.getByRole("button", { name: "Save text" }).click();
    await expect(page.getByText("Text saved.")).toBeVisible();
    await page.getByTestId("art-note").fill("more stars");
    await page.getByTestId("art-redraw").click();
    await expect(page.getByTestId("art-done")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("history").locator("li")).toHaveCount(2);
    await look("sample-page");

    // Back on the sample, with the cover drawn again, it is published as it is now.
    await page.getByRole("link", { name: "All pages" }).click();
    await page.getByRole("link", { name: "Back to the sample" }).click();
    await page.waitForURL(`**${home}`);
    await page.getByTestId("redraw-cover").click();
    await page.getByTestId("redraw-cover-submit").click();
    await expect(page.getByTestId("redraw-cover-submit")).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId("publish-sample")).toBeEnabled({ timeout: 60_000 });
    await page.getByTestId("publish-sample").click();
    await expect(page.getByTestId("sample-published")).toBeVisible({ timeout: 30_000 });
    await look("sample-published");
    await page.goto(`/examples/${story}`);
    await expect(page.getByText(title).first()).toBeVisible();
    await page.goto(home);
    await page.getByTestId("take-sample-down").click();
    await expect(page.getByTestId("take-sample-down")).toHaveCount(0, { timeout: 30_000 });
  });
}
