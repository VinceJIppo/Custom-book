import { expect, test, type Locator, type Page } from "@playwright/test";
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

/** Drops photo files on an element, as dragging them from the desktop does. */
async function dropPhotos(page: Page, target: Locator, files: Array<{ name: string; type: string; data: Buffer }>) {
  const transfer = await page.evaluateHandle((fs) => {
    const dt = new DataTransfer();
    for (const f of fs) dt.items.add(new File([new Uint8Array(f.data)], f.name, { type: f.type }));
    return dt;
  }, files.map((f) => ({ name: f.name, type: f.type, data: [...f.data] })));
  for (const type of ["dragenter", "dragover", "drop"]) await target.dispatchEvent(type, { dataTransfer: transfer });
}

const jpeg = (color: string) => sharp({ create: { width: 600, height: 800, channels: 3, background: color } }).jpeg().toBuffer();

test.describe("drag and drop photos", () => {
  test.skip(({ isMobile }) => isMobile, "dragging files is for a mouse");

  test("on Add family members, a photo dropped on a row becomes that person's photo", async ({ page }) => {
    await signIn(page);
    await page.goto("/people/new?add=child");
    const row = page.getByTestId("family-row").first();
    await expect(row.getByText("Or drag it here.")).toBeVisible();
    await dropPhotos(page, row.getByTestId("photo-drop-0"), [{ name: "kid.jpg", type: "image/jpeg", data: await jpeg("#a07050") }]);
    await expect(row.getByRole("button", { name: "Remove photo" })).toBeVisible();
    await expect(row.getByTestId("crop-0")).toBeVisible();
    // Something that isn't a photo is ignored, and a photo dropped outside a row never leaves the page.
    await page.getByRole("button", { name: "+ Add a grown-up" }).click();
    const second = page.getByTestId("family-row").nth(1);
    await dropPhotos(page, second.getByTestId("photo-drop-1"), [{ name: "notes.txt", type: "text/plain", data: Buffer.from("hello") }]);
    await expect(second.getByRole("button", { name: "Remove photo" })).toHaveCount(0);
    await dropPhotos(page, page.getByRole("heading", { level: 1 }), [{ name: "stray.jpg", type: "image/jpeg", data: await jpeg("#806040") }]);
    await expect(page).toHaveURL(/\/people\/new/);
  });

  test("on a character's photo page, dropped photos join the chosen photos", async ({ page }) => {
    await signIn(page);
    const name = unique("Dro");
    await page.goto("/children/new");
    await page.locator("input[name=firstName]").fill(name);
    await page.locator("input[name=age]").fill("5");
    await page.locator("input[value=he]").check();
    await page.getByRole("button", { name: "Next: add photos" }).click();
    await expect(page.getByRole("heading", { level: 1, name: `Photos of ${name}` })).toBeVisible();
    const drop = page.getByTestId("photo-drop");
    await expect(drop.getByText("Or drag them here.")).toBeVisible();
    await dropPhotos(page, drop, [
      { name: "one.jpg", type: "image/jpeg", data: await jpeg("#a07050") },
      { name: "two.jpg", type: "image/jpeg", data: await jpeg("#b08060") },
    ]);
    await expect(page.getByTestId("crop-photo")).toHaveCount(2);
  });
});
