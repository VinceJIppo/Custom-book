import fs from "node:fs";
import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";

/**
 * "Who else is in the story?" needs an answer before a book is made: someone, or "No additional characters"
 * (components/CastPicker.tsx). The family is written straight into the database the server uses, as in
 * time-zones.spec.ts. SHOTS: a folder for screenshots, in both themes.
 */
const setting = (name: string) =>
  process.env[name] ?? (new RegExp(`^${name}=(.*)$`, "m").exec(fs.existsSync(".env.local") ? fs.readFileSync(".env.local", "utf8") : "")?.[1].trim().replace(/^"(.*)"$/, "$1") || undefined);
const db = new PrismaClient({ datasourceUrl: setting("DATABASE_URL") });
const EMAIL = setting("SINGLE_USER_EMAIL") ?? "parent@storystar.local";
const SHOTS = process.env.SHOTS;
let MOM = "";
let childId = "";
let momId = "";

test.beforeAll(async ({}, info) => {
  // Letters from the time, and the worker: earlier runs' people stay in the local database.
  const tag = `${info.parallelIndex}${Date.now() % 1_000_000}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)]);
  MOM = `Mo${tag}`;
  // The local account (the server makes the same one on the first visit).
  const user = await db.user.upsert({ where: { email: EMAIL }, update: {}, create: { email: EMAIL, name: "Parent" } });
  const someone = { userId: user.id, favorites: { colors: [], animals: [], foods: [], activities: [] } };
  childId = (await db.childProfile.create({ data: { ...someone, firstName: `Th${tag}`, age: 5, pronouns: "he", petName: "Biscuit", petType: "dog", friends: ["Nico"] } })).id;
  momId = (await db.childProfile.create({ data: { ...someone, kind: "grownup", firstName: MOM, relationship: "Mom", look: "short brown hair", age: 0, pronouns: "she", friends: [] } })).id;
});
test.afterAll(async () => {
  await db.childProfile.deleteMany({ where: { id: momId } });
  await db.$disconnect();
});

const nobody = (page: Page) => page.getByTestId("no-additional-characters");
const mom = (page: Page) => page.getByTestId(`cast-${MOM}`);
/** The pet and best friend typed on the child's profile. */
const pet = (page: Page) => page.getByTestId("includePet");
const friend = (page: Page) => page.getByTestId("includeFriend");

async function newBook(page: Page) {
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
  }
  await page.goto(`/books/new?childId=${childId}`);
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  // The local account may hold a long list of people.
  const showAll = page.getByRole("button", { name: /^Show all \d+ people$/ });
  if (await showAll.isVisible()) await showAll.click();
}

/** Starts the book and gives back how it was asked for. When another book is still starting, the form asks to try again. */
async function made(page: Page) {
  for (let tries = 0; ; tries++) {
    await page.getByTestId("create-book").click();
    if (await page.waitForURL(/\/books\/(?!new)\w+/, { timeout: 30_000 }).then(() => true, () => false)) break;
    expect(tries).toBeLessThan(3);
  }
  const id = /\/books\/(\w+)/.exec(page.url())![1];
  return (await db.book.findUniqueOrThrow({ where: { id } })).options as { includePet: boolean; includeFriend: boolean; cast?: Array<{ profileId: string }> };
}

async function shoot(page: Page, name: string) {
  if (!SHOTS) return;
  for (const theme of ["daytime", "bedtime"]) {
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}-${test.info().project.name}.png` });
  }
  await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
}

test("a book needs an answer: someone, or no additional characters", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 390, height: 850 });
  await newBook(page);
  const problem = page.locator("#cast-missing");
  const posts: string[] = [];
  page.on("request", (r) => r.method() === "POST" && r.url().includes("/books/new") && posts.push(r.url()));

  await expect(page.getByText("Stories work better with at least one adult")).toBeVisible();
  await expect(problem).toHaveCount(0);

  // Without an answer nothing is sent: the question comes back into view and says what is missing.
  await page.getByTestId("create-book").click();
  await expect(problem).toHaveText('Please choose who else is in the story, or "No additional characters".');
  await expect(problem).toBeInViewport();
  await expect(page.getByRole("heading", { name: "Who else is in the story?" })).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shoot(page, "who-else-missing");
  expect(posts).toEqual([]);

  // One or the other, never both.
  await mom(page).check();
  await page.locator(`textarea[name="part_${momId}"]`).fill("Sings all the way home.");
  await page.getByLabel(MOM, { exact: true }).check();
  await pet(page).check();
  await expect(problem).toHaveCount(0);
  await shoot(page, "who-else-picked");
  await nobody(page).check();
  await expect(mom(page)).not.toBeChecked();
  await expect(pet(page)).not.toBeChecked();
  await expect(page.getByText("Who is the story mostly about?")).toHaveCount(0);
  // Unticked by mistake: the picks come back. Picking someone else unticks it too, and starts afresh.
  await nobody(page).uncheck();
  await expect(mom(page)).toBeChecked();
  await expect(page.locator(`textarea[name="part_${momId}"]`)).toHaveValue("Sings all the way home.");
  await expect(page.getByLabel(MOM, { exact: true })).toBeChecked();
  await expect(pet(page)).toBeChecked();
  await nobody(page).check();
  await friend(page).check();
  await expect(nobody(page)).not.toBeChecked();
  await expect(mom(page)).not.toBeChecked();
  await expect(pet(page)).not.toBeChecked();
  await friend(page).uncheck();
  await expect(problem).toBeVisible();
  await nobody(page).check();
  await nobody(page).scrollIntoViewIfNeeded();
  await shoot(page, "who-else-nobody");

  expect(await made(page)).toMatchObject({ includePet: false, includeFriend: false, cast: [] });
});

test("the pet on the child's profile is answer enough, and only who was picked is in the book", async ({ page }) => {
  test.setTimeout(240_000);
  await newBook(page);
  await pet(page).check();
  expect(await made(page)).toMatchObject({ includePet: true, includeFriend: false, cast: [] });
});
