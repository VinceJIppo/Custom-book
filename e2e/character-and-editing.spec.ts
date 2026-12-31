import { expect, test } from "@playwright/test";
import sharp from "sharp";

test.describe.configure({ mode: "serial" });

async function onboard(page: import("@playwright/test").Page) {
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
  }
}

test("photo -> character options -> approve -> book -> edit one page", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "one run is enough for this flow");
  await onboard(page);
  // A name no earlier run on the shared test account has used (two letters gave only 100, and the home page finds the first).
  const name = `Wren${`${Date.now() % 10_000_000}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`;
  await page.goto("/children/new");
  await page.locator("input[name=firstName]").fill(name);
  await page.locator("input[name=age]").fill("5");
  await page.locator("input[value=she]").check();
  // Saving goes straight on to the photos.
  await page.getByRole("button", { name: "Next: add photos" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Photos of ${name}` })).toBeVisible();
  const photo = await sharp({ create: { width: 800, height: 1000, channels: 3, background: "#d8b894" } }).jpeg().toBuffer();
  await page.locator("input[name=photos]").setInputFiles({ name: "kid.jpg", mimeType: "image/jpeg", buffer: photo });
  await page.locator("input[name=consent]").check();
  await page.getByRole("button", { name: /Upload/ }).click();
  await expect(page.getByText("kid.jpg: added.")).toBeVisible();

  // Drawing starts on its own once there's a photo (no style to pick).
  await expect(page.getByTestId("drawing-started")).toBeVisible();
  await page.reload();
  await page.getByTestId("approve-0").click({ timeout: 30_000 });
  await page.getByText("Fix a detail").click({ timeout: 30_000 });
  await expect(page.getByTestId("bible-form")).toBeVisible();
  await expect(page.locator('img[alt="Uploaded photo"]')).toHaveCount(0); // originals deleted by default

  await page.getByRole("link", { name: new RegExp(`Make a book with ${name}`) }).click();
  await page.getByTestId("story-snow-house").click();
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  await page.getByTestId("no-additional-characters").check();
  await page.getByTestId("create-book").click();
  await expect(page.getByTestId("edit-pages")).toBeVisible({ timeout: 60_000 });

  await page.getByTestId("edit-pages").click();
  await page.getByTestId("edit-page-card").first().getByRole("link", { name: /Page 1/ }).click();
  await page.getByTestId("page-text").fill("A brand-new first line.");
  await page.getByRole("button", { name: "Save text" }).click();
  await expect(page.getByText("Text saved.")).toBeVisible();
  await page.getByTestId("art-note").fill("add a friendly owl");
  await page.getByTestId("art-edit").click();
  await expect(page.getByTestId("history").locator("li")).toHaveCount(2, { timeout: 30_000 });

  // Delete the character (after the confirm prompt); its pictures are erased.
  await page.goto("/");
  // Choosing someone goes straight to their character page.
  await page.getByRole("link", { name, exact: true }).first().click();
  page.once("dialog", (d) => d.accept());
  await page.getByTestId("approved-sheet").getByTestId("delete-character").click();
  await expect(page.getByText("Character deleted.")).toBeVisible();
  await expect(page.getByTestId("approved-sheet")).toHaveCount(0);
});

test("custom theme: protected names are refused, a description becomes an editable theme", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "one run is enough for this flow");
  await onboard(page);
  await page.goto("/themes/new");
  await page.getByTestId("theme-description").fill("Everything Spider-Man");
  await page.getByTestId("draft-theme").click();
  await expect(page.getByRole("alert").filter({ hasText: "trademarked" })).toBeVisible();
  await page.getByTestId("theme-description").fill("She loves trains, tunnels and the color red");
  await page.getByTestId("draft-theme").click();
  await expect(page.getByTestId("theme-editor")).toBeVisible();
  await page.locator("input[name=name]").fill("Red Rail Railway");
  await page.getByTestId("save-theme").click();
  // The local single user is the admin (the builder is admins only): the save says where the theme can be picked.
  await expect(page.getByRole("status").filter({ hasText: 'Theme saved. You can pick it in "All options (admin)" when you make a book for a child.' })).toBeVisible();
  // Back on Themes: the way back to the Admin hub, and the new theme under My themes.
  await page.getByRole("link", { name: "← Themes" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Themes", exact: true })).toBeVisible();
  await expect(page.getByTestId("back-to-admin")).toBeVisible();
  await expect(page.getByTestId("themes-intro")).toContainText("They don't appear in the parents' story list. Copies of the stories made for pets or grandparents can be edited but can't be used for a book yet.");
  await expect(page.getByText("Red Rail Railway").first()).toBeVisible();
});

test("custom theme: a copy keeps every character and color, and picking a story sets its voice and length", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "one run is enough for this flow");
  await onboard(page);
  await page.goto("/children/new");
  await page.locator("input[name=firstName]").fill(`Fern${`${Date.now() % 10_000_000}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`);
  await page.locator("input[name=age]").fill("5");
  await page.locator("input[value=she]").check();
  await page.getByRole("button", { name: "Next: add photos" }).click();
  await page.waitForURL(/\/children\/\w+\//);
  const childId = new URL(page.url()).pathname.split("/")[2];

  // All options: a story made for one voice opens in it, not in the usual rhyming voice.
  await page.goto(`/books/new?childId=${childId}&advanced=1`);
  const voice = (id: string) => page.getByTestId(`voice-${id}`).getByRole("radio");
  await page.getByTestId("theme-telling-the-moon").click();
  await expect(voice("big-hearted")).toBeChecked();
  await expect(page.locator("select[name=length]")).toHaveValue("20");
  // A 24-page story brings its own length, and a hand-picked voice stays until another story is picked.
  await page.getByTestId("theme-kettle-lane").click();
  await expect(page.locator("select[name=length]")).toHaveValue("24");
  await voice("quiet-wisdom").check();
  await page.getByTestId("starter-new").check();
  await expect(voice("quiet-wisdom")).toBeChecked();
  await page.getByTestId("theme-telling-the-moon").click();
  await expect(voice("big-hearted")).toBeChecked();
  await expect(page.locator("select[name=length]")).toHaveValue("20");
  // A theme with no voice of its own goes back to the usual one.
  await page.getByTestId("theme-dragon-knight").click();
  await expect(voice("rhyming-mischief")).toBeChecked();

  // A length picked by hand is for the story it was picked for: the next story brings its own.
  await page.locator("select[name=length]").selectOption("12");
  await page.getByTestId("theme-telling-the-moon").click();
  await expect(page.locator("select[name=length]")).toHaveValue("20");
  // A protected name is refused with a theme to try instead: trying it picks that theme's story too.
  await page.locator("textarea[name=instructions], input[name=instructions]").fill("Make it all about Spider-Man");
  await page.getByTestId("no-additional-characters").check();
  await page.getByTestId("create-book").click();
  await page.getByTestId("try-superhero-squad").click();
  await expect(page.getByTestId("theme-superhero-squad")).toBeChecked();
  await expect(page.getByTestId("starter-first-power")).toBeChecked();

  // A copy of a theme with six characters and five colors: all of them show, and all are kept.
  await page.goto("/themes");
  await page.locator("li, article, div").filter({ has: page.getByText("Pinecone Pond Campground", { exact: true }) }).last().getByRole("button", { name: /Duplicate/ }).click();
  await expect(page.getByTestId("theme-editor")).toBeVisible();
  const colors = page.locator("input[type=color]");
  await expect(colors).toHaveCount(5);
  const sixth = await page.locator("input[name=cast5name]").inputValue();
  expect(sixth).not.toBe("");
  // One more color, picked, and one taken away.
  await page.getByTestId("add-color").click();
  await expect(colors).toHaveCount(6);
  await expect(page.getByTestId("add-color")).toHaveCount(0);
  await colors.nth(5).fill("#123456");
  await page.getByRole("button", { name: "Remove palette color 1", exact: true }).click();
  await expect(colors).toHaveCount(5);
  const kept = await colors.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value.toUpperCase()));
  await page.getByTestId("save-theme").click();
  await expect(page.getByRole("status").filter({ hasText: "Theme saved" })).toBeVisible();
  await page.reload();
  expect(await colors.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value.toUpperCase()))).toEqual(kept);
  expect(kept[4]).toBe("#123456");
  await expect(page.locator("input[name=cast5name]")).toHaveValue(sixth);
});
