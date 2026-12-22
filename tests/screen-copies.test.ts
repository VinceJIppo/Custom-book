import { afterEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { NextRequest } from "next/server";
import { getStorage } from "@/lib/storage";
import { deleteWithScreenCopy, forgetScreenCopies, makeScreenCopy, SCREEN_EDGE, screenKeyFor, screenUrl, storeScreenCopy } from "@/lib/images/screen";
import { fillMissingScreenCopies } from "@/lib/images/screenBackfill";
import { db } from "@/lib/db";
import { createChild } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { buildBookView } from "@/lib/books/view";
import { drainQueue } from "@/lib/jobs/runner";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { makeUser, resetDb } from "./helpers";
import { log } from "@/lib/log";
import { POST } from "@/app/api/client-report/route";
import { CODE_GUARD_SCRIPT, SLOW_CODE_MS } from "@/components/brand/codeGuard";

/** A print-size picture, as the page pictures are stored: a big PNG. */
async function printPicture(): Promise<Buffer> {
  const w = 2625;
  const h = 1761;
  // Soft color washes with a little grain, like a painting: heavy as a PNG, light as a JPEG.
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let c = 0; c < 3; c++) {
        const grain = (((x * 73856093) ^ (y * 19349663) ^ (c * 83492791)) >>> 0) % 13;
        raw[(y * w + x) * 3 + c] = Math.max(0, Math.min(255, Math.round(128 + 70 * Math.sin(x / (37 + c * 9)) + 40 * Math.cos(y / (23 + c * 5)) + grain - 6)));
      }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
}

const unique = () => `users/u1/children/c1/books/b${Date.now()}${Math.round(Math.random() * 1e6)}/pages/p1-v1.png`;

describe("screen copies of book pictures", () => {
  it("names the copy next to the picture and makes it light", async () => {
    expect(screenKeyFor("users/u/books/b/pages/p-v4.png")).toBe("users/u/books/b/pages/p-v4.screen.jpg");
    expect(screenKeyFor("users/u/books/b/cover-v2.jpg")).toBe("users/u/books/b/cover-v2.screen.jpg");
    const big = await printPicture();
    const copy = await makeScreenCopy(big);
    const meta = await sharp(copy).metadata();
    expect(meta.format).toBe("jpeg");
    expect(Math.max(meta.width!, meta.height!)).toBe(SCREEN_EDGE);
    expect(copy.length).toBeLessThan(big.length / 4);
    // A small picture is never enlarged.
    const small = await sharp({ create: { width: 400, height: 300, channels: 3, background: "#cde" } }).png().toBuffer();
    expect((await sharp(await makeScreenCopy(small)).metadata()).width).toBe(400);
  });

  it("links the copy when there is one, and the picture itself until there is", async () => {
    const storage = getStorage();
    const key = unique();
    const data = await printPicture();
    await storage.put(key, data, "image/png");
    // No copy yet: the picture itself (the website never makes copies; the worker does).
    expect(await screenUrl(key)).not.toContain(".screen.jpg");
    expect(await storage.exists(screenKeyFor(key))).toBe(false);
    expect(await storeScreenCopy(key, data)).toBe(true);
    expect(await screenUrl(key, 3600)).toContain(".screen.jpg");

    // Deleting removes both.
    await deleteWithScreenCopy(key);
    expect(await storage.exists(key)).toBe(false);
    expect(await storage.exists(screenKeyFor(key))).toBe(false);

    // A copy made just after its picture was deleted removes itself, so none is left behind.
    const gone = unique();
    expect(await storeScreenCopy(gone, data)).toBe(false);
    expect(await storage.exists(screenKeyFor(gone))).toBe(false);

    // The offline stand-in pictures (SVG) are already light: no copy.
    const svg = unique().replace(/\.png$/, ".svg");
    await storage.put(svg, Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "image/svg+xml");
    expect(await storeScreenCopy(svg, Buffer.from("x"))).toBe(false);
    expect(await screenUrl(svg)).toContain(".svg");
  });

  it("makes the missing copies of older pictures in the worker's catch-up pass", async () => {
    await resetDb();
    await syncBuiltInThemes(true);
    const user = await makeUser();
    const themeId = (await listThemesForUser(user.id)).find((t) => t.slug === "dragon-knight")!.id;
    const child = await createChild(user.id, { firstName: "Ava", age: 6, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    const res = await createAndStartBook(user.id, { childId: child.id, themeId, options: { length: 12, readingLevel: "6-8", style: "paper-cutout", trimSize: "square-8.5", includePet: false, includeFriend: false } });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();
    // A picture drawn before copies existed: a print PNG with no copy next to it.
    const page = await db.page.findFirstOrThrow({ where: { bookId: res.bookId, kind: "story" } });
    const key = `users/${user.id}/children/${child.id}/books/${res.bookId}/pages/${page.id}-v9.png`;
    await getStorage().put(key, await printPicture(), "image/png");
    await db.page.update({ where: { id: page.id }, data: { imageKey: key } });
    forgetScreenCopies();
    expect(await screenUrl(key)).not.toContain(".screen.jpg");
    const r = await fillMissingScreenCopies();
    expect(r.made).toBeGreaterThanOrEqual(1);
    expect(await getStorage().exists(screenKeyFor(key))).toBe(true);
    expect(await screenUrl(key)).toContain(".screen.jpg");
    // A second pass finds nothing left to do.
    expect((await fillMissingScreenCopies()).made).toBe(0);
    // The book's screens link the copy; its print view keeps the print file.
    const book = await db.book.findUniqueOrThrow({ where: { id: res.bookId }, include: { pages: true } });
    const onScreen = await buildBookView(book, { screen: true });
    const forPrint = await buildBookView(book);
    expect(onScreen.pages.find((p) => p.pageId === page.id)?.imageUrl).toContain(".screen.jpg");
    expect(forPrint.pages.find((p) => p.pageId === page.id)?.imageUrl).not.toContain(".screen.jpg");
    expect(onScreen.contentKey).toBe(forPrint.contentKey);
  });
});

describe("the page code guard", () => {
  it("is valid JavaScript, waits for slow code files, and reports when the note shows", () => {
    expect(() => new Function(CODE_GUARD_SCRIPT)).not.toThrow();
    expect(CODE_GUARD_SCRIPT).toContain(`onScreen()<${SLOW_CODE_MS}`);
    expect(CODE_GUARD_SCRIPT).toContain('performance.getEntriesByName(s)');
    expect(CODE_GUARD_SCRIPT).toContain('navigator.sendBeacon("/api/client-report"');
    expect(CODE_GUARD_SCRIPT).toContain("visibilitychange");
  });
});

describe("browser reports that a page's code didn't start", () => {
  afterEach(() => vi.restoreAllMocks());
  const req = (body: string) => new NextRequest("http://localhost/api/client-report", { method: "POST", body, headers: { "content-type": "application/json" } });
  const report = { kind: "code-stuck", why: "slow", path: "/books/b1/pages/p1", ms: 91000, hiddenMs: 0, readyState: "interactive", pending: ["/_next/static/chunks/abc.js"], failed: [], nav: "navigate", conn: "3g", ua: "Mozilla/5.0 (iPhone)" };

  it("writes one clean log line and answers with no content", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const res = await POST(req(JSON.stringify({ ...report, path: "/books/b1/pages/p1<script>" })));
    expect(res.status).toBe(204);
    expect(warn).toHaveBeenCalledWith("A page's code didn't start in the browser", expect.objectContaining({ why: "slow", path: "/books/b1/pages/p1script", seconds: 91, pending: ["/_next/static/chunks/abc.js"], connection: "3g" }));
  });

  it("ignores anything that isn't a small, well-formed report", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    for (const body of ["", "not json", JSON.stringify({ ...report, kind: "other" }), JSON.stringify({ ...report, why: "bored" }), JSON.stringify({ ...report, ua: "x".repeat(5000) })]) {
      expect((await POST(req(body))).status).toBe(204);
    }
    expect(warn).not.toHaveBeenCalled();
  });
});
