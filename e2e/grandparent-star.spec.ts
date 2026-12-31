import { expect, test, type Page } from "@playwright/test";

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

async function expectNoSideScroll(page: Page) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll, "page is wider than the window").toBeLessThanOrEqual(width);
}

/** A unique, letters-only name for this run. */
const unique = (prefix: string) => `${prefix}${`${Date.now() % 100000}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`;

for (const theme of ["daytime", "bedtime"] as const) {
  test(`${theme}: grandparents star in their own book with all their grandkids`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
    test.setTimeout(300_000);
    await onboard(page, theme);
    const gma = unique("Lin");
    const gpa = unique("Jo");
    const kids = [unique("Av"), unique("Be"), unique("Cle")];

    // Grandma, Grandpa and three grandkids, added on one screen.
    await page.goto("/people/new");
    const rows = page.getByTestId("family-row");
    await rows.nth(0).getByRole("button", { name: "Grandma" }).click();
    await rows.nth(0).locator("input[name^=firstName_]").fill(gma);
    await page.getByTestId("add-someone").click();
    await rows.nth(1).getByRole("button", { name: "Grandpa" }).click();
    await rows.nth(1).locator("input[name^=firstName_]").fill(gpa);
    for (const [i, kid] of kids.entries()) {
      await page.getByTestId("add-someone").click();
      const row = rows.nth(2 + i);
      await row.getByRole("button", { name: i === 1 ? "Boy" : "Girl" }).click();
      await row.locator("input[name^=firstName_]").fill(kid);
      await row.getByRole("button", { name: `${3 + i * 2} years old` }).click();
    }
    await page.getByTestId("save-family").click();
    await expect(page.getByTestId("family-summary")).toBeVisible({ timeout: 30_000 });

    // The start page offers grandparents their own story, by what the grandkids call them.
    await page.goto("/books/new");
    const stars = page.getByTestId("grandparent-stars");
    await expect(stars.getByRole("heading", { level: 2, name: "Or a grandparent in their own story" })).toBeVisible();
    await expectNoSideScroll(page);
    await stars.getByRole("link", { name: `Grandma ${gma}`, exact: true }).click();

    // Only the stories made for grandparents, with room for the whole family and no "mostly about".
    await expect(page.getByRole("heading", { level: 1, name: `A new book starring Grandma ${gma}` })).toBeVisible();
    await expect(page.getByTestId("story-superpower-called-helping")).toBeVisible();
    await expect(page.getByTestId("story-snow-house")).toHaveCount(0);
    await expect(page.getByTestId("cast-count")).toHaveText("0 of up to 14 picked");
    await expect(page.getByTestId("pick-all-grandkids")).toBeVisible();
    await expect(page.getByText("Who is the story mostly about?")).toHaveCount(0);
    // Greyed out until somebody is picked, then the page's one persimmon button.
    await expect(page.getByTestId("create-book")).toBeDisabled();
    await expect(page.locator(".ss-btn--primary")).toHaveCount(0);
    for (const name of [gpa, ...kids]) await page.getByTestId(`cast-${name}`).check();
    await expect(page.getByTestId("create-book")).toBeEnabled();
    await expect(page.locator(".ss-btn--primary")).toHaveCount(1);
    await expect(page.getByTestId("cast-count")).toHaveText("4 of up to 14 picked");
    // A grandkid's part stays folded until asked for; the other grandparent's box is open.
    await expect(page.getByText(`Give ${kids[0]} a part`)).toBeVisible();
    await expectNoSideScroll(page);
    await page.getByTestId("create-book").click();

    // The book stars both grandparents, and the cover line names the whole family.
    await expect(page).toHaveURL(/\/books\/\w+$/, { timeout: 30_000 });
    // The address changes while the loading screen shows: wait for the book page itself first.
    await expect(page.getByTestId("book-title")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("progress")).toBeHidden({ timeout: 240_000 });
    await expect(page.getByText(`Grandma ${gma} and Grandpa ${gpa} and the whole family`).first()).toBeVisible();
    await expectNoSideScroll(page);

    // Home gives Grandma a shelf of her own, labeled by who she is to the children.
    await page.goto("/");
    const shelf = page.getByTestId("child-shelf").filter({ has: page.getByRole("heading", { level: 2, name: gma }) });
    await expect(shelf).toBeVisible();
    await expect(shelf.getByText("Grandma · 1 book")).toBeVisible();
    await expectNoSideScroll(page);
  });
}
