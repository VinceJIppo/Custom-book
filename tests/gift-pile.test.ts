import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as pictureRoute } from "@/app/gift/[token]/picture/[name]/route";
import { GiftOpening } from "@/components/gift/GiftOpening";
import { GiftPile } from "@/components/gift/GiftPile";
import { deleteAccount } from "@/lib/accounts/deleteAccount";
import { openGift, saveGift } from "@/lib/books/gift";
import { GIFT_KEY } from "@/lib/books/giftLink";
import { openPile, openPresent, pileFor, pileOf, savePile, stopPile } from "@/lib/books/pile";
import { deleteChildEverything } from "@/lib/children/service";
import { resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db";
import { resetProviders } from "@/lib/providers/registry";
import { syncBuiltInThemes } from "@/lib/themes";
import { finishedBook, order, orderOf, type Who } from "./gift-helpers";
import { makeUser, resetDb } from "./helpers";

vi.mock("@/components/AutoRefresh", () => ({ AutoRefresh: () => null }));

/** One link to several books of an order, each its own wrapped present (lib/books/pile.ts). */
const session = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<typeof import("@/lib/auth")>()), getOptionalUser: async () => session.user }));

const SAY = { from: "Grandma and Grandpa", message: "Merry Christmas to all of you.", printed: true };
let user: Who;
let books: Awaited<ReturnType<typeof finishedBook>>[];
beforeEach(async () => {
  await resetDb();
  await syncBuiltInThemes(true);
  user = await makeUser("parent@example.com");
  session.user = user;
  books = [];
  for (const [name, title] of [["Madison", "Madison and the Twisty Tree"], ["Riley", "Riley and the Puddle"], ["Murph", "Murph and the Moon"]]) books.push(await finishedBook(user, { title }, name));
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetConfigCache();
  resetProviders();
});

const all = (to: string[] = ["Madison", "Riley", "Murph"]) => books.map((b, i) => ({ bookId: b.id, to: to[i] }));
async function wrapped(presents = all()) {
  const o = await orderOf(user, books);
  const saved = await savePile(user.id, o.id, { ...SAY, presents });
  if (!saved.ok) throw new Error(saved.message);
  return { o, key: saved.key };
}

describe("wrapping an order's books together", () => {
  it("any parent can, once the order is paid, with each child's name already on a present", async () => {
    vi.stubEnv("ADMIN_EMAILS", "someone-else@example.com");
    resetConfigCache();
    const o = await orderOf(user, books);
    const before = (await pileFor(user.id, o.id))!;
    expect(before.books.map((b) => [b.n, b.to, b.picked])).toEqual([[1, "Madison", true], [2, "Riley", true], [3, "Murph", true]]);
    const saved = await savePile(user.id, o.id, { ...SAY, presents: all() });
    expect(saved).toMatchObject({ ok: true, made: true, key: expect.stringMatching(GIFT_KEY) });
    // Not before it is paid, not once the money went back, and never someone else's.
    const unpaid = await orderOf(user, books, "awaiting_payment");
    await db.order.update({ where: { id: unpaid.id }, data: { paidAt: null } });
    expect(await savePile(user.id, unpaid.id, { ...SAY, presents: all() })).toEqual({ ok: false, message: "Order not found." });
    const refunded = await orderOf(user, books, "refunded");
    expect(await savePile(user.id, refunded.id, { ...SAY, presents: all() })).toMatchObject({ ok: false, message: expect.stringContaining("refunded") });
    const other = await makeUser("other@example.com");
    expect(await savePile(other.id, o.id, { ...SAY, presents: all() })).toEqual({ ok: false, message: "Order not found." });
    expect(await stopPile(other.id, o.id)).toBe(false);
  });

  it("keeps the link and each present's number through changes, and leaves books out", async () => {
    const { o, key } = await wrapped();
    expect(await savePile(user.id, o.id, { ...SAY, presents: all(["Madison", "", "murph and Bo"]).filter((p) => p.to) })).toEqual({ ok: true, key, made: false });
    expect((await openPile(key))!.presents.map((p) => [p.n, p.to])).toEqual([[1, "Madison"], [3, "Murph and Bo"]]);
    expect(await openPresent(key, 2)).toBeNull();
    expect((await openPresent(key, 3))!.all).toEqual([1, 3]);
    expect((await pileFor(user.id, o.id))!.books.map((b) => b.picked)).toEqual([true, false, true]);
    await savePile(user.id, o.id, { ...SAY, presents: all() });
    expect((await openPresent(key, 2))!.view!.title).toBe("Riley and the Puddle");
  });

  it("says which name needs fixing, and needs at least one book", async () => {
    const o = await orderOf(user, books);
    expect(await savePile(user.id, o.id, { ...SAY, presents: all(["Madison", "Riley, Bo", "Murph"]) })).toMatchObject({ ok: false, field: `to:${books[1].id}`, message: expect.stringContaining('Try "and"') });
    expect(await savePile(user.id, o.id, { ...SAY, presents: all(["Madison", "Riley", " "]) })).toMatchObject({ ok: false, field: `to:${books[2].id}` });
    expect(await savePile(user.id, o.id, { ...SAY, from: "", presents: all() })).toMatchObject({ ok: false, field: "from" });
    expect(await savePile(user.id, o.id, { ...SAY, presents: [] })).toMatchObject({ ok: false, field: "presents", message: "Choose at least one book." });
    // A book of theirs that isn't in this order can't be slipped in.
    const extra = await finishedBook(user, {}, "Bo");
    expect(await savePile(user.id, o.id, { ...SAY, presents: [{ bookId: extra.id, to: "Bo" }] })).toMatchObject({ ok: false, field: "presents" });
    expect(pileOf(await db.order.findUniqueOrThrow({ where: { id: o.id } }))).toBeNull();
  });

  it("waits for a book whose pictures aren't finished, and starts from what the book's own gift says", async () => {
    const o = await orderOf(user, books);
    await db.page.updateMany({ where: { bookId: books[2].id, index: 3 }, data: { imageKey: null } });
    await saveGift(user, books[0].id, { to: "Our Maddie", from: "Aunt Rose", message: "", printed: false });
    const found = (await pileFor(user.id, o.id))!;
    expect(found.books.map((b) => [b.to, b.picked, b.finished])).toEqual([["Our Maddie", true, true], ["Riley", true, true], ["Murph", false, false]]);
    expect(found.from).toBe("Aunt Rose");
    const saved = await savePile(user.id, o.id, { ...SAY, presents: all() });
    expect((await openPile(saved.ok ? saved.key : ""))!.presents.map((p) => p.n)).toEqual([1, 2]);
  });

  it("turned off, it never opens again, and the books' own links stay as they are", async () => {
    const { o, key } = await wrapped();
    const single = await saveGift(user, books[0].id, { to: "Madison", from: "Us", message: "", printed: false });
    expect(await stopPile(user.id, o.id)).toBe(true);
    expect([await openPile(key), await openPresent(key, 1)]).toEqual([null, null]);
    expect(await db.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ giftKey: null, gift: null });
    expect(await openGift(single.ok ? single.key : "")).not.toBeNull();
    // A page still open from before never makes a new link by itself.
    expect(await savePile(user.id, o.id, { ...SAY, key, presents: all() })).toMatchObject({ ok: false, message: expect.stringContaining("turned off") });
    expect(await db.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ giftKey: null, gift: null });
    const again = await savePile(user.id, o.id, { ...SAY, presents: all() });
    expect(again.ok && again.key !== key).toBe(true);
    if (again.ok) expect(await savePile(user.id, o.id, { ...SAY, key: again.key, presents: all() })).toEqual({ ok: true, key: again.key, made: false });
  });
});

describe("opening the link", () => {
  it("shows a present for each book, and each book whole, with none of the account's ids", async () => {
    const { o, key } = await wrapped();
    const pile = (await openPile(key))!;
    expect(pile.presents.map((p) => [p.n, p.to, p.starring])).toEqual([[1, "Madison", true], [2, "Riley", true], [3, "Murph", true]]);
    const present = (await openPresent(key, 2))!;
    expect(present).toMatchObject({ gift: { to: "Riley", from: SAY.from, message: "" }, printedComing: true, all: [1, 2, 3] });
    expect(present.view!.pages.some((p) => p.text === "The otter waved back.")).toBe(true);
    const html =
      renderToStaticMarkup(createElement(GiftPile, { giftKey: key, from: pile.from, message: pile.message, presents: pile.presents })) +
      renderToStaticMarkup(createElement(GiftOpening, { view: present.view!, to: present.gift.to, from: present.gift.from, message: "", starring: present.starring, printedComing: true, pile: { giftKey: key, n: 2, all: present.all } }));
    expect(html).toContain("Three presents to unwrap");
    for (const n of [1, 2, 3]) expect(html).toContain(`href="/gift/${key}/${n}"`);
    // Wrapped: nothing on the pile gives a book's title away.
    expect(html.split("Back to the presents")[0]).not.toContain("Twisty Tree");
    const sent = html + JSON.stringify([pile.presents, present.view]);
    for (const secret of [user.id, user.email, o.id, "users/", ...books.flatMap((b) => [b.id, b.childId, ...b.pages.map((p) => p.id)])]) expect(sent, secret).not.toContain(secret);
  });

  it("each present's pictures come through the link, and stop with it", async () => {
    const { o, key } = await wrapped(all().slice(0, 2));
    const get = async (name: string) => (await pictureRoute(new Request("http://x/"), { params: Promise.resolve({ token: key, name }) })).status;
    const view = (await openPresent(key, 2))!.view!;
    const names = [view.cover.imageUrl!, ...view.pages.flatMap((p) => p.imageUrl ?? [])].map((u) => u.split("/").pop()!);
    expect(names.every((n) => n.startsWith("2-"))).toBe(true);
    for (const n of names) expect(await get(n), n).toBe(302);
    // A book of the order that was left out, a number that isn't there, and a name with no number.
    for (const n of ["3-cover-abc", "9-p2", "cover-abc", "2-", "2-x", "02x-p2"]) expect(await get(n), n).toBe(404);
    await stopPile(user.id, o.id);
    expect(await get(names[0])).toBe(404);
  });

  it("says a present is almost ready while a picture is drawn again, and still opens the others", async () => {
    const { o, key } = await wrapped();
    await db.page.updateMany({ where: { bookId: books[1].id, index: 2 }, data: { imageKey: null } });
    expect((await openPile(key))!.presents.map((p) => !!p.cover)).toEqual([true, false, true]);
    expect((await openPresent(key, 2))!.view).toBeNull();
    const { default: PresentPage } = await import("@/app/gift/[token]/[present]/page");
    const page = async (present: string) => renderToStaticMarkup(await PresentPage({ params: Promise.resolve({ token: key, present }) }));
    expect(await page("2")).toContain("This present is almost ready");
    expect(await page("1")).toContain("Open your gift");
    // One that isn't in the link (any more) goes back to the others, while the link is on.
    for (const bad of ["0", "4", "01", "1x"]) await expect(page(bad), bad).rejects.toMatchObject({ digest: expect.stringContaining(`;/gift/${key};`) });
    await stopPile(user.id, o.id);
    await expect(page("1")).rejects.toMatchObject({ digest: expect.stringContaining("404") });
  });

  it("tells a messaging app nothing, and shows only its parent the way back", async () => {
    const { o, key } = await wrapped();
    const { default: GiftPage, generateMetadata } = await import("@/app/gift/[token]/page");
    const params = Promise.resolve({ token: key });
    const meta = JSON.stringify(await generateMetadata({ params }));
    expect(meta).toContain("You have presents to unwrap");
    for (const word of ["Riley", "Grandma", "Puddle"]) expect(meta).not.toContain(word);
    expect(renderToStaticMarkup(await GiftPage({ params }))).toContain(`href="/orders/${o.id}/gift"`);
    session.user = null;
    expect(renderToStaticMarkup(await GiftPage({ params }))).not.toContain(o.id);
    // With one present left, nothing says there are more.
    await savePile(user.id, o.id, { ...SAY, presents: all().slice(0, 1) });
    expect((await generateMetadata({ params })).title).toBe("You have a gift to unwrap");
    expect(renderToStaticMarkup(await GiftPage({ params }))).toContain("A present to unwrap");
  });
});

describe("the name on the front", () => {
  it("is in script only when it is short, the child's own and written the usual way", async () => {
    const present = (to: string, starring = true) => ({ n: 1, to, starring, trim: { widthIn: 8.5, heightIn: 8.5 }, cover: null });
    const script = (to: string, starring?: boolean) => renderToStaticMarkup(createElement(GiftPile, { giftKey: "k".repeat(24), from: "Us", message: "", presents: [present(to, starring)] })).includes("gift-tag--script");
    for (const name of ["Madison", "Bo", "Charlotte", "Zoë"]) expect(script(name), name).toBe(true);
    for (const name of ["CHARLOTTE", "MacKenzie", "Mary-Kate", "Christopher"]) expect(script(name), name).toBe(false);
    expect(script("Riley", false)).toBe(false);
  });
});

describe("when things are deleted", () => {
  it("a child's present and name go with them, and the last one takes the link along", async () => {
    const { o, key } = await wrapped();
    await deleteChildEverything(user.id, books[1].childId);
    expect((await openPile(key))!.presents.map((p) => p.n)).toEqual([1, 3]);
    expect(JSON.stringify((await db.order.findUniqueOrThrow({ where: { id: o.id } })).gift)).not.toContain("Riley");
    expect((await openPresent(key, 3))!.gift.to).toBe("Murph");
    // The numbers hold when the names are changed afterwards.
    await savePile(user.id, o.id, { ...SAY, presents: all(["Maddie", "x", "Murph"]) });
    expect((await openPile(key))!.presents.map((p) => [p.n, p.to])).toEqual([[1, "Maddie"], [3, "Murph"]]);
    await deleteChildEverything(user.id, books[0].childId);
    await deleteChildEverything(user.id, books[2].childId);
    expect(await db.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ giftKey: null, gift: null });
  });

  it("an account's links go with it, and don't open while it is turned away", async () => {
    const { o, key } = await wrapped();
    await db.user.update({ where: { id: user.id }, data: { approval: "rejected" } });
    expect(await openPile(key)).toBeNull();
    await db.user.update({ where: { id: user.id }, data: { approval: "approved" } });
    await db.order.update({ where: { id: o.id }, data: { status: "delivered" } });
    expect(await deleteAccount(user.id)).toMatchObject({ ok: true });
    expect(await db.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ giftKey: null, gift: null });
    expect(await openPile(key)).toBeNull();
  });
});

describe("the parent's pages", () => {
  it("the order has one button for all its books, for every customer; one book keeps its own", async () => {
    const { default: OrderPage } = await import("@/app/orders/[id]/page");
    const page = async (id: string) => renderToStaticMarkup(await OrderPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }));
    const o = await orderOf(user, books);
    const html = await page(o.id);
    expect(html.match(/data-testid="order-pile-link"/g)).toHaveLength(1);
    expect(html).toContain(`href="/orders/${o.id}/gift"`);
    expect(html).toContain(`href="/books/${books[0].id}/gift?order=${o.id}"`);
    const one = await order(user, books[0].id);
    expect(await page(one.id)).not.toContain("order-pile-link");
    expect(await page(one.id)).toContain(`href="/books/${books[0].id}/gift?order=${one.id}"`);
    // Refunded: nothing new to send, but a link that is on can still be found and turned off.
    await savePile(user.id, o.id, { ...SAY, presents: all() });
    await db.order.update({ where: { id: o.id }, data: { status: "refunded" } });
    expect(await page(o.id)).toContain("order-pile-link");
    await stopPile(user.id, o.id);
    expect(await page(o.id)).not.toContain('data-testid="order-gift"');
  });

  it("the form, then the link with one main button", async () => {
    const { default: SendTogether } = await import("@/app/orders/[id]/gift/page");
    const page = async (id: string, search = {}) => renderToStaticMarkup(await SendTogether({ params: Promise.resolve({ id }), searchParams: Promise.resolve(search) }));
    const o = await orderOf(user, books);
    const form = await page(o.id);
    expect(form).toContain("Wrap the books");
    for (const name of ["Madison", "Riley", "Murph"]) expect(form).toMatch(new RegExp(`name="to:[^"]+"[^>]*value="${name}"`));
    const saved = await savePile(user.id, o.id, { ...SAY, presents: all() });
    const live = await page(o.id);
    expect(live).toContain(`/gift/${saved.ok ? saved.key : ""}"`);
    expect(live.match(/ss-btn--primary/g)).toHaveLength(1);
    await stopPile(user.id, o.id);
    expect(await page(o.id, { off: "1" })).toContain("The link is off.");
    session.user = await makeUser("other@example.com");
    await expect(page(o.id)).rejects.toThrow();
  });
});
