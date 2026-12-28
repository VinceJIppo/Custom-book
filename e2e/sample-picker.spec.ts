import fs from "node:fs";
import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";
import type { BookView, PageView } from "../lib/books/viewTypes";

/**
 * Reading a story's whole sample book while a book is being started (components/SampleReader.tsx): from its
 * card, over the form, without losing what was chosen there. The published sample is written straight into
 * the database the server uses, as in gift.spec.ts. SHOTS: a folder for screenshots, in both themes.
 */
const url = process.env.DATABASE_URL ?? /^DATABASE_URL=(.*)$/m.exec(fs.existsSync(".env.local") ? fs.readFileSync(".env.local", "utf8") : "")?.[1].trim().replace(/^"(.*)"$/, "$1");
const db = new PrismaClient({ datasourceUrl: url });
const STORY = "snow-house";
const NONE = "before-the-tide";
const SHOTS = process.env.SHOTS;

const picture = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="#9db4f0"/></svg>')}`;
const page = (number: number, over: Partial<PageView>): PageView => ({ number, side: number % 2 ? "recto" : "verso", layout: "fullBleed", pageId: `p${number}`, kind: "story", text: "", textZone: "top", imageUrl: null, imageStatus: "none", storyNumber: null, ...over });
const view: BookView = {
  id: `sample-${STORY}`,
  title: "Juno and the Snow House",
  childName: "Juno",
  starring: "Juno",
  coverLine: "starring Juno",
  themeName: "Snow",
  voiceLabel: "",
  style: "watercolor-storybook",
  status: "ready",
  trim: { id: "square-8.5", widthIn: 8.5, heightIn: 8.5 },
  palette: ["#2e4c9e", "#f3c6cd", "#7fa07c"],
  readingLevel: "4-6",
  cover: { imageUrl: picture, imageStatus: "ready", fit: "below-title" },
  backBlurb: "A small house of snow.",
  siteAddress: "storystar-books.com",
  pages: [
    page(1, { kind: "belongsTo", layout: "belongsTo", text: "Juno" }),
    page(2, { kind: "dedication", layout: "dedication", text: "For Juno" }),
    page(3, { kind: "title", layout: "title", text: "Juno and the Snow House" }),
    ...[4, 5, 6, 7].map((n) => page(n, { text: `Juno packed the snow, part ${n - 3}.`, imageUrl: picture, imageStatus: "ready", storyNumber: n - 3 })),
    page(8, { kind: "theEnd", layout: "theEnd" }),
  ],
  warnings: [],
  contentKey: `sample-${STORY}-e2e`,
};

/** Set aside while this file runs, if this database already has one. */
let before: Awaited<ReturnType<typeof db.sampleBook.findUnique>> = null;
test.beforeAll(async () => {
  before = await db.sampleBook.findUnique({ where: { storyId: STORY } });
  const data = { bookId: "e2e", title: view.title, cover: "cover.webp", view: JSON.parse(JSON.stringify(view)), version: "me2e12345678", contentKey: "e2e" };
  await db.sampleBook.upsert({ where: { storyId: STORY }, create: { storyId: STORY, ...data }, update: data });
});
test.afterAll(async () => {
  await db.sampleBook.deleteMany({ where: { storyId: STORY } });
  if (before) await db.sampleBook.create({ data: { ...before, view: before.view as object } });
  await db.$disconnect();
});

async function startABook(page: Page) {
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
  }
  await page.goto("/children/new");
  // Letters from the time: earlier runs' children stay in the local database.
  const name = `Sa${String(Date.now() % 1_000_000).replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`;
  await page.locator("input[name=firstName]").fill(name);
  await page.locator("input[name=age]").fill("5");
  await page.locator("input[value=she]").check();
  await page.getByRole("button", { name: "Next: add photos" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Photos of/ })).toBeVisible();
  await page.goto("/");
  await page.getByTestId("child-shelf").filter({ hasText: name }).getByRole("link", { name: "New book" }).click();
  await expect(page.getByTestId("simple-book-form")).toBeVisible();
  // The site remembers its list of samples for a minute.
  await expect(async () => {
    if (!(await page.getByTestId(`read-sample-${STORY}`).count())) await page.reload();
    await expect(page.getByTestId(`read-sample-${STORY}`)).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 80_000, intervals: [3_000] });
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  return name;
}

const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test("a parent reads a story's whole sample from its card, and nothing chosen is lost", async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const name = await startABook(page);
  const form = page.url();
  const reader = page.getByTestId("sample-reader");
  const button = page.getByTestId(`read-sample-${STORY}`);
  const shot = async (what: string, full: boolean) => {
    if (!SHOTS) return;
    const size = page.viewportSize()!;
    for (const theme of ["daytime", "bedtime"]) {
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${SHOTS}/${what}-${size.width}-${theme}.png`, fullPage: full });
    }
  };

  // Only the story with a published sample offers one.
  await expect(page.getByTestId(`read-sample-${NONE}`)).toHaveCount(0);
  await page.getByTestId(`story-${NONE}`).click();
  await expect(page.locator(`input[value=${NONE}]`)).toBeChecked();
  await page.getByText("Add a personal touch").click();
  await page.locator("input[name=dedication]").fill("For my snow fox");
  expect(await noSideScroll(page)).toBe(true);
  await shot("form", true);
  if (SHOTS) await page.getByTestId(`story-${STORY}`).screenshot({ path: `${SHOTS}/card-${page.viewportSize()!.width}.png` });

  // It opens over the form at the cover, and turns.
  await button.scrollIntoViewIfNeeded();
  // Where the page is at each press (Playwright may scroll it before one).
  await page.evaluate(() => document.addEventListener("click", () => (document.documentElement.dataset.pressedAt = String(window.scrollY)), true));
  await button.click();
  await expect(reader).toBeVisible();
  await expect(reader.getByTestId("sample-about")).toContainText(`starring Juno, a made-up child. Yours will star ${name}`);
  await expect(reader.getByTestId("page-indicator")).toHaveText(/^1 \/ \d+$/);
  await expect(reader.getByTestId("close-sample")).toBeInViewport();
  await expect(reader.getByTestId("pick-sample-story")).toBeInViewport();
  await expect(reader.getByRole("button", { name: "Next page" })).toBeInViewport();
  expect(await noSideScroll(page)).toBe(true);
  let pressedAt = await page.evaluate(() => Number(document.documentElement.dataset.pressedAt));
  expect(pressedAt).toBeGreaterThan(0);
  await shot("reader-cover", false);
  await reader.getByRole("button", { name: "Next page" }).click();
  await expect(reader.getByTestId("page-indicator")).not.toHaveText(/^1 \//);
  for (let i = 0; i < 4; i++) {
    await reader.getByRole("button", { name: "Next page" }).click();
    await page.waitForTimeout(900);
  }
  await shot("reader-page", false);

  // Each way of closing it leaves the form as it was.
  const pressed = async () => {
    await button.click();
    await expect(reader).toBeVisible();
    pressedAt = await page.evaluate(() => Number(document.documentElement.dataset.pressedAt));
  };
  const asItWas = async () => {
    await expect(reader).toHaveCount(0);
    expect(page.url()).toBe(form);
    await expect(page.locator(`input[value=${NONE}]`)).toBeChecked();
    await expect(page.locator("input[name=dedication]")).toHaveValue("For my snow fox");
    await expect(button).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(pressedAt);
  };
  await reader.getByTestId("close-sample").click();
  await asItWas();
  await pressed();
  await expect(reader.getByTestId("page-indicator")).toHaveText(/^1 \//);
  await page.keyboard.press("Escape");
  await asItWas();
  await pressed();
  await page.goBack();
  await asItWas();

  // Picking the story there picks it on the form.
  await button.click();
  await reader.getByTestId("pick-sample-story").click();
  await expect(reader).toHaveCount(0);
  await expect(page.locator(`input[value=${STORY}]`)).toBeChecked();
  await expect(page.locator("input[name=dedication]")).toHaveValue("For my snow fox");
  // The book is still made from here.
  await page.getByTestId("create-book").click();
  await page.waitForURL(/\/books\/(?!new)\w+/, { timeout: 60_000 });
  expect(errors).toEqual([]);
});

test("a sample that can't be reached says so and opens on another try", async ({ page }) => {
  test.setTimeout(240_000);
  await startABook(page);
  const reader = page.getByTestId("sample-reader");
  await page.route(`**/api/samples/${STORY}`, (r) => r.abort());
  await page.getByTestId(`read-sample-${STORY}`).click();
  await expect(reader.getByTestId("sample-problem")).toContainText("The sample didn't open.");
  await page.unroute(`**/api/samples/${STORY}`);
  await reader.getByRole("button", { name: "Try again" }).click();
  await expect(reader.getByTestId("page-indicator")).toHaveText(/^1 \//);
  await reader.getByTestId("close-sample").click();

  // The admin's form with every option offers it too.
  await page.getByRole("link", { name: "All options (admin)" }).click();
  await page.waitForURL(/advanced=1/);
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  for (const theme of await page.locator('[data-testid^="theme-"]').all()) {
    await theme.click();
    if (await page.getByTestId(`starter-${STORY}`).count()) break;
  }
  await page.getByTestId("starter-new").check();
  await page.getByTestId(`read-sample-${STORY}`).click();
  await expect(reader.getByTestId("page-indicator")).toHaveText(/^1 \//);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/advanced-reader.png` });
  await reader.getByTestId("pick-sample-story").click();
  await expect(reader).toHaveCount(0);
  await expect(page.getByTestId(`starter-${STORY}`)).toBeChecked();
  if (SHOTS) await page.getByTestId("starters").screenshot({ path: `${SHOTS}/advanced-starters.png` });
});
