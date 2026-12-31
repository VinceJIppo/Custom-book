import { expect, test, type Page } from "@playwright/test";

// The story maker the whole way, with the offline writer: Themes, an idea, its cards, the outline, one
// change, the save, the theme editor and a test book. The local single-user account is an admin
// (lib/admin.ts). Every state of the screens is in tests/story-screens.test.ts; here they work together,
// with the worker writing in the background and the page drawing itself again when it is done.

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
}

/** A child to star in the test book. Letters only: names take no digits. */
async function addChild(page: Page) {
  const name = `Tale${`${Date.now() % 10_000_000}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`;
  await page.goto("/children/new");
  await page.locator("input[name=firstName]").fill(name);
  await page.locator("input[name=age]").fill("5");
  await page.locator("input[value=she]").check();
  await page.getByRole("button", { name: "Next: add photos" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Photos of/ })).toBeVisible();
  return name;
}

/** Each screen: its heading, its code running, one persimmon button, and nothing wider than the window. */
async function expectScreen(page: Page, h1: string | RegExp, theme: "daytime" | "bedtime") {
  await expect(page.getByRole("heading", { level: 1, name: h1 })).toBeVisible();
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expect(page.locator("main .ss-btn--primary")).toHaveCount(1);
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll, `${h1} is wider than the window`).toBeLessThanOrEqual(width);
}

for (const { name, theme, size } of [
  { name: "a wide screen", theme: "daytime", size: { width: 1280, height: 900 } },
  { name: "a phone in bedtime", theme: "bedtime", size: { width: 390, height: 844 } },
] as const) {
  test(`on ${name} an idea becomes a saved story and a test book`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
    test.setTimeout(300_000);
    page.setDefaultTimeout(45_000);
    await page.setViewportSize(size);
    await onboard(page, theme);
    const child = await addChild(page);

    await page.goto("/themes");
    await expectScreen(page, "Themes", theme);
    await page.getByRole("link", { name: "Create a story" }).click();

    // The idea. One the service refuses comes back with everything still in it.
    await expect(page).toHaveURL(/\/themes\/stories\/new$/);
    await expectScreen(page, "Create a story", theme);
    await page.getByTestId("story-idea").fill("A door");
    await page.getByTestId("voice-big-hearted").click();
    await page.getByTestId("feel-cozy").click();
    await page.getByRole("button", { name: "Show me three ideas" }).click();
    await expect(page.getByTestId("new-story").getByRole("alert")).toContainText("a little more");
    await expect(page.getByTestId("story-idea")).toHaveValue("A door");
    await expect(page.getByTestId("voice-big-hearted").getByRole("radio")).toBeChecked();
    await expect(page.getByTestId("feel-cozy").getByRole("radio")).toBeChecked();
    // Its own words each time: the same idea sent again would open the story already on its way.
    await page.getByTestId("story-idea").fill(`A child called nobody yet finds a tiny door at the bottom of the garden, on day ${Date.now()}.`);
    await page.getByRole("button", { name: "Show me three ideas" }).click();

    // The cards come by themselves.
    await expect(page).toHaveURL(/\/themes\/stories\/(?!new$)\w+$/, { timeout: 60_000 });
    const story = page.url();
    await expect(page.getByTestId("idea-card")).toHaveCount(3, { timeout: 90_000 });
    await expectScreen(page, "Pick an idea", theme);
    await page.getByRole("button", { name: "Write this outline" }).click();
    await expect(page.getByTestId("pick-idea").getByRole("alert")).toHaveText("Pick one of the ideas first.");
    const card = page.getByTestId("idea-card").nth(1);
    const title = (await card.locator(".ss-book__title").textContent())!;
    await card.click();
    await expect(card.getByRole("radio")).toBeChecked();
    await page.getByRole("button", { name: "Write this outline" }).click();

    // The outline: 20 pages, with Theo and Mama standing in.
    await expect(page.getByTestId("story-outline")).toBeVisible({ timeout: 90_000 });
    await expectScreen(page, title, theme);
    await expect(page.getByTestId("page-by-page").getByRole("listitem")).toHaveCount(20);
    await expect(page.getByTestId("page-1")).toContainText("Theo and Mama");

    // One change to one page. The outline can be read while it is made, and the new line says so.
    await page.getByTestId("change-note").fill("On page 9 make the hen a very polite goat");
    await page.getByRole("button", { name: "Make this change" }).click();
    await expect(page.getByTestId("what-changed")).toBeVisible({ timeout: 90_000 });
    await expect(page.getByTestId("what-changed")).toContainText("On page 9 make the hen a very polite goat");
    await expect(page.getByTestId("page-9")).toContainText("New");
    await expect(page.getByTestId("page-9")).toContainText("a very polite goat");
    await expect(page.getByTestId("page-10")).not.toContainText("New");
    await expect(page.getByTestId("change-note")).toHaveValue("");
    await expect(page.getByTestId("ask-for-changes")).toContainText("2 of 3 changes left");
    await expectScreen(page, title, theme);

    // The first outline is still there to open.
    await page.getByTestId("versions").getByRole("link", { name: "First outline" }).click();
    await expect(page.getByTestId("earlier-version")).toBeVisible();
    await expect(page.getByTestId("page-9")).not.toContainText("goat");
    await expectScreen(page, title, theme);
    await page.getByRole("link", { name: "Open the newest" }).click();
    await expect(page.getByTestId("page-9")).toContainText("goat");

    // Saved, it opens in the theme editor, with the change in its page plan.
    await page.getByRole("button", { name: "Save this story" }).click();
    await expect(page).toHaveURL(/\/themes\/\w+\?saved=1$/, { timeout: 60_000 });
    await expectScreen(page, title, theme);
    await expect(page.locator("textarea[name=planPages]")).toHaveValue(/9\. .*a very polite goat/);

    // The list and the story both say it is saved.
    await page.goto("/themes");
    await expect(page.getByTestId("stories-in-progress").locator(`a[href="${new URL(story).pathname}"]`)).toContainText("Saved as a theme");
    await page.getByTestId("stories-in-progress").locator(`a[href="${new URL(story).pathname}"]`).click();
    await expect(page.getByTestId("story-saved")).toBeVisible();
    await expectScreen(page, title, theme);

    // On to the editor and its test book, in the parents' own form with only this story in it.
    await page.getByRole("link", { name: "Edit the story" }).click();
    await expect(page.getByTestId("theme-editor")).toBeVisible();
    await page.getByTestId("make-test-book").click();
    await expect(page.getByRole("heading", { level: 1, name: "Whose book is it?" })).toBeVisible();
    await page.getByRole("link", { name: child, exact: true }).click();
    // The button waits for "Who else is in the story?".
    await page.getByTestId("no-additional-characters").check();
    await expectScreen(page, `A test book for ${child}`, theme);
    await expect(page.getByRole("radiogroup", { name: "Story" }).getByRole("radio")).toHaveCount(1);
    await expect(page.getByTestId("simple-book-form")).toContainText(title);
    await page.getByTestId("create-book").click();
    await expect(page).toHaveURL(/\/books\/\w+$/, { timeout: 60_000 });

    // Deleting asks first. The theme and its book stay.
    await page.goto(story);
    await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Yes, delete it" })).toBeHidden();
    await page.getByTestId("delete-story").getByText("Delete this story").click();
    await page.getByRole("button", { name: "Yes, delete it" }).click();
    await expect(page).toHaveURL(/\/themes\?deleted=story$/, { timeout: 60_000 });
    await expect(page.getByRole("status").filter({ hasText: "Story deleted." })).toBeVisible();
    await expect(page.locator(`a[href="${new URL(story).pathname}"]`)).toHaveCount(0);
  });
}
