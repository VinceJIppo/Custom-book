import { expect, test } from "@playwright/test";

// The first visit of a new account asks if they are 18.
test.beforeEach(async ({ page }) => {
  await page.goto("/admin/coupons");
  if (!page.url().includes("/welcome")) return;
  await page.getByLabel("I am 18 or older.").check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
});

/** An admin makes a coupon for a friend, who opens its link and saves it. */
test("a coupon is made, sent and saved", async ({ page }, info) => {
  const note = `Aunt Rose ${info.project.name} ${Date.now()}`;
  await page.goto("/admin/coupons");
  const form = page.getByTestId("coupon-form");
  const make = page.getByTestId("make-coupon");
  await form.getByLabel("Who is it for?").fill(note);
  await form.getByRole("radio", { name: /Money off/ }).check();
  await form.getByLabel("Dollars off").fill("9999");
  await make.click();
  await expect(form.getByRole("alert")).toHaveText("Choose between $1 and $200.");

  // What was picked is still what is ticked, and what is ticked is what gets made.
  await expect(form.getByRole("radio", { name: /Money off/ })).toBeChecked();
  await expect(form.getByLabel("Who is it for?")).toHaveValue(note);
  await form.getByRole("radio", { name: /One whole book/ }).check();
  await expect(form.getByLabel("Dollars off")).toHaveCount(0);
  await expect(form.getByRole("checkbox", { name: "Cover standard shipping too" })).toBeChecked();
  await make.click();
  const share = page.getByTestId("coupon-share");
  await expect(share).toContainText(`For ${note}: One free book with shipping.`);

  const link = new URL(await share.getByTestId("gift-url").inputValue()).pathname;
  expect(link).toMatch(/^\/coupon\/STAR-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  await page.goto(link);
  await expect(page.getByTestId("coupon")).not.toContainText("Aunt Rose");
  await page.getByTestId("coupon-save").click();
  await expect(page.getByTestId("coupon-start")).toBeVisible();

  // Turned off, its link says so.
  await page.goto("/admin/coupons");
  page.on("dialog", (d) => d.accept());
  await page.getByRole("button", { name: `Turn off the coupon for ${note}` }).click();
  await expect(page.getByRole("button", { name: `Turn on the coupon for ${note}` })).toBeVisible();
  await page.goto(link);
  await expect(page.getByTestId("coupon-problem")).toContainText("This coupon has been turned off.");
});

/** The texts that go with a coupon open the phone's share sheet, or are copied where there is none. */
test("a coupon for a test order or a free book comes with two texts to send", async ({ page, context, browserName }, info) => {
  await context.addInitScript(() => {
    const w = window as unknown as { sent: ShareData[]; share: "on" | "off" | "broken" };
    w.sent = [];
    const how = localStorage.getItem("test-share");
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value:
        how === "off"
          ? undefined
          : async (d: ShareData) => {
              w.sent.push(d);
              if (how === "broken") throw new DOMException("no", "NotAllowedError");
            },
    });
  });
  if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const sent = () => page.evaluate(() => (window as unknown as { sent: ShareData[] }).sent);
  const share = page.getByTestId("coupon-share");
  for (const [kind, words] of [
    [/Test order/, "This link gives you a free test book: "],
    [/One whole book/, "This link covers one free hardcover book and standard shipping: "],
  ] as const) {
    await page.evaluate(() => localStorage.setItem("test-share", "on"));
    await page.goto("/admin/coupons");
    const form = page.getByTestId("coupon-form");
    await form.getByLabel("Who is it for?").fill(`Aunt Rose ${info.project.name} ${Date.now()}`);
    await form.getByRole("radio", { name: kind }).check();
    await page.getByTestId("make-coupon").click();
    await expect(share).toContainText("Your coupon is ready");
    const link = await share.getByTestId("gift-url").inputValue();
    await share.getByRole("button", { name: "Send long text" }).click();
    await share.getByRole("button", { name: "Send short text" }).click();
    const [long, short] = await sent();
    // One link, in the words.
    for (const s of [long, short]) expect([s.url, s.text!.split(link).length]).toEqual([undefined, 2]);
    expect(long.text).toContain(`${words}${link}`);
    expect(long.text!.length).toBeGreaterThan(short.text!.length);
    await share.getByText("Read both texts").click();
    await expect(share.getByTestId("coupon-texts")).toContainText(words);
    if (process.env.SHOTS)
      for (const theme of ["daytime", "bedtime"]) {
        await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
        await share.screenshot({ path: `${process.env.SHOTS}/${info.project.name}-coupon-${kind.source.split(" ")[0]}-${theme}.png` });
      }

    // A share sheet that won't open, and a computer without one: the text is copied.
    for (const [how, button] of [
      ["broken", "Send long text"],
      ["off", "Copy long text"],
    ]) {
      await page.evaluate((h) => localStorage.setItem("test-share", h), how);
      await page.evaluate(() => navigator.clipboard.writeText(""));
      await page.reload();
      await share.getByRole("button", { name: button }).click();
      await expect(share.getByTestId("gift-share-said")).toHaveText("Copied the long text. Paste it into a text or an email.");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(long.text);
      await share.getByTestId("gift-copy").click();
      await expect(share.getByTestId("gift-share-said")).toHaveText("Copied the link. Paste it into a text or an email.");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  }
});
