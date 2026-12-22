import { expect, test } from "@playwright/test";
import sharp from "sharp";

/** A unique, letters-only name for this run. */
const unique = (prefix: string) => `${prefix}${`${Date.now() % 100000}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`;

test("a character is drawn again with the parent's changes, with no limit on tries", async ({ page }, info) => {
  // Both browser projects sign in as the same account, whose paid starts go one at a time.
  test.skip(info.project.name !== "desktop", "one run is enough for this flow");
  test.setTimeout(180_000);
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
  }
  const name = unique("Redr");
  await page.goto("/children/new");
  await page.locator("input[name=firstName]").fill(name);
  await page.locator("input[name=age]").fill("6");
  await page.locator("input[value=she]").check();
  await page.getByRole("button", { name: "Next: add photos" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Photos of ${name}` })).toBeVisible();
  const photo = await sharp({ create: { width: 600, height: 800, channels: 3, background: "#a07050" } }).jpeg().toBuffer();
  await page.locator("input[name=photos]").setInputFiles({ name: "kid.jpg", mimeType: "image/jpeg", buffer: photo });
  await page.getByLabel(/parent or legal guardian/).check();
  await page.getByRole("button", { name: /^Upload/ }).click();
  // Uploading starts the first drawing on its own; there's no "tries used" counter anywhere.
  await expect(page.getByTestId("sheet-draft")).toHaveCount(1, { timeout: 60_000 });
  await expect(page.getByText(/tries used/)).toHaveCount(0);

  // Drawing again: say what should change; the new try shows it, and the box empties for the next one.
  await page.getByTestId("sheet-note").fill("curlier hair and add freckles");
  await page.getByTestId("start-sheet").click();
  await expect(page.getByText("Drawn again with your changes: curlier hair and add freckles")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("sheet-note")).toHaveValue("");
  await expect(page.getByTestId("sheet-draft")).toHaveCount(2, { timeout: 60_000 });
  // And again, as often as the parent likes: each new try waits for the one being drawn.
  for (let tries = 3; tries <= 5; tries++) {
    await expect(page.getByTestId("start-sheet")).toHaveText("Draw again", { timeout: 60_000 });
    await page.getByTestId("start-sheet").click();
    await expect(page.getByTestId("sheet-draft")).toHaveCount(tries, { timeout: 60_000 });
  }
  // No refusal anywhere (the route announcer is an empty alert).
  await expect(page.getByRole("alert").filter({ hasText: /\S/ }).filter({ hasNotText: /^StoryStar$/ })).toHaveCount(0);
});
