import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { FAMILY_EXTRAS_LIVE } from "../lib/features";

/** Newborns and pets wait behind their switch: while it is off, only the grown-up page is on the site. */
const SWITCHED_OFF = "newborns and pets are switched off in lib/features.ts";

// A phone-sized window in both themes. The desktop project runs it once at 390 by 844.
test.use({ viewport: { width: 390, height: 844 } });

async function onboard(page: Page, theme: "daytime" | "bedtime") {
  // The reader's saved theme choice (BRAND.md section 5), set before any page loads.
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

const photo = (color: string) => sharp({ create: { width: 800, height: 1000, channels: 3, background: color } }).jpeg().toBuffer();

for (const theme of ["daytime", "bedtime"] as const) {
  test.describe(`${theme} at phone width`, () => {
    test.beforeEach(({}, info) => {
      test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
    });

    test("a newborn is described instead of photographed, drawn and approved", async ({ page }) => {
      test.skip(!FAMILY_EXTRAS_LIVE, SWITCHED_OFF);
      test.setTimeout(150_000);
      await onboard(page, theme);
      const name = unique("Rosie");
      await page.goto("/children/new");
      await page.locator("input[name=firstName]").fill(name);
      await expect(page.locator("input[name=age]")).toBeVisible();

      // Ticking the box takes the age away and asks how the baby looks instead.
      await page.getByLabel(/This is a newborn baby/).check();
      await expect(page.locator("input[name=age]")).toHaveCount(0);
      await expect(page.getByText("How the baby looks")).toBeVisible();
      await page.getByLabel("A little fuzz").check();
      await page.getByLabel("Hair color").selectOption("light-brown");
      await page.getByLabel("Eye color").selectOption("blue-gray");
      await page.getByLabel("Skin tone").selectOption("light-olive");
      await page.locator("input[name=babyDetails]").fill("Chubby cheeks and a dimple");
      await page.locator("input[value=she]").check();
      await expectNoSideScroll(page);
      await page.getByRole("button", { name: "Next: draw the baby" }).click();

      // The drawing starts straight away: no photos to add.
      await expect(page.getByRole("heading", { level: 1, name: `Drawing ${name}` })).toBeVisible();
      await expect(page.getByTestId("photo-upload")).toHaveCount(0);
      await expect(page.getByText("A little fuzz, light brown")).toBeVisible();
      await expectNoSideScroll(page);

      // The placeholder drawing appears (the page refreshes itself while it is drawn), then is used.
      await expect(page.getByTestId("approve-0")).toBeVisible({ timeout: 60_000 });
      await expect(page.locator(`img[alt="${name}'s new character"]`)).toBeVisible();
      await expectNoSideScroll(page);
      await page.getByTestId("approve-0").click();
      await expect(page.getByText("Character approved!")).toBeVisible();
      await expect(page.getByTestId("approved-sheet")).toBeVisible();

      // A baby's details have no glasses to fix.
      await page.getByText("Fix a detail: hair, eyes, sleepsuit and more").click({ timeout: 30_000 });
      await expect(page.getByTestId("bible-form")).toBeVisible();
      await expect(page.getByTestId("bible-form").getByText("Glasses", { exact: true })).toHaveCount(0);
      await expectNoSideScroll(page);
    });

    test("a grown-up, a pet, a brother and a newborn sister are added on one screen", async ({ page }) => {
      test.skip(!FAMILY_EXTRAS_LIVE, SWITCHED_OFF);
      test.setTimeout(150_000);
      await onboard(page, theme);
      const gran = unique("Gran");
      const pet = unique("Biscuit");
      const brother = unique("Oli");
      const sister = unique("Mila");

      // Both buttons in Family & friends open the same screen.
      await expect(page.getByTestId("grownups").getByRole("link", { name: "Add a pet" })).toHaveAttribute("href", "/people/new?add=pet");
      await page.getByTestId("grownups").getByRole("link", { name: "Add a grown-up" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Add family members" })).toBeVisible();
      await expect(page.locator(".ss-btn--primary")).toHaveCount(1);

      const rows = page.getByTestId("family-row");
      const first = rows.nth(0);
      // One tap says she is Grandma (and female); the name box is next.
      await first.getByRole("button", { name: "Grandma" }).click();
      await expect(first.locator("input[name^=firstName_]")).toBeFocused();
      await first.locator("input[name^=firstName_]").fill(gran);
      await first.locator("input[type=file]").setInputFiles({ name: "gran.jpg", mimeType: "image/jpeg", buffer: await photo("#c9a27e") });
      await expect(first.getByRole("button", { name: "Remove photo" })).toBeVisible();
      // Each row's photo can be cropped right here, as on the photo upload, without losing what was typed.
      await first.getByTestId("crop-0").click();
      await expect(first.getByTestId("photo-cropper")).toBeVisible();
      await expect(page.locator(".ss-btn--primary")).toHaveCount(1);
      await first.getByTestId("use-crop").click();
      await expect(first.getByTestId("photo-cropper")).toHaveCount(0);
      await expect(first.getByTestId("crop-0")).toHaveText("Re-crop");
      await expect(first.locator("input[name^=firstName_]")).toHaveValue(gran);
      // A grown-up's photo needs the permission box; it shows only now.
      await page.getByLabel("These are photos of me, or this person has given me permission to upload them.").check();

      await page.getByTestId("add-someone").click();
      await expect(rows).toHaveCount(2);
      const second = rows.nth(1);
      await second.getByRole("button", { name: "Another pet" }).click();
      await second.locator("input[name^=firstName_]").fill(pet);
      await second.locator("input[name^=species_]").fill("beagle");
      await second.locator("input[type=file]").setInputFiles({ name: "biscuit.jpg", mimeType: "image/jpeg", buffer: await photo("#b08850") });
      await expect(second.getByRole("button", { name: "Remove photo" })).toBeVisible();

      // A brother with a photo, and a newborn sister described instead of photographed.
      await page.getByTestId("add-someone").click();
      await expect(rows).toHaveCount(3);
      const third = rows.nth(2);
      // Switching a row to someone else and back never carries an age into another field.
      await third.getByRole("button", { name: "Boy" }).click();
      await third.getByRole("button", { name: "7 years old" }).click();
      await third.getByRole("button", { name: "Change who family member 3 is" }).click();
      await third.getByRole("button", { name: "Someone else" }).click();
      await expect(third.locator("input[name^=relationship_]")).toHaveValue("");
      await expect(third.locator("input[name^=age_]")).toHaveCount(0);
      await third.getByRole("button", { name: "Change who family member 3 is" }).click();
      await third.getByRole("button", { name: "Boy" }).click();
      await third.locator("input[name^=firstName_]").fill(brother);
      await third.getByRole("button", { name: "3 years old" }).click();
      await expect(third.getByRole("button", { name: "3 years old" })).toHaveAttribute("aria-pressed", "true");
      await third.locator("input[type=file]").setInputFiles({ name: "oli.jpg", mimeType: "image/jpeg", buffer: await photo("#a07050") });
      await expect(third.getByRole("button", { name: "Remove photo" })).toBeVisible();
      await page.getByTestId("add-someone").click();
      const fourth = rows.nth(3);
      await fourth.getByRole("button", { name: "Newborn baby" }).click();
      await fourth.locator("input[name^=firstName_]").fill(sister);
      await fourth.getByLabel("Girl", { exact: true }).check();
      // A newborn has no age and no photo: she is drawn from how she looks.
      await expect(fourth.getByRole("button", { name: "3 years old" })).toHaveCount(0);
      await expect(fourth.locator("input[type=file]")).toHaveCount(0);
      await fourth.getByLabel("A little fuzz", { exact: true }).check();
      await fourth.getByLabel("Family member 4: hair color").selectOption("dark-brown");
      await fourth.getByLabel("Family member 4: eye color").selectOption("brown");
      await fourth.getByLabel("Family member 4: skin tone").selectOption("light-olive");

      // With a child's photo too, the box asks again in words for both: the earlier tick doesn't count for them.
      const both = page.getByLabel("I am this child\u2019s parent or legal guardian, or I have permission from their parent or legal guardian to upload their photos. The grown-ups in these photos are me or have given me permission to upload them.");
      await expect(both).not.toBeChecked();
      await both.check();
      await expectNoSideScroll(page);
      await page.getByRole("button", { name: "Save family members" }).click();

      // The same screen now says what happened to each one, and seeing the drawings is the main button.
      const summary = page.getByTestId("family-summary");
      await expect(summary).toBeVisible({ timeout: 60_000 });
      await expect(summary.getByText(`Drawing ${gran} now.`)).toBeVisible();
      await expect(summary.getByText(`Drawing ${pet} now.`)).toBeVisible();
      await expect(summary.getByText(`Drawing ${brother} now.`)).toBeVisible();
      await expect(summary.getByText(`Drawing ${sister} now.`)).toBeVisible();
      await expect(summary.getByRole("link", { name: `See ${gran}’s page` })).toHaveAttribute("href", /^\/children\/\w+\/character$/);
      await expect(page.locator(".ss-btn--primary")).toHaveCount(1);
      await expectNoSideScroll(page);
      await page.getByTestId("see-drawings").click();

      // All four drawings on one page, ticked, used with one tap.
      await expect(page.getByRole("heading", { level: 1, name: "Your new characters" })).toBeVisible();
      await expect(page.getByTestId("use-all")).toHaveText("Use these 4", { timeout: 90_000 });
      await expect(page.getByTestId("ready-draft")).toHaveCount(4);
      await expect(page.locator(".ss-btn--primary")).toHaveCount(1);
      await expectNoSideScroll(page);
      await page.getByTestId("use-all").click();
      await expect(page.getByRole("heading", { level: 1, name: "Your family is ready" })).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("family-portraits").getByRole("listitem")).toHaveCount(4);
      await expect(page.locator(".ss-btn--primary")).toHaveCount(1);
      await expectNoSideScroll(page);
      await page.getByRole("link", { name: "← My books and characters" }).click();

      // Home again, with both of them in Family & friends (the shared test account's home page is long, so it may take a while).
      await expect(page).toHaveURL(/\/$/, { timeout: 20_000 });
      const family = page.getByTestId("grownups");
      await expect(family.getByRole("link", { name: new RegExp(`${gran}\\s+Grandma`) })).toBeVisible();
      await expect(family.getByRole("link", { name: new RegExp(`${pet}\\s+beagle`) })).toBeVisible();
      // The brother and the baby are with the children.
      for (const name of [brother, sister]) await expect(page.getByTestId("child-shelf").filter({ hasText: name })).toHaveCount(1);
      await expectNoSideScroll(page);
    });

    test("while switched off, Family & friends adds children and grown-ups only, with no newborn box", async ({ page }) => {
      test.skip(FAMILY_EXTRAS_LIVE, "switched on: the tests above cover newborns and pets");
      await onboard(page, theme);
      await expect(page.getByTestId("grownups").getByRole("link", { name: "Add a pet" })).toHaveCount(0);
      await page.getByTestId("grownups").getByRole("link", { name: "Add a grown-up" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Add family members" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Dog" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Newborn baby" })).toHaveCount(0);
      await page.getByTestId("add-someone").click();
      await expect(page.getByRole("button", { name: "Girl" })).toHaveCount(2);
      await expect(page.locator(".ss-btn--primary")).toHaveCount(1);
      await expectNoSideScroll(page);
      // A link made for pets still opens the grown-up form.
      await page.goto("/people/new?add=pet");
      await expect(page.getByRole("heading", { level: 1, name: "Add family members" })).toBeVisible();
      await expect(page.locator("input[name^=relationship_]")).toHaveCount(1);
      await expect(page.locator("input[name^=species_]")).toHaveCount(0);
      await page.goto("/children/new");
      await expect(page.locator("input[name=firstName]")).toBeVisible();
      await expect(page.getByLabel(/This is a newborn baby/)).toHaveCount(0);
      await expectNoSideScroll(page);
    });
  });
}
