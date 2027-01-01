import fs from "node:fs";
import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";

/**
 * What is pinned to the bottom of the screen stays there on an iPhone that goes on counting its keyboard after it
 * has closed (components/brand/pinned.ts). No such iPhone is at hand, so the page is given what Safari reports on
 * one: the visible part of the page is a keyboard shorter than the window and has slid down inside it. What the page
 * then does is measured; here, where nothing was too high, it ends up as much too low.
 */
const url = process.env.DATABASE_URL ?? /^DATABASE_URL=(.*)$/m.exec(fs.existsSync(".env.local") ? fs.readFileSync(".env.local", "utf8") : "")?.[1].trim().replace(/^"(.*)"$/, "$1");
const db = new PrismaClient({ datasourceUrl: url });
const me = () => db.user.findFirstOrThrow({ where: { ageConfirmedAt: { not: null }, email: { not: "samples@storystar.invalid" } }, orderBy: { createdAt: "asc" } });
test.afterAll(() => db.$disconnect());

const KEYBOARD = 282;
/** `down`: how far the visible part has slid (all of the keyboard scrolling down, none scrolling up). `by`: how much shorter it is. */
const keyboardCounted = (page: Page, down: number, by = KEYBOARD, scale = 1) =>
  page.evaluate(
    ([top, short, zoom]) => {
      const view = window.visualViewport!;
      const real = window.innerHeight;
      for (const [name, value] of Object.entries({ offsetTop: top, height: real - short, scale: zoom })) Object.defineProperty(view, name, { configurable: true, get: () => value });
      view.dispatchEvent(new Event("scroll"));
    },
    [down, by, scale] as const,
  );
const finger = (page: Page, on: boolean) =>
  page.evaluate((down) => {
    const e = new Event(down ? "touchstart" : "touchend", { bubbles: true });
    Object.defineProperty(e, "touches", { value: down ? [{}] : [] });
    document.body.dispatchEvent(e);
  }, on);
const drop = (page: Page) => page.evaluate(() => document.documentElement.style.getPropertyValue("--pin-drop"));

test("the bar that draws the pictures stays at the bottom of the screen after an iPhone's keyboard closes", async ({ page }) => {
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
  }
  const user = await me();
  await page.goto("/themes");
  const theme = await db.theme.findFirstOrThrow({ where: { isBuiltIn: true } });
  const about = { firstName: "Rosie", age: 5, pronouns: "she", favorites: { colors: ["green"], animals: ["ducks"], foods: ["pancakes"], activities: ["singing"] }, friends: ["Maya"] };
  const child = await db.childProfile.create({ data: { userId: user.id, ...about } });
  const book = await db.book.create({
    data: {
      userId: user.id,
      childId: child.id,
      themeId: theme.id,
      themeSnapshot: theme.config as object,
      childSnapshot: { id: child.id, ...about },
      style: "bold-comic",
      trimSize: "square-8.5",
      options: { length: 12, readingLevel: "4-6", style: "bold-comic", trimSize: "square-8.5", includePet: false, includeFriend: false },
      title: "Rosie and the Paper Kite",
      status: "story_review",
      pages: { create: Array.from({ length: 12 }, (_, i) => ({ index: i, kind: "story", storyNumber: i + 1, layout: "full-bleed", text: `Rosie ran up the hill with the kite, and the wind ran with her. That was page ${i + 1}.` })) },
    },
  });
  try {
    await page.goto(`/books/${book.id}`);
    await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
    const bar = page.locator(".ss-bottom-bar");
    await expect(page.getByTestId("approve-story")).toBeVisible();
    const bottom = () => bar.evaluate((el) => Math.round(el.getBoundingClientRect().bottom));
    const screen = await page.evaluate(() => window.innerHeight);

    // As it should be, on every part of the page.
    await page.evaluate(() => window.scrollTo(0, 500));
    await page.waitForTimeout(300);
    expect(await drop(page)).toBe("");
    expect(await bottom()).toBe(screen);

    // Zoomed in with two fingers: less of the page is seen, further down, and nothing is wrong.
    await keyboardCounted(page, Math.round(screen / 2), Math.round(screen / 2), 2);
    await page.waitForTimeout(300);
    expect(await drop(page)).toBe("");
    await keyboardCounted(page, 0, 0);

    // The keyboard is counted with nobody typing: the bar comes down by as much at once, even under a finger.
    await finger(page, true);
    await keyboardCounted(page, KEYBOARD);
    expect(await drop(page)).toBe(`${KEYBOARD}px`);
    expect(await bottom()).toBe(screen + KEYBOARD);
    await finger(page, false);
    // Scrolling back up, the iPhone puts it right by itself, bit by bit, and wrong again on the way down. Both are followed at once.
    await keyboardCounted(page, 90);
    expect(await drop(page)).toBe("90px");
    await keyboardCounted(page, 0);
    expect(await drop(page)).toBe("");
    await page.waitForTimeout(400);
    await keyboardCounted(page, 200);
    expect(await drop(page)).toBe("200px");
    await keyboardCounted(page, KEYBOARD);
    expect(await bottom()).toBe(screen + KEYBOARD);

    // At the end of the page the bar isn't pinned, so it stays below the pages, where it belongs.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    // Long enough for the last of the nudges, which move the page by a pixel and back.
    await page.waitForTimeout(900);
    const end = await bottom();
    await keyboardCounted(page, 0, 0);
    await expect.poll(() => drop(page)).toBe("");
    expect(await bottom()).toBe(end);

    // With the keyboard really up, things stay where the iPhone puts them: just above it.
    await page.evaluate(() => window.scrollTo(0, 500));
    await page.getByRole("button", { name: /^Edit/ }).first().click();
    const field = page.locator("ol textarea").first();
    await field.focus();
    await keyboardCounted(page, KEYBOARD);
    await page.waitForTimeout(400);
    expect(await drop(page)).toBe("");
    // A tap on the bar leaves the field first. Nothing may move then, or the button would be gone before the finger is lifted.
    const moved = await page.getByTestId("approve-story").evaluate((button) => {
      (button as HTMLElement).focus();
      window.visualViewport!.dispatchEvent(new Event("scroll"));
      return [document.activeElement === button, document.documentElement.style.getPropertyValue("--pin-drop")];
    });
    expect(moved).toEqual([true, ""]);
    // The iPhone goes on counting the keyboard, so the bar comes down once the keyboard has had time to close.
    await expect.poll(() => drop(page)).toBe(`${KEYBOARD}px`);
    // A list to choose from has no keyboard, so the bar stays down while one is open.
    await page.evaluate(() => {
      const list = document.body.appendChild(document.createElement("select"));
      list.style.position = "fixed";
      list.focus();
    });
    expect(await drop(page)).toBe(`${KEYBOARD}px`);
    await page.waitForTimeout(300);
    expect(await drop(page)).toBe(`${KEYBOARD}px`);

    // Back in the field the bar is put back. Then the field goes away with the keyboard up, as it does once a note is sent, and an iPhone says nothing.
    await field.focus();
    expect(await drop(page)).toBe("");
    await field.evaluate((el) => {
      window.addEventListener("focusout", (e) => e.stopImmediatePropagation(), { capture: true, once: true });
      el.remove();
    });
    await expect.poll(() => drop(page)).toBe(`${KEYBOARD}px`);
  } finally {
    await db.childProfile.delete({ where: { id: child.id } });
  }
});
