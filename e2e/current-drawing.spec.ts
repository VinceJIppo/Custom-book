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
    await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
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
  test(`${theme}: a book switches to the star's current drawing and redraws their pictures`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
    test.setTimeout(240_000);
    await onboard(page, theme);

    // A finished book, made the way a parent makes one (stand-in providers draw it in seconds).
    const name = unique(theme === "daytime" ? "Swa" : "Swb");
    await page.goto("/children/new");
    await page.locator("input[name=firstName]").fill(name);
    await page.locator("input[name=age]").fill("5");
    await page.locator("input[value=she]").check();
    await page.getByRole("button", { name: "Next: add photos" }).click();
    await page.locator("input[name=photos]").setInputFiles({ name: "kid.jpg", mimeType: "image/jpeg", buffer: await sharp({ create: { width: 800, height: 1000, channels: 3, background: "#d8b894" } }).jpeg().toBuffer() });
    await page.locator("input[name=consent]").check();
    await page.getByRole("button", { name: /Upload/ }).click();
    await expect(page.getByTestId("drawing-started")).toBeVisible();
    await page.reload();
    await page.getByTestId("approve-0").click({ timeout: 30_000 });
    const character = page.url();
    await page.getByRole("link", { name: new RegExp(`Make a book with ${name}`) }).click();
    await page.getByTestId("story-snow-house").click();
    await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
    await page.getByTestId("no-additional-characters").check();
    await page.getByTestId("create-book").click();
    await expect(page.getByTestId("edit-pages")).toBeVisible({ timeout: 90_000 });
    const book = page.url();
    // Everyone in it is drawn as they are now: nothing to offer.
    await expect(page.getByTestId("newer-drawing")).toHaveCount(0);

    // The star is drawn again, and the new drawing is chosen.
    await page.goto(character);
    await page.getByTestId("sheet-note").fill("shorter hair");
    await page.getByTestId("start-sheet").click();
    await expect(page.getByTestId("sheet-draft")).toHaveCount(1, { timeout: 60_000 });
    await page.getByTestId("approve-0").click({ timeout: 60_000 });
    await expect(page.getByTestId("sheet-draft")).toHaveCount(0, { timeout: 30_000 });

    // The book offers the new drawing, once its details are written.
    await page.goto(book);
    await expect(async () => {
      await page.reload();
      await expect(page.getByTestId("newer-drawing-use")).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 60_000 });
    const card = page.getByTestId("newer-drawing");
    await expect(card.getByRole("heading", { level: 2 })).toHaveText(`A newer drawing of ${name}`);
    await expect(card.getByTestId("newer-drawing-old")).toBeVisible();
    await expect(card.getByTestId("newer-drawing-new")).toBeVisible();
    await expect(card.getByTestId("newer-drawing-text")).toContainText(new RegExp(`This book still shows ${name}'s earlier drawing\\. We'll redraw the \\d+ pages ${name} appears on and the cover with the current drawing\\.`));
    const use = page.getByTestId("newer-drawing-use");
    await expect(use).toHaveText(`Use ${name}'s current drawing`);
    // Not the persimmon button: ordering stays the one primary action.
    await expect(use).not.toHaveClass(/ss-btn--primary/);
    await expectNoSideScroll(page);
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`newer-drawing-${theme}.png`) });

    // Switching redraws the pictures (the stand-in artist is done in a moment, so their progress may
    // already be gone), and the book is ready again with nothing left to offer.
    await use.click();
    await expect(page.getByTestId("newer-drawing")).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId("edit-pages")).toBeVisible({ timeout: 90_000 });
    await page.reload();
    await expect(page.getByTestId("newer-drawing")).toHaveCount(0);
    // The page's history keeps the earlier picture.
    await page.getByTestId("edit-pages").click();
    await page.getByTestId("edit-page-card").first().getByRole("link", { name: /Page 1/ }).click();
    await expect(page.getByText(`Redraw with ${name}'s current drawing`)).toBeVisible();
    await expectNoSideScroll(page);
  });
}
