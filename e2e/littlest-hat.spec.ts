import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { FAMILY_EXTRAS_LIVE } from "../lib/features";

/**
 * The Littlest Hat on a phone, in both themes: a story whose words are kept as they were approved, with pages
 * the family can fill with dreams of their own, and that can't be told without a grown-up.
 */
test.use({ viewport: { width: 390, height: 844 } });

const unique = (prefix: string) => `${prefix}${`${Date.now() % 100000}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`;
const photo = (color: string) => sharp({ create: { width: 800, height: 1000, channels: 3, background: color } }).jpeg().toBuffer();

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

async function expectNoSideScroll(page: Page) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll, "page is wider than the window").toBeLessThanOrEqual(width);
}

/** Pictures for a person to look at: SHOTS=<folder> npm run test:e2e -- littlest-hat. */
const shot = async (page: Page, name: string, testId?: string) => {
  if (!process.env.SHOTS) return;
  if (testId) await page.getByTestId(testId).evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 24));
  await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: false });
};

for (const theme of ["daytime", "bedtime"] as const) {
  test(`${theme}: a family's own dreams for a newborn, and the words as they were approved`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
    test.skip(!FAMILY_EXTRAS_LIVE, "newborns are switched off in lib/features.ts");
    test.setTimeout(180_000);
    await onboard(page, theme);
    const [baby, mom, dad] = [unique("Rosie"), unique("Jess"), unique("Sam")];

    // The baby, and the two people who bring her home.
    await page.goto("/children/new");
    await page.locator("input[name=firstName]").fill(baby);
    await page.getByLabel(/This is a newborn baby/).check();
    await page.getByLabel("A little fuzz").check();
    await page.getByLabel("Hair color").selectOption("light-brown");
    await page.getByLabel("Eye color").selectOption("blue-gray");
    await page.getByRole("radiogroup", { name: "Skin tone" }).getByRole("radio", { name: "Light olive" }).check();
    await page.locator("input[value=she]").check();
    await page.getByRole("button", { name: "Next: draw the baby" }).click();
    await page.getByTestId("approve-0").click({ timeout: 60_000 });
    await expect(page.getByTestId("approved-sheet")).toBeVisible();
    const childId = /\/children\/([^/?]+)/.exec(page.url())![1];

    await page.goto("/people/new");
    const rows = page.getByTestId("family-row");
    for (const [i, who, name, color] of [[0, "Mom", mom, "#c9a27e"], [1, "Dad", dad, "#a07050"]] as const) {
      if (i) await page.getByTestId("add-someone").click();
      await rows.nth(i).getByRole("button", { name: who, exact: true }).click();
      await rows.nth(i).locator("input[name^=firstName_]").fill(name);
      await rows.nth(i).locator("input[type=file]").setInputFiles({ name: `${who}.jpg`, mimeType: "image/jpeg", buffer: await photo(color) });
      await expect(rows.nth(i).getByRole("button", { name: "Remove photo" })).toBeVisible();
    }
    await page.getByLabel("These are photos of me, or this person has given me permission to upload them.").check();
    await page.locator("form .ss-btn--primary").first().click();
    await expect(page).toHaveURL(/\?people=/, { timeout: 60_000 });

    // The story, among the newborn ones.
    await page.goto(`/books/new?childId=${childId}`);
    const card = page.getByTestId("story-littlest-hat");
    await expect(card).toContainText("The Littlest Hat");
    await expect(page.getByTestId("dreams")).toHaveCount(0);
    await expect(page.getByTestId("no-additional-characters")).toBeVisible();
    await card.locator("label").click();
    await expectNoSideScroll(page);
    await shot(page, `${theme}-1-card`, "story-littlest-hat");

    // It needs a grown-up: "No additional characters" goes away, and the button waits for one.
    await expect(page.getByTestId("grown-up-advice")).toContainText("This story needs a grown-up.");
    await expect(page.getByTestId("no-additional-characters")).toHaveCount(0);
    await expect(page.getByTestId("create-book")).toBeDisabled();
    await expect(page.getByTestId("cast-needed")).toContainText("choose a grown-up for the story");
    // A long family is folded after six (every run adds people to the same account).
    const showAll = page.getByRole("button", { name: /^Show all \d+ people$/ });
    if (await showAll.isVisible()) await showAll.click();
    await page.getByTestId(`cast-${mom}`).check();
    await page.getByTestId(`cast-${dad}`).check();
    await expect(page.getByTestId("create-book")).toBeEnabled();
    await expect(page.locator("main .ss-btn--primary")).toHaveCount(1);
    await shot(page, `${theme}-2-family`, "grown-up-advice");

    // Dreams: tap an idea in and out, and type one.
    const dreams = page.getByTestId("dreams");
    await expect(dreams.getByRole("heading")).toContainText(`What do you dream about for baby ${baby}?`);
    await dreams.getByRole("button", { name: "A firefighter" }).click();
    await dreams.getByRole("button", { name: "Someone kind" }).click();
    await expect(page.getByTestId("dream-2")).toHaveValue("Someone kind");
    await dreams.getByRole("button", { name: "Someone kind" }).click();
    await expect(page.getByTestId("dream-2")).toHaveValue("");
    await page.getByTestId("dream-2").fill("An astronaut");
    await expect(page.getByTestId("dream-count")).toHaveText("2 of up to 6 added");
    await expect(dreams.getByRole("button", { name: "A firefighter" })).toHaveAttribute("aria-pressed", "true");
    // Return goes on to the next box and never starts the book, and looking at another story keeps what was typed.
    await page.getByTestId("dream-2").press("Enter");
    await expect(page.getByTestId("dream-3")).toBeFocused();
    await page.getByTestId("dream-6").press("Enter");
    await expect(page).toHaveURL(/\/books\/new/);
    await page.getByTestId("story-welcome-little-one").locator("label").click();
    await expect(dreams).toHaveCount(0);
    await card.locator("label").click();
    await expect(page.getByTestId("dream-2")).toHaveValue("An astronaut");
    await expectNoSideScroll(page);
    await shot(page, `${theme}-3-dreams`, "dreams");

    await page.getByTestId("create-book").click();
    await expect(page).toHaveURL(/\/books\/(?!new)/, { timeout: 60_000 });
    // The finished book: its approved title and words, the family's names, and the one new page.
    await expect(page.getByRole("heading", { name: `${baby} and the Littlest Hat` }).first()).toBeVisible({ timeout: 120_000 });
    await expect(page.locator("body")).toContainText("the duck was walking", { timeout: 120_000 });
    // Twenty story pages, as in every other book: 26 printed pages, with one patterned page before the last.
    await expect(page.locator("body")).toContainText("26 printed pages");
    await shot(page, `${theme}-4-book`);
  });
}
