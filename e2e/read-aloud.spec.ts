import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";
import type { BookView, PageView } from "../lib/books/viewTypes";

/**
 * The Read button on a published sample book (components/flipbook/readAloud.ts): it plays the book's
 * recordings, here one-second tones, and falls back to the device's own voice. How recordings are made is in
 * tests/sample-reading.test.ts. SHOTS: a folder for screenshots, in both themes.
 */
const url = process.env.DATABASE_URL ?? /^DATABASE_URL=(.*)$/m.exec(fs.existsSync(".env.local") ? fs.readFileSync(".env.local", "utf8") : "")?.[1].trim().replace(/^"(.*)"$/, "$1");
const db = new PrismaClient({ datasourceUrl: url });
/** A story of its own for each project. No other spec publishes these. */
const STORIES: Record<string, string> = { desktop: "princess-in-the-plum-tree", phone: "monster-of-pinecone-pond" };
let STORY = "";

const picture = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="#9db4f0"/></svg>')}`;
const page = (number: number, over: Partial<PageView>): PageView => ({ number, side: number % 2 ? "recto" : "verso", layout: "fullBleed", pageId: `p${number}`, kind: "story", text: "", textZone: "top", imageUrl: null, imageStatus: "none", storyNumber: null, ...over });
const file = (n: number) => String(n).padStart(32, "0");
const view = (story: string): BookView => ({
  id: "sample-e2e-read",
  title: "Juno and the Plum Tree",
  childName: "Juno",
  starring: "Juno",
  coverLine: "starring Juno",
  themeName: "Garden",
  voiceLabel: "",
  style: "watercolor-storybook",
  status: "ready",
  trim: { id: "square-8.5", widthIn: 8.5, heightIn: 8.5 },
  palette: ["#2e4c9e", "#f3c6cd", "#7fa07c"],
  readingLevel: "4-6",
  cover: { imageUrl: picture, imageStatus: "ready", fit: "below-title" },
  backBlurb: "One tree and nine plums.",
  siteAddress: "storystar-books.com",
  pages: [
    page(1, { kind: "belongsTo", layout: "belongsTo", text: "Juno" }),
    page(2, { text: "Juno counted nine plums.", imageUrl: picture, imageStatus: "ready", storyNumber: 1 }),
    page(3, { text: "Then there were eight.", imageUrl: picture, imageStatus: "ready", storyNumber: 2 }),
    page(4, { text: "The blackbird looked away.", imageUrl: picture, imageStatus: "ready", storyNumber: 3 }),
  ],
  warnings: [],
  contentKey: "sample-e2e-read",
  voice: Object.fromEntries(["front", 1, 2, 3, 4, "back"].map((spot, i) => [spot, `/samples/${story}/voice/${file(i)}`])),
});

let before: Awaited<ReturnType<typeof db.sampleBook.findUnique>> = null;
test.beforeAll(async ({}, info) => {
  STORY = STORIES[info.project.name];
  before = await db.sampleBook.findFirst({ where: { storyId: STORY, NOT: { bookId: "e2e" } } });
  const data = { bookId: "e2e", title: "Juno and the Plum Tree", cover: "cover.webp", view: JSON.parse(JSON.stringify(view(STORY))), version: "me2e12345678", contentKey: "e2e" };
  await db.sampleBook.upsert({ where: { storyId: STORY }, create: { storyId: STORY, ...data }, update: data });
  const { getStorage } = await import("../lib/storage");
  const { MockSpeechProvider } = await import("../lib/providers/speech/mock");
  const { value } = await new MockSpeechProvider().speak({ text: "", voice: "Achird", style: "" });
  for (let i = 0; i < 6; i++) await getStorage().put(`samples/${STORY}/voice/${file(i)}`, value.data, value.mimeType);
});
test.afterAll(async () => {
  await db.sampleBook.deleteMany({ where: { storyId: STORY, bookId: "e2e" } });
  if (before) await db.sampleBook.create({ data: { ...before, view: before.view as object } });
  const { getStorage } = await import("../lib/storage");
  // Only its own: real recordings of the story cost money.
  for (let i = 0; i < 6; i++) await getStorage().delete(`samples/${STORY}/voice/${file(i)}`);
  await db.$disconnect();
});

/** Notes every sound that starts and everything the device's own voice is given to say. */
const listen = (p: Page) =>
  p.addInitScript(() => {
    const w = window as unknown as { __heard: string[]; __player: HTMLAudioElement };
    w.__heard = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLAudioElement) {
      w.__player = this;
      w.__heard.push(this.src.split("/").pop()!.replace(/^0+(?=\d)/, ""));
      return play.call(this);
    };
    window.speechSynthesis.speak = (u) => {
      // An empty one only opens the way for later (readAloud.ts).
      if (!u.text) return;
      w.__heard.push(u.text);
      setTimeout(() => u.dispatchEvent(new Event("end")), 300);
    };
  });
const heard = (p: Page) => p.evaluate(() => (window as unknown as { __heard: string[] }).__heard.splice(0));

test("Read plays the recording of what is on the screen, and the device's own voice when it can't", async ({ page }, info) => {
  await listen(page);
  await page.goto(`/examples/${STORY}`);
  const phone = info.project.name === "phone";
  const read = page.getByRole("button", { name: phone ? "Read" : "Read aloud", exact: true });
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  const next = page.getByRole("button", { name: "Next page" });
  const at = page.getByTestId("page-indicator");
  await expect(at).toHaveText(/^1 \/ \d+$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  if (process.env.SHOTS)
    for (const theme of ["daytime", "bedtime"]) {
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(process.env.SHOTS, `read-aloud-${info.project.name}-${theme}.png`), fullPage: true });
    }

  // The cover, then nothing more by itself.
  await read.click();
  await expect(stop).toBeVisible();
  await expect(read).toBeVisible({ timeout: 10_000 });
  expect(await heard(page)).toEqual(["0"]);

  // Two pages side by side are read one after the other.
  await next.click();
  await expect(at).toHaveText(/^2 \//);
  await next.click();
  await expect(at).toHaveText(phone ? /^3 \// : /^4 \//);
  await page.waitForTimeout(900);
  await read.click();
  await expect(read).toBeVisible({ timeout: 10_000 });
  expect(await heard(page)).toEqual(phone ? ["2"] : ["2", "3"]);

  // Stop is stop, also for a lock screen's play button.
  await read.click();
  await stop.click();
  await expect(read).toBeVisible();
  await page.waitForTimeout(1500);
  expect(await heard(page)).toEqual(["2"]);
  expect(await page.evaluate(() => (window as unknown as { __player: HTMLAudioElement }).__player.currentSrc && (window as unknown as { __player: HTMLAudioElement }).__player.getAttribute("src"))).toBeFalsy();

  // A call, or headphones taken out: the button follows.
  await read.click();
  await expect(stop).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __player: HTMLAudioElement }).__player.currentTime > 0)).toBe(true);
  await page.evaluate(() => (window as unknown as { __player: HTMLAudioElement }).__player.pause());
  await expect(read).toBeVisible();
  await heard(page);

  // An admin's reading speed (lib/books/readingSpeed.ts): each recording plays at it, with the voice as high as it was.
  const key = "reading-speed";
  const chosen = await db.siteState.findUnique({ where: { key } });
  await db.siteState.upsert({ where: { key }, create: { key, value: "1.3" }, update: { value: "1.3" } });
  const rates = () =>
    page.evaluate(() => {
      const a = (window as unknown as { __player: HTMLAudioElement }).__player;
      return [a.playbackRate, a.preservesPitch];
    });
  await page.reload();
  await expect(at).toHaveText(/^1 \//);
  await read.click();
  await expect(stop).toBeVisible();
  expect(await rates()).toEqual([1.3, true]);
  await expect(read).toBeVisible({ timeout: 10_000 });
  await next.click();
  await expect(at).toHaveText(/^2 \//);
  await next.click();
  await expect(at).toHaveText(phone ? /^3 \// : /^4 \//);
  await page.waitForTimeout(900);
  await read.click();
  await expect(read).toBeVisible({ timeout: 10_000 });
  expect(await rates()).toEqual([1.3, true]);
  expect(await heard(page)).toEqual(phone ? ["0", "2"] : ["0", "2", "3"]);
  await db.siteState.deleteMany({ where: { key } });
  if (chosen) await db.siteState.create({ data: { key, value: chosen.value } });

  // A recording that doesn't come: the device says the same words, once.
  await page.route("**/samples/*/voice/*", (r) => r.fulfill({ status: 404, body: "Not found" }));
  await page.reload();
  await expect(at).toHaveText(/^1 \//);
  await read.click();
  await expect(read).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(500);
  expect(await heard(page)).toEqual(["0", "Juno and the Plum Tree. starring Juno."]);

  // A book without recordings, as a customer's own: only the device's voice.
  await db.sampleBook.update({ where: { storyId: STORY }, data: { view: JSON.parse(JSON.stringify({ ...view(STORY), voice: undefined })) } });
  await page.unroute("**/samples/*/voice/*");
  await page.reload();
  await expect(at).toHaveText(/^1 \//);
  await read.click();
  await expect(stop).toBeVisible();
  await expect(read).toBeVisible({ timeout: 10_000 });
  expect(await heard(page)).toEqual(["Juno and the Plum Tree. starring Juno."]);
});
