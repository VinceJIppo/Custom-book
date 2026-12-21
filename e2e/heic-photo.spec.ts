import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** A small HEIC photo (1600 x 1200), like the ones iPhones take. */
const HEIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "photo-1600x1200.heic");

/** A unique, letters-only name for this run. */
const unique = (prefix: string) => `${prefix}${`${Date.now() % 100000}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`;

/** Signed in and past the grown-ups check, once: the welcome page sends an account that has done it home. */
async function signIn(page: Page) {
  await page.goto("/welcome");
  const adult = page.getByLabel("I am 18 or older.");
  await Promise.race([adult.waitFor(), page.waitForURL((u) => !u.pathname.startsWith("/welcome"))]);
  if (!(await adult.isVisible())) return;
  await adult.check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
}

/** Whether this browser shows HEIC itself (then these tests prove nothing new). */
async function readsHeicItself(page: Page) {
  return page.evaluate(async (b) => {
    try {
      (await createImageBitmap(new Blob([new Uint8Array(b)], { type: "image/heic" }))).close();
      return true;
    } catch {
      return false;
    }
  }, [...fs.readFileSync(HEIC)]);
}

test("a HEIC photo this browser can't show is read in the browser and goes up as a JPEG", async ({ page }) => {
  // Notes each photo the page sends (the upload is a Server Action: a fetch with a form).
  await page.addInitScript(() => {
    const w = window as unknown as { sentPhotos: Array<{ name: string; type: string; head: number[] }> };
    w.sentPhotos = [];
    const send = window.fetch;
    window.fetch = async (input, init) => {
      // React prefixes the form's field names, so every file in it is noted.
      if (init?.body instanceof FormData) {
        for (const [, v] of init.body.entries()) if (v instanceof File) w.sentPhotos.push({ name: v.name, type: v.type, head: [...new Uint8Array(await v.slice(0, 12).arrayBuffer())] });
      }
      return send(input, init);
    };
  });
  await signIn(page);
  const name = unique("Hei");
  await page.goto("/children/new");
  await page.locator("input[name=firstName]").fill(name);
  await page.locator("input[name=age]").fill("5");
  await page.locator("input[value=she]").check();
  await page.getByRole("button", { name: "Next: add photos" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Photos of ${name}` })).toBeVisible();

  test.skip(await readsHeicItself(page), "this browser reads HEIC itself");

  await page.locator("input[type=file][name=photos]").setInputFiles(HEIC);
  // Read in the browser: it has a preview and can be cropped, unlike a photo this browser can't open.
  await expect(page.getByTestId("crop-photo")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("No preview")).toHaveCount(0);
  await expect(page.locator("img[src^='data:image/jpeg']").first()).toBeVisible();

  await page.locator("input[name=consent]").check();
  await page.getByRole("button", { name: "Upload 1 photo" }).click();
  await expect(page.getByText("photo-1600x1200.heic:")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("added.").first()).toBeVisible();
  // The upload carried a JPEG made in the browser, not the HEIC file.
  const sent = await page.evaluate(() => (window as unknown as { sentPhotos: Array<{ name: string; type: string; head: number[] }> }).sentPhotos);
  expect(sent).toHaveLength(1);
  expect(sent[0].name).toMatch(/photo-1600x1200\.jpg$/);
  expect(sent[0].type).toBe("image/jpeg");
  expect(sent[0].head.slice(0, 3)).toEqual([0xff, 0xd8, 0xff]);
});

test("on Add family members, a HEIC photo gets its preview and crop like any other", async ({ page }) => {
  await signIn(page);
  test.skip(await readsHeicItself(page), "this browser reads HEIC itself");
  await page.goto("/people/new?add=child");
  const row = page.getByTestId("family-row").first();
  await row.locator("input[type=file][data-row]").setInputFiles(HEIC);
  await expect(row.getByTestId("crop-0")).toBeVisible({ timeout: 30_000 });
  await expect(row.locator("img[src^='data:image/jpeg']").first()).toBeVisible();
});

test("a HEIC photo the browser can't read at all goes up as it is, and the server converts it", async ({ page }) => {
  // No workers: the browser can't read the photo, as an old browser couldn't.
  await page.addInitScript(() => {
    (window as unknown as { Worker?: unknown }).Worker = undefined;
  });
  await signIn(page);
  test.skip(await readsHeicItself(page), "this browser reads HEIC itself");
  const name = unique("Hes");
  await page.goto("/children/new");
  await page.locator("input[name=firstName]").fill(name);
  await page.locator("input[name=age]").fill("5");
  await page.locator("input[value=she]").check();
  await page.getByRole("button", { name: "Next: add photos" }).click();
  await page.locator("input[type=file][name=photos]").setInputFiles(HEIC);
  await expect(page.getByText("No preview")).toBeVisible({ timeout: 30_000 });
  await page.locator("input[name=consent]").check();
  await page.getByRole("button", { name: "Upload 1 photo" }).click();
  await expect(page.getByText("photo-1600x1200.heic:")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("added.").first()).toBeVisible();
});

test("the family photo sorter reads a HEIC photo this browser can't show, instead of calling it unreadable", async ({ page }) => {
  await signIn(page);
  test.skip(await readsHeicItself(page), "this browser reads HEIC itself");
  await page.goto("/family/photos");
  const screen = page.getByTestId("family-photos");
  // A sort left open by another spec (or a retry) shows Pick up first: Start over ends it.
  for (let i = 0; i < 5; i++) {
    await expect(screen).toHaveAttribute("data-state", /^(start|resume)$/);
    if ((await screen.getAttribute("data-state")) !== "resume") break;
    await expect(page.getByTestId("start-over")).toBeEnabled({ timeout: 30_000 });
    await page.getByTestId("start-over").click();
    await expect(screen).toHaveAttribute("data-state", "start");
    await page.reload();
  }
  const consent = page.getByTestId("family-photos-consent");
  await expect(consent).toBeEnabled({ timeout: 30_000 });
  await consent.check();
  await page.getByTestId("choose-photos").setInputFiles(HEIC);
  await expect(screen).toHaveAttribute("data-state", "sorting");
  // The finder has looked at it (the test photo has no face), and it wasn't counted as unreadable.
  await expect(page.getByTestId("no-faces")).toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId("unreadable-note")).toHaveCount(0);
});
