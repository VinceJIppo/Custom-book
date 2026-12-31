import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";

/** An admin's own voice on Reading voices: two real recordings of Chromium's pretend microphone, the copy, playing it, and deleting it. With no Google key the copy is a short tone. The rules are in tests/own-voice.test.ts. */
test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });

const url = process.env.DATABASE_URL ?? /^DATABASE_URL=(.*)$/m.exec(fs.existsSync(".env.local") ? fs.readFileSync(".env.local", "utf8") : "")?.[1].trim().replace(/^"(.*)"$/, "$1");
const db = new PrismaClient({ datasourceUrl: url });
/** A story of its own for each project. No other spec publishes these. */
const STORIES: Record<string, string> = { desktop: "little-plant-big-school", phone: "long-way-home" };
let before: Awaited<ReturnType<typeof db.sampleBook.findUnique>> = null;
let STORY = "";
const title = "Juno and the Glow at the Bottom of the Garden";

test.beforeAll(async ({}, info) => {
  STORY = STORIES[info.project.name];
  before = await db.sampleBook.findFirst({ where: { storyId: STORY, NOT: { bookId: "e2e" } } });
  const text = [`Juno saw a light by the shed, number ${Date.now()}.`, "It was small and green. It was not a lamp, and it was not a star that had come down to look at the beans.", "\u201cAre you lost?\u201d asked Juno. The light went out, then on again. That meant yes. So Juno took the big torch and the small dog, and they all went to look."];
  const pages = text.map((t, i) => ({ number: i + 1, side: "recto", layout: "fullBleed", pageId: `p${i}`, kind: "story", text: t, textZone: "top", imageUrl: null, imageStatus: "none", storyNumber: i + 1 }));
  const data = { bookId: "e2e", title, cover: "cover.webp", view: { title, pages }, version: "me2e12345678", contentKey: "e2e" };
  await db.sampleBook.upsert({ where: { storyId: STORY }, create: { storyId: STORY, ...data }, update: data });
});
test.afterAll(async () => {
  await db.sampleBook.deleteMany({ where: { storyId: STORY, bookId: "e2e" } });
  if (before) await db.sampleBook.create({ data: { ...before, view: before.view as object } });
  await db.$disconnect();
});

const record = async (page: Page, take: "talk" | "consent", seconds: number) => {
  await page.getByTestId(`record-${take}`).click();
  await expect(page.getByTestId(`seconds-${take}`)).toContainText(`Recording, ${seconds} of`, { timeout: (seconds + 8) * 1000 });
  await page.getByTestId(`stop-${take}`).click();
};

test("an admin records their voice, hears it read the story, and deletes it", async ({ page }, info) => {
  test.setTimeout(150_000);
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
  // One left by a run that was stopped.
  await page.request.delete("/api/own-voice");
  // The list of published samples is remembered for a minute.
  await expect(async () => {
    await page.goto(`/admin/voices?story=${STORY}`);
    await expect(page.getByTestId("voice-story")).toHaveValue(STORY, { timeout: 2000 });
  }).toPass({ timeout: 90_000 });
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  const card = page.getByTestId("your-voice");
  await page.getByTestId("voice-yours-none").getByRole("link", { name: "Add it" }).click();
  await expect(card).toBeInViewport();
  await expect(page.getByTestId("make-my-voice")).toBeDisabled();

  // The microphone is refused, then slow to start, then as usual.
  await page.evaluate(() => {
    const devices = navigator.mediaDevices;
    const real = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async () => {
      devices.getUserMedia = async (c) => {
        devices.getUserMedia = real;
        await new Promise((r) => setTimeout(r, 1500));
        return real(c);
      };
      throw new DOMException("", "NotAllowedError");
    };
  });
  await page.getByTestId("record-talk").click();
  await expect(page.getByTestId("take-talk")).toContainText("The microphone is off for this site.");
  // Nobody is told it records before it does.
  await page.getByTestId("record-talk").click();
  await expect(page.getByTestId("seconds-talk")).toHaveText("Starting the microphone...");
  await expect(page.getByTestId("stop-talk")).toBeDisabled();
  await expect(page.getByTestId("seconds-talk")).toContainText("Recording, 2 of", { timeout: 15_000 });
  // Too short says how short.
  await page.getByTestId("stop-talk").click();
  await expect(page.getByTestId("take-talk")).toContainText("Record at least 10.");
  await expect(page.getByTestId("take-talk")).not.toContainText("microphone is off");

  await record(page, "talk", 11);
  await expect(page.getByTestId("seconds-talk")).toHaveText(/^1[12] seconds$/);
  await expect(page.getByTestId("make-my-voice")).toBeDisabled();
  // One recording at a time.
  await page.getByTestId("record-consent").click();
  await expect(page.getByTestId("record-talk")).toBeDisabled();
  await expect(page.getByTestId("seconds-consent")).toContainText("Recording, 4 of", { timeout: 15_000 });
  await shot("own-voice-recording");
  await page.getByTestId("stop-consent").click();
  await expect(page.getByTestId("seconds-consent")).toHaveText(/^\d+ seconds$/);

  // Each can be heard before it is sent.
  const heard = page.getByTestId("play-talk");
  await heard.click();
  await expect(heard).toHaveText("Stop");
  await expect.poll(() => page.locator("audio").evaluate((a: HTMLAudioElement) => a.currentTime > 0)).toBe(true);
  await shot("own-voice-recorded");

  // What Google says is wrong is shown, and the recordings are still there to send again.
  let sent: { talk: string; consent: string } | undefined;
  await page.route("**/api/own-voice", (r) => ((sent = r.request().postDataJSON()), r.fulfill({ json: { ok: false, message: "Your voice couldn't be made. Google answered (HTTP 400): the two voices are different" } })), { times: 1 });
  await page.getByTestId("make-my-voice").click();
  await expect(card).toContainText("the two voices are different");
  await expect(heard).toHaveText("Play");
  const talk = Buffer.from(sent!.talk, "base64");
  // One channel, 24,000 samples a second, 16 bits each.
  expect([talk.toString("latin1", 0, 4), talk.readUInt16LE(22), talk.readUInt32LE(24), talk.readUInt16LE(34)]).toEqual(["RIFF", 1, 24_000, 16]);
  expect((talk.length - 44) / 48_000).toBeGreaterThan(10);
  await shot("own-voice-refused");
  // One that may still finish comes with a way to reload, which the Home Screen app has none of.
  await page.route("**/api/own-voice", (r) => r.fulfill({ json: { ok: false, message: "This is taking longer than usual. It may still finish, so reload the page in a minute to check before you try again." } }), { times: 1 });
  await page.getByTestId("make-my-voice").click();
  await expect(card.getByRole("button", { name: "Refresh" })).toBeVisible();

  await page.getByTestId("make-my-voice").click();
  const play = page.getByTestId("play-yours");
  await expect(play).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("your-voice-said")).toHaveText("Your voice is ready. Press Play beside it in the list.");
  await expect(page.getByTestId("your-voice-said")).toBeInViewport();
  await expect(page.getByTestId("make-my-voice")).toHaveCount(0);
  await expect(page.getByTestId("voice-yours")).toContainText("Copied from your recordings");
  await play.click();
  await expect(play).toHaveText("Stop");
  await expect(play).toHaveText("Play");
  await page.reload();
  await expect(play).toBeVisible();
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  await shot("own-voice-made");
  for (const b of await card.getByRole("button").all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  // Deleting asks first.
  page.once("dialog", (d) => d.dismiss());
  await page.getByTestId("delete-my-voice").click();
  await expect(play).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await page.getByTestId("delete-my-voice").click();
  await expect(page.getByTestId("your-voice-said")).toHaveText("Your voice was deleted.");
  await expect(page.getByTestId("your-voice-said")).toBeInViewport();
  await expect(page.getByTestId("voice-yours-none")).toBeVisible();
  await expect(play).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("voice-yours-none")).toBeVisible();
});
