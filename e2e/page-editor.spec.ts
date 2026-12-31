import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";

/** A unique, letters-only name for this run. */
const unique = (prefix: string) => `${prefix}${`${Date.now() % 100000}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`;

/** A finished book, made the way a parent makes one (stand-in providers draw it in seconds). Returns page 1's editor address. */
async function readyBook(page: Page) {
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
  }
  const name = unique("Edit");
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
  await page.getByRole("link", { name: new RegExp(`Make a book with ${name}`) }).click();
  await page.getByTestId("story-snow-house").click();
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  await page.getByTestId("no-additional-characters").check();
  await page.getByTestId("create-book").click();
  await expect(page.getByTestId("edit-pages")).toBeVisible({ timeout: 90_000 });
  await page.getByTestId("edit-pages").click();
  await page.getByTestId("edit-page-card").first().getByRole("link", { name: /Page 1/ }).click();
  await expect(page.getByTestId("art-note")).toBeVisible();
  return page.url();
}

test.describe("Change the picture", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop", "one run is enough"));

  test("never ignores a tap: the buttons wait for the page's code, and a slow request says it's on its way", async ({ page }) => {
    test.setTimeout(180_000);
    const url = await readyBook(page);

    // Before the page's code runs, the buttons are visibly waiting (a tap there used to do nothing).
    let release!: () => void;
    const loaded = new Promise<void>((r) => (release = r));
    await page.route("**/_next/static/**/*.js*", async (route) => {
      await loaded;
      await route.continue();
    });
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("art-redraw")).toBeDisabled();
    await expect(page.getByTestId("art-edit")).toBeDisabled();
    release();
    await expect(page.getByTestId("art-redraw")).toBeEnabled({ timeout: 30_000 });
    await page.unrouteAll({ behavior: "ignoreErrors" });

    // A slow answer (the word check on the live site takes a few seconds): either button says it's sending.
    await page.route(url, async (route) => {
      if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    await page.getByTestId("art-note").fill("nighttime with stars");
    await page.getByTestId("art-redraw").click();
    await expect(page.getByTestId("art-sending")).toBeVisible();
    await expect(page.getByTestId("art-redraw")).toHaveText("Sending...");
    // Then the drawing starts and finishes.
    await expect(page.getByTestId("art-done")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("history").locator("li")).toHaveCount(1);
  });
});
