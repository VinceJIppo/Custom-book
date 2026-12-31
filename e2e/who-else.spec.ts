import fs from "node:fs";
import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";

/**
 * "Who else is in the story?" needs an answer before a book is made: someone, or "No additional characters"
 * (components/CastPicker.tsx). The family is written straight into the database the server uses, as in
 * time-zones.spec.ts. SHOTS: a folder for screenshots, in both themes.
 */
const setting = (name: string) =>
  process.env[name] ?? (new RegExp(`^${name}=(.*)$`, "m").exec(fs.existsSync(".env.local") ? fs.readFileSync(".env.local", "utf8") : "")?.[1].trim().replace(/^"(.*)"$/, "$1") || undefined);
const db = new PrismaClient({ datasourceUrl: setting("DATABASE_URL") });
// The files the server reads: the same folder.
process.env.STORAGE_LOCAL_DIR ??= setting("STORAGE_LOCAL_DIR") ?? ".data/storage";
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
  const create = page.getByTestId("create-book");
  const needed = page.getByTestId("cast-needed");
  const posts: string[] = [];
  page.on("request", (r) => r.method() === "POST" && r.url().includes("/books/new") && posts.push(r.url()));

  await expect(page.getByTestId("grown-up-advice")).toContainText("We recommend adding a grown-up.");
  await expect(page.locator("label", { has: mom(page) })).toContainText("Recommended");
  await expect(page.locator("label", { has: pet(page) })).not.toContainText("Recommended");

  // Without an answer the button is greyed out, and the words by it say why and lead back to the question.
  await expect(create).toBeDisabled();
  await expect(create).toHaveAccessibleDescription(/choose who else is in the story or tick "No additional characters"/);
  await create.click({ force: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await create.scrollIntoViewIfNeeded();
  await shoot(page, "who-else-greyed");
  await needed.getByRole("button").click();
  await expect(page.getByRole("heading", { name: "Who else is in the story?" })).toBeInViewport();
  await expect(page.getByRole("heading", { name: "Who else is in the story?" })).toBeFocused();
  // No extra step for the Back button.
  expect(new URL(page.url()).hash).toBe("");
  await shoot(page, "who-else-asked");
  expect(posts).toEqual([]);

  // One or the other, never both.
  await mom(page).check();
  await page.locator(`textarea[name="part_${momId}"]`).fill("Sings all the way home.");
  await page.getByRole("radio", { name: MOM, exact: true }).check();
  await pet(page).check();
  await expect(needed).toHaveCount(0);
  await expect(create).toBeEnabled();
  await shoot(page, "who-else-picked");
  await nobody(page).check();
  await expect(mom(page)).not.toBeChecked();
  await expect(pet(page)).not.toBeChecked();
  await expect(page.getByText("Who is the story mostly about?")).toHaveCount(0);
  // Unticked by mistake: the picks come back. Picking someone else unticks it too, and starts afresh.
  await nobody(page).uncheck();
  await expect(mom(page)).toBeChecked();
  await expect(page.locator(`textarea[name="part_${momId}"]`)).toHaveValue("Sings all the way home.");
  await expect(page.getByRole("radio", { name: MOM, exact: true })).toBeChecked();
  await expect(pet(page)).toBeChecked();
  await nobody(page).check();
  await friend(page).check();
  await expect(nobody(page)).not.toBeChecked();
  await expect(mom(page)).not.toBeChecked();
  await expect(pet(page)).not.toBeChecked();
  await friend(page).uncheck();
  await expect(create).toBeDisabled();
  await expect(needed).toBeVisible();
  await nobody(page).check();
  await nobody(page).scrollIntoViewIfNeeded();
  await shoot(page, "who-else-nobody");

  expect(await made(page)).toMatchObject({ includePet: false, includeFriend: false, cast: [] });
});

test("two people with the same name are told apart by their pictures", async ({ page }) => {
  const { getStorage, keys } = await import("../lib/storage");
  const { faceKeyFor } = await import("../lib/images/screen");
  const name = `Cody${MOM.slice(-3)}`;
  const { userId } = await db.childProfile.findUniqueOrThrow({ where: { id: childId } });
  const ids: string[] = [];
  try {
    for (const hair of ["#6b4429", "#d9a441", null, null]) {
      const dad = await db.childProfile.create({ data: { userId, kind: "grownup", firstName: name, relationship: "Dad", look: "glasses", age: 0, pronouns: "he", favorites: {}, friends: [] } });
      ids.push(dad.id);
      if (!hair) continue;
      const sheet = await db.characterSheet.create({ data: { childId: dad.id, style: "painted-whimsy", status: "approved", imageKeys: [], selectedIndex: 0 } });
      const key = keys.sheetImage(userId, dad.id, sheet.id, 0, "png");
      const face = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#fdfcf8"/><circle cx="128" cy="120" r="86" fill="${hair}"/><ellipse cx="128" cy="136" rx="68" ry="70" fill="#e8b48f"/><circle cx="104" cy="130" r="7" fill="#221"/><circle cx="152" cy="130" r="7" fill="#221"/><path d="M106 162q22 18 44 0" stroke="#221" stroke-width="5" fill="none"/></svg>`)).jpeg().toBuffer();
      await getStorage().put(key, face, "image/jpeg");
      await getStorage().put(faceKeyFor(key), face, "image/jpeg");
      await db.characterSheet.update({ where: { id: sheet.id }, data: { imageKeys: [key] } });
      await db.childProfile.update({ where: { id: dad.id }, data: { activeCharacterSheetId: sheet.id } });
    }
    await page.setViewportSize({ width: 390, height: 850 });
    await newBook(page);
    const row = (i: number) => page.locator("label", { has: page.locator(`input[name="cast"][value="${ids[i]}"]`) });
    const shown = async (i: number) => {
      const img = row(i).getByTestId("person-picture").locator("img");
      await img.scrollIntoViewIfNeeded();
      await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
      return img.getAttribute("src");
    };
    expect(await shown(0)).not.toBe(await shown(1));
    await expect(row(2).getByTestId("person-initial")).toHaveText("C");
    // Without a drawing, the color behind the initial is the same in the question under the list.
    const color = (l: ReturnType<typeof row>) => l.getByTestId("person-initial").locator("span").evaluate((el) => getComputedStyle(el).backgroundColor);
    const about = (i: number) => page.locator("label", { has: page.locator(`input[name="spotlightId"][value="${ids[i]}"]`) });
    for (const i of [2, 3]) {
      await row(i).getByRole("checkbox").check();
      expect(await color(about(i))).toBe(await color(row(i)));
    }
    expect(await color(row(2))).not.toBe(await color(row(3)));
    for (const i of [2, 3]) await row(i).getByRole("checkbox").uncheck();
    // On narrow phones the name stays whole: "Recommended" goes under it when they don't fit side by side.
    for (const width of [320, 360]) {
      await page.setViewportSize({ width, height: 850 });
      expect(await row(0).getByText(name, { exact: true }).evaluate((el) => el.getClientRects().length)).toBe(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.getByRole("heading", { name: "Who else is in the story?" }).evaluate((h) => h.scrollIntoView());
      await shoot(page, `same-name-${width}`);
    }
    await page.setViewportSize({ width: 390, height: 850 });
    // Choosing by the picture picks that one, and the question under the list shows it too.
    await row(1).getByTestId("person-picture").click();
    await expect(page.locator(`input[name="cast"][value="${ids[1]}"]`)).toBeChecked();
    await expect(page.locator(`input[name="cast"][value="${ids[0]}"]`)).not.toBeChecked();
    await expect(about(1).getByTestId("person-picture")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByRole("heading", { name: "Who else is in the story?" }).evaluate((h) => h.scrollIntoView());
    await shoot(page, "same-name");
    await page.getByText("Who is the story mostly about?").scrollIntoViewIfNeeded();
    await shoot(page, "same-name-about");

    // How much of a story is pretend is a place on a line, never stars.
    const scale = page.getByTestId("whimsy-meter").first();
    await expect(scale).toContainText(/Real life or make-believe: \w+/);
    await expect(scale.locator("svg")).toHaveCount(0);
    await page.getByRole("heading", { level: 1 }).evaluate((h) => h.scrollIntoView());
    await shoot(page, "story-cards");
    await page.goto("/books/new");
    await expect(page.getByRole("heading", { name: "Whose book is it?" })).toBeVisible();
    await shoot(page, "whose-book");
  } finally {
    await db.childProfile.deleteMany({ where: { id: { in: ids } } });
  }
});

test("the pet on the child's profile is answer enough, and only who was picked is in the book", async ({ page }) => {
  test.setTimeout(240_000);
  await newBook(page);
  await pet(page).check();
  expect(await made(page)).toMatchObject({ includePet: true, includeFriend: false, cast: [] });
});

test("going to add a grown-up keeps the story that was picked", async ({ page }) => {
  await newBook(page);
  const story = page.locator('input[name="starterId"]').nth(2);
  await story.check({ force: true });
  const id = await story.getAttribute("value");
  const back = new URL((await page.getByTestId("simple-book-form").getByRole("link", { name: "Add family members" }).getAttribute("href"))!, page.url()).searchParams.get("returnTo")!;
  await page.goto(back);
  await expect(page.locator(`input[name="starterId"][value="${id}"]`)).toBeChecked();
  await expect(page.getByTestId("create-book")).toBeDisabled();

  // Left and opened again by the browser: what is ticked is always what counts.
  await nobody(page).check();
  await page.locator('input[name="starterId"]').nth(1).check({ force: true });
  await expect(page.getByTestId("create-book")).toBeEnabled();
  await page.goto("/privacy");
  await page.goBack();
  await expect(page.getByTestId("simple-book-form")).toBeVisible();
  await expect(page.locator(`input[name="starterId"][value="${id}"]`)).toBeChecked();
  await expect(nobody(page)).not.toBeChecked();
  await expect(page.getByTestId("create-book")).toBeDisabled();
  await nobody(page).check();
  await expect(page.getByTestId("create-book")).toBeEnabled();
});
