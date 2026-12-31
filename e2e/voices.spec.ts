import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

/** The admin's Reading voices page: make the voices, play one at a time, and find them there after a reload. With no Google key each voice is a short tone. The rules are in tests/voice-samples.test.ts. */
const url = process.env.DATABASE_URL ?? /^DATABASE_URL=(.*)$/m.exec(fs.existsSync(".env.local") ? fs.readFileSync(".env.local", "utf8") : "")?.[1].trim().replace(/^"(.*)"$/, "$1");
const db = new PrismaClient({ datasourceUrl: url });
/** A story of its own for each project. No other spec publishes these. */
const STORIES: Record<string, string> = { desktop: "lumas-glow", phone: "before-the-tide" };
let before: Awaited<ReturnType<typeof db.sampleBook.findUnique>> = null;
let STORY = "";
const title = "Juno and the Glow at the Bottom of the Garden";

test.beforeAll(async ({}, info) => {
  STORY = STORIES[info.project.name];
  before = await db.sampleBook.findFirst({ where: { storyId: STORY, NOT: { bookId: "e2e" } } });
  // New words each time, so no earlier run's voices are there.
  const text = [`Juno saw a light by the shed, number ${Date.now()}.`, "It was small and green.\nIt was not a lamp.", "\u201cAre you lost?\u201d asked Juno. The light went out, then on again. That meant yes."];
  const pages = text.map((t, i) => ({ number: i + 1, side: "recto", layout: "fullBleed", pageId: `p${i}`, kind: "story", text: t, textZone: "top", imageUrl: null, imageStatus: "none", storyNumber: i + 1 }));
  const data = { bookId: "e2e", title, cover: "cover.webp", view: { title, pages }, version: "me2e12345678", contentKey: "e2e" };
  await db.sampleBook.upsert({ where: { storyId: STORY }, create: { storyId: STORY, ...data }, update: data });
});
test.afterAll(async () => {
  await db.sampleBook.deleteMany({ where: { storyId: STORY, bookId: "e2e" } });
  if (before) await db.sampleBook.create({ data: { ...before, view: before.view as object } });
  await db.$disconnect();
});

test("an admin makes the voices, plays one at a time, and finds them there later", async ({ page }, info) => {
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
  }
  const shot = async (name: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    if (!process.env.SHOTS) return;
    for (const theme of ["daytime", "bedtime"]) {
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(process.env.SHOTS, `${name}-${info.project.name}-${theme}.png`), fullPage: true });
    }
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "daytime"));
  };
  // The list of published samples is remembered for a minute.
  await expect(async () => {
    await page.goto(`/admin/voices?story=${STORY}`);
    await expect(page.getByTestId("voice-story")).toHaveValue(STORY, { timeout: 2000 });
  }).toPass({ timeout: 90_000 });
  await expect(page.getByRole("heading", { level: 1, name: "Reading voices" })).toBeVisible();
  await expect(page.getByTestId("voice-words")).toContainText(`${title}.`);
  await expect(page.getByText("Not made yet")).toHaveCount(4);
  await shot("voices-before");

  // One that fails says so on its own row, and the others are still made.
  await page.route("**/api/voice-samples", (r) => (r.request().postDataJSON().voice === "gacrux" ? r.fulfill({ json: { ok: false, message: "This voice couldn't be made. Gemini speech request failed (HTTP 429): busy" } }) : r.continue()), { times: 4 });
  await page.getByTestId("make-voices").click();
  await expect(page.getByTestId("voice-gacrux")).toContainText("HTTP 429", { timeout: 30_000 });
  await expect(page.getByTestId("voices").getByRole("button", { name: /^Play: (Warm|Gentle|Friendly)$/ })).toHaveCount(3, { timeout: 30_000 });
  await expect(page.getByTestId("voices-cost")).toContainText("this voice");
  await shot("voices-failed");
  await page.unroute("**/api/voice-samples");
  await page.getByTestId("make-voices").click();
  await expect(page.getByTestId("make-voices")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId("voice-gacrux")).not.toContainText("HTTP 429");

  // Playing one stops the other, and it goes back to Play when it ends.
  const warm = page.getByTestId("play-sulafat");
  const gentle = page.getByTestId("play-vindemiatrix");
  await warm.click();
  await expect(warm).toHaveText("Stop");
  await gentle.click();
  await expect(gentle).toHaveText("Stop");
  await expect(warm).toHaveText("Play");
  await expect.poll(() => page.locator("audio").evaluate((a: HTMLAudioElement) => a.ended)).toBe(true);
  await expect(gentle).toHaveText("Play");
  expect(await page.locator("audio").evaluate((a: HTMLAudioElement) => a.duration)).toBeCloseTo(1, 1);
  for (const b of await page.getByTestId("voices").getByRole("button").all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  await page.reload();
  await expect(page.getByTestId("voices").getByRole("button", { name: /^Play: (Warm|Gentle|Friendly|Mature)$/ })).toHaveCount(4);
  await expect(page.getByTestId("make-voices")).toHaveCount(0);
  await shot("voices-made");
});
