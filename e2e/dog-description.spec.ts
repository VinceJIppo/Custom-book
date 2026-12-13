import { expect, test, type Page } from "@playwright/test";
import { FAMILY_EXTRAS_LIVE } from "../lib/features";

/** Pets wait behind their switch: while it is off, the family screen has no Pet choice. */
const SWITCHED_OFF = "pets are switched off in lib/features.ts";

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
  }
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

/** Nothing on the page is wider than the phone (no sideways scroll). */
async function expectNoSideScroll(page: Page) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll, "page is wider than the window").toBeLessThanOrEqual(width);
}

/** A unique, letters-only name for this run. */
const unique = (prefix: string) => `${prefix}${`${Date.now() % 100000}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`;

/** The dog's description, filled in on the family screen (suffix "_1") or the pet form (no suffix). */
async function describeDog(page: Page, suffix = "") {
  await page.locator(`input[name=dogBreed${suffix}]`).fill("Terrier mix");
  await page.locator(`input[name=dogColors${suffix}]`).fill("Golden tan with a white chest");
  await page.locator(`input[name=dogSize${suffix}][value=small]`).check();
  await page.locator(`select[name=dogCoat${suffix}]`).selectOption("short-wiry");
  await page.locator(`select[name=dogEars${suffix}]`).selectOption("floppy");
  await page.locator(`input[name=dogMarkings${suffix}]`).fill("A white stripe down the nose");
  await page.locator(`select[name=dogTail${suffix}]`).selectOption("curled");
  await page.locator(`input[name=dogCollar${suffix}]`).fill("A red collar with a bone-shaped tag");
}

for (const theme of ["daytime", "bedtime"] as const) {
  test.describe(`${theme} at phone width`, () => {
    test.beforeEach(({}, info) => {
      test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
      test.skip(!FAMILY_EXTRAS_LIVE, SWITCHED_OFF);
    });

    test("a dog is described on the family screen instead of photographed, then drawn and approved", async ({ page }) => {
      test.setTimeout(150_000);
      await onboard(page, theme);
      const name = unique("Biscuit");
      await page.goto("/people/new?add=pet");
      const row = page.getByTestId("family-row").first();
      // The describe box only appears once the animal is a dog: Cat has none, Dog has it.
      await row.getByRole("button", { name: "Cat" }).click();
      await page.locator("input[name=firstName_1]").fill(name);
      await expect(page.getByTestId("describe-dog-0")).toHaveCount(0);
      await row.getByRole("button", { name: "Change" }).click();
      await row.getByRole("button", { name: "Dog" }).click();
      await expect(page.locator("input[name=firstName_1]")).toHaveValue(name);
      await page.getByTestId("describe-dog-0").check();
      // A photo can still go along, and it doesn't need to be perfect.
      await expect(page.getByText("Any photo of your dog helps, even a blurry one")).toBeVisible();
      await describeDog(page, "_1");
      await expectNoSideScroll(page);
      await page.getByTestId("save-family").click();

      await expect(page.getByTestId("family-summary")).toContainText(`Started drawing ${name}.`);
      await page.getByTestId("family-summary").getByRole("link", { name: `Open ${name}’s page` }).click();

      await expect(page.getByRole("heading", { level: 2, name: "1. Photos or a description" })).toBeVisible();
      await expect(page.getByTestId("dog-description")).toContainText(`How ${name} looks`);
      await expect(page.getByTestId("dog-description")).toContainText("Golden tan with a white chest");
      await expect(page.getByTestId("dog-description")).toContainText("Short and wiry");
      await expect(page.getByTestId("dog-description")).toContainText(`We draw ${name} from this description.`);
      await expect(page.getByTestId("approve-0")).toBeVisible({ timeout: 60_000 });
      await expectNoSideScroll(page);
      await page.getByTestId("approve-0").click();
      await expect(page.getByText("Character approved!")).toBeVisible();
      await expect(page.getByTestId("approved-sheet")).toBeVisible();
    });

    test("a dog added with nothing is described from its character page and drawn", async ({ page }) => {
      test.setTimeout(150_000);
      await onboard(page, theme);
      const name = unique("Rex");
      await page.goto("/people/new?add=pet");
      // Another kind of dog is typed: a beagle is a dog too.
      await page.getByTestId("family-row").first().getByRole("button", { name: "Another pet" }).click();
      await page.locator("input[name=firstName_1]").fill(name);
      await page.locator("input[name=species_1]").fill("Beagle");
      await page.getByTestId("save-family").click();
      await expect(page.getByTestId("family-summary")).toContainText(`${name}: saved with no photo.`);
      await page.getByTestId("family-summary").getByRole("link", { name: `Open ${name}’s page` }).click();

      // No photo and no description: the Draw button says what's missing, and describing is offered.
      await expect(page.getByTestId("dog-description")).toContainText(`No photo of ${name}? Describe ${name} instead`);
      await expect(page.getByText(`Add a photo or describe ${name}, then`)).toBeVisible();
      await expectNoSideScroll(page);
      await page.getByRole("link", { name: `Describe ${name}` }).click();

      await expect(page.getByRole("heading", { level: 1, name: `Describe ${name}` })).toBeVisible();
      await expect(page.getByTestId("describe-dog")).toBeChecked();
      await expect(page.locator("input[name=look]")).toHaveCount(0);
      await describeDog(page);
      await expectNoSideScroll(page);
      await page.getByTestId("save-pet").click();

      // Back on the character page, already drawing from the description.
      await expect(page.getByTestId("dog-description")).toContainText(`How ${name} looks`);
      await expect(page.getByTestId("approve-0")).toBeVisible({ timeout: 60_000 });
      await expectNoSideScroll(page);
    });
  });
}
