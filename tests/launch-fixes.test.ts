import fs from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Landing } from "@/components/Landing";
import { db } from "@/lib/db";
import { getConfig, resetConfigCache } from "@/lib/config";
import { SHIPPING } from "@/lib/legal/shipping";
import { PRINT_TIME } from "@/lib/legal/printTime";
import { giftDayText, nextGiftDate } from "@/lib/orders/giftDates";
import { HEARD_FROM, heardFromCounts, saveHeardFrom } from "@/lib/orders/heardFrom";
import { deleteAccount } from "@/lib/accounts/deleteAccount";
import { PUBLIC_PAGES, publicMetadata } from "@/lib/shareMeta";
import sitemap from "@/app/sitemap";
import robots from "@/app/robots";
import { makeUser, resetDb } from "./helpers";

const landing = (props = {}) => renderToStaticMarkup(createElement(Landing, { signedIn: false, startHref: "/signin", ...props }));
const at = (day: string) => new Date(`${day}T12:00:00Z`);

describe("the print time", () => {
  it("is the same on the homepage and the shipping page, with the holiday delay always said beside it", () => {
    expect(landing()).toContain(`Printing: ${PRINT_TIME}`);
    expect(JSON.stringify(SHIPPING)).toContain(`Printing can be ${PRINT_TIME}`);
    for (const f of ["components/Landing.tsx", "lib/legal/shipping.ts", "app/contact/page.tsx"]) expect(fs.readFileSync(f, "utf8"), f).not.toMatch(/3 to 5|3-5/);
  });
});

describe("the order-by date", () => {
  it("counts back from the next gift day, and moves on once its last day to order has passed", () => {
    expect(nextGiftDate(at("2027-04-14"), 25)).toEqual({ name: "Mother's Day", day: "2027-05-09", orderBy: "2027-04-14" });
    expect(nextGiftDate(at("2027-04-15"), 25)).toEqual({ name: "Father's Day", day: "2027-06-20", orderBy: "2027-05-26" });
    expect(nextGiftDate(at("2027-12-20"), 25)).toEqual({ name: "Valentine's Day", day: "2028-02-14", orderBy: "2028-01-20" });
  });
  it("shows nothing far ahead of the day, or until the owner sets the number of days", () => {
    expect(nextGiftDate(at("2027-07-01"), 25)).toBeNull();
    expect(nextGiftDate(at("2027-04-01"), undefined)).toBeNull();
    expect(landing()).not.toContain('data-testid="gift-date"');
    const saved = process.env.GIFT_LEAD_DAYS;
    process.env.GIFT_LEAD_DAYS = "";
    resetConfigCache();
    expect(getConfig().GIFT_LEAD_DAYS).toBeUndefined();
    if (saved === undefined) delete process.env.GIFT_LEAD_DAYS;
    else process.env.GIFT_LEAD_DAYS = saved;
    resetConfigCache();
  });
  it("is said in the homepage's gift section", () => {
    expect(giftDayText("2027-04-14")).toBe("April 14");
    expect(landing({ giftDate: nextGiftDate(at("2027-04-01"), 25) })).toContain("For Mother&#x27;s Day order by April 14.");
  });
});

describe("sharing and search", () => {
  it("gives a shared link a title, words and a 1200 by 630 picture, with no comma in the title", async () => {
    const m = publicMetadata("/", "StoryStar | Picture books where your child is the star", "Words");
    expect(m).toMatchObject({ alternates: { canonical: "/" }, openGraph: { title: m.title, images: [{ url: "/brand/share-preview.jpg" }] }, twitter: { card: "summary_large_image" } });
    const size = await sharp("public/brand/share-preview.jpg").metadata();
    expect([size.width, size.height]).toEqual([1200, 630]);
    expect(fs.readFileSync("app/page.tsx", "utf8")).toContain('"StoryStar | Picture books where your child is the star"');
  });
  it("lists only pages that exist and that anyone can read, and never hides a gift's noindex", async () => {
    const base = getConfig().APP_URL;
    expect((await sitemap()).map((p) => p.url)).toEqual(PUBLIC_PAGES.map((p) => new URL(p, base).href));
    for (const p of PUBLIC_PAGES) expect(fs.existsSync(`app${p === "/" ? "" : p}/page.tsx`), p).toBe(true);
    expect(robots().sitemap).toBe(new URL("/sitemap.xml", base).href);
    expect(JSON.stringify(robots().rules)).not.toContain("gift");
  });
});

describe("how did you hear about us", () => {
  let userId: string;
  const order = (data = {}) => db.order.create({ data: { userId, provider: "mock", status: "delivered", bookTitle: "Hazel and the Moon", paidAt: new Date(), ...data } });
  const heard = async (id: string) => (await db.order.findUniqueOrThrow({ where: { id } })).heardFrom;
  beforeEach(async () => {
    await resetDb();
    userId = (await makeUser("buyer@example.com")).id;
  });
  afterEach(resetDb);

  it("saves one answer from the list, once, on the buyer's own paid order", async () => {
    const o = await order();
    expect(await saveHeardFrom(userId, o.id, "my friend Rose")).toBe(false);
    expect(await saveHeardFrom((await makeUser("other@example.com")).id, o.id, "friend")).toBe(false);
    expect(await saveHeardFrom(userId, o.id, "pinterest")).toBe(true);
    expect(await saveHeardFrom(userId, o.id, "friend")).toBe(false);
    expect(await heard(o.id)).toBe("pinterest");
    const unpaid = await order({ paidAt: null, status: "awaiting_payment" });
    expect(await saveHeardFrom(userId, unpaid.id, "friend")).toBe(false);
  });
  it("counts the answers for the owner", () => {
    expect(heardFromCounts([{ heardFrom: "friend" }, { heardFrom: "pinterest" }, { heardFrom: "pinterest" }, { heardFrom: null }])).toEqual([
      { label: "Pinterest", count: 2 },
      { label: "A friend or family", count: 1 },
    ]);
    expect(new Set(HEARD_FROM.map((h) => h.id)).size).toBe(HEARD_FROM.length);
  });
  it("is erased from the kept order when the account is deleted, as the privacy policy says", async () => {
    const o = await order({ heardFrom: "friend" });
    expect((await deleteAccount(userId)).ok).toBe(true);
    expect(await heard(o.id)).toBeNull();
  });
});
