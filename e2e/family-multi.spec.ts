import { expect, test, type Page } from "@playwright/test";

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

test.describe("adding several family members at once", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("Return on a phone keyboard moves to the next field and never saves the first person alone", async ({ page }) => {
    await signIn(page);
    const pet = unique("Rex");
    const mom = unique("Mom");
    const kid = unique("Kid");
    await page.goto("/people/new?add=pet");
    const rows = page.getByTestId("family-row");
    const first = rows.nth(0);
    // One tap says who the row is, and the name box opens for typing.
    await first.getByRole("button", { name: "Another pet" }).click();
    await expect(first.locator("input[name^=firstName_]")).toBeFocused();
    await first.locator("input[name^=firstName_]").fill(pet);
    await first.locator("input[name^=firstName_]").press("Enter");
    await expect(first.locator("input[name^=species_]")).toBeFocused();
    await first.locator("input[name^=species_]").fill("dog");
    // The pet row is now complete: Return used to save it right here, before anyone else was added.
    await first.locator("input[name^=species_]").press("Enter");
    await page.waitForTimeout(800);
    await expect(page.getByTestId("family-summary")).toHaveCount(0);
    await expect(rows).toHaveCount(1);

    await page.getByTestId("add-someone").click();
    const second = rows.nth(1);
    // Mom says the relationship and female in one tap.
    await second.getByRole("button", { name: "Mom" }).click();
    await second.locator("input[name^=firstName_]").fill(mom);
    await page.getByTestId("add-someone").click();
    const third = rows.nth(2);
    await third.getByRole("button", { name: "Boy" }).click();
    await third.locator("input[name^=firstName_]").fill(kid);
    await third.locator("input[name^=firstName_]").press("Enter");
    await expect(page.getByTestId("family-summary")).toHaveCount(0);
    await third.getByRole("button", { name: "4 years old" }).click();

    await page.getByTestId("save-family").click();
    const summary = page.getByTestId("family-summary");
    await expect(summary).toBeVisible({ timeout: 30_000 });
    for (const name of [pet, mom, kid]) await expect(summary.getByText(`${name}: saved with no photo.`)).toBeVisible();
  });

  test("a save that gets no answer keeps everything on the screen and says so", async ({ page }) => {
    await signIn(page);
    const pet = unique("Bo");
    await page.goto("/people/new?add=pet");
    const first = page.getByTestId("family-row").first();
    await first.getByRole("button", { name: "Cat" }).click();
    await first.locator("input[name^=firstName_]").fill(pet);
    // The save request is cut off on its way out, as a dropped phone connection would.
    await page.route("**/people/new**", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
    await page.getByTestId("save-family").click();
    await expect(page.getByRole("alert").filter({ hasText: "we can’t tell whether this saved" })).toBeVisible({ timeout: 15_000 });
    await expect(first.locator("input[name^=firstName_]")).toHaveValue(pet);
    await expect(first.getByTestId("who-chosen-0")).toHaveText("Cat");
  });
});
