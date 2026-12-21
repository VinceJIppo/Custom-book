import { expect, test, type Page } from "@playwright/test";

/**
 * Signing in with the 6-digit code from the sign-in email (lib/auth/magicLink.ts), as a phone's
 * Home Screen app does: it is its own installed app (app/manifest.ts) with its own sign-in, and the
 * email's link always opens in Safari. The offline mock email shows the code on the screen in development.
 *
 * Runs only against a server that signs people in by email (AUTH_MODE=email). The usual e2e server
 * is single-user, where /signin goes straight to the home page, so these skip there. One run asks for
 * 9 emails to new addresses from one network, under the 10 an hour SIGNIN_LINKS_PER_NETWORK_PER_HOUR
 * allows; to run it again within the hour, give the server a fresh database or a higher limit:
 *   AUTH_MODE=email EMAIL_PROVIDER=mock SIGNIN_LINKS_PER_NETWORK_PER_HOUR=1000 npm run dev
 *
 * SIGNIN_SHOTS: the folder for the 390px screenshots of the code screen (default test-results).
 */
const SHOTS = process.env.SIGNIN_SHOTS ?? "test-results";

/** Opens /signin; false when the server doesn't sign anyone in (single-user mode). */
async function signInPage(page: Page, query = "") {
  await page.goto(`/signin${query}`);
  return new URL(page.url()).pathname === "/signin";
}

/** Asks for a sign-in email and returns the code and link the development screen shows. */
async function askForEmail(page: Page, email: string) {
  await page.getByLabel("Your email").fill(email);
  await page.getByTestId("send-link").click();
  await expect(page.getByTestId("link-sent")).toContainText("We sent a sign-in link and a 6-digit code to");
  const code = (await page.getByTestId("dev-code").innerText()).trim();
  expect(code).toMatch(/^\d{6}$/);
  const link = (await page.getByTestId("dev-link").getAttribute("href"))!;
  return { code, link };
}

const other = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");
const address = (name: string) => `${name}-${test.info().project.name}-${Date.now()}@example.com`;

test("a code typed in signs this browser in, after a wrong one and a reload", async ({ page, context }) => {
  test.skip(!(await signInPage(page)), "The server is single-user; start it with AUTH_MODE=email to run this.");
  const email = address("code");
  const { code } = await askForEmail(page, email);
  // The address is never in the page's address.
  expect(page.url()).not.toContain("example.com");
  const box = page.getByLabel("6-digit code from the email");
  await expect(box).toHaveAttribute("inputmode", "numeric");
  await expect(box).toHaveAttribute("autocomplete", "one-time-code");
  await expect(box).toHaveAttribute("maxlength", "6");

  await box.fill(other(code));
  await page.getByTestId("code-signin").click();
  await expect(page.getByTestId("code-problem")).toHaveText("That code isn't right. Check it against the newest email from us and try again. 4 tries left.");
  expect((await context.cookies()).some((c) => c.name === "storystar_session")).toBe(false);

  // A reload (an iPhone often reloads a Home Screen app after a trip to Mail) keeps the code box.
  await page.reload();
  await expect(page.getByTestId("link-sent")).toContainText(email);
  // Typed with a space and a dash: the box keeps only the digits.
  await box.pressSequentially(`${code.slice(0, 3)} -${code.slice(3)}`);
  await expect(box).toHaveValue(code);
  await page.getByTestId("code-signin").click();
  // Signed in as the link would: a new account goes on to the age check.
  await page.waitForURL("**/welcome");
  const cookies = await context.cookies();
  expect(cookies.find((c) => c.name === "storystar_session")?.httpOnly).toBe(true);
  expect(cookies.find((c) => c.name === "storystar_signin")).toBeUndefined();
});

test("a pasted code with a space goes in whole", async ({ page }) => {
  test.skip(!(await signInPage(page)), "The server is single-user; start it with AUTH_MODE=email to run this.");
  const { code } = await askForEmail(page, address("paste"));
  const box = page.getByLabel("6-digit code from the email");
  await box.focus();
  await box.evaluate((el, text) => {
    const data = new DataTransfer();
    data.setData("text", text);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, `${code.slice(0, 3)} ${code.slice(3)}`);
  await expect(box).toHaveValue(code);
  await page.getByTestId("code-signin").click();
  await page.waitForURL("**/welcome");
});

test("the link in the same email stops working once its code has signed in", async ({ page, browser }) => {
  test.skip(!(await signInPage(page)), "The server is single-user; start it with AUTH_MODE=email to run this.");
  const { code, link } = await askForEmail(page, address("once"));
  await page.getByLabel("6-digit code from the email").fill(code);
  await page.getByTestId("code-signin").click();
  await page.waitForURL("**/welcome");
  // The link, in another browser (as Safari is to a Home Screen app).
  const safari = await browser.newContext();
  const linkPage = await safari.newPage();
  await linkPage.goto(link);
  await linkPage.getByTestId("confirm-signin").click();
  await expect(linkPage.getByText("This sign-in link has expired or was already used.")).toBeVisible();
  await safari.close();
});

test("the code screen at 390px, in Daytime and Bedtime", async ({ browser }) => {
  test.skip(test.info().project.name !== "phone", "One run is enough: it sets its own phone width.");
  for (const theme of ["daytime", "bedtime"] as const) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const page = await context.newPage();
    test.skip(!(await signInPage(page, `?theme=${theme}`)), "The server is single-user; start it with AUTH_MODE=email to run this.");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const { code } = await askForEmail(page, address(`shot-${theme}`));
    await page.getByLabel("6-digit code from the email").fill(other(code));
    await page.getByTestId("code-signin").click();
    await expect(page.getByTestId("code-problem")).toBeVisible();
    // One persimmon button on the card, and nothing wider than the phone.
    await expect(page.getByTestId("link-sent").locator(".ss-btn--primary")).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: `${SHOTS}/signin-code-390-${theme}.png`, fullPage: true });
    await context.close();
  }
});

test("a signed-out visit to a page that needs an account comes back to that page after the code", async ({ page, context }) => {
  test.skip(test.info().project.name !== "phone", "One run is enough: a home screen app on a phone is where this matters.");
  test.skip(!(await signInPage(page)), "The server is single-user; start it with AUTH_MODE=email to run this.");
  // An account that has been through the age check, then signed out (as a home screen app is, apart from Safari).
  const email = address("next");
  const first = await askForEmail(page, email);
  await page.getByLabel("6-digit code from the email").fill(first.code);
  await page.getByTestId("code-signin").click();
  await page.waitForURL("**/welcome");
  await page.getByLabel("I am 18 or older.").check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL((url) => url.pathname === "/");
  await context.clearCookies();

  // The page asked for, with its query: sign-in remembers it, in the sign-in page's own address.
  const wanted = "/people/new?add=child";
  await page.goto(wanted);
  await page.waitForURL("**/signin?**");
  expect(new URL(page.url()).searchParams.get("next")).toBe(wanted);
  const { code, link } = await askForEmail(page, email);
  // The emailed link carries it too, for the browser the link opens in.
  expect(new URL(link).searchParams.get("next")).toBe(wanted);
  // A reload (an iPhone often reloads a home screen app after a trip to Mail) keeps it.
  await page.reload();
  expect(new URL(page.url()).searchParams.get("next")).toBe(wanted);
  await page.getByLabel("6-digit code from the email").fill(code);
  await page.getByTestId("code-signin").click();
  await page.waitForURL((url) => url.pathname + url.search === wanted);
  await expect(page.getByRole("heading", { name: "Add family members" })).toBeVisible();

  // A next that leads to another site is dropped before it reaches either form.
  await context.clearCookies();
  await page.goto("/signin?next=" + encodeURIComponent("//evil.example"));
  await expect(page.getByTestId("send-link")).toBeVisible();
  await expect(page.locator('input[name="next"]')).toHaveCount(0);
});
