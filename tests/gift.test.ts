import fs from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as pictureRoute } from "@/app/gift/[token]/picture/[name]/route";
import { GiftOpening } from "@/components/gift/GiftOpening";
import { GIFT_LIMITS, giftAllowed, giftOf, giftPicture, giftUrl, openGift, printedOnTheWay, saveGift, stopGift } from "@/lib/books/gift";
import { GIFT_KEY, giftPath, hideGiftKey } from "@/lib/books/giftLink";
import { resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db";
import { IN_FLIGHT_STATUSES, REVERSED_STATUSES } from "@/lib/orders/status";
import { notifyOrderStatus } from "@/lib/orders/notify";
import { resetProviders } from "@/lib/providers/registry";
import { syncBuiltInThemes } from "@/lib/themes";
import { finishedBook, order, orderOf, type Who } from "./gift-helpers";
import { makeUser, RecordingEmail, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));

const TAG = { to: "Teddy", from: "Grandma and Grandpa", message: "We can't wait to read this one with you.", printed: false };

let user: Who;
beforeEach(async () => {
  await resetDb();
  await syncBuiltInThemes(true);
  user = await makeUser("parent@example.com");
  session.user = user;
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetConfigCache();
  resetProviders();
});

describe("who can send a book as a digital gift", () => {
  it("a parent who ordered it, however the order names the book, until the money goes back", async () => {
    const book = await finishedBook(user);
    expect(await giftAllowed(user, book.id)).toBe(false);
    // A checkout that was never paid doesn't count.
    const o = await order(user, book.id, "awaiting_payment", { paidAt: null });
    expect(await giftAllowed(user, book.id)).toBe(false);
    for (const status of [...IN_FLIGHT_STATUSES, "delivered"]) {
      await db.order.update({ where: { id: o.id }, data: { status, paidAt: new Date() } });
      expect(await giftAllowed(user, book.id), status).toBe(true);
    }
    for (const status of REVERSED_STATUSES) {
      await db.order.update({ where: { id: o.id }, data: { status } });
      expect(await giftAllowed(user, book.id), status).toBe(false);
    }
    // One book of several in an order.
    await db.order.deleteMany();
    const many = await order(user, book.id, "paid", { bookId: null });
    await db.orderItem.create({ data: { orderId: many.id, bookId: book.id, bookTitle: "x", pageCount: 24, quantity: 1, position: 0, productId: "hardcover-8.5" } as never });
    expect(await giftAllowed(user, book.id)).toBe(true);
    expect(await printedOnTheWay(user.id, book.id)).toBe(true);
  });

  it("an admin, for any finished book of theirs", async () => {
    const book = await finishedBook(user);
    vi.stubEnv("ADMIN_EMAILS", user.email);
    resetConfigCache();
    expect(await saveGift(user, book.id, TAG)).toMatchObject({ ok: true, made: true });
  });

  it("nobody else: another account's order or link changes nothing", async () => {
    const book = await finishedBook(user);
    const other = await makeUser("other@example.com");
    await order(other, book.id);
    expect(await saveGift(user, book.id, TAG)).toMatchObject({ ok: false, message: expect.stringContaining("Order a printed copy first") });
    expect(await saveGift(other, book.id, TAG)).toEqual({ ok: false, message: "Book not found." });
    await order(user, book.id);
    await saveGift(user, book.id, TAG);
    expect(await stopGift(other.id, book.id)).toBe(false);
    expect(giftOf((await db.book.findUniqueOrThrow({ where: { id: book.id } })))).not.toBeNull();
  });

  it("not before every picture is there", async () => {
    const book = await finishedBook(user);
    await order(user, book.id);
    await db.page.updateMany({ where: { bookId: book.id, index: 3 }, data: { imageKey: null } });
    expect(await saveGift(user, book.id, TAG)).toMatchObject({ ok: false, message: expect.stringContaining("every picture is finished") });
  });
});

describe("the tag and the note", () => {
  it("make one link, which later changes keep", async () => {
    const book = await finishedBook(user);
    await order(user, book.id);
    const first = await saveGift(user, book.id, { ...TAG, to: "  teddy\n Bear " });
    if (!first.ok) throw new Error(first.message);
    expect(first.key).toMatch(GIFT_KEY);
    expect((await openGift(first.key))!.gift.to).toBe("Teddy Bear");
    const second = await saveGift(user, book.id, { ...TAG, message: "Hello\r\n\r\n\r\n\r\nthere\u0007  you" });
    expect(second).toEqual({ ok: true, key: first.key, made: false });
    expect((await openGift(first.key))!.gift.message).toBe("Hello\n\nthere you");
    expect(giftUrl(first.key)).toMatch(/^https?:\/\/[^/]+\/gift\/[\w-]{24}$/);
  });

  it("must say who it is for and from, and keep to the lengths", async () => {
    const book = await finishedBook(user);
    await order(user, book.id);
    expect(await saveGift(user, book.id, { ...TAG, to: " " })).toMatchObject({ ok: false, field: "to" });
    expect(await saveGift(user, book.id, { ...TAG, from: "" })).toMatchObject({ ok: false, field: "from" });
    // The name is the page's heading: a capital first letter, never a comma.
    expect(await saveGift(user, book.id, { ...TAG, to: "Riley, Oliver and Maya" })).toMatchObject({ ok: false, field: "to", message: expect.stringContaining('Try "and"') });
    expect(await saveGift(user, book.id, { ...TAG, message: "a".repeat(GIFT_LIMITS.message + 1) })).toMatchObject({ ok: false, field: "message" });
    expect((await db.book.findUniqueOrThrow({ where: { id: book.id } })).shareEnabled).toBe(false);
  });

  it("can still change after the order is refunded, and a new link after turning it off is a different one", async () => {
    const book = await finishedBook(user);
    const o = await order(user, book.id);
    const a = await saveGift(user, book.id, TAG);
    await db.order.update({ where: { id: o.id }, data: { status: "refunded" } });
    expect(await saveGift(user, book.id, { ...TAG, from: "Us" })).toMatchObject({ ok: true, made: false });
    await stopGift(user.id, book.id);
    expect(await db.book.findUniqueOrThrow({ where: { id: book.id } })).toMatchObject({ shareEnabled: false, shareToken: null, gift: null });
    expect(await saveGift(user, book.id, TAG)).toMatchObject({ ok: false });
    await db.order.update({ where: { id: o.id }, data: { status: "shipped" } });
    const b = await saveGift(user, book.id, TAG);
    expect(a.ok && b.ok && a.key !== b.key).toBe(true);
  });
});

describe("opening the link", () => {
  async function gifted(tag = TAG) {
    const book = await finishedBook(user);
    const o = await order(user, book.id);
    const saved = await saveGift(user, book.id, tag);
    if (!saved.ok) throw new Error(saved.message);
    return { book, o, key: saved.key };
  }

  it("shows the whole book, with none of the account's or the book's ids in it", async () => {
    const { book, key } = await gifted();
    const got = (await openGift(key))!;
    expect(got.starring).toBe(true);
    expect(got.view!.title).toBe("Teddy and the Otter Moon");
    expect(got.view!.pages.some((p) => p.text === "The otter waved back.")).toBe(true);
    const sent = JSON.stringify({ gift: got.gift, view: got.view });
    for (const secret of [user.id, user.email, book.id, book.childId, "users/", ...book.pages.map((p) => p.id)]) expect(sent, secret).not.toContain(secret);
    const pictures = sent.match(/\/gift\/[^"\\]+/g)!;
    expect(new Set(pictures).size).toBe(3);
    for (const p of new Set(pictures)) expect(p).toMatch(new RegExp(`^${giftPath(key)}/picture/(cover|p2|p3)-[\\w-]{8}$`));
  });

  it("hands each picture out on a short private link, only while the gift is on", async () => {
    const { book, key } = await gifted();
    const ask = (token: string, name: string) => pictureRoute(new Request("http://x/"), { params: Promise.resolve({ token, name }) });
    const ok = await ask(key, "p3-anything");
    expect(ok.status).toBe(302);
    expect(ok.headers.get("location")).toContain("p3-v1");
    expect(ok.headers.get("cache-control")).toBe("private, max-age=240");
    expect((await ask(key, "cover")).headers.get("location")).toContain("cover-v1");
    for (const name of ["p1", "p9", "p", "..", "cover2", "users", "p2x"]) expect((await ask(key, name)).status, name).toBe(404);
    expect((await ask("A".repeat(24), "cover")).status).toBe(404);
    await stopGift(user.id, book.id);
    expect((await ask(key, "cover")).status).toBe(404);
  });

  it("stops for good when it is turned off, or the book, the person or the account goes", async () => {
    const off = await gifted();
    await stopGift(user.id, off.book.id);
    expect(await openGift(off.key)).toBeNull();

    const gone = await gifted();
    await db.book.delete({ where: { id: gone.book.id } });
    expect(await openGift(gone.key)).toBeNull();

    const closed = await gifted();
    await db.user.update({ where: { id: user.id }, data: { approval: "rejected" } });
    expect(await openGift(closed.key)).toBeNull();
    expect(await giftPicture(closed.key, "cover")).toBeNull();
    await db.user.update({ where: { id: user.id }, data: { approval: "approved", deletedAt: new Date() } });
    expect(await openGift(closed.key)).toBeNull();
  });

  it("finds nothing for a link that was cut short or guessed", async () => {
    await gifted();
    for (const key of ["", "abc", "A".repeat(24), "A".repeat(23) + "%"]) expect(await openGift(key), key).toBeNull();
  });

  it("keeps the wrapping on while a picture is missing", async () => {
    const { book, key } = await gifted();
    await db.page.updateMany({ where: { bookId: book.id, index: 2 }, data: { imageKey: null } });
    expect((await openGift(key))!.view).toBeNull();
  });

  it("says a printed copy is coming only when asked to and only until it arrives", async () => {
    const quiet = await gifted();
    expect((await openGift(quiet.key))!.printedComing).toBe(false);
    await saveGift(user, quiet.book.id, { ...TAG, printed: true });
    expect((await openGift(quiet.key))!.printedComing).toBe(true);
    await db.order.update({ where: { id: quiet.o.id }, data: { status: "delivered" } });
    expect((await openGift(quiet.key))!.printedComing).toBe(false);
  });
});

describe("the wrapped present", () => {
  async function wrapped(props: Record<string, unknown> = {}) {
    const book = await finishedBook(user);
    await order(user, book.id);
    const saved = await saveGift(user, book.id, TAG);
    const got = (await openGift(saved.ok ? saved.key : ""))!;
    return renderToStaticMarkup(createElement(GiftOpening, { view: got.view!, ...TAG, starring: true, printedComing: true, ...props } as never));
  }

  it("says who it is for and from, and keeps the note and the reader for later", async () => {
    const html = await wrapped();
    expect(html).toContain('data-step="wrapped"');
    expect(html).toMatch(/gift-words__name--script"[^>]*>Teddy</);
    expect(html).toContain("<strong>Grandma and Grandpa</strong>");
    expect(html).toContain("Open your gift");
    expect(html).not.toContain(TAG.message.slice(0, 5));
    expect(html).not.toContain("coming in the mail");
    expect(html).not.toContain('data-testid="gift-reader"');
    // The book under the paper isn't read out before it is unwrapped.
    expect(html).toMatch(/class="gift-book"[^>]*aria-hidden="true"/);
    expect(html).not.toContain("gift-own");
  });

  it("uses the script face only for the star of the book, and shows its maker the way back", async () => {
    const html = await wrapped({ starring: false, to: "Aunt Rose", back: "/books/b1/gift" });
    expect(html).toMatch(/gift-words__name"[^>]*>Aunt Rose</);
    expect(html).toContain('href="/books/b1/gift"');
  });

  it("takes every color from the brand's tokens and moves only through CSS that reduced motion turns off", () => {
    const css = fs.readFileSync("components/gift/gift.css", "utf8");
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    expect(css).not.toContain("gradient(");
    expect(fs.readFileSync("app/brand/storystar.css", "utf8")).toMatch(/prefers-reduced-motion: reduce\) \{ \*[^}]*animation: none !important/);
  });
});

describe("keeping the link private", () => {
  it("leaves the key out of our logs and health reports", () => {
    const key = "Ab3-_".repeat(5).slice(0, 24);
    expect(hideGiftKey(`/gift/${key}/picture/p2-abc?x=1`)).toBe("/gift/[key]/picture/p2-abc?x=1");
    expect(hideGiftKey("/books/abc/gift")).toBe("/books/abc/gift");
    for (const file of ["lib/siteHealth/slowRequests.ts", "app/api/client-report/route.ts", "app/error.tsx", "lib/support/service.ts"]) expect(fs.readFileSync(file, "utf8"), file).toContain("hideGiftKey(");
  });

  it("asks search engines to stay away and tells other sites nothing", async () => {
    const { default: nextConfig } = await import("@/next.config");
    const { PHASE_PRODUCTION_SERVER } = await import("next/constants");
    const rule = (await nextConfig(PHASE_PRODUCTION_SERVER).headers!()).find((h) => h.source === "/gift/:path*")!;
    expect(rule.headers).toEqual([
      { key: "X-Robots-Tag", value: "noindex, nofollow" },
      { key: "Referrer-Policy", value: "no-referrer" },
    ]);
  });
});

describe("the parent's gift page", () => {
  const page = async (bookId: string, search = {}) => {
    const { default: SendAsGift } = await import("@/app/books/[id]/gift/page");
    return renderToStaticMarkup(await SendAsGift({ params: Promise.resolve({ id: bookId }), searchParams: Promise.resolve(search) }));
  };

  it("says to order first, then has the tag to fill in, then the link to send", async () => {
    const book = await finishedBook(user);
    const before = await page(book.id);
    expect(before).toContain("Order a printed copy first");
    expect(before).toContain(`href="/books/${book.id}/order"`);
    expect(before).not.toContain('data-testid="gift-form"');

    const o = await order(user, book.id);
    const form = await page(book.id);
    expect(form).toContain("Write the gift tag");
    expect(form).toMatch(/name="to"[^>]*value="Teddy"/);
    expect(form).toContain("Tell them a printed copy is coming in the mail");
    expect(form).toContain("Wrap the book");

    const saved = await saveGift(user, book.id, TAG);
    const live = await page(book.id);
    expect(live).toContain(`value="${giftUrl(saved.ok ? saved.key : "")}"`);
    expect(live).toContain("Turn it off");
    expect(live).toContain("Save changes");
    expect(live.match(/ss-btn--primary/g)).toHaveLength(1);

    // Delivered: there is no copy on its way to talk about.
    await db.order.update({ where: { id: o.id }, data: { status: "delivered" } });
    expect(await page(book.id)).not.toContain("coming in the mail");

    await stopGift(user.id, book.id);
    expect(await page(book.id, { off: "1" })).toContain("The link is off.");
  });

  it("goes back to the order they came from, else the latest one, or to the book when they came from there", async () => {
    vi.stubEnv("ADMIN_EMAILS", user.email);
    resetConfigCache();
    const book = await finishedBook(user);
    const back = async (search = {}) => /data-testid="back-link" href="([^"]+)">← ([^<]+)</.exec((await page(book.id, search)).replace(/<!-- -->/g, ""))!.slice(1);
    // An admin's book that was never ordered.
    expect(await back()).toEqual([`/books/${book.id}`, "Back to the book"]);
    const old = await order(user, book.id, "delivered", { createdAt: new Date(Date.now() - 86_400_000) });
    const latest = await order(user, book.id);
    expect(await back()).toEqual([`/orders/${latest.id}`, "Back to the order"]);
    expect(await back({ order: old.id })).toEqual([`/orders/${old.id}`, "Back to the order"]);
    const theirs = await order(await makeUser("other@example.com"), book.id);
    expect(await back({ order: theirs.id })).toEqual([`/orders/${latest.id}`, "Back to the order"]);
    expect(await back({ from: "book" })).toEqual([`/books/${book.id}`, "Back to the book"]);
  });

  it("waits for every picture, and isn't there for someone else's book", async () => {
    const book = await finishedBook(user);
    await order(user, book.id);
    await db.page.updateMany({ where: { bookId: book.id, index: 3 }, data: { imageKey: null } });
    expect(await page(book.id)).toContain("as soon as every picture is finished");
    session.user = await makeUser("other@example.com");
    await expect(page(book.id)).rejects.toThrow();
  });
});

describe("telling parents about it", () => {
  it("in the order confirmation, and only there", async () => {
    const mail = new RecordingEmail();
    resetProviders({ email: mail });
    const book = await finishedBook(user);
    const o = await order(user, book.id, "paid");
    await db.orderItem.create({ data: { orderId: o.id, bookId: book.id, bookTitle: "Teddy and the Otter Moon", pageCount: 24, quantity: 1, position: 0, productId: "hardcover-8.5" } as never });
    await notifyOrderStatus(o, "paid");
    await notifyOrderStatus(o, "shipped");
    expect(mail.sent[0].text).toContain("send a link they can unwrap and read today");
    expect(mail.sent[1].text).not.toContain("unwrap");
    // Copies of one book are still one present; several books get the one link.
    await db.orderItem.updateMany({ where: { orderId: o.id }, data: { quantity: 3 } });
    await notifyOrderStatus(o, "paid");
    expect(mail.sent[2].text).toContain("send a link they can unwrap and read today, while the printed books are on their way");
    await notifyOrderStatus(await orderOf(user, [book, await finishedBook(user, {}, "Riley")], "paid"), "paid");
    expect(mail.sent[3].text).toContain("send one link with a wrapped present for each book");
  });
});
