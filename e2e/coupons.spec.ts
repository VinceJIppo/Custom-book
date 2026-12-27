import { expect, test } from "@playwright/test";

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
