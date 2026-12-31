import fs from "node:fs";
import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";
import type { BookProgress } from "../lib/books/progress";

/**
 * The list of steps while a book is made (components/ProgressSteps.tsx), on iPhone widths: the editor's step
 * is one line, also with its note beside it, and longer steps continue beside their mark. A finished book is
 * put back to being made in the database the server uses (as in gift.spec.ts), and the page is told its words
 * are being edited for as long as it asks. SHOTS: a folder for screenshots, in both themes.
 */
const url = process.env.DATABASE_URL ?? /^DATABASE_URL=(.*)$/m.exec(fs.existsSync(".env.local") ? fs.readFileSync(".env.local", "utf8") : "")?.[1].trim().replace(/^"(.*)"$/, "$1");
const db = new PrismaClient({ datasourceUrl: url });
test.afterAll(() => db.$disconnect());
const SHOTS = process.env.SHOTS;
const steps: BookProgress["steps"] = [
  { id: "outline", label: "Planning the story and how it begins", state: "done" },
  { id: "pages", label: "Writing every page", state: "done" },
  { id: "edit", label: "Our editor polishes it", state: "working", detail: "under a minute" },
  { id: "ready", label: "Ready for you to read", state: "waiting" },
];
const editing = { status: "generating", title: null, view: null, stamp: "e2e", progress: { steps, illustrations: { done: 0, failed: 0, total: 0 }, failedJobs: 0, costUsd: 0, percent: 60, phase: "story" } };

async function bookBeingMade(page: Page) {
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
  }
  await page.goto("/children/new");
  // Letters from the time: earlier runs' children stay in the local database.
  const name = `Pr${String(Date.now() % 1_000_000).replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`;
  await page.locator("input[name=firstName]").fill(name);
  await page.locator("input[name=age]").fill("5");
  await page.locator("input[value=she]").check();
  await page.getByRole("button", { name: "Next: add photos" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Photos of/ })).toBeVisible();
  await page.goto("/");
  await page.getByTestId("child-shelf").filter({ hasText: name }).getByRole("link", { name: "New book" }).click();
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  await page.getByTestId("no-additional-characters").check();
  await page.getByTestId("create-book").click();
  await expect(page.getByTestId("print-files")).toBeVisible({ timeout: 90_000 });
  const id = /\/books\/([^/?#]+)/.exec(page.url())![1];
  await db.book.update({ where: { id }, data: { status: "generating" } });
  await page.route("**/api/books/*/status**", (r) => r.fulfill({ json: editing }));
  await page.reload();
  return id;
}

test("each step's words stay beside their mark, and the editor's on one line on an iPhone", async ({ page }) => {
  test.setTimeout(150_000);
  const id = await bookBeingMade(page);
  const editor = page.getByTestId("step-edit");
  await expect(editor).toContainText("under a minute", { timeout: 30_000 });
  for (const width of [375, 390, 402, 430]) {
    await page.setViewportSize({ width, height: 850 });
    expect((await editor.boundingBox())!.height, `${width}px: one line`).toBeLessThan(30);
    for (const step of await page.locator('[data-testid^="step-"]').all()) {
      const [mark, words] = await step.evaluate((el) => [...el.children].map((c) => ({ right: c.getBoundingClientRect().right, left: c.getBoundingClientRect().left, top: c.getBoundingClientRect().top })));
      expect(words.left, `${width}px: beside its mark`).toBeGreaterThan(mark.right);
      expect(Math.abs(words.top - mark.top), `${width}px: level with its mark`).toBeLessThan(4);
    }
  }
  if (SHOTS) {
    await page.setViewportSize({ width: 402, height: 850 });
    for (const theme of ["daytime", "bedtime"]) {
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      await page.waitForTimeout(300);
      await page.getByTestId("progress").screenshot({ path: `${SHOTS}/steps-${theme}.png` });
    }
  }
  await db.book.update({ where: { id }, data: { status: "ready" } });
});
