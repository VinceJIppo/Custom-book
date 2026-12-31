import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";
import { photosAsText } from "./photosAsText";

/**
 * Feedback from testers: the button on every page, a question on an order, and the admin's page. The rules are in
 * tests/feedback.test.ts. The local account is a tester and the admin here, and stops testing at the end, so
 * other specs see the site as everyone does.
 */
const url = process.env.DATABASE_URL ?? /^DATABASE_URL=(.*)$/m.exec(fs.existsSync(".env.local") ? fs.readFileSync(".env.local", "utf8") : "")?.[1].trim().replace(/^"(.*)"$/, "$1");
const db = new PrismaClient({ datasourceUrl: url });
const me = () => db.user.findFirstOrThrow({ where: { ageConfirmedAt: { not: null }, email: { not: "samples@storystar.invalid" } }, orderBy: { createdAt: "asc" } });
test.afterAll(async () => {
  await db.user.updateMany({ data: { testerAt: null } });
  await db.$disconnect();
});

/** SHOTS: a folder to save screenshots in, in both themes, as the window is (`full`: the whole page). */
async function shot(page: Page, name: string, full = true) {
  if (!process.env.SHOTS) return;
  const size = page.viewportSize()!;
  if (size.width < 600) await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ["daytime", "bedtime"] as const) {
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(process.env.SHOTS, `${name}-${theme}.png`), fullPage: full });
  }
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "daytime"));
  await page.setViewportSize(size);
}
/** Until the page's code runs, the button is a link to /feedback and a form sends the page away. */
const codeReady = (page: Page) => expect(page.locator("html[data-code=ready]")).toHaveCount(1);
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

/** The local account's first visit goes through the welcome page. */
test.beforeEach(async ({ page }) => {
  await page.goto("/");
  if (!page.url().includes("/welcome")) return;
  await page.getByLabel("I am 18 or older.").check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
});

test("a tester sends feedback from any page, and an admin sorts it", async ({ page }, info) => {
  const mark = `${info.project.name} ${Date.now()}`;
  const allAsText = await photosAsText(page);
  const button = page.getByTestId("send-feedback");
  const user = await me();
  await db.user.update({ where: { id: user.id }, data: { testerAt: null } });
  await page.goto("/orders");
  await expect(button).toHaveCount(0);

  // The admin makes them a tester.
  await page.goto("/admin/feedback");
  await page.getByLabel("Add a tester").fill("nobody@example.com");
  await page.getByRole("button", { name: "Add tester" }).click();
  await expect(page.locator("#tester-problem")).toContainText("No account uses that email yet.");
  await page.getByLabel("Add a tester").fill(user.email);
  await page.getByRole("button", { name: "Add tester" }).click();
  await expect(page.getByTestId("testers").getByRole("status")).toContainText("Added.");
  await expect(button).toBeVisible();

  // What was typed is still there after closing the window to take a screenshot.
  await page.goto("/examples");
  await codeReady(page);
  await shot(page, `${info.project.name}-feedback-button`, false);
  await button.click();
  const box = page.getByTestId("feedback-window");
  await expect(box.getByRole("heading", { name: "Send feedback" })).toBeVisible();
  await box.getByTestId("feedback-message").fill(`The fox is lovely ${mark}`);
  await box.getByTestId("feedback-close").click();
  await expect(box).toBeHidden();
  await button.click();
  await expect(box.getByTestId("feedback-message")).toHaveValue(`The fox is lovely ${mark}`);
  await box.getByText("Loved it").click();
  await box.getByText("The pictures").click();
  await box.getByTestId("feedback-photos").setInputFiles({ name: "screen.png", mimeType: "image/png", buffer: await page.screenshot() });
  await expect(box.getByText("screen.png")).toBeVisible();
  await shot(page, `${info.project.name}-feedback-window`, false);
  await box.getByTestId("feedback-send").click();
  await expect(box.getByTestId("feedback-thanks")).toContainText("Thank you. We have it.");
  await shot(page, `${info.project.name}-feedback-thanks`, false);
  allAsText();

  // Another one, fresh.
  await box.getByTestId("feedback-again").click();
  await expect(page).toHaveURL(/\/examples$/);
  await expect(box.getByTestId("feedback-message")).toHaveValue("");
  await box.getByText("Problem").click();
  await box.getByTestId("feedback-message").fill(`Fox page is slow ${mark}`);
  await box.getByTestId("feedback-send").click();
  await expect(box.getByTestId("feedback-thanks")).toBeVisible();
  await box.getByRole("button", { name: "Done" }).click();
  await expect(box).toBeHidden();
  // The thank you went with the window: the next tap has the form.
  await button.click();
  await expect(box.getByTestId("feedback-message")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  await expect(page).toHaveURL(/\/examples$/);

  // The button never covers the end of a page.
  await page.goto("/admin/feedback");
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const [last, at] = await Promise.all([page.locator(".ss-footer__legal").boundingBox(), button.boundingBox()]);
  expect(last!.y + last!.height).toBeLessThanOrEqual(at!.y + 1);

  // Added by hand, then put with the first.
  await codeReady(page);
  await page.getByText("Add something you were told").click();
  const add = page.getByTestId("add-feedback");
  await add.getByLabel("Who said it?").fill("Aunt Rose");
  await add.getByText("Loved it").click();
  await add.getByText("The pictures").click();
  await add.getByLabel("What they said").fill(`She liked the fox ${mark}`);
  await shot(page, `${info.project.name}-feedback-add`);
  await add.getByTestId("add-feedback-save").click();
  await expect(page.getByRole("status").filter({ hasText: "Added." })).toBeVisible();
  const sort = page.getByTestId("sort-feedback");
  const lead = await db.feedback.findFirstOrThrow({ where: { message: `The fox is lovely ${mark}` } });
  await sort.getByLabel("Same as").selectOption(lead.id);
  await sort.getByTestId("sort-save").click();
  await expect(page.getByTestId("counted-with")).toBeVisible();
  await page.goto("/admin/feedback");
  const row = page.getByTestId("feedback-list").getByRole("listitem").filter({ hasText: `The fox is lovely ${mark}` });
  await expect(row).toContainText("2 people");
  await expect(row).toContainText("1 screenshot");
  await expect(page.getByTestId("feedback-list")).not.toContainText(`She liked the fox ${mark}`);
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, `${info.project.name}-feedback-list`);
  await row.getByRole("link").click();
  await expect(page.getByTestId("feedback-shots").getByRole("img")).toHaveJSProperty("complete", true);
  expect(await page.getByTestId("feedback-shots").getByRole("img").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(100);
  await expect(page.getByTestId("feedback-item")).toContainText("Sample books");
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, `${info.project.name}-feedback-item`);
  await sort.getByLabel("Status").selectOption("planned");
  await sort.getByTestId("sort-save").click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  // The form shows what was saved, not what it was before.
  await expect(sort.getByLabel("Status")).toHaveValue("planned");
  await page.goto("/admin/feedback?status=planned");
  await expect(page.getByTestId("feedback-list")).toContainText(`The fox is lovely ${mark}`);

  // Stopped: no more button.
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: `Stop ${user.email} testing` }).click();
  await expect(page.getByTestId("testers").getByRole("status")).toContainText("Stopped.");
  await expect(button).toHaveCount(0);
  await db.feedback.deleteMany({ where: { message: { contains: mark } } });
});

test("an admin marks something as fixed, and the people who raised it are told", async ({ page }, info) => {
  const mark = `${info.project.name} ${Date.now()}`;
  const sam = await db.user.create({ data: { email: `sam-${mark.replace(/\W/g, "")}@example.com`, ageConfirmedAt: new Date(), testerAt: new Date() } });
  try {
    const f = await db.feedback.create({ data: { userId: sam.id, kind: "problem", about: "site", message: `The cart is empty ${mark}` } });
    await page.goto(`/admin/feedback/${f.id}`);
    await codeReady(page);
    const sort = page.getByTestId("sort-feedback");
    const tell = page.getByTestId("tell-them");
    await expect(tell).toHaveCount(0);
    await sort.getByLabel("Status").selectOption("fixed");
    await expect(tell).toContainText(`To ${sam.email}, when you save.`);
    await expect(tell.getByRole("checkbox")).toBeChecked();
    // Another choice puts it away.
    await sort.getByLabel("Status").selectOption("planned");
    await expect(tell).toHaveCount(0);
    await sort.getByLabel("Status").selectOption("fixed");
    await tell.getByLabel("Add a line").fill("It was a loose wire.");
    expect(await noSideScroll(page)).toBe(true);
    await shot(page, `${info.project.name}-feedback-fixed-form`);
    await sort.getByTestId("sort-save").click();
    await expect(page.getByRole("status").filter({ hasText: "Saved. We emailed one person that it's fixed." })).toBeVisible();
    await expect(sort.getByLabel("Status")).toHaveValue("fixed");
    await expect(tell).toHaveCount(0);
    await expect(page.getByTestId("feedback-item")).toContainText("It was a loose wire.");
    await shot(page, `${info.project.name}-feedback-fixed-told`);
    // Without the tick nothing goes, and the box is there for later.
    await db.feedback.update({ where: { id: f.id }, data: { status: "new", fixedToldAt: null, fixedNote: "" } });
    await page.goto(`/admin/feedback/${f.id}`);
    await codeReady(page);
    await sort.getByLabel("Status").selectOption("fixed");
    await tell.getByRole("checkbox").uncheck();
    await sort.getByTestId("sort-save").click();
    await expect(page.getByRole("status").filter({ hasText: /^Saved\.$/ })).toBeVisible();
    await expect(tell.getByRole("checkbox")).not.toBeChecked();
    expect((await db.feedback.findUniqueOrThrow({ where: { id: f.id } })).fixedToldAt).toBeNull();
  } finally {
    await db.user.delete({ where: { id: sam.id } });
  }
});

/** An iPhone whose keyboard went away but left the page's own window this much too high (components/brand/pinned.ts; e2e/pinned.spec.ts has the bar parents see). */
const leftHigh = (page: Page, by: number) =>
  page.evaluate((n) => {
    const view = window.visualViewport!;
    Object.defineProperty(view, "offsetTop", { configurable: true, get: () => n });
    view.dispatchEvent(new Event("scroll"));
  }, by);

test("the button goes back to its corner when an iPhone puts it too high, and stays there while the page scrolls", async ({ page }) => {
  const user = await me();
  await db.user.update({ where: { id: user.id }, data: { testerAt: new Date() } });
  await page.goto("/examples");
  await codeReady(page);
  const button = page.getByTestId("send-feedback");
  const y = async () => Math.round((await button.boundingBox())!.y);
  const corner = await y();
  const moved = () => page.evaluate(() => document.documentElement.style.getPropertyValue("--pin-drop"));

  // Nothing is moved on a page that is as it should be, wherever it is scrolled to.
  for (const to of [400, 0, 900]) {
    await page.evaluate((top) => window.scrollTo(0, top), to);
    await page.waitForTimeout(250);
    expect(await moved()).toBe("");
    expect(await y()).toBe(corner);
  }

  // Nor while a browser's bar slides away under a finger, which makes the window taller before the page is.
  await page.evaluate(() => {
    const view = window.visualViewport!;
    const height = view.height;
    Object.defineProperty(view, "height", { configurable: true, get: () => height + 56 });
    view.dispatchEvent(new Event("resize"));
  });
  await page.waitForTimeout(250);
  expect(await moved()).toBe("");
  await page.evaluate(() => {
    delete (window.visualViewport as unknown as { height?: number }).height;
  });
  // Nor before a finger resting on the page is lifted.
  const finger = (type: string, on: boolean) =>
    page.evaluate(
      ([t, down]) => {
        const e = new Event(t as string, { bubbles: true });
        Object.defineProperty(e, "touches", { value: down ? [{}] : [] });
        document.body.dispatchEvent(e);
      },
      [type, on] as const,
    );
  await finger("touchstart", true);
  await leftHigh(page, 40);
  await page.waitForTimeout(250);
  expect(await moved()).toBe("");
  await finger("touchend", false);
  await expect.poll(y).toBe(corner + 40);
  await leftHigh(page, 0);
  await expect.poll(moved).toBe("");
  // Still again, so the next one starts afresh.
  await page.waitForTimeout(400);

  // Put 300 too high, it comes down by as much once the page is still. The page is nudged and stays where it was.
  await page.evaluate(() => {
    const seen = ((window as unknown as { seen: number[] }).seen = []) as number[];
    const real = window.scrollTo.bind(window);
    window.scrollTo = ((...a: [number, number]) => {
      seen.push(a[1]);
      real(...a);
    }) as typeof window.scrollTo;
  });
  await leftHigh(page, 300);
  await expect.poll(y).toBe(corner + 300);
  await page.waitForTimeout(900);
  expect(await page.evaluate(() => window.scrollY)).toBe(900);
  expect(await page.evaluate(() => (window as unknown as { seen: number[] }).seen)).toEqual([899, 900, 899, 900, 899, 900]);
  // From then on it follows at once.
  await leftHigh(page, 120);
  expect(await y()).toBe(corner + 120);
  // The window opens where it can be seen too.
  await button.dispatchEvent("click");
  const box = page.getByTestId("feedback-window");
  await expect(box).toBeVisible();
  const top = (await box.boundingBox())!.y;
  await leftHigh(page, 0);
  await expect.poll(moved).toBe("");
  expect(Math.round(top - (await box.boundingBox())!.y)).toBe(120);
  // Closing it with the keyboard up puts that away first.
  await box.getByTestId("feedback-message").focus();
  await page.evaluate(() => {
    const field = document.activeElement!;
    field.addEventListener("blur", () => ((window as unknown as { open: unknown }).open = !!field.closest("dialog[open]")), { once: true });
  });
  await page.goBack();
  await expect(box).toBeHidden();
  expect(await page.evaluate(() => (window as unknown as { open: unknown }).open)).toBe(true);
  expect(await y()).toBe(corner);
});

test("nothing is lost when the signal drops, or when Back or a stray tap is used on the window", async ({ page }, info) => {
  const user = await me();
  await db.user.update({ where: { id: user.id }, data: { testerAt: new Date() } });
  const words = `The kite is stuck ${info.project.name} ${Date.now()}`;
  await page.goto("/orders");
  await page.goto("/children/new");
  await codeReady(page);
  const half = page.locator('input[name="firstName"]').first();
  await half.fill("Grandma Jo");
  const box = page.getByTestId("feedback-window");
  await page.getByTestId("send-feedback").click();
  await box.getByText("Problem").click();
  await box.getByTestId("feedback-message").fill(words);

  // No signal: it says so, and the words, the window and the page behind are all still there.
  await page.route("**/children/new", (route) => (route.request().method() === "POST" ? route.abort("internetdisconnected") : route.continue()));
  await box.getByTestId("feedback-send").click();
  await expect(box.getByRole("alert")).toContainText("We couldn't reach StoryStar, so this wasn't sent.");
  await expect(box.getByTestId("feedback-message")).toHaveValue(words);
  await shot(page, `${info.project.name}-feedback-offline`, false);
  await page.unroute("**/children/new");

  // Picking out words with a mouse and letting go beside the window isn't a tap beside it.
  if (page.viewportSize()!.width > 700) {
    const at = (await box.getByTestId("feedback-message").boundingBox())!;
    await page.mouse.move(at.x + 60, at.y + 20);
    await page.mouse.down();
    await page.mouse.move(10, at.y + 20, { steps: 4 });
    await page.mouse.up();
    await expect(box).toBeVisible();
    await page.mouse.click(10, 300);
    await expect(box).toBeHidden();
    await page.getByTestId("send-feedback").click();
  } else {
    // On a phone the window is the whole screen, so its blank paper closes nothing.
    await page.mouse.click(4, page.viewportSize()!.height / 2);
    await expect(box).toBeVisible();
  }

  // Back closes the window, not the page behind it.
  await page.goBack();
  await expect(box).toBeHidden();
  await expect(page).toHaveURL(/\/children\/new$/);
  await expect(half).toHaveValue("Grandma Jo");
  await page.getByTestId("send-feedback").click();
  await expect(box.getByTestId("feedback-message")).toHaveValue(words);
  await box.getByTestId("feedback-send").click();
  await expect(box.getByTestId("feedback-thanks")).toBeVisible();
  await box.getByRole("button", { name: "Done" }).click();
  await expect(box).toBeHidden();
  await expect(half).toHaveValue("Grandma Jo");
  expect(await db.feedback.count({ where: { message: words } })).toBe(1);
  // Closing it took its step back too: one more leaves the page.
  await page.goBack();
  await expect(page).toHaveURL(/\/orders$/);
  await db.feedback.deleteMany({ where: { message: words } });
});

test("a refused note that was emptied doesn't come back on another page", async ({ page }) => {
  const user = await me();
  await db.user.update({ where: { id: user.id }, data: { testerAt: new Date() } });
  const box = page.getByTestId("feedback-window");
  await page.goto("/orders");
  await codeReady(page);
  await page.getByTestId("send-feedback").click();
  await box.getByText("Problem").click();
  await box.getByText("The website").click();
  await box.getByTestId("feedback-message").fill("My card is 4242 4242 4242 4242");
  await box.getByTestId("feedback-send").click();
  await expect(box.getByRole("alert")).toContainText("That looks like a card number.");
  await box.getByTestId("feedback-message").fill("");
  await box.getByTestId("feedback-close").click();
  await page.evaluate(() => (window as unknown as { next: { router: { push(to: string): void } } }).next.router.push("/account"));
  await expect(page).toHaveURL(/\/account$/);
  await page.getByTestId("send-feedback").click();
  await expect(box.locator("input[name=path]")).toHaveValue("/account");
  await expect(box.getByTestId("feedback-message")).toHaveValue("");
  await expect(box.getByRole("alert")).toHaveCount(0);
  await expect(box.getByRole("radio", { name: "Problem" })).toBeChecked();
});

test("closing the window never calls off a save going on behind it, nor leaves a step in the history", async ({ page }) => {
  const user = await me();
  await db.user.update({ where: { id: user.id }, data: { testerAt: null } });
  const button = page.getByTestId("send-feedback");
  const box = page.getByTestId("feedback-window");
  // A name has letters only.
  const name = `Kit${String(Date.now()).replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`;
  // They become a tester with the site already open, as when a test coupon is saved, and go on from there.
  await page.goto("/admin/feedback");
  await codeReady(page);
  await expect(button).toHaveCount(0);
  await page.getByLabel("Add a tester").fill(user.email);
  await page.getByRole("button", { name: "Add tester" }).click();
  await expect(button).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as { sameLoad: boolean; next: { router: { push(to: string): void } } };
    w.sameLoad = true;
    w.next.router.push("/children/new");
  });
  await expect(page.locator("input[name=firstName]")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { sameLoad?: boolean }).sameLoad)).toBe(true);
  await page.locator("input[name=firstName]").fill(name);
  await page.locator("input[name=age]").fill("5");
  await page.locator("input[value=he]").check();
  // The save is slow to answer, and they open and close the window meanwhile.
  await page.route("**/children/new", async (route) => {
    if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 2500));
    await route.continue();
  });
  const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/children/new"));
  await page.getByRole("button", { name: "Next: add photos" }).click();
  await sent;
  await button.click();
  await expect(box).toBeVisible();
  await box.getByTestId("feedback-close").click();
  await expect(box).toBeHidden();
  await expect(page.getByRole("heading", { level: 1, name: /Photos of/ })).toBeVisible({ timeout: 20_000 });
  const child = await db.childProfile.findFirstOrThrow({ where: { firstName: name } });

  // A page that wasn't found is put together in the browser, where the same goes: it closes, and opens again.
  await page.goto("/orders/not-an-order");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  for (let i = 0; i < 2; i++) {
    await button.click();
    await expect(box).toBeVisible();
    await box.getByTestId("feedback-close").click();
    await expect(box).toBeHidden();
  }

  // Loaded again with the window open, as the form asks after an update: one Back still leaves the page.
  await page.goto("/orders");
  await page.goto("/examples");
  await codeReady(page);
  await page.evaluate(() => window.scrollTo(0, 700));
  await button.click();
  await box.getByTestId("feedback-close").click();
  await expect(box).toBeHidden();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(650);
  await button.click();
  await page.reload();
  await codeReady(page);
  await expect(box).toBeHidden();
  await page.waitForFunction(() => !(history.state as { feedback?: boolean } | null)?.feedback);
  await page.goBack();
  await expect(page).toHaveURL(/\/orders$/);
  await db.childProfile.delete({ where: { id: child.id } });
});

test("a tester can send feedback before the page's code has loaded", async ({ browser }, info) => {
  const mark = `${info.project.name} ${Date.now()}`;
  const user = await me();
  await db.user.update({ where: { id: user.id }, data: { testerAt: new Date() } });
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto("/orders");
  await page.getByTestId("send-feedback").click();
  await expect(page).toHaveURL(/\/feedback\?from=%2Forders$/);
  await page.getByText("Confusing").click();
  await page.getByTestId("feedback-message").fill(`No buttons work ${mark}`);
  // Screenshots wait for the page's code, which packs them so that they arrive. The words never wait.
  await expect(page.getByTestId("feedback-photos")).toBeDisabled();
  await expect(page.getByText("You can add screenshots once this page has finished loading.")).toBeVisible();
  await shot(page, `${info.project.name}-feedback-no-code`);
  // Before its code loads the page can't know what they mean, but it guesses from where they were.
  await expect(page.getByLabel("The website")).toBeChecked();
  await page.getByTestId("feedback-send").click();
  await expect(page.getByTestId("feedback-thanks")).toBeVisible();
  await page.getByTestId("feedback-again").click();
  await expect(page.getByTestId("feedback-message")).toHaveValue("");
  expect(await db.feedback.findFirstOrThrow({ where: { message: `No buttons work ${mark}` } })).toMatchObject({ path: "/orders", kind: "confusing" });
  await db.feedback.deleteMany({ where: { message: { contains: mark } } });
  await context.close();
});

test("a tester is asked how ordering went, once", async ({ page }, info) => {
  const user = await me();
  await db.user.update({ where: { id: user.id }, data: { testerAt: new Date() } });
  await db.askedQuestion.deleteMany({ where: { userId: user.id } });
  const title = `The Paper Kite ${info.project.name} ${Date.now()}`;
  const paid = { userId: user.id, bookTitle: title, provider: "mock", status: "delivered", totalCents: 4500, paidAt: new Date(), paymentProvider: "mock" };
  const [first, second] = [await db.order.create({ data: { ...paid, paymentRef: `q-a${Date.now()}` } }), await db.order.create({ data: { ...paid, paymentRef: `q-b${Date.now()}` } })];
  await page.goto(`/orders/${first.id}`);
  await codeReady(page);
  const arrived = page.getByTestId("question-arrived");
  await expect(arrived).toContainText("What did your child do when you read it?");
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, `${info.project.name}-question`);
  await arrived.getByRole("textbox").fill("She asked for it again");
  await arrived.getByTestId("question-send").click();
  await expect(page.getByTestId("question-done")).toContainText("Thank you. We have it.");
  // Back brings the page as it was before the answer, but never the question.
  await page.getByRole("link", { name: "All orders" }).click();
  await expect(page).toHaveURL(/\/orders$/);
  await page.goBack();
  await expect(page.getByTestId("order-status")).toBeVisible();
  await expect(arrived).toHaveCount(0);
  await page.reload();
  const order = page.getByTestId("question-order");
  await expect(order).toBeVisible();
  await codeReady(page);
  await order.getByTestId("question-skip").click();
  await expect(page.getByTestId("question-done")).toContainText("Skipped.");
  await page.goto(`/orders/${first.id}`);
  await expect(page.getByTestId("order-status")).toBeVisible();
  await expect(page.getByText("A question for our testers")).toHaveCount(0);
  // The next order asks how reading it went, but never again how ordering went.
  await page.goto(`/orders/${second.id}`);
  await codeReady(page);
  await page.getByTestId("question-arrived").getByTestId("question-skip").click();
  await expect(page.getByTestId("question-done")).toBeVisible();
  await page.reload();
  await expect(page.getByText("A question for our testers")).toHaveCount(0);
  expect(await db.feedback.count({ where: { orderId: first.id, source: "arrived", message: "She asked for it again" } })).toBe(1);
  await db.feedback.deleteMany({ where: { orderId: first.id } });
  await db.order.deleteMany({ where: { bookTitle: title } });
});

test("a tester reading their story is asked about it, and the button never covers the bar that approves it", async ({ page }, info) => {
  const user = await me();
  await db.user.update({ where: { id: user.id }, data: { testerAt: new Date() } });
  // The stories are put in the database the first time a page lists them.
  await page.goto("/themes");
  const theme = await db.theme.findFirstOrThrow({ where: { isBuiltIn: true } });
  const about = { firstName: "Theo", age: 5, pronouns: "he", favorites: { colors: ["green"], animals: ["otters"], foods: ["pancakes"], activities: ["building forts"] }, friends: ["Maya"] };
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
      title: "Theo and the Paper Kite",
      status: "story_review",
      pages: { create: Array.from({ length: 12 }, (_, i) => ({ index: i, kind: "story", storyNumber: i + 1, layout: "full-bleed", text: `Theo ran up the hill with the kite, and the wind ran with him. That was page ${i + 1}.` })) },
    },
  });
  await page.goto(`/books/${book.id}`);
  await codeReady(page);
  const question = page.getByTestId("question-story");
  await expect(question).toContainText("Did any page not make sense?");
  // The page arrives in two parts, and the second is there a moment before it shows.
  await expect(page.getByTestId("approve-story")).toBeVisible();
  const [button, approve, note] = await Promise.all([page.getByTestId("send-feedback").boundingBox(), page.getByTestId("approve-story").boundingBox(), page.getByTestId("pictures-wait-note").boundingBox()]);
  for (const above of [approve!, note!]) expect(above.y + above.height).toBeLessThanOrEqual(button!.y + 1);
  await question.scrollIntoViewIfNeeded();
  await shot(page, `${info.project.name}-question-story`, false);
  await question.getByRole("textbox").fill("Page 4: where did the kite go?");
  await question.getByTestId("question-send").click();
  await expect(page.getByTestId("question-done")).toContainText("Thank you. We have it.");
  await page.reload();
  await expect(page.getByTestId("approve-story")).toBeVisible();
  await expect(question).toHaveCount(0);
  expect(await db.feedback.count({ where: { bookId: book.id, source: "story" } })).toBe(1);
  await db.feedback.deleteMany({ where: { bookId: book.id } });
  await db.childProfile.delete({ where: { id: child.id } });
});

test("a tester says a page is confusing, and an admin sees that page and how the whole book was made", async ({ page, context }, info) => {
  test.setTimeout(240_000);
  const user = await me();
  await db.user.update({ where: { id: user.id }, data: { testerAt: new Date() } });
  const words = `Where did the kite come from? ${info.project.name} ${Date.now()}`;
  await page.goto("/children/new");
  const name = `Fe${[...String(Date.now() % 10_000).padStart(4, "0")].map((d) => "abcdefghij"[Number(d)]).join("")}`;
  await page.locator("input[name=firstName]").fill(name);
  await page.locator("input[name=age]").fill("5");
  await page.locator("input[value=she]").check();
  await page.getByRole("button", { name: "Next: add photos" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Photos of/ })).toBeVisible();
  await page.getByRole("link", { name: /^← / }).click();
  await page.getByTestId("child-shelf").filter({ hasText: name }).getByRole("link", { name: "New book" }).click();
  await codeReady(page);
  await page.getByTestId("no-additional-characters").check();
  await page.getByTestId("create-book").click();
  await expect(page.getByTestId("print-files")).toBeVisible({ timeout: 90_000 });
  const id = /\/books\/([^/?#]+)/.exec(page.url())![1];
  const book = await db.book.findUniqueOrThrow({ where: { id }, include: { pages: { where: { kind: "story" }, orderBy: { storyNumber: "asc" } } } });

  // Reading on to a page of the story, the window has that page picked already.
  await page.reload();
  await codeReady(page);
  await expect(page.getByTestId("question-pictures")).toBeVisible();
  const box = page.getByTestId("feedback-window");
  const picked = box.getByTestId("feedback-page");
  const open = async () => {
    await page.getByTestId("send-feedback").click();
    await expect(box).toBeVisible();
  };
  await open();
  await expect(picked).toHaveValue("0");
  // What is only ticked goes along to the page they turn to, and the page picked for them is the new one.
  await box.getByText("Confusing").click();
  await picked.selectOption("5");
  await box.getByTestId("feedback-close").click();
  let on = "0";
  for (let i = 0; i < 12 && !(Number(on) > 1); i++) {
    await page.getByRole("button", { name: "Next page" }).click();
    await page.waitForTimeout(900);
    await open();
    // Two pages lie open on a wide screen: it asks which, and nothing is picked for them.
    const two = /^Page (\d+) or page \d+\?$/.exec(((await picked.locator("option:checked").textContent()) ?? "").trim());
    if (info.project.name === "phone") expect(two).toBeNull();
    if (two) await expect(picked).toHaveJSProperty("required", true);
    await expect(box.getByRole("radio", { name: "Confusing" })).toBeChecked();
    on = two ? two[1] : await picked.inputValue();
    if (i === 0) expect(on).not.toBe("5");
    await box.getByTestId("feedback-close").click();
    await expect(box).toBeHidden();
  }
  await open();
  const n = Number(on);
  expect(n).toBeGreaterThan(1);
  if (info.project.name === "phone") await expect(picked).toHaveValue(on);
  else await picked.selectOption(on);
  await expect(picked.locator("option:checked")).toContainText(book.pages[n - 1].text.slice(0, 20));
  await box.getByText("Confusing").click();
  await box.getByText("The story").click();
  await box.getByTestId("feedback-message").fill(words);
  await expect(box.getByTestId("feedback-also")).toContainText("a copy of this book as it is now");
  await shot(page, `${info.project.name}-feedback-window-story`, false);
  await box.getByTestId("feedback-send").click();
  await expect(box.getByTestId("feedback-thanks")).toBeVisible();
  const said = await db.feedback.findFirstOrThrow({ where: { message: words }, include: { records: true } });
  expect(said).toMatchObject({ kind: "confusing", about: "story", storyPage: n, bookId: id });
  expect(JSON.stringify(said.trail)).toContain("/children/new");

  // The page is changed since: the admin still sees what the tester saw.
  await db.page.update({ where: { id: book.pages[n - 1].id }, data: { text: "Something else now." } });
  await page.goto("/admin/feedback?about=story");
  await page.getByTestId("feedback-list").getByRole("listitem").filter({ hasText: words }).getByRole("link").click();
  const record = page.getByTestId("feedback-record");
  await expect(record).toContainText(book.pages[n - 1].text.slice(0, 40));
  const drawn = (img: ReturnType<Page["getByRole"]>) => expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(50);
  await drawn(record.getByRole("img"));
  await page.getByText("What they did just before").click();
  await expect(page.getByTestId("feedback-trail")).toContainText("Making a new book");
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, `${info.project.name}-feedback-item-story`);
  await record.getByTestId("see-made").click();
  await expect(page).toHaveURL(new RegExp(`/made/${said.records[0].id}#page-${n}$`));
  const meant = page.getByTestId(`made-page-${n}`);
  await expect(meant).toContainText("They meant this one");
  await expect(meant).toBeInViewport();
  await drawn(meant.getByRole("img"));
  await expect(meant).not.toContainText("Something else now.");
  await codeReady(page);
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, `${info.project.name}-feedback-made`);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByTestId("copy-record").click();
  await expect(page.getByTestId("copy-said")).toContainText("Copied.");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  for (const s of [words, "## The plan", `## Page ${n}\n${book.pages[n - 1].text}`, "## Every step"]) expect(copied).toContain(s);
  await db.feedback.deleteMany({ where: { message: words } });

  // Reading a sample while a book is started: its window covers the button, so it has one of its own.
  const story = { desktop: "one-treasure", phone: "every-beat" }[info.project.name]!;
  const paper = (number: number, over: object) => ({ number, side: number % 2 ? "recto" : "verso", layout: "fullBleed", pageId: `p${number}`, kind: "story", text: "", textZone: "top", imageUrl: null, imageStatus: "none", storyNumber: null, ...over });
  const view = {
    id: `sample-${story}`,
    title: "Juno and the Hill",
    childName: "Juno",
    starring: "Juno",
    coverLine: "starring Juno",
    themeName: "Hill",
    voiceLabel: "",
    style: book.style,
    status: "ready",
    trim: { id: "square-8.5", widthIn: 8.5, heightIn: 8.5 },
    palette: ["#2e4c9e"],
    readingLevel: "4-6",
    cover: { imageUrl: null, imageStatus: "ready", fit: "below-title" },
    backBlurb: "",
    siteAddress: "",
    pages: [1, 2, 3, 4].map((i) => paper(i, i === 1 ? { kind: "title", layout: "title", text: "Juno and the Hill" } : { text: `Juno walked on, part ${i - 1}.`, storyNumber: i - 1 })),
    warnings: [],
    contentKey: "e2e",
  };
  const sample = { bookId: "e2e-feedback", title: view.title, cover: "cover.webp", view, version: "mfe2e1234567", contentKey: "e2e" };
  await db.sampleBook.upsert({ where: { storyId: story }, create: { storyId: story, ...sample }, update: sample });
  await page.goto(`/books/new?childId=${book.childId}`);
  // The site remembers its list of samples for a minute.
  await expect(async () => {
    if (!(await page.getByTestId(`read-sample-${story}`).count())) await page.reload();
    await expect(page.getByTestId(`read-sample-${story}`)).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 80_000, intervals: [3_000] });
  await codeReady(page);
  await page.getByTestId(`read-sample-${story}`).click();
  const reader = page.getByTestId("sample-reader");
  await expect(reader).toContainText("Yours will star");
  await shot(page, `${info.project.name}-feedback-sample`, false);
  await reader.getByTestId("sample-feedback").click();
  await expect(box).toBeVisible();
  await expect(picked).toHaveValue("0");
  await picked.selectOption("3");
  await box.getByText("Loved it").click();
  await box.getByText("The story").click();
  await box.getByTestId("feedback-message").fill(words);
  // Back closes only the window on top, and what was written stays.
  await page.goBack();
  await expect(box).toBeHidden();
  await expect(reader).toBeVisible();
  await reader.getByTestId("sample-feedback").click();
  await expect(box.getByTestId("feedback-message")).toHaveValue(words);
  await box.getByTestId("feedback-send").click();
  await expect(box.getByTestId("feedback-thanks")).toBeVisible();
  expect(await db.feedback.findFirstOrThrow({ where: { message: words }, include: { records: true } })).toMatchObject({ path: "/books/new", storyPage: 3, records: [{ data: { title: "Juno and the Hill", published: "gone" } }] });
  await box.getByRole("button", { name: "Done" }).click();
  await expect(reader).toBeVisible();
  await reader.getByTestId("close-sample").click();
  await expect(reader).toBeHidden();
  await expect(page).toHaveURL(/\/books\/new/);
  await db.sampleBook.deleteMany({ where: { bookId: "e2e-feedback" } });
  await db.feedback.deleteMany({ where: { message: words } });

  // On a gift the button is over the parcel, clear of the one that opens it, and knows whose book it is.
  const key = `e2e${info.project.name}${Date.now()}`.padEnd(24, "x").slice(0, 24);
  await db.book.update({ where: { id }, data: { shareEnabled: true, shareToken: key, gift: { to: name, from: "Nana", message: "We read this one under the blankets every night last winter. ".repeat(4).trim(), printed: true } } });
  await page.goto(`/gift/${key}`);
  const [go, ours] = [page.getByTestId("gift-open"), page.getByTestId("send-feedback")];
  await expect(go).toBeEnabled();
  await go.scrollIntoViewIfNeeded();
  const [a, b] = [(await go.boundingBox())!, (await ours.boundingBox())!];
  expect(a.y + a.height <= b.y || a.x + a.width <= b.x, JSON.stringify([a, b])).toBe(true);
  await shot(page, `${info.project.name}-feedback-gift`, false);
  await open();
  await expect(box.getByTestId("feedback-also")).not.toContainText("a copy of");
  await box.getByTestId("feedback-close").click();
  await go.click();
  await expect(page.getByTestId("gift")).toHaveAttribute("data-step", "unwrapped", { timeout: 10_000 });
  // With a long note on a short screen the button stays at the bottom of the window, above ours.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 600 });
  await page.waitForTimeout(1_500);
  const [c, d] = [(await go.boundingBox())!, (await ours.boundingBox())!];
  expect(c.y + c.height <= 600 && (c.y + c.height <= d.y || c.x + c.width <= d.x), JSON.stringify([c, d])).toBe(true);
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${info.project.name}-feedback-gift-note.png`) });
  await page.setViewportSize(size);
  await go.click();
  await expect(page.getByTestId("gift")).toHaveAttribute("data-step", "reading", { timeout: 10_000 });
  await open();
  await expect(box.getByTestId("feedback-also")).toContainText("a copy of this book");
  await expect(picked).toBeVisible();
  await box.getByTestId("feedback-close").click();
  await db.childProfile.delete({ where: { id: book.childId } });
});
