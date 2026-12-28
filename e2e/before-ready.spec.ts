import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";

/** A unique, letters-only name for this run. */
const unique = (prefix: string) => `${prefix}${`${Date.now() % 100000}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`;

async function signIn(page: Page) {
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
  }
}

/** Holds back every script, as a slow phone connection (or the first visit after an update) does. Call the result to let them through. */
async function holdScripts(page: Page) {
  let release!: () => void;
  const loaded = new Promise<void>((r) => (release = r));
  await page.route("**/_next/static/**/*.js*", async (route) => {
    await loaded;
    await route.continue();
  });
  return release;
}

const jpeg = (color: string) => sharp({ create: { width: 900, height: 1200, channels: 3, background: color } }).jpeg().toBuffer();

/**
 * On the live site a phone shows these screens a second or two before their code runs. "Add a
 * photo" is a plain label, so the photo picker opens anyway: the photo chosen there must not be
 * lost, and buttons that need the code wait for it instead of ignoring taps.
 */
test.describe("before a screen's code has loaded", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  // Both browser projects would run these at phone size anyway.
  test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop", "one run is enough"));

  test("Add family members keeps an early photo and its buttons wait for the code", async ({ page }) => {
    await signIn(page);
    const release = await holdScripts(page);
    await page.goto("/people/new", { waitUntil: "domcontentloaded" });
    const first = page.getByTestId("family-row").first();
    await expect(first).toBeVisible();
    // Buttons that can't work yet look it (and Save never sends the names in the web address).
    await expect(page.getByTestId("add-someone")).toBeDisabled();
    await expect(first.getByRole("button", { name: "Girl" })).toBeDisabled();
    await expect(page.getByTestId("save-family")).toBeDisabled();

    const chooser = page.waitForEvent("filechooser");
    await first.getByText("Add photos").tap();
    await (await chooser).setFiles({ name: "early.jpg", mimeType: "image/jpeg", buffer: await jpeg("#c9a27e") });

    release();
    await expect(first.getByRole("button", { name: "Remove photo" })).toBeVisible({ timeout: 30_000 });
    await expect(first.getByTestId("crop-0")).toBeVisible();
    await page.getByTestId("add-someone").tap();
    await expect(page.getByTestId("family-row")).toHaveCount(2);
    await expect(page.getByTestId("save-family")).toBeEnabled();
  });

  test("a character's photo page keeps photos chosen and permission given early", async ({ page }) => {
    await signIn(page);
    const name = unique("Early");
    await page.goto("/children/new");
    await page.locator("input[name=firstName]").fill(name);
    await page.locator("input[name=age]").fill("5");
    await page.locator("input[value=he]").check();
    await page.getByRole("button", { name: "Next: add photos" }).click();
    await expect(page.getByRole("heading", { level: 1, name: `Photos of ${name}` })).toBeVisible();
    const url = page.url();

    const release = await holdScripts(page);
    await page.goto(url, { waitUntil: "domcontentloaded" });
    const chooser = page.waitForEvent("filechooser");
    await page.getByText("Choose photos").first().tap();
    await (await chooser).setFiles([
      { name: "one.jpg", mimeType: "image/jpeg", buffer: await jpeg("#a07050") },
      { name: "two.jpg", mimeType: "image/jpeg", buffer: await jpeg("#b08060") },
    ]);
    const permission = page.getByTestId("photo-upload").getByRole("checkbox");
    await permission.check();
    release();
    await expect(page.getByTestId("crop-photo")).toHaveCount(2, { timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Upload 2 photos" })).toBeVisible();
    await expect(permission).toBeChecked();
  });
});

/**
 * Every deploy used to give the page's buttons new ids, so a family screen left open across a
 * deploy sent a Save the new server didn't know. It must say StoryStar was updated (with Reload),
 * not "we couldn't hear back" on every tap.
 */
test("Save on a page opened before an update says to reload", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "one run is enough");
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await page.goto("/people/new");
  await page.route("**/people/new**", async (route) => {
    const r = route.request();
    if (r.method() !== "POST") return route.continue();
    // The id an old page carries, as the freshly deployed server sees it.
    await route.continue({ headers: { ...r.headers(), "next-action": "7f" + "ab".repeat(20) } });
  });
  const first = page.getByTestId("family-row").first();
  await first.getByRole("button", { name: "Mom" }).click();
  await first.locator("input[name^=firstName_]").fill(unique("Stale"));
  await page.getByTestId("save-family").click();
  await expect(page.getByTestId("error-stale-page")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Reload page" })).toBeVisible();
});

/**
 * An upload that gets no answer (a weak phone signal, or the server restarting mid-request) used to
 * throw away the chosen photos and show "Something went wrong on our side". The photos stay on the
 * screen with a plain note, and Upload sends them again.
 */
test("a photo upload that gets no answer keeps the photos and says to try again", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "one run is enough");
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  const name = unique("Pap");
  await page.goto("/people/new");
  const row = page.getByTestId("family-row").first();
  await row.getByRole("button", { name: "Grandpa" }).click();
  await row.locator("input[name^=firstName_]").fill(name);
  await page.getByTestId("save-family").click();
  const own = await page.getByTestId("saved-none").filter({ hasText: name }).getByRole("link", { name: `Open ${name}’s page` }).getAttribute("href", { timeout: 30_000 });
  await page.goto(own!);
  // The connection drops on the way up.
  const thisPage = (u: URL) => u.pathname === own;
  await page.route(thisPage, (route) => (route.request().method() === "POST" ? route.abort("connectionreset") : route.fallback()));
  const upload = page.getByTestId("photo-upload");
  // The page's loading screen can still be showing: count() doesn't wait.
  await expect(upload).toBeVisible();
  const consent = upload.getByRole("checkbox");
  if (await consent.count()) await consent.check();
  await upload.locator("input[name=photos]").setInputFiles({ name: "pap.jpg", mimeType: "image/jpeg", buffer: await jpeg("#b08060") });
  await upload.getByRole("button", { name: "Upload 1 photo" }).click();
  await expect(upload.getByText("The upload didn't go through, maybe because the connection dropped. Your photos are still here: tap Upload to try again.")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Something went wrong on our side")).toHaveCount(0);
  // The signal is back: the same photo goes up and the drawing starts.
  await page.unroute(thisPage);
  await upload.getByRole("button", { name: "Upload 1 photo" }).click();
  await expect(upload.getByTestId("drawing-started")).toBeVisible({ timeout: 30_000 });
});
