import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { photosAsText } from "./photosAsText";

// The family photo sorter on a phone-sized window. The desktop project runs it once at 390 by 844.
// It is open to every signed-in parent: the local single-user account is an admin while ADMIN_EMAILS
// is empty (lib/admin.ts) and an ordinary parent when ADMIN_EMAILS names someone else, and these tests
// pass either way (the mock checker has no hourly limit). Checks go to the mock checker, which passes
// every photo except one that is partly pure magenta (lib/providers/vision/mock.ts).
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

/**
 * Opens /family/photos on its start screen. The local admin account and the dev database are
 * shared by every test (and by anyone using the dev server), so a sort left open with a draft (a
 * test that stopped part way, a retry, manual use) shows "Pick up" first: Start over ends it (one
 * run at a time, newest first) until the start screen shows.
 */
async function startFresh(page: Page) {
  await page.goto("/family/photos");
  const screen = page.getByTestId("family-photos");
  for (let i = 0; i < 5; i++) {
    await expect(screen).toHaveAttribute("data-state", /^(start|resume)$/);
    if ((await screen.getAttribute("data-state")) !== "resume") break;
    const over = page.getByTestId("start-over");
    await expect(over).toBeEnabled({ timeout: 30_000 });
    await over.click();
    await expect(screen).toHaveAttribute("data-state", "start");
    await page.reload();
  }
  await expect(screen).toHaveAttribute("data-state", "start");
}

/**
 * Counts the photo checks sent: POST requests whose body carries a JPEG (each check sends one cut-out
 * photo). Chromium leaves file parts out of the body Playwright sees, so a multipart body counts too:
 * on this page only the photo check sends one (every other action's arguments go as plain text).
 */
function checkRequests(page: Page) {
  const seen = { count: 0 };
  page.on("request", (r) => {
    if (r.method() !== "POST") return;
    const body = r.postDataBuffer();
    const multipart = (r.headers()["content-type"] ?? "").startsWith("multipart/form-data");
    if (multipart || (body && body.includes("Content-Type: image/jpeg"))) seen.count++;
  });
  return seen;
}

/**
 * family-3.jpg with a pure magenta patch over the shirt and paper below the chin: inside the face's
 * head-and-shoulders crop (about 36% of it) and never over the face, so the finder still finds the
 * face and the mock checker refuses its crop.
 */
async function magentaPhoto(info: TestInfo): Promise<string> {
  const out = info.outputPath("family-3-magenta.jpg");
  await mkdir(path.dirname(out), { recursive: true });
  const patch = await sharp({ create: { width: 1200, height: 380, channels: 3, background: "#ff00ff" } })
    .png()
    .toBuffer();
  await sharp(path.join(FIXTURES, "family-3.jpg"))
    .composite([{ input: patch, left: 600, top: 1050 }])
    .jpeg({ quality: 90 })
    .toFile(out);
  return out;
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

/** Ticks the permission box and chooses these photos, then waits until every one has been looked at. */
async function choosePhotos(page: Page, files: string[]) {
  const consent = page.getByTestId("family-photos-consent");
  await expect(consent).toBeEnabled({ timeout: 30_000 });
  await consent.check();
  await expect(page.getByTestId("choose-photos")).toBeEnabled();
  await page.getByTestId("choose-photos").setInputFiles(files);
  await expect(page.getByTestId("family-photos")).toHaveAttribute("data-state", "sorting");
  await expect(page.getByTestId("looking")).toHaveCount(0, { timeout: 90_000 });
}

const READY_URL = /\/family\/ready\?people=[a-z0-9]+$/i;
const READY_URL_2 = /\/family\/ready\?people=[a-z0-9]+,[a-z0-9]+$/i;

for (const theme of ["daytime", "bedtime"] as const) {
  test(`${theme}: sorts three photos into two characters, checks each as it goes, and fixes a face with Undo`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
    test.setTimeout(240_000);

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
    const allAsText = await photosAsText(page);
    await onboard(page, theme);
    await startFresh(page);
    const kid = unique("Robin");
    const mom = unique("Rosa");

    // Start: one primary (Choose photos), which waits for the permission box.
    const screen = page.getByTestId("family-photos");
    await expect(page.getByRole("heading", { level: 1, name: "Add your family from photos" })).toBeVisible();
    await expect(page.getByText("Please add photos of your own family")).toBeVisible();
    await expect(screen.getByRole("link", { name: "privacy policy" })).toHaveAttribute("href", "/privacy#family-photos");
    const consent = page.getByTestId("family-photos-consent");
    await expect(consent).toBeEnabled({ timeout: 30_000 });
    await expect(consent).not.toBeChecked();
    await expect(page.getByTestId("choose-photos")).toBeDisabled();
    await expect(primaries(page)).toHaveCount(1);
    await expectCleanHeadings(page);
    await expectNoSideScroll(page);

    // The browser looks at each photo and shows the faces: 2, 2 and 1.
    await choosePhotos(page, photos);
    const faces = page.getByTestId("face-tile");
    await expect(faces).toHaveCount(5);
    await expect(page.getByRole("button", { name: "Face from photo 1" })).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Face from photo 2" })).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Face from photo 3" })).toHaveCount(1);
    await expect(page.getByTestId("unreadable-note")).toHaveCount(0);
    await expect(primaries(page)).toHaveCount(0);
    await expectCleanHeadings(page);
    await expectNoSideScroll(page);

    // The first person: the first face in photo 1.
    const kidFace = page.getByRole("button", { name: "Face from photo 1" }).nth(0);
    const momFace = page.getByRole("button", { name: "Face from photo 1" }).nth(1);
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
    // With Girl and an age, the photo is checked by itself.
    const kidPill = first.getByTestId("card-pill");
    await expect(kidPill).toHaveText(/^(Checking photos|Photos ready)$/);
    await expect(kidPill).toHaveText("Photos ready", { timeout: 20_000 });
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

    // The second person, with a second photo from photo 2.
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
    await page.getByRole("button", { name: "Face from photo 2" }).nth(0).click();
    await expect(second.getByRole("img")).toHaveCount(2);
    // Each face shows whose it is.
    await expect(kidFace).toContainText(kid);
    await expect(momFace).toContainText(mom);

    // Fixing a face: Mom's second photo moves to the kid in two taps, and Undo puts it back.
    await second.getByRole("button", { name: `Photo 2 of ${mom}` }).click();
    const menu = page.getByTestId("face-menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("heading", { level: 2, name: "Fix this photo" })).toBeVisible();
    await expect(primaries(page)).toHaveCount(1);
    await expectCleanHeadings(page);
    await expectNoSideScroll(page);
    await menu.getByRole("button", { name: `Move to ${kid}` }).click();
    await expect(menu).toHaveCount(0);
    await expect(page.getByTestId("undo-status")).toContainText(`Moved to ${kid}.`);
    await expect(first.getByRole("img")).toHaveCount(3);
    await expect(second.getByRole("img")).toHaveCount(1);
    await page.getByTestId("undo").click();
    await expect(second.getByRole("img")).toHaveCount(2);
    await expect(first.getByRole("img")).toHaveCount(2);
    await expect(page.getByTestId("undo")).toHaveCount(0);
    // The Undo button went: the card the photo came back to has the focus, not the page.
    await expect(second).toBeFocused();

    // Join with… makes way for Cancel: the focus moves on to Join here, and comes back after Cancel.
    await second.getByTestId("join-with").click();
    await expect(first.getByTestId("join-here")).toBeFocused();
    await second.getByTestId("join-cancel").click();
    await expect(second.getByTestId("join-with")).toBeFocused();

    // Both cards' photos passed their checks.
    await expect(first.getByTestId("card-pill")).toHaveText("Photos ready", { timeout: 20_000 });
    await expect(second.getByTestId("card-pill")).toHaveText("Photos ready", { timeout: 20_000 });
    const makeButton = page.getByTestId("make-characters");
    await expect(makeButton).toHaveText("Make 2 characters");
    await expect(primaries(page)).toHaveCount(1);
    await expectCleanHeadings(page);
    await expectNoSideScroll(page);

    // Make: everyone is made from the checked photos, then on to "Your new characters".
    await makeButton.click();
    await page.waitForURL(READY_URL_2, { timeout: 90_000 });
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
    allAsText(2);
    await expect(screen).toHaveCount(0);
  });
}

test("a photo that fails its check asks for another", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
  test.setTimeout(180_000);
  const magenta = await magentaPhoto(info);
  await onboard(page, "daytime");
  await startFresh(page);
  const kid = unique("Ivy");

  await choosePhotos(page, [photos[0], magenta]);
  const bad = page.getByRole("button", { name: "Face from photo 2" });
  await expect(bad).toHaveCount(1);
  await bad.click();
  const card = page.getByTestId("photo-card");
  await expect(card).toHaveCount(1);
  await expect(card.getByTestId("card-name")).toBeFocused();
  await page.keyboard.type(kid);
  await card.getByRole("button", { name: "Girl" }).click();
  await card.getByRole("button", { name: "6 years old" }).click();

  // The check says no: the card asks for another photo, says why, and is open for one.
  const pill = card.getByTestId("card-pill");
  await expect(pill).toHaveText("Pick another photo", { timeout: 20_000 });
  await expect(card.getByTestId("card-check-note")).toContainText("1 photo didn’t pass: We found 2 faces.");
  await expect(page.getByTestId("helper")).toHaveText(`Adding photos of ${kid} (0 of 3)`);
  await expect(card.getByTestId("card-photo")).toHaveCount(0);
  // The refused face is greyed out, so it is never paid for twice.
  await expect(bad).toHaveAttribute("aria-disabled", "true");
  await expect(bad).toContainText("Didn’t pass");
  await expect(primaries(page)).toHaveCount(0);
  await expectCleanHeadings(page);
  await expectNoSideScroll(page);

  await page.getByRole("button", { name: "Face from photo 1" }).nth(0).click();
  await expect(pill).toHaveText("Photos ready", { timeout: 20_000 });
  const makeButton = page.getByTestId("make-characters");
  await expect(makeButton).toHaveText("Make 1 character");
  await expect(primaries(page)).toHaveCount(1);
  await makeButton.click();
  await page.waitForURL(READY_URL, { timeout: 90_000 });
  await expect(page.getByRole("heading", { level: 2, name: kid })).toBeVisible({ timeout: 30_000 });
});

test("a reload keeps the names and checked photos, and Pick up brings them back", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
  test.setTimeout(240_000);
  await onboard(page, "daytime");
  await startFresh(page);
  const kid = unique("Juno");
  const screen = page.getByTestId("family-photos");

  await choosePhotos(page, photos);
  await expect(page.getByTestId("face-tile")).toHaveCount(5);
  await page.getByRole("button", { name: "Face from photo 1" }).nth(0).click();
  const card = page.getByTestId("photo-card");
  await expect(card.getByTestId("card-name")).toBeFocused();
  await page.keyboard.type(kid);
  await card.getByRole("button", { name: "Girl" }).click();
  await card.getByRole("button", { name: "6 years old" }).click();
  await expect(card.getByTestId("card-pill")).toHaveText("Photos ready", { timeout: 20_000 });
  // The draft that holds the passed photo is saved (the same render that shows "Photos ready" says it isn't yet).
  await expect(screen).toHaveAttribute("data-draft", "saved", { timeout: 10_000 });

  await page.reload();
  await expect(screen).toHaveAttribute("data-state", "resume");
  await expect(page.getByTestId("resume-note")).toHaveText(`You were part way through: ${kid}.`);
  await expect(primaries(page)).toHaveCount(1);
  await expect(page.getByTestId("family-photos-consent")).toHaveCount(0);
  await expectCleanHeadings(page);
  await expectNoSideScroll(page);
  const pickUp = page.getByTestId("pick-up");
  await expect(pickUp).toBeEnabled({ timeout: 30_000 });
  await pickUp.click();

  // Back: the name, the chips and the checked photo (from the server, since the photos are not chosen yet).
  await expect(screen).toHaveAttribute("data-state", "sorting");
  await expect(card.getByTestId("card-name")).toHaveValue(kid);
  await expect(card.getByRole("button", { name: "Girl (chosen)" })).toBeVisible();
  const restored = card.getByRole("img", { name: `Photo 1 of ${kid}` });
  await expect(restored).toBeVisible();
  await expect.poll(() => restored.evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 20_000 }).toBeGreaterThan(0);
  await expect(card.getByTestId("card-pill")).toHaveText("Photos ready");
  await expect(page.getByTestId("face-tile")).toHaveCount(0);
  await expect(page.getByTestId("choose-again-note")).toBeVisible();
  await expect(page.getByTestId("choose-again")).toBeEnabled();
  await expectCleanHeadings(page);
  await expectNoSideScroll(page);

  // The same photos again: they are looked at, and the picked face shows as the kid's.
  await page.getByTestId("choose-again").setInputFiles(photos);
  const tiles = page.getByTestId("face-tile");
  await expect(tiles).toHaveCount(5, { timeout: 90_000 });
  await expect(page.getByTestId("looking")).toHaveCount(0, { timeout: 90_000 });
  const mine = tiles.filter({ hasText: kid });
  await expect(mine).toHaveCount(1);
  await expect(mine).toHaveAttribute("aria-label", "Face from photo 1");
  await expect(page.getByTestId("add-more-photos")).toBeEnabled();

  const makeButton = page.getByTestId("make-characters");
  await expect(makeButton).toHaveText("Make 1 character");
  await expect(primaries(page)).toHaveCount(1);
  await makeButton.click();
  await page.waitForURL(READY_URL, { timeout: 90_000 });
  await expect(page.getByRole("heading", { level: 2, name: kid })).toBeVisible({ timeout: 30_000 });
});

test("a baby is drawn from words and her photo is never sent", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
  test.setTimeout(240_000);
  const checks = checkRequests(page);
  await onboard(page, "daytime");
  await startFresh(page);
  const ada = unique("Ada");
  const bea = unique("Bea");

  await choosePhotos(page, [photos[0], photos[1]]);
  await expect(page.getByTestId("face-tile")).toHaveCount(4);
  await page.getByRole("button", { name: "Face from photo 1" }).nth(0).click();
  const cards = page.getByTestId("photo-card");
  const first = cards.nth(0);
  await expect(first.getByTestId("card-name")).toBeFocused();
  await page.keyboard.type(ada);
  await first.getByRole("button", { name: "Mom" }).click();
  await expect(first.getByTestId("card-pill")).toHaveText("Photos ready", { timeout: 20_000 });

  // The baby: her face is tapped, then Baby. The face stays hers, greyed out, and is never cut or sent.
  await page.getByTestId("add-someone-else").click();
  const beaFace = page.getByRole("button", { name: "Face from photo 2" }).nth(0);
  await beaFace.click();
  await expect(cards).toHaveCount(2);
  const second = cards.nth(1);
  await expect(second.getByTestId("card-name")).toBeFocused();
  await page.keyboard.type(bea);
  await second.getByTestId("baby-chip").click();
  await expect(second.getByTestId("baby-note")).toBeVisible();
  await expect(second.getByTestId("card-photo")).toHaveCount(0);
  await expect(second.getByTestId("card-pill")).toHaveCount(0);
  await expect(beaFace).toHaveAttribute("aria-disabled", "true");
  await expect(beaFace).toContainText(bea);

  await second.getByRole("group", { name: "Girl or boy" }).getByRole("button", { name: "Girl" }).click();
  await second.getByLabel("A little fuzz").check();
  await second.getByLabel(`${bea}: hair color`).selectOption("dark-brown");
  await second.getByLabel(`${bea}: eye color`).selectOption("brown");
  await second.getByRole("radiogroup", { name: `${bea}: skin tone` }).getByRole("radio", { name: "Light olive" }).check();
  const makeButton = page.getByTestId("make-characters");
  await expect(makeButton).toHaveText("Make 2 characters");
  await expect(primaries(page)).toHaveCount(1);
  await expectCleanHeadings(page);
  await expectNoSideScroll(page);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/sorter-baby.png`, fullPage: true });

  await makeButton.click();
  await page.waitForURL(READY_URL_2, { timeout: 90_000 });
  for (const name of [ada, bea]) await expect(page.getByRole("heading", { level: 2, name })).toBeVisible({ timeout: 30_000 });
  // Only Ada's photo was ever sent.
  expect(checks.count).toBe(1);
});

test("a finder model file that doesn't download says so instead of looking forever", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
  test.setTimeout(120_000);
  // The detector library swallows a failed download and hands back an empty model: the page must
  // notice, not wait on it.
  await page.route("**/family-finder/v1/models/blazeface.bin", (r) => r.fulfill({ status: 404, body: "" }));
  await onboard(page, "daytime");
  await startFresh(page);
  await page.getByTestId("family-photos-consent").check();
  await expect(page.getByText("This browser can't look through photos here.")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("choose-photos")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Add people one at a time" }).first()).toBeVisible();
  await expect(page.getByTestId("looking")).toHaveCount(0);
});

for (const theme of ["daytime", "bedtime"] as const) {
  test(`${theme}: Add family members and Make a new book link to it, and its permission words open its part of the privacy policy`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "the viewport is set here, so one project is enough");
    test.setTimeout(120_000);
    await onboard(page, theme);

    // Add family members: a quiet link near the top, so Save family members stays the one primary.
    await page.goto("/people/new");
    const fromPhotos = page.getByTestId("add-from-photos");
    await expect(page.getByTestId("add-from-photos-line")).toHaveText("Add from photos of multiple family members at once");
    await expect(fromPhotos).toHaveAttribute("href", "/family/photos");
    await expect(page.locator("main .ss-btn--primary")).toHaveCount(1);
    await expectCleanHeadings(page);
    await expectNoSideScroll(page);

    // Make a new book: next to "Add family members".
    await page.goto("/books/new");
    const line = page.getByTestId("add-family-link");
    await expect(line).toHaveText("Someone missing? Add family members");
    await expect(page.getByRole("link", { name: "Add from photos of multiple family members at once" })).toHaveAttribute("href", "/family/photos");
    await expectNoSideScroll(page);

    // Opens the sorter's start screen (a sort left open shows Pick up first: startFresh ends it).
    await page.goto("/people/new");
    await page.getByTestId("add-from-photos").click();
    await page.waitForURL(/\/family\/photos$/);
    await startFresh(page);
    await expect(page.getByRole("heading", { level: 1, name: "Add your family from photos" })).toBeVisible();
    await expect(page.getByText("Admin preview")).toHaveCount(0);

    // "as our privacy policy explains": its own section of the privacy policy.
    await page.getByTestId("family-photos").getByRole("link", { name: "privacy policy" }).click();
    await page.waitForURL(/\/privacy#family-photos$/);
    await expect(page.getByRole("heading", { level: 3, name: "Adding your family from photos" })).toBeInViewport();
    await expect(page.locator("#family-photos")).toContainText("A face you mark as a newborn baby is never cut out or sent. If a photo of that face was already sent before you marked it as a baby, we delete that photo.");
    await expectNoSideScroll(page);
  });
}
