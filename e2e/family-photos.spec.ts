import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The family photo sorter (admin preview) on a phone-sized window, in both themes. The desktop
// project runs it once at 390 by 844. The local single-user account is an admin (lib/admin.ts:
// with ADMIN_EMAILS empty, the single user is the admin), so it can open /family/photos.
test.use({ viewport: { width: 390, height: 844 } });

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "family-photos");
const photos = ["family-1.jpg", "family-2.jpg", "family-3.jpg"].map((f) => path.join(FIXTURES, f));

/** A unique, letters-only name for this run. */
const unique = (prefix: string) => `${prefix}${`${Date.now() % 100000}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`;

async function onboard(page: Page, theme: "daytime" | "bedtime") {
  await page.addInitScript((t) => {
    try {
      localStorage.setItem("ss-theme", t);
    } catch {}
  }, theme);
  await page.goto("/");
  if (page.url().includes("/welcome")) {
    await page.getByLabel("I am 18 or older.").check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/welcome"));
  }
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

async function expectNoSideScroll(page: Page) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll, "page is wider than the window").toBeLessThanOrEqual(width);
}

/** Every h1 and h2 starts with a capital letter and has no comma. */
async function expectCleanHeadings(page: Page) {
  const headings = await page.locator("h1, h2").allTextContents();
  expect(headings.length).toBeGreaterThan(0);
  for (const h of headings.map((t) => t.trim()).filter(Boolean)) {
    expect(h, `heading "${h}" starts with a capital`).toMatch(/^[A-Z0-9]/);
    expect(h, `heading "${h}" has no comma`).not.toContain(",");
  }
}

const primaries = (page: Page) => page.locator(".ss-btn--primary");

/**
 * Watches the page from its first paint: every time the DOM changes while the "Looking at photo"
 * card or the "making" card is on screen, it notes how many primary buttons there are. Both
 * states must have none.
 */
async function watchPrimaries(page: Page) {
  await page.addInitScript(() => {
    const seen = { looking: 0, making: 0, lookingMax: 0, makingMax: 0 };
    (window as unknown as { __primaries: typeof seen }).__primaries = seen;
    const check = () => {
      const n = document.querySelectorAll(".ss-btn--primary").length;
      if (document.querySelector("[data-testid=looking]")) {
        seen.looking++;
        seen.lookingMax = Math.max(seen.lookingMax, n);
      }
      if (document.querySelector("[data-testid=making]")) {
        seen.making++;
        seen.makingMax = Math.max(seen.makingMax, n);
      }
    };
    const start = () => new MutationObserver(check).observe(document.documentElement, { subtree: true, childList: true, attributes: true });
    if (document.documentElement) start();
    else document.addEventListener("DOMContentLoaded", start);
  });
}

const primaryCounts = (page: Page) => page.evaluate(() => (window as unknown as { __primaries: { looking: number; making: number; lookingMax: number; makingMax: number } }).__primaries);

/**
 * Of the face tiles labelled `fromLabel`, the one whose thumbnail looks most like the thumbnail of
 * `like` (family-3's only face is the same painted person as one face in family-1).
 */
async function mostAlike(page: Page, fromLabel: string, like: string): Promise<number> {
  return page.evaluate(
    ({ fromLabel, like }) => {
      const pixels = (img: HTMLImageElement) => {
        const c = document.createElement("canvas");
        c.width = c.height = 24;
        const ctx = c.getContext("2d")!;
        ctx.drawImage(img, 0, 0, 24, 24);
        return ctx.getImageData(0, 0, 24, 24).data;
      };
      const tiles = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-testid=face-tile]"));
      const target = tiles.find((t) => t.getAttribute("aria-label") === like)!;
      const want = pixels(target.querySelector("img")!);
      const options = tiles.filter((t) => t.getAttribute("aria-label") === fromLabel);
      let best = 0;
      let bestDiff = Infinity;
      options.forEach((t, i) => {
        const got = pixels(t.querySelector("img")!);
        let diff = 0;
        for (let j = 0; j < got.length; j++) diff += Math.abs(got[j] - want[j]);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = i;
        }
      });
      return best;
    },
    { fromLabel, like },
  );
}

for (const theme of ["daytime", "bedtime"] as const) {
  test(`${theme}: an admin sorts three family photos into two characters, all on this device`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
    test.setTimeout(180_000);

    // Nothing may go to another site: not the photos, not the finder's files.
    const offSite: string[] = [];
    const record = (url: string) => {
      if (url.startsWith("data:")) return;
      const inner = url.startsWith("blob:") ? url.slice(5) : url;
      let host = "";
      try {
        host = new URL(inner).hostname;
      } catch {
        offSite.push(url);
        return;
      }
      if (host !== "localhost") offSite.push(url);
    };
    page.on("request", (r) => record(r.url()));
    page.on("websocket", (ws) => record(ws.url()));

    await watchPrimaries(page);
    await onboard(page, theme);
    const kid = unique("Robin");
    const mom = unique("Rosa");

    // Start: one primary (Choose photos), which waits for the permission box.
    await page.goto("/family/photos");
    const screen = page.getByTestId("family-photos");
    await expect(screen).toHaveAttribute("data-state", "start");
    await expect(page.getByRole("heading", { level: 1, name: "Add your family from photos" })).toBeVisible();
    const consent = page.getByTestId("family-photos-consent");
    await expect(consent).toBeEnabled({ timeout: 30_000 });
    await expect(consent).not.toBeChecked();
    await expect(page.getByTestId("choose-photos")).toBeDisabled();
    await expect(primaries(page)).toHaveCount(1);
    await expectCleanHeadings(page);
    await expectNoSideScroll(page);

    await consent.check();
    await expect(page.getByTestId("choose-photos")).toBeEnabled();
    await page.getByTestId("choose-photos").setInputFiles(photos);

    // The browser looks at each photo and shows the faces: 2, 2 and 1.
    await expect(screen).toHaveAttribute("data-state", "sorting");
    const faces = page.getByTestId("face-tile");
    await expect(faces).toHaveCount(5, { timeout: 90_000 });
    await expect(page.getByTestId("looking")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Face from photo 1" })).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Face from photo 2" })).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Face from photo 3" })).toHaveCount(1);
    await expect(page.getByTestId("too-small-note")).toHaveCount(0);
    await expect(page.getByTestId("unreadable-note")).toHaveCount(0);
    await expect(primaries(page)).toHaveCount(0);
    await expectCleanHeadings(page);
    await expectNoSideScroll(page);

    // The first person: the face in photo 1 that is the same child as photo 3's.
    const kidIn1 = await mostAlike(page, "Face from photo 1", "Face from photo 3");
    const kidFace = page.getByRole("button", { name: "Face from photo 1" }).nth(kidIn1);
    const momFace = page.getByRole("button", { name: "Face from photo 1" }).nth(1 - kidIn1);
    await kidFace.click();
    const cards = page.getByTestId("photo-card");
    await expect(cards).toHaveCount(1);
    const first = cards.nth(0);
    // The card opens with its name box focused (in the tap, so a phone raises its keyboard).
    await expect(first.getByTestId("card-name")).toBeFocused();
    await page.keyboard.type(kid);
    await expect(first.getByTestId("card-name")).toHaveValue(kid);
    await expect(kidFace).toHaveAttribute("aria-pressed", "true");
    await first.getByRole("button", { name: "Girl" }).click();
    await first.getByRole("button", { name: "6 years old" }).click();
    await expect(first.getByRole("button", { name: "6 years old" })).toHaveAttribute("aria-pressed", "true");
    // Complete now: one primary.
    await expect(page.getByTestId("make-characters")).toHaveText("Make 1 character");
    await expect(primaries(page)).toHaveCount(1);

    // Their second photo: the one face in photo 3.
    const kidFace3 = page.getByRole("button", { name: "Face from photo 3" });
    await kidFace3.click();
    await expect(kidFace3).toHaveAttribute("aria-pressed", "true");
    await expect(first.getByRole("img", { name: `Photo 2 of ${kid}` })).toBeVisible();
    await expect(page.getByTestId("helper")).toHaveText(`Adding photos of ${kid} (2 of 3)`);
    // Two faces in one photo are never the same person: Mom's face in photo 1 is greyed out and a tap does nothing.
    await expect(momFace).toHaveAttribute("aria-disabled", "true");
    await expect(momFace).toBeDisabled();
    // A tap on it anyway (Playwright won't tap a disabled button unless forced).
    await momFace.click({ force: true });
    await expect(cards).toHaveCount(1);
    await expect(first.getByRole("img")).toHaveCount(2);
    // Faces in photo 2 are still free.
    for (const f of await page.getByRole("button", { name: "Face from photo 2" }).all()) await expect(f).not.toHaveAttribute("aria-disabled", "true");

    // The second person.
    await page.getByTestId("add-someone-else").click();
    await expect(page.getByTestId("add-someone-else")).toHaveCount(0);
    await expect(momFace).not.toHaveAttribute("aria-disabled", "true");
    await momFace.click();
    await expect(cards).toHaveCount(2);
    const second = cards.nth(1);
    await expect(second.getByTestId("card-name")).toBeFocused();
    await page.keyboard.type(mom);
    await second.getByRole("button", { name: "Mom" }).click();
    await expect(second.getByRole("button", { name: "Mom (chosen)" })).toBeVisible();
    // Each face shows whose it is.
    await expect(kidFace).toContainText(kid);
    await expect(momFace).toContainText(mom);

    const makeButton = page.getByTestId("make-characters");
    await expect(makeButton).toHaveText("Make 2 characters");
    await expect(primaries(page)).toHaveCount(1);
    await expectCleanHeadings(page);
    await expectNoSideScroll(page);

    // Make: the photos are cut here and saved through the family save, then on to "Your new characters".
    await makeButton.click();
    await page.waitForURL(/\/family\/ready\?people=[a-z0-9]+,[a-z0-9]+$/i, { timeout: 90_000 });
    for (const name of [kid, mom]) await expect(page.getByRole("heading", { level: 2, name })).toBeVisible({ timeout: 30_000 });
    await expectCleanHeadings(page);
    await expectNoSideScroll(page);

    // The looking and making states were both on screen, and neither had a primary button (the
    // move to "Your new characters" is in-app, so the watch from the start of the visit is still here).
    const seen = await primaryCounts(page);
    expect(seen.looking, "the looking state was seen").toBeGreaterThan(0);
    expect(seen.lookingMax, "primary buttons while looking").toBe(0);
    expect(seen.making, "the making state was seen").toBeGreaterThan(0);
    expect(seen.makingMax, "primary buttons while making").toBe(0);
    expect(offSite, "requests to other sites").toEqual([]);
  });
}

test("a finder model file that doesn't download says so instead of looking forever", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
  test.setTimeout(120_000);
  // The detector library swallows a failed download and hands back an empty model: the page must
  // notice, not wait on it.
  await page.route("**/family-finder/v1/models/blazeface.bin", (r) => r.fulfill({ status: 404, body: "" }));
  await onboard(page, "daytime");
  await page.goto("/family/photos");
  await page.getByTestId("family-photos-consent").check();
  await expect(page.getByText("This browser can't look through photos here.")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("choose-photos")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Add people one at a time" }).first()).toBeVisible();
  await expect(page.getByTestId("looking")).toHaveCount(0);
});
