import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

// Where the 390px screenshots go (default test-results); SCREENSHOT_DIR moves them.
const SHOTS = process.env.SCREENSHOT_DIR ?? "test-results";

const UA = {
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  // iPad's Safari names itself as a Mac.
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
  android: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36",
};

async function useTheme(page: Page, theme: "daytime" | "bedtime") {
  await page.addInitScript((t) => {
    try {
      localStorage.setItem("ss-theme", t);
    } catch {}
  }, theme);
}

/** Which of the three sets of steps are open. */
const openSteps = (page: Page) => page.locator("details[data-device]").evaluateAll((all) => all.filter((d) => (d as HTMLDetailsElement).open).map((d) => d.id));

/** Takes the browser's own navigator.install away, so a tap uses the kept prompt below. */
const withoutInstallMethod = (page: Page) =>
  page.addInitScript(() => {
    try {
      delete (Navigator.prototype as { install?: unknown }).install;
    } catch {}
  });

/**
 * navigator.install as Chrome 158 and later have it in every tab, installable or not; this one counts
 * its calls and rejects as Chrome does when the parent closes the sheet.
 */
const withInstallMethod = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as { __installed: number };
    w.__installed = 0;
    Object.defineProperty(Navigator.prototype, "install", {
      configurable: true,
      value: () => {
        w.__installed++;
        return Promise.reject(new DOMException("closed", "AbortError"));
      },
    });
  });
const installCalls = (page: Page) => page.evaluate(() => (window as unknown as { __installed: number }).__installed);

/** Chrome's "StoryStar can be installed" signal, as the head script catches it. Its prompt() counts the times it is called. */
const pretendChromeCanInstall = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __prompted: number };
    w.__prompted = 0;
    const e = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
      prompt: () => {
        w.__prompted++;
        return Promise.resolve();
      },
      userChoice: Promise.resolve({ outcome: "dismissed" }),
    });
    window.dispatchEvent(e);
  });
const promptedTimes = (page: Page) => page.evaluate(() => (window as unknown as { __prompted: number }).__prompted);

/** The 390px phone width, nothing wider than the window. */
async function fitsThePhone(page: Page) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll, "page is wider than the window").toBeLessThanOrEqual(width);
}

test.describe("on an iPhone", () => {
  test.use({ userAgent: UA.iphone, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  for (const theme of ["daytime", "bedtime"] as const) {
    test(`${theme}: the help page opens the iPhone steps and reads well at 390px`, async ({ page }, info) => {
      test.skip(info.project.name !== "desktop", "the device is set here, so one project is enough");
      await useTheme(page, theme);
      await page.goto("/home-screen");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(page.getByRole("heading", { level: 1, name: "StoryStar on your home screen" })).toBeVisible();
      await expect(page).toHaveTitle("StoryStar on your home screen");
      expect(await openSteps(page)).toEqual(["iphone"]);
      await expect(page.getByText("Scroll down and tap Add to Home Screen.")).toBeVisible();
      await expect(page.getByRole("img", { name: "the ••• button" }).first()).toBeVisible();
      // A browser tab is not the home screen app.
      await expect(page.locator("html")).not.toHaveAttribute("data-app", "installed");

      const headings = await page.locator("main").locator("h1, h2, h3").allInnerTexts();
      expect(headings.length).toBe(5);
      for (const h of headings) {
        expect(h, h).not.toContain(",");
        expect(h.trim()[0], h).toMatch(/[A-Z]/);
      }
      expect(await page.locator("main").innerText()).not.toMatch(/[\u2013\u2014]/);
      await expect(page.locator("main .ss-btn--primary")).toHaveCount(0);
      const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
      expect(scroll, "page is wider than the window").toBeLessThanOrEqual(width);

      fs.mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(SHOTS, `home-screen-390-${theme}.png`), fullPage: true });

      // The computer steps: a QR code on a light tile with dark modules, in Bedtime too.
      await page.getByText("On a computer", { exact: true }).click();
      const tile = page.getByTestId("home-screen-qr-tile");
      await expect(tile).toBeVisible();
      const colors = await tile.evaluate((el) => ({ tile: getComputedStyle(el).backgroundColor, dots: getComputedStyle(el.querySelector("path")!).fill }));
      expect(colors).toEqual({ tile: "rgb(255, 253, 248)", dots: "rgb(30, 42, 79)" });
      await expect(page.getByText("Point your phone's camera at the code to open StoryStar there")).toBeVisible();
      const after = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(after, "page is wider than the window with the QR code open").toBeLessThanOrEqual(width);
      await tile.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(SHOTS, `home-screen-390-${theme}-computer.png`), fullPage: true });
    });
  }

  test("never offers Install StoryStar, even if an install signal came", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the device is set here, so one project is enough");
    await page.goto("/home-screen");
    await pretendChromeCanInstall(page);
    await page.getByText("On an Android phone", { exact: true }).click();
    await expect(page.getByText("Tap Add to home screen or Install app.")).toBeVisible();
    await expect(page.getByTestId("install-app")).toHaveCount(0);
  });
});

test.describe("on an Android phone", () => {
  test.use({ userAgent: UA.android, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test("opens the Android steps", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the device is set here, so one project is enough");
    await page.goto("/home-screen");
    expect(await openSteps(page)).toEqual(["android"]);
    await expect(page.getByText("Tap Add to home screen or Install app.")).toBeVisible();
    await useTheme(page, "bedtime");
    await page.goto("/home-screen");
    await page.screenshot({ path: path.join(SHOTS, "home-screen-390-bedtime-android.png"), fullPage: true });
  });
});

test.describe("Install StoryStar on an Android phone", () => {
  test.use({ userAgent: UA.android, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("shows once Chrome says it can install, opens Chrome's sheet once from a tap, and goes once installed", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the device is set here, so one project is enough");
    await withoutInstallMethod(page);
    await page.goto("/home-screen");
    await pretendChromeCanInstall(page);
    const steps = page.getByTestId("steps-android");
    const button = steps.getByTestId("install-app");
    await expect(button).toBeVisible();
    await expect(button).toHaveText("Install StoryStar");
    await expect(button).toHaveClass(/ss-btn--secondary/);
    await expect(page.locator("main .ss-btn--primary")).toHaveCount(0);
    await expect(steps.getByTestId("install-app-offer")).toContainText("Or let Chrome add it for you in one tap:");
    await fitsThePhone(page);
    fs.mkdirSync(SHOTS, { recursive: true });
    await steps.screenshot({ path: path.join(SHOTS, "home-screen-390-daytime-android-install.png") });
    await button.click();
    // Chrome's prompt() works once: the button goes with it.
    await expect.poll(() => promptedTimes(page)).toBe(1);
    await expect(button).toHaveCount(0);

    // Installed from this tab: the tab is marked installed, and neither the button nor a tip comes back.
    await pretendChromeCanInstall(page);
    await expect(button).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
    await expect(page.locator("html")).toHaveAttribute("data-app", "installed");
    await expect(button).toHaveCount(0);
    await pretendChromeCanInstall(page);
    await expect(button).toHaveCount(0);
  });

  test("navigator.install on its own never shows it: only Chrome's signal that StoryStar can be installed does, and a tap then uses navigator.install", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the device is set here, so one project is enough");
    await withInstallMethod(page);
    await page.goto("/home-screen");
    expect(await page.evaluate(() => typeof (navigator as { install?: unknown }).install)).toBe("function");
    const steps = page.getByTestId("steps-android");
    await expect(steps.getByText("Tap Add to home screen or Install app.")).toBeVisible();
    // Chrome has navigator.install in every tab, also once StoryStar is installed: no button from that alone.
    await page.waitForTimeout(500);
    await expect(page.getByTestId("install-app")).toHaveCount(0);
    await pretendChromeCanInstall(page);
    const button = steps.getByTestId("install-app");
    await expect(button).toBeVisible();
    await button.click();
    await expect.poll(() => installCalls(page)).toBe(1);
    // The newer method was used, so the kept prompt is still there for another tap.
    expect(await promptedTimes(page)).toBe(0);
    await expect(button).toBeVisible();
  });

  for (const theme of ["daytime", "bedtime"] as const) {
    test(`${theme}: the account card offers it next to Show me how`, async ({ page }, info) => {
      test.skip(info.project.name !== "desktop", "the device is set here, so one project is enough");
      await withoutInstallMethod(page);
      await useTheme(page, theme);
      await page.goto("/");
      if (page.url().includes("/welcome")) {
        await page.getByLabel("I am 18 or older.").check();
        await page.getByRole("button", { name: "Continue" }).click();
      }
      await page.goto("/account");
      test.skip(page.url().includes("/signin"), "the account page needs the single-user sign-in the e2e server runs with");
      const card = page.getByTestId("account-phone-card");
      await expect(card.getByRole("link", { name: "Show me how" })).toBeVisible();
      await expect(card.getByTestId("install-app")).toHaveCount(0);
      await pretendChromeCanInstall(page);
      const button = card.getByRole("button", { name: "Install StoryStar" });
      await expect(button).toBeVisible();
      await expect(button).toHaveClass(/ss-link/);
      await expect(card.locator(".ss-btn")).toHaveCount(0);
      // At least 44px to tap.
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await fitsThePhone(page);
      fs.mkdirSync(SHOTS, { recursive: true });
      await card.screenshot({ path: path.join(SHOTS, `account-card-390-${theme}-android-install.png`) });
      await button.click();
      await expect.poll(() => promptedTimes(page)).toBe(1);
      await expect(button).toHaveCount(0);
    });
  }
});

test.describe("on an iPad, which names itself as a Mac", () => {
  test.use({ userAgent: UA.mac, viewport: { width: 820, height: 1180 } });
  test("opens the iPhone and iPad steps once the touch screen is seen", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the device is set here, so one project is enough");
    await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "maxTouchPoints", { get: () => 5 }));
    await page.goto("/home-screen");
    await expect.poll(() => openSteps(page)).toEqual(["iphone"]);
  });
  test("a Mac with no touch screen gets the computer steps", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the device is set here, so one project is enough");
    await page.goto("/home-screen");
    await expect.poll(() => openSteps(page)).toEqual(["computer"]);
    await expect(page.getByTestId("home-screen-qr")).toBeVisible();
  });
});

for (const theme of ["daytime", "bedtime"] as const) {
  test(`${theme}: the account page has a quiet StoryStar on your phone card`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
    await page.setViewportSize({ width: 390, height: 844 });
    await useTheme(page, theme);
    await page.goto("/");
    if (page.url().includes("/welcome")) {
      await page.getByLabel("I am 18 or older.").check();
      await page.getByRole("button", { name: "Continue" }).click();
    }
    await page.goto("/account");
    test.skip(page.url().includes("/signin"), "the account page needs the single-user sign-in the e2e server runs with");
    const card = page.getByTestId("account-phone-card");
    await expect(card.getByRole("heading", { level: 2, name: "StoryStar on your phone" })).toBeVisible();
    await expect(card.getByRole("link", { name: "Show me how" })).toHaveAttribute("href", "/home-screen");
    await expect(card.locator(".ss-btn")).toHaveCount(0);
    const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
    expect(scroll, "page is wider than the window").toBeLessThanOrEqual(width);
    fs.mkdirSync(SHOTS, { recursive: true });
    await card.screenshot({ path: path.join(SHOTS, `account-card-390-${theme}.png`) });
  });
}

test("a link to one set of steps opens it, and the footer links to the page", async ({ page }) => {
  await page.goto("/shipping");
  await page.getByRole("contentinfo").getByRole("link", { name: "StoryStar on your phone" }).click();
  await expect(page).toHaveURL(/\/home-screen$/);
  await expect(page.getByRole("heading", { level: 1, name: "StoryStar on your home screen" })).toBeVisible();
  // On this page (only the address's #part changes) and when the page loads with it.
  await page.goto("/home-screen#android");
  await expect.poll(() => openSteps(page)).toContain("android");
  await page.goto("/shipping");
  await page.goto("/home-screen#computer");
  await expect.poll(() => openSteps(page)).toContain("computer");
  await expect(page.getByTestId("home-screen-qr")).toBeVisible();
});

/** Pretends this tab is the installed app: it reports display-mode `mode`, as iPhone's reports fullscreen. */
const asInstalledApp = (page: Page, mode: "fullscreen" | "standalone") =>
  page.addInitScript((m) => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q: string) => (q === `(display-mode: ${m})` ? ({ ...real(q), matches: true, media: q } as MediaQueryList) : real(q));
  }, mode);

/** Answers the app's "this account opened me" call here, so the e2e server's one shared account keeps showing tips to the other tests (tests/installed-app.test.ts checks the server's side). */
async function answerAppMemory(page: Page) {
  const told: string[] = [];
  await page.route("**/api/home-screen-app", (route) => {
    told.push(route.request().method());
    return route.fulfill({ status: 204 });
  });
  return told;
}

test.describe("inside the home screen app on an iPhone", () => {
  test.use({ userAgent: UA.iphone, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("the account card is hidden, the footer link stays, the mark comes back if it goes, and the app tells our server once", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the device is set here, so one project is enough");
    await asInstalledApp(page, "fullscreen");
    const told = await answerAppMemory(page);
    await page.goto("/account");
    await expect(page.locator("html")).toHaveAttribute("data-app", "installed");
    // If React redraws <html> and drops the attribute, it is put back (components/homeScreen/KeepInstalledMark.tsx).
    await page.evaluate(() => document.documentElement.removeAttribute("data-app"));
    await expect(page.locator("html")).toHaveAttribute("data-app", "installed");
    test.skip(page.url().includes("/signin"), "the account page needs the single-user sign-in the e2e server runs with");
    await expect.poll(() => told).toEqual(["POST"]);
    await expect(page.getByTestId("account-email")).toBeVisible();
    // The real card, not a stand-in: hidden inside the app, where it would only say to add the app.
    await expect(page.getByTestId("account-phone-card")).toBeHidden();
    await expect(page.getByRole("contentinfo").getByRole("link", { name: "StoryStar on your phone" })).toBeVisible();
    // Once per page load.
    expect(told).toEqual(["POST"]);
  });
});

test("StoryStar installed on a computer hides the tips in its own window but never tells our server", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "a computer, so the desktop project");
  await asInstalledApp(page, "standalone");
  const told = await answerAppMemory(page);
  await page.goto("/account");
  test.skip(page.url().includes("/signin"), "the account page needs the single-user sign-in the e2e server runs with");
  await expect(page.locator("html")).toHaveAttribute("data-app", "installed");
  await expect(page.getByTestId("account-phone-card")).toBeHidden();
  await page.waitForTimeout(500);
  expect(told).toEqual([]);
});

test("a computer's browser in full screen is not the app", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "a computer, so the desktop project");
  await asInstalledApp(page, "fullscreen");
  await page.goto("/home-screen");
  await expect(page.getByRole("heading", { level: 1, name: "StoryStar on your home screen" })).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute("data-app", "installed");
});

test("a finished book has a quiet tip under it that Hide this tip hides for good, and the 390px shots in both themes", async ({ page, context, browser }, info) => {
  test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
  }
  await page.goto("/account");
  test.skip(page.url().includes("/signin"), "this needs the single-user sign-in the e2e server runs with");

  // A book, made with the offline story and pictures.
  const name = `Hazel${Date.now() % 100000}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)]);
  await page.goto("/children/new");
  await page.locator("input[name=firstName]").fill(name);
  await page.locator("input[name=age]").fill("5");
  await page.locator("input[value=she]").check();
  await page.getByRole("button", { name: "Next: add photos" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Photos of/ })).toBeVisible();
  await page.getByRole("link", { name: /^← / }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await page.goto("/");
  await page.getByTestId("child-shelf").filter({ has: page.getByRole("heading", { level: 2, name }) }).getByRole("link", { name: "New book" }).click();
  await expect(page.locator("html[data-code=ready]")).toHaveCount(1);
  await page.getByTestId("no-additional-characters").check();
  await page.getByTestId("create-book").click();
  await expect(page).toHaveURL(/\/books\/\w+$/);
  const book = new URL(page.url()).pathname;
  // The address changes while the loading screen shows: wait for the book page itself first.
  await expect(page.getByTestId("book-title")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("progress")).toBeHidden({ timeout: 180_000 });
  await expect(page.getByTestId("order-book")).toBeVisible();

  const tip = page.getByTestId("book-ready-tip");
  for (const theme of ["daytime", "bedtime"] as const) {
    await page.goto(`${book}?theme=${theme}`);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(tip).toBeVisible();
    await expect(tip).toHaveText("Read it again at bedtime in one tap. Show me how · Hide this tip");
    await expect(tip.getByRole("link", { name: "Show me how" })).toHaveAttribute("href", "/home-screen");
    await expect(tip.getByRole("button", { name: "Hide this tip" })).toHaveClass(/ss-link/);
    // Its links sit in one row and are each at least 44px tall to tap.
    for (const control of [tip.getByRole("link", { name: "Show me how" }), tip.getByRole("button", { name: "Hide this tip" })]) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const [how, hide] = [await tip.getByRole("link", { name: "Show me how" }).boundingBox(), await tip.getByRole("button", { name: "Hide this tip" }).boundingBox()];
    expect(Math.abs(how!.y + how!.height / 2 - (hide!.y + hide!.height / 2)), "Hide this tip is on the same row as Show me how").toBeLessThan(12);
    // No Install link off Android.
    await expect(tip.getByTestId("install-app")).toHaveCount(0);
    // "Order a printed copy" stays the one persimmon button.
    await expect(page.locator("main .ss-btn--primary")).toHaveCount(1);
    await expect(page.locator("main .ss-btn--primary")).toContainText("Order a printed copy");
    // The note's colors come from the tokens: never the ballet pink or buttercup as text.
    const color = await tip.evaluate((el) => getComputedStyle(el).color);
    expect(color).toBe(theme === "daytime" ? "rgb(30, 42, 79)" : "rgb(246, 239, 226)");
    await fitsThePhone(page);
    fs.mkdirSync(SHOTS, { recursive: true });
    await tip.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: path.join(SHOTS, `book-ready-tip-390-${theme}.png`) });
    await tip.screenshot({ path: path.join(SHOTS, `book-ready-tip-390-${theme}-close.png`) });
  }

  // On an Android phone, once Chrome can install StoryStar, the tip has a quiet Install StoryStar link too.
  // The e2e server is single-user, so a second phone-sized window opens the same book.
  const android = await browser.newContext({ userAgent: UA.android, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const phone = await android.newPage();
    await withoutInstallMethod(phone);
    await phone.goto(book);
    const phoneTip = phone.getByTestId("book-ready-tip");
    await expect(phoneTip).toBeVisible();
    await expect(phoneTip.getByTestId("install-app")).toHaveCount(0);
    await pretendChromeCanInstall(phone);
    const install = phoneTip.getByRole("button", { name: "Install StoryStar" });
    await expect(install).toBeVisible();
    await expect(install).toHaveClass(/ss-link/);
    expect((await install.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(phoneTip).toHaveText("Read it again at bedtime in one tap. Show me how · Hide this tip Install StoryStar");
    // On a line of its own under Show me how and Hide this tip, which stay in one row.
    const [how, hide] = [await phoneTip.getByRole("link", { name: "Show me how" }).boundingBox(), await phoneTip.getByRole("button", { name: "Hide this tip" }).boundingBox()];
    expect(Math.abs(how!.y - hide!.y)).toBeLessThan(12);
    expect((await install.boundingBox())!.y).toBeGreaterThanOrEqual(how!.y + how!.height - 1);
    // Still the one persimmon button on the page: "Order a printed copy".
    await expect(phone.locator("main .ss-btn--primary")).toHaveCount(1);
    await fitsThePhone(phone);
    fs.mkdirSync(SHOTS, { recursive: true });
    await phoneTip.screenshot({ path: path.join(SHOTS, "book-ready-tip-390-daytime-android-install.png") });
    await install.click();
    await expect.poll(() => promptedTimes(phone)).toBe(1);
    await expect(install).toHaveCount(0);
  } finally {
    await android.close();
  }

  // The home page shows its own tip below the shelves while there's a ready book.
  await page.goto("/");
  await expect(page.getByTestId("home-tip")).toBeVisible();
  await expect(page.getByTestId("home-tip")).toContainText("Keep your bookshelf one tap away on your phone's home screen.");

  // Hide it: it goes at once, and stays gone after a reload and on the other pages.
  await page.goto(book);
  await tip.getByRole("button", { name: "Hide this tip" }).click();
  await expect(tip).toHaveCount(0);
  const cookie = (await context.cookies()).find((c) => c.name === "ss-tips");
  expect(cookie).toMatchObject({ value: "hidden", path: "/", httpOnly: true, sameSite: "Lax" });
  // About a year.
  expect(cookie!.expires * 1000 - Date.now()).toBeGreaterThan(360 * 24 * 3600 * 1000);
  await page.reload();
  await expect(page.getByTestId("order-book")).toBeVisible();
  await expect(tip).toHaveCount(0);
  await page.goto("/");
  await expect(page.getByTestId("child-shelf").first()).toBeVisible();
  await expect(page.getByTestId("home-tip")).toHaveCount(0);
  // The account card and the footer link stay for anyone who changes their mind.
  await page.goto("/account");
  await expect(page.getByTestId("account-phone-card")).toBeVisible();
  await expect(page.getByRole("contentinfo").getByRole("link", { name: "StoryStar on your phone" })).toBeVisible();
});
