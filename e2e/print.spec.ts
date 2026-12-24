import { expect, test } from "@playwright/test";

test("make print files, check them, then order a printed copy and follow its status", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "one run is enough for this flow");
  test.setTimeout(240_000);
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
  }
  await page.goto("/children/new");
  // Four letters from the time: earlier runs' children stay in the local database.
  const name = `Pi${[...String(Date.now() % 10_000).padStart(4, "0")].map((d) => "abcdefghij"[Number(d)]).join("")}`;
  await page.locator("input[name=firstName]").fill(name);
  await page.locator("input[name=age]").fill("4");
  await page.locator("input[value=she]").check();
  await page.getByRole("button", { name: "Next: add photos" }).click();
  await expect(page.getByRole("heading", { level: 1, name: new RegExp(`Photos of`) })).toBeVisible();
  await page.getByRole("link", { name: /^← / }).click();
  // This child's own New book link (the page also has Make a new book, and other tests' children).
  await page.getByTestId("child-shelf").filter({ hasText: name }).getByRole("link", { name: "New book" }).click();
  await page.getByTestId("create-book").click();
  await page.getByTestId("print-files").click({ timeout: 60_000 });

  await page.getByTestId("make-print-files").click();
  const exportCard = page.getByTestId("export").first();
  await expect(exportCard.getByTestId("preflight-summary")).toContainText("ready to print", { timeout: 150_000 });
  await expect(exportCard.getByTestId("preflight")).toContainText("8.75 x 8.75 in");

  const href = await exportCard.getByTestId("download-interior").getAttribute("href");
  const res = await page.request.get(href!);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("application/pdf");
  expect((await res.body()).subarray(0, 5).toString()).toBe("%PDF-");

  await exportCard.getByTestId("validate").click();
  await expect(page.getByTestId("validation-passed").first()).toBeVisible({ timeout: 60_000 });

  // The same book as a stapled booklet for a print shop: one file, and what to say at the counter.
  await exportCard.getByTestId("make-booklet").click();
  await expect(exportCard.getByTestId("download-booklet")).toContainText(/\(\d+ sheets\)/, { timeout: 60_000 });
  await expect(exportCard.getByTestId("booklet-steps")).toContainText("Finished size 8 x 8 inches.");
  const file = await page.request.get((await exportCard.getByTestId("download-booklet").getAttribute("href"))!);
  expect(file.status()).toBe(200);
  expect(file.headers()["content-disposition"]).toContain("-booklet.pdf");
  const booklet = await file.body();
  expect(booklet.subarray(0, 5).toString()).toBe("%PDF-");

  // The admin's list of every booklet has this book too, with the same file.
  const printPage = page.url();
  await page.goto("/admin/booklets");
  const line = page.getByTestId("booklets").getByRole("listitem").filter({ hasText: name });
  const listed = await page.request.get((await line.getByTestId("booklet-download").getAttribute("href"))!);
  expect(listed.headers()["content-disposition"]).toContain("-booklet.pdf");
  expect((await listed.body()).equals(booklet)).toBe(true);
  // The same book for a printer at home, in two sizes, made right after the shop's file.
  const home = page.getByTestId("home-prints").getByRole("listitem").filter({ hasText: name });
  await expect(async () => {
    await page.goto("/admin/home-printing");
    await expect(home.getByTestId("home-small")).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  for (const size of ["home-large", "home-small"]) {
    const got = await page.request.get((await home.getByTestId(size).getAttribute("href"))!);
    expect(got.status()).toBe(200);
    expect(got.headers()["content-disposition"]).toContain(`-${size}.pdf`);
    expect((await got.body()).subarray(0, 5).toString()).toBe("%PDF-");
  }
  await page.goto(printPage);

  // Phase 4: order it (mock printer, offline test checkout).
  await page.getByTestId("order-from-print").first().click();
  // The offline checkout says what it is (with Stripe it reads "Payment: secure checkout by Stripe.").
  await expect(page.getByTestId("payment-line")).toHaveText("Payment: test checkout (no card needed).");
  await page.locator("input[name=name]").fill("Grandma Rose");
  await page.locator("input[name=street1]").fill("12 Elm Street");
  await page.locator("input[name=city]").fill("Springfield");
  await page.locator("input[name=stateCode]").fill("IL");
  await page.locator("input[name=postcode]").fill("6270");
  await page.locator("input[name=phone]").fill("217-555-0100");
  await page.getByTestId("get-prices").click();
  await expect(page.getByText("Use a 5-digit ZIP code")).toBeVisible();
  await page.locator("input[name=postcode]").fill("62704");
  await page.getByTestId("get-prices").click();
  const options = page.getByTestId("shipping-options");
  await expect(options).toContainText("Standard mail");
  await expect(options).toContainText("Express (overnight)");
  await options.getByText("Ground", { exact: true }).click();
  await page.locator("textarea[name=giftNote]").fill("Happy birthday from Grandma!");
  // Pay by card in this test (the local account may have credits, which would pay it all).
  const useCredits = page.locator("input[name=useCredits]");
  if ((await useCredits.count()) && (await useCredits.isChecked())) await useCredits.uncheck();
  await page.getByTestId("checkout").click();
  await page.getByTestId("mock-pay").click();
  await expect(page.getByTestId("order-status")).toContainText("With the printer", { timeout: 30_000 });
  const orderId = /\/orders\/([^/?#]+)/.exec(page.url())![1];
  await expect(page.getByText("Happy birthday from Grandma!")).toBeVisible();
  await expect(page.getByTestId("order-history")).toContainText("Payment received");
  await page.getByTestId("check-status").click();
  await expect(page.getByTestId("order-status")).toBeVisible();

  await page.goto("/orders");
  await expect(page.getByTestId("order-list")).toContainText("Grandma Rose");
  await page.goto("/admin/orders");
  await expect(page.getByTestId("admin-orders")).toContainText("Grandma Rose");

  // Paid at the offline test checkout, so no real money: the admin can delete it, after a second step.
  const row = page.getByTestId("admin-orders").locator("tr").filter({ has: page.locator(`a[href="/orders/${orderId}"]`) });
  await expect(row.getByTestId("test-payment")).toHaveText("Test payment");
  await row.getByTestId("delete-test-order").click();
  // The pressed button goes away: focus moves to the step that replaced it, and back after Keep it.
  await expect(row.getByTestId("delete-test-order-confirm")).toBeFocused();
  await row.getByTestId("keep-test-order").click();
  await expect(row.getByTestId("delete-test-order")).toBeFocused();
  // The worker may be checking the order with the printer right then: the page then asks to try again in a minute.
  await expect(async () => {
    if (!(await page.getByTestId("test-order-deleted").count())) {
      await row.getByTestId("delete-test-order").click();
      await row.getByTestId("confirm-delete-test-order").click();
    }
    await expect(page.getByTestId("test-order-deleted")).toContainText(`Test order ${orderId.slice(-8).toUpperCase()} deleted`, { timeout: 20_000 });
  }).toPass({ timeout: 90_000 });
  await expect(page.locator(`a[href="/orders/${orderId}"]`)).toHaveCount(0);
});
