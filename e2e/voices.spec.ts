import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

/** The admin's Reading voices page: make one voice, then the rest, play one at a time, and find them there after a reload. With no Google key each voice is a short tone. The rules are in tests/voice-samples.test.ts. */
const url = process.env.DATABASE_URL ?? /^DATABASE_URL=(.*)$/m.exec(fs.existsSync(".env.local") ? fs.readFileSync(".env.local", "utf8") : "")?.[1].trim().replace(/^"(.*)"$/, "$1");
const db = new PrismaClient({ datasourceUrl: url });
/** A story of its own for each project. No other spec publishes these. */
const STORIES: Record<string, string> = { desktop: "rescue-at-the-red-door", phone: "puddle-full-of-sky" };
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
  const list = page.getByTestId("voices");
  await expect(list.getByRole("button", { name: /^Make: / })).toHaveCount(4);
  await shot("voices-before");

  // Only the one that is wanted. Whoever pressed it is left on the same button, which now plays it.
  await page.getByTestId("make-vindemiatrix").click();
  await expect(page.getByTestId("play-vindemiatrix")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("play-vindemiatrix")).toBeFocused();
  await expect(page.getByTestId("voices-said")).toHaveText("Gentle (Vindemiatrix) is ready to play.");
  await expect(list.getByRole("button", { name: /^Make: / })).toHaveCount(3);
  await expect(page.getByTestId("make-voices")).toHaveText("Make all 3");

  // One that fails says so on its own row, and the others are still made.
  await page.route("**/api/voice-samples", (r) => (r.request().postDataJSON().voice === "gacrux" ? r.fulfill({ json: { ok: false, message: "This voice couldn't be made. Gemini speech request failed (HTTP 429): busy" } }) : r.continue()), { times: 4 });
  await page.getByTestId("make-voices").click();
  await expect(page.getByTestId("voice-gacrux")).toContainText("HTTP 429", { timeout: 30_000 });
  await expect(page.getByTestId("voices").getByRole("button", { name: /^Play: (Warm|Gentle|Friendly), / })).toHaveCount(3, { timeout: 30_000 });
  await expect(page.getByTestId("voices-said")).toHaveText("");
  await shot("voices-failed");
  await page.unroute("**/api/voice-samples");
  // With one left the button for all has gone, and the keyboard's place is kept.
  await expect(page.getByTestId("make-voices")).toHaveCount(0);
  await expect(page.getByTestId("voices-said")).toBeFocused();
  await page.getByTestId("make-gacrux").click();
  await expect(page.getByTestId("play-gacrux")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("voice-gacrux")).not.toContainText("HTTP 429");
  await expect(page.getByTestId("voices-said")).toHaveText("Mature (Gacrux) is ready to play.");

  // One more of Google's, from the fold.
  const more = page.getByTestId("more-voices");
  await expect(page.getByTestId("make-puck")).toBeHidden();
  const place = async () => (await more.boundingBox())!.y + (await page.evaluate(() => window.scrollY));
  const was = await place();
  await more.locator("summary").click();
  await expect(more.getByRole("button", { name: /^Make: / })).toHaveCount(26);
  // The stand-in voice can be ready before anyone looks, so this one waits until it has been seen being made.
  let seen = () => {};
  const held = new Promise<void>((done) => (seen = done));
  await page.route("**/api/voice-samples", async (r) => {
    await held;
    await r.continue();
  });
  await page.getByTestId("make-puck").click();
  await expect(page.getByTestId("voices-said")).toContainText("Making 1 voice.");
  expect(await place()).toBe(was);
  seen();
  await expect(page.getByTestId("play-puck")).toBeVisible({ timeout: 30_000 });
  // Nothing above the rows grew or shrank, and nobody was taken away from the button they pressed.
  expect(await place()).toBe(was);
  await expect(page.getByTestId("play-puck")).toBeFocused();
  await page.unroute("**/api/voice-samples");

  // Leaving and coming Back still has them.
  await page.getByTestId("back-to-admin").click();
  await expect(page.getByRole("heading", { level: 1, name: "Admin" })).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId("voices").getByRole("button", { name: /^Play: (Warm|Gentle|Friendly|Mature), / })).toHaveCount(4);
  await expect(page.getByTestId("make-voices")).toHaveCount(0);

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
  // The phone itself can pause it and start it again (a call, or headphones), and the button follows.
  const audio = page.locator("audio");
  await audio.evaluate((a: HTMLAudioElement) => (a.loop = true));
  await warm.click();
  await expect(warm).toHaveText("Stop");
  await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => a.currentTime > 0)).toBe(true);
  await audio.evaluate((a: HTMLAudioElement) => a.pause());
  await expect(warm).toHaveText("Play");
  await audio.evaluate((a: HTMLAudioElement) => a.play());
  await expect(warm).toHaveText("Stop");
  await warm.click();
  await expect(warm).toHaveText("Play");
  await audio.evaluate((a: HTMLAudioElement) => (a.loop = false));

  // A speed is tried here first, also on the voice that is playing, then saved for every book.
  const rate = () => audio.evaluate((a: HTMLAudioElement) => a.playbackRate);
  const speed = page.getByTestId("speed");
  const save = page.getByTestId("save-speed");
  const everyone = async () => ((await (await page.request.get(`/api/samples/${STORY}`)).json()) as { book: { voiceSpeed: number } }).book.voiceSpeed;
  const was1 = await everyone();
  await speed.selectOption("1.2");
  expect(await everyone()).toBe(was1);
  await audio.evaluate((a: HTMLAudioElement) => (a.loop = true));
  await warm.click();
  await expect(warm).toHaveText("Stop");
  expect(await rate()).toBe(1.2);
  await speed.selectOption("1.4");
  await expect.poll(rate).toBe(1.4);
  await expect(warm).toHaveText("Stop");
  await warm.click();
  await audio.evaluate((a: HTMLAudioElement) => (a.loop = false));
  await save.click();
  await expect(page.getByTestId("speed-said")).toHaveText("Saved. Every book is now read 40% faster.");
  expect(await everyone()).toBe(1.4);
  await shot("voices-speed");
  // Another admin saves another speed meanwhile: this page has it as soon as it hears from the site again.
  await db.siteState.update({ where: { key: "reading-speed" }, data: { value: "1.1" } });
  await page.getByTestId("make-kore").click();
  await expect(page.getByTestId("play-kore")).toBeVisible({ timeout: 30_000 });
  await expect(speed).toHaveValue("1.1");
  await expect(page.getByTestId("speed-said")).toBeEmpty();
  await speed.selectOption("1.4");
  await save.click();
  await expect(page.getByTestId("speed-said")).toHaveText("Saved. Every book is now read 40% faster.");
  await page.reload();
  await expect(speed).toHaveValue("1.4");
  await gentle.click();
  await expect(gentle).toHaveText("Stop");
  expect(await rate()).toBe(1.4);
  await expect(gentle).toHaveText("Play");
  await speed.selectOption("1");
  await save.click();
  await expect(page.getByTestId("speed-said")).toHaveText("Saved. Books are read as recorded.");
  expect(await everyone()).toBe(1);

  // A link that has run out says so, with a button, as the Home Screen app has no way to reload.
  await page.route("**/api/files/voice-samples/**", (r) => r.fulfill({ status: 403, body: "Link expired" }));
  await gentle.click();
  await expect(page.getByTestId("voice-vindemiatrix")).toContainText("This voice didn't play.");
  await expect(gentle).toHaveText("Play");
  await page.unroute("**/api/files/voice-samples/**");
  await page.getByTestId("voice-vindemiatrix").getByRole("button", { name: "Refresh" }).click();
  await expect(page.getByTestId("voice-vindemiatrix")).not.toContainText("didn't play");
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  await gentle.click();
  await expect(gentle).toHaveText("Stop");
  await expect(gentle).toHaveText("Play");

  for (const b of await page.getByTestId("voices").getByRole("button").all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  await page.reload();
  await expect(page.getByTestId("voices").getByRole("button", { name: /^Play: (Warm|Gentle|Friendly|Mature), / })).toHaveCount(4);
  await expect(page.getByTestId("make-voices")).toHaveCount(0);
  // The fold is open when something in it was made.
  await expect(page.getByTestId("play-puck")).toBeVisible();
  await shot("voices-made");
});
