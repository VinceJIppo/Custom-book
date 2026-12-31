import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

/** The admin's Story counts page: every account with its number of stories, a search, and which stories one had. The rules are in tests/story-counts.test.ts. */
const url = process.env.DATABASE_URL ?? /^DATABASE_URL=(.*)$/m.exec(fs.existsSync(".env.local") ? fs.readFileSync(".env.local", "utf8") : "")?.[1].trim().replace(/^"(.*)"$/, "$1");
const db = new PrismaClient({ datasourceUrl: url });
const added: string[] = [];
const themes: string[] = [];
test.afterAll(async () => {
  await db.user.deleteMany({ where: { id: { in: added } } });
  await db.theme.deleteMany({ where: { id: { in: themes } } });
  await db.$disconnect();
});

test("an admin sees how many stories each account had written, finds one and opens its list", async ({ page }, info) => {
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
  }
  const mark = `${info.project.name}${Date.now()}`;
  // Its own story, as the site's are only there once a page has asked for them.
  const theme = await db.theme.create({ data: { slug: mark, name: "The Pinecone Pond", config: {} } });
  themes.push(theme.id);
  const account = async (email: string, stories: string[], tester = false) => {
    const u = await db.user.create({ data: { email, ageConfirmedAt: new Date(), testerAt: tester ? new Date() : null } });
    added.push(u.id);
    const c = await db.childProfile.create({ data: { userId: u.id, firstName: "Theo", age: 5, pronouns: "he", favorites: {}, friends: [] } });
    for (const [i, title] of stories.entries()) {
      const b = await db.book.create({ data: { userId: u.id, childId: c.id, themeId: theme.id, themeSnapshot: {}, childSnapshot: {}, style: "bold-comic", trimSize: "square-8.5", options: {}, title, status: i ? "ready" : "story_review" } });
      await db.page.create({ data: { bookId: b.id, index: 0, kind: "story", storyNumber: 1, layout: "fullBleed", text: "Words", textZone: "bottom" } });
    }
    return u;
  };
  const many = await account(`grandma.with.a.rather.long.address.${mark}@example.com`, ["Theo and the Twisty Tree", "Theo and the Best Seat in the House", "Theo Before the Tide Comes Back"], true);
  await account(`dad.${mark}@example.com`, []);
  await db.user.update({ where: { id: many.id }, data: { storiesDeleted: 1 } });

  const noSideScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  const shot = async (name: string) => {
    if (!process.env.SHOTS) return;
    for (const theme of ["daytime", "bedtime"]) {
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(process.env.SHOTS, `${name}-${info.project.name}-${theme}.png`) });
    }
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "daytime"));
  };

  await page.goto("/admin");
  await page.getByTestId("admin-pages").getByRole("link", { name: "Story counts" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Story counts" })).toBeVisible();
  await expect(page.getByTestId("story-counts")).toContainText(many.email);
  expect(await noSideScroll()).toBe(true);
  await shot("story-counts");

  await page.getByLabel("Find by email").fill(mark);
  await page.getByRole("button", { name: "Find", exact: true }).click();
  const rows = page.getByTestId("story-counts").getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(page.getByTestId("story-total")).toHaveText(`2 accounts with "${mark}" in the email.`);
  await expect(rows.nth(0)).toContainText("4stories");
  await expect(rows.nth(1)).toContainText("0stories");
  await rows.nth(0).getByRole("link").click();
  await expect(page.getByTestId("story-count")).toHaveText("4 stories written");
  await expect(page.getByText("1 of them was in a book deleted since.")).toBeVisible();
  await expect(page.getByTestId("stories-of").getByRole("listitem")).toHaveCount(3);
  expect(await noSideScroll()).toBe(true);
  await shot("stories-of");

  await page.goto("/admin/users");
  await expect(page.getByTestId(`stories-${many.email}`)).toHaveText("4 stories written");
  await shot("users-stories");
});
