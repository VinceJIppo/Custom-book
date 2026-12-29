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
/** Each project has a story of its own, since they can run side by side on one database. No other spec publishes these. */
const STORIES: Record<string, string> = { desktop: "snow-house", phone: "last-hen-home" };
const NONE = "telling-the-moon";
let STORY = "";
const SHOTS = process.env.SHOTS;

const picture = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="#9db4f0"/></svg>')}`;
const page = (number: number, over: Partial<PageView>): PageView => ({ number, side: number % 2 ? "recto" : "verso", layout: "fullBleed", pageId: `p${number}`, kind: "story", text: "", textZone: "top", imageUrl: null, imageStatus: "none", storyNumber: null, ...over });
const view: BookView = {
  id: "sample-e2e",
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
  contentKey: "sample-e2e",
};

/** Set aside while this file runs, if this database already has one (not one a stopped run left behind). */
let before: Awaited<ReturnType<typeof db.sampleBook.findUnique>> = null;
test.beforeAll(async ({}, info) => {
  STORY = STORIES[info.project.name];
  before = await db.sampleBook.findFirst({ where: { storyId: STORY, NOT: { bookId: "e2e" } } });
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

/** The next step's heading has the focus, at the top of the screen (or as near as a short page lets it), and stays there. */
async function atStepTwo(page: Page) {
  const heading = page.getByRole("heading", { name: "Who else is in the story?" });
  await expect(heading).toBeFocused();
  await page.waitForTimeout(500);
  const at = await heading.evaluate((el) => ({ top: el.getBoundingClientRect().top, left: document.documentElement.scrollHeight - window.innerHeight - window.scrollY }));
  if (at.left > 1) expect(at.top).toBeCloseTo(24, -1);
  await expect(heading).toBeInViewport();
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

  // Only a story with a published sample offers one.
  await expect(page.getByTestId(`read-sample-${NONE}`)).toHaveCount((await db.sampleBook.count({ where: { storyId: NONE } })) ? 1 : 0);
  // Its words stay on one line on the narrowest phones.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 360, height: 740 });
  const lines = await button.evaluate((el) => {
    const words = document.createRange();
    words.selectNodeContents(el.firstChild!);
    return words.getClientRects().length;
  });
  expect(lines).toBe(1);
  await page.setViewportSize(size);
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
  // A reload, or pages opened after this one, put the visitor back where they were as usual.
  expect(await page.evaluate(() => history.scrollRestoration)).toBe("auto");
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
    await expect.poll(() => page.evaluate(() => history.scrollRestoration)).toBe("auto");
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

  // Picking the story there picks it on the form and goes on to step 2.
  await button.click();
  await reader.getByTestId("pick-sample-story").click();
  await expect(reader).toHaveCount(0);
  await expect(page.locator(`input[value=${STORY}]`)).toBeChecked();
  await atStepTwo(page);
  await expect(page.locator("input[name=dedication]")).toHaveValue("For my snow fox");
  // The book is still made from here, and no sample opens while it is being started: closing one would call it off.
  const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().includes("/books/new"));
  await page.route("**/books/new**", async (r) => {
    if (r.request().method() === "POST") await new Promise((done) => setTimeout(done, 1_500));
    await r.continue();
  });
  await page.getByTestId("no-additional-characters").check();
  await page.getByTestId("create-book").click();
  await sent;
  await expect(button).toHaveAttribute("aria-disabled", "true");
  await button.click({ force: true });
  await expect(reader).toHaveCount(0);
  await page.waitForURL(/\/books\/(?!new)\w+/, { timeout: 60_000 });
  expect(errors).toEqual([]);
});

test("the whole book fits a tablet and a phone held sideways", async ({ page }, info) => {
  test.setTimeout(240_000);
  await startABook(page);
  const reader = page.getByTestId("sample-reader");
  const next = reader.getByRole("button", { name: "Next page" });
  const sizes = info.project.name === "phone" ? [[740, 300], [667, 331]] : [[768, 1024], [1024, 768], [844, 340]];
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.getByTestId(`read-sample-${STORY}`).click();
    await expect(reader.getByTestId("page-indicator")).toHaveText(/^1 \//);
    const book = reader.getByTestId("flipbook").or(reader.getByTestId("phone-reader").locator(".ring-1").first());
    const tall = (await book.boundingBox())!.height;
    expect(tall, `${width}x${height}: a page is no taller than the screen`).toBeLessThanOrEqual(height);
    if (height < 500) expect(tall, `${width}x${height}: a page is big enough to read`).toBeGreaterThan(0.8 * height);
    if (SHOTS) await book.scrollIntoViewIfNeeded().then(() => page.screenshot({ path: `${SHOTS}/fits-${width}x${height}.png` }));
    // To the back cover, which sits in the middle of a wide screen: nothing slides sideways.
    const total = Number((await reader.getByTestId("page-indicator").textContent())!.split("/")[1]);
    for (let i = 0; i < total && (await next.isEnabled()); i++) {
      await next.click();
      await page.waitForTimeout(width < 768 ? 500 : 850);
      if ((await reader.getByTestId("page-indicator").textContent())!.startsWith(`${total} `)) break;
    }
    await expect(reader.getByTestId("page-indicator")).toHaveText(`${total} / ${total}`);
    await page.waitForTimeout(600);
    const slides = await reader.evaluate((el) => {
      const box = el.querySelector('[data-testid="sample-scroller"]')!;
      box.scrollLeft = 0;
      el.scrollLeft = 200;
      return [el.scrollLeft, getComputedStyle(box).overflowX];
    });
    expect(slides[0]).toBe(0);
    expect(["hidden", "clip"]).toContain(slides[1]);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/back-${width}x${height}.png` });
    await reader.getByTestId("close-sample").click();
    await expect(reader).toHaveCount(0);
  }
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
  await atStepTwo(page);
  if (SHOTS) await page.getByTestId("starters").screenshot({ path: `${SHOTS}/advanced-starters.png` });
});
