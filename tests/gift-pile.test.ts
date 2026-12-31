import { randomUUID } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as pictureRoute } from "@/app/gift/[token]/picture/[name]/route";
import { GiftOpening } from "@/components/gift/GiftOpening";
import { GiftPile } from "@/components/gift/GiftPile";
import { deleteAccount } from "@/lib/accounts/deleteAccount";
import { openGift, saveGift } from "@/lib/books/gift";
import { GIFT_KEY } from "@/lib/books/giftLink";
import { linksOf, openPile, openPresent, pileFor, presentPicture, savePile, stopPile } from "@/lib/books/pile";
import { deleteChildEverything } from "@/lib/children/service";
import { resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db";
import { MAX_ORDER_BOOKS } from "@/lib/orders/items";
import { resetProviders } from "@/lib/providers/registry";
import { syncBuiltInThemes } from "@/lib/themes";
import { finishedBook, order, orderOf, type Who } from "./gift-helpers";
import { makeUser, resetDb } from "./helpers";

vi.mock("@/components/AutoRefresh", () => ({ AutoRefresh: () => null }));

/** Links to several books of an order, each its own wrapped present, one link for each family (lib/books/pile.ts). */
const session = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<typeof import("@/lib/auth")>()), getOptionalUser: async () => session.user, getCurrentUser: async () => session.user }));
vi.mock("next/cache", async (original) => ({ ...(await original<typeof import("next/cache")>()), revalidatePath: () => {} }));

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
  return { o, key: saved.key, linkId: saved.id };
}
const kept = async (orderId: string) => linksOf(await db.order.findUniqueOrThrow({ where: { id: orderId } }));

describe("wrapping an order's books together", () => {
  it("any parent can, once the order is paid, with each child's name already on a present", async () => {
    vi.stubEnv("ADMIN_EMAILS", "someone-else@example.com");
    resetConfigCache();
    const o = await orderOf(user, books);
    const before = (await pileFor(user.id, o.id))!;
    expect(before.books.map((b) => [b.to, b.picked])).toEqual([["Madison", true], ["Riley", true], ["Murph", true]]);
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
    const { id } = (await kept(o.id))[0];
    expect(await savePile(other.id, o.id, { ...SAY, linkId: id, presents: all() })).toEqual({ ok: false, message: "Order not found." });
    expect(await stopPile(other.id, o.id, id)).toBe(false);
    // Nor through an order of their own.
    const theirs = await orderOf(other, [await finishedBook(other)]);
    expect(await savePile(other.id, theirs.id, { ...SAY, linkId: id, presents: [] })).toMatchObject({ ok: false, message: expect.stringContaining("turned off") });
    expect(await stopPile(other.id, theirs.id, id)).toBe(false);
    expect(await kept(o.id)).toHaveLength(1);
  });

  it("keeps the link and each present's number through changes, and leaves books out", async () => {
    const { o, key, linkId } = await wrapped();
    expect(await savePile(user.id, o.id, { ...SAY, linkId, presents: all(["Madison", "", "murph and Bo"]).filter((p) => p.to) })).toEqual({ ok: true, id: linkId, key, made: false });
    expect((await openPile(key))!.presents.map((p) => [p.n, p.to])).toEqual([[1, "Madison"], [3, "Murph and Bo"]]);
    expect(await openPresent(key, 2)).toBeNull();
    expect((await openPresent(key, 3))!.all).toEqual([1, 3]);
    expect((await pileFor(user.id, o.id, linkId))!.books.map((b) => b.picked)).toEqual([true, false, true]);
    // One put in later has a number of its own, so an old address never opens another book.
    await savePile(user.id, o.id, { ...SAY, linkId, presents: all() });
    expect((await openPile(key))!.presents.map((p) => [p.n, p.to])).toEqual([[1, "Madison"], [4, "Riley"], [3, "Murph"]]);
    expect(await openPresent(key, 2)).toBeNull();
    expect((await openPresent(key, 4))!.view!.title).toBe("Riley and the Puddle");
    expect(await kept(o.id)).toHaveLength(1);
  });

  it("makes a link for each family, and neither tells of the other", async () => {
    const { o, key, linkId } = await wrapped(all().slice(0, 2));
    // The next link starts with the books that aren't in one, and from the same people.
    const next = (await pileFor(user.id, o.id))!;
    expect(next.live).toBeNull();
    expect(next.from).toBe(SAY.from);
    expect(next.books.map((b) => [b.picked, b.elsewhere])).toEqual([[false, ["Madison and Riley"]], [false, ["Madison and Riley"]], [true, []]]);
    // A book can go to both families, under another name.
    const second = await savePile(user.id, o.id, { ...SAY, from: "Aunt Rose", presents: [{ bookId: books[1].id, to: "Cousin Riley" }, { bookId: books[2].id, to: "Murph" }] });
    if (!second.ok) throw new Error(second.message);
    expect([second.made, second.key !== key]).toEqual([true, true]);
    const [mine, theirs] = [(await openPile(key))!, (await openPile(second.key))!];
    expect(mine.presents.map((p) => [p.n, p.to])).toEqual([[1, "Madison"], [2, "Riley"]]);
    // Counted from one in each link: a number never shows that the order has more books.
    expect(theirs.presents.map((p) => [p.n, p.to])).toEqual([[1, "Cousin Riley"], [2, "Murph"]]);
    expect([mine.from, theirs.from]).toEqual([SAY.from, "Aunt Rose"]);
    // Neither opens what only the other has, nor its pictures.
    expect([await openPresent(key, 3), await openPresent(second.key, 3), await presentPicture(key, "3-p2"), await presentPicture(second.key, "3-p2")]).toEqual([null, null, null, null]);
    expect([(await openPresent(second.key, 1))!.view!.title, (await openPresent(second.key, 2))!.view!.title]).toEqual(["Riley and the Puddle", "Murph and the Moon"]);
    expect((await openPresent(second.key, 2))!.all).toEqual([1, 2]);
    // Changing or turning off one leaves the other as it was.
    await savePile(user.id, o.id, { ...SAY, linkId, presents: all(["Maddie"]).slice(0, 1) });
    expect((await openPile(second.key))!.presents.map((p) => p.to)).toEqual(["Cousin Riley", "Murph"]);
    expect(await stopPile(user.id, o.id, linkId)).toBe(true);
    expect(await openPile(key)).toBeNull();
    expect((await openPile(second.key))!.presents).toHaveLength(2);
    expect((await pileFor(user.id, o.id))!.books.map((b) => b.picked)).toEqual([true, false, false]);
  });

  it("the button pressed twice makes one link, and two made on purpose are two, however alike", async () => {
    const o = await orderOf(user, books);
    const once = randomUUID();
    const press = (id?: string, more = {}) => savePile(user.id, o.id, { ...SAY, once: id, presents: all(), ...more });
    const [a, b] = await Promise.all([press(once), press(once)]);
    if (!a.ok) throw new Error(a.message);
    expect(b).toEqual(a);
    expect(await press(once)).toEqual(a);
    expect((await kept(o.id)).map((l) => l.id)).toEqual([once]);
    // The same books, names and note for the other grandparents: a link of their own.
    const other = await press(randomUUID());
    expect(other.ok && other.key !== a.key).toBe(true);
    // The first form sent again after a change, and an id that isn't one of ours.
    const changed = await press(once, { from: "Aunt Rose" });
    const odd = await press("not an id");
    expect(changed.ok && odd.ok && new Set([a.id, changed.id, odd.id, "not an id"]).size).toBe(4);
    expect(await kept(o.id)).toHaveLength(4);
    // Nor can it reach a link of another order.
    const elsewhere = await orderOf(user, books);
    const there = await savePile(user.id, elsewhere.id, { ...SAY, once, presents: all() });
    expect(there.ok && there.id !== once && there.key !== a.key).toBe(true);
  });

  it("an order can't have links without end", async () => {
    const { o, linkId } = await wrapped();
    const { gift } = await db.orderGift.findUniqueOrThrow({ where: { id: linkId } });
    await db.orderGift.createMany({ data: Array.from({ length: MAX_ORDER_BOOKS - 1 }, (_, i) => ({ orderId: o.id, key: `key-${i}`, gift: gift as object })) });
    expect(await savePile(user.id, o.id, { ...SAY, presents: all() })).toMatchObject({ ok: false, message: expect.stringContaining("Turn one off") });
  });

  it("buttons on a page from when an order could have only one link still do what they say", async () => {
    const { savePileAction, stopPileAction } = await import("@/app/orders/[id]/gift/actions");
    const { o, key, linkId } = await wrapped();
    const form = (fields: Record<string, string>, ticked = books.slice(0, 2)) => {
      const fd = new FormData();
      for (const [k, v] of Object.entries({ orderId: o.id, from: "Us", message: "", ...fields })) fd.set(k, v);
      for (const b of ticked) {
        fd.append("book", b.id);
        fd.set(`to:${b.id}`, "Bo");
      }
      return fd;
    };
    // Saved with its key: the same link changes, and a book left out can't be opened any more.
    expect(await savePileAction(null, form({ key }))).toMatchObject({ ok: true, message: expect.stringContaining("the same") });
    expect((await kept(o.id)).map((l) => [l.key, l.pile.presents.length])).toEqual([[key, 2]]);
    // Turned off without saying which: the one there is.
    await expect(stopPileAction(form({}))).rejects.toMatchObject({ digest: expect.stringContaining("/gift?off=1;") });
    expect(await openPile(key)).toBeNull();
    expect(await savePileAction(null, form({ key }))).toMatchObject({ ok: false, message: expect.stringContaining("turned off") });
    // With several, nothing is turned off and nothing says so.
    await expect(savePileAction(null, form({ once: randomUUID() }))).rejects.toMatchObject({ digest: expect.stringMatching(/\/gift\/[^;]+\?made=1;/) });
    await expect(savePileAction(null, form({ once: randomUUID() }))).rejects.toMatchObject({ digest: expect.stringContaining("?made=1;") });
    await expect(stopPileAction(form({}))).rejects.toMatchObject({ digest: expect.stringContaining(`;/orders/${o.id}/gift;`) });
    const left = await kept(o.id);
    expect(left).toHaveLength(2);
    // The new page says which.
    await expect(stopPileAction(form({ link: left[0].id }))).rejects.toMatchObject({ digest: expect.stringContaining("/gift?off=1;") });
    expect((await kept(o.id)).map((l) => l.id)).toEqual([left[1].id]);
    expect(linkId).not.toBe(left[1].id);
  });

  it("a link made on the day an order could have only one keeps working", async () => {
    const { o, key, linkId } = await wrapped();
    const { gift } = await db.orderGift.findUniqueOrThrow({ where: { id: linkId } });
    const asBefore = async () => {
      await db.orderGift.deleteMany();
      await db.order.update({ where: { id: o.id }, data: { giftKey: key, gift: gift as object } });
    };
    // Opened by the one who has it, twice at the same moment.
    await asBefore();
    expect((await Promise.all([openPile(key), openPile(key)])).map((p) => p?.presents.length)).toEqual([3, 3]);
    expect(await db.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ giftKey: null, gift: null });
    // Found by its parent, who can still turn it off.
    await asBefore();
    const [link] = (await pileFor(user.id, o.id))!.links;
    expect(link.key).toBe(key);
    expect(await stopPile(user.id, o.id, link.id)).toBe(true);
    expect(await openPile(key)).toBeNull();
    // And a deleted child's name goes from it.
    await asBefore();
    await deleteChildEverything(user.id, books[1].childId);
    expect((await openPile(key))!.presents.map((p) => p.to)).toEqual(["Madison", "Murph"]);
    // An account's too.
    await db.order.update({ where: { id: o.id }, data: { giftKey: "k".repeat(24), gift: gift as object, status: "delivered" } });
    expect(await deleteAccount(user.id)).toMatchObject({ ok: true });
    expect(await db.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ giftKey: null, gift: null });
    expect(await db.orderGift.count()).toBe(0);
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
    expect(await kept(o.id)).toEqual([]);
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
    const { o, key, linkId } = await wrapped();
    const single = await saveGift(user, books[0].id, { to: "Madison", from: "Us", message: "", printed: false });
    expect(await stopPile(user.id, o.id, linkId)).toBe(true);
    expect([await openPile(key), await openPresent(key, 1)]).toEqual([null, null]);
    expect(await db.orderGift.count()).toBe(0);
    expect(await openGift(single.ok ? single.key : "")).not.toBeNull();
    // A page still open from before never makes a new link by itself.
    expect(await savePile(user.id, o.id, { ...SAY, linkId, presents: all() })).toMatchObject({ ok: false, message: expect.stringContaining("turned off") });
    expect(await db.orderGift.count()).toBe(0);
    const again = await savePile(user.id, o.id, { ...SAY, presents: all() });
    expect(again.ok && again.key !== key).toBe(true);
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
    const { o, key, linkId } = await wrapped(all().slice(0, 2));
    const get = async (name: string) => (await pictureRoute(new Request("http://x/"), { params: Promise.resolve({ token: key, name }) })).status;
    const view = (await openPresent(key, 2))!.view!;
    const names = [view.cover.imageUrl!, ...view.pages.flatMap((p) => p.imageUrl ?? [])].map((u) => u.split("/").pop()!);
    expect(names.every((n) => n.startsWith("2-"))).toBe(true);
    for (const n of names) expect(await get(n), n).toBe(302);
    // A book of the order that was left out, a number that isn't there, and a name with no number.
    for (const n of ["3-cover-abc", "9-p2", "cover-abc", "2-", "2-x", "02x-p2"]) expect(await get(n), n).toBe(404);
    await stopPile(user.id, o.id, linkId);
    expect(await get(names[0])).toBe(404);
  });

  it("says a present is almost ready while a picture is drawn again, and still opens the others", async () => {
    const { o, key, linkId } = await wrapped();
    await db.page.updateMany({ where: { bookId: books[1].id, index: 2 }, data: { imageKey: null } });
    expect((await openPile(key))!.presents.map((p) => !!p.cover)).toEqual([true, false, true]);
    expect((await openPresent(key, 2))!.view).toBeNull();
    const { default: PresentPage } = await import("@/app/gift/[token]/[present]/page");
    const page = async (present: string) => renderToStaticMarkup(await PresentPage({ params: Promise.resolve({ token: key, present }) }));
    expect(await page("2")).toContain("This present is almost ready");
    expect(await page("1")).toContain("Open your gift");
    // One that isn't in the link (any more) goes back to the others, while the link is on.
    for (const bad of ["0", "4", "01", "1x"]) await expect(page(bad), bad).rejects.toMatchObject({ digest: expect.stringContaining(`;/gift/${key};`) });
    await stopPile(user.id, o.id, linkId);
    await expect(page("1")).rejects.toMatchObject({ digest: expect.stringContaining("404") });
  });

  it("tells a messaging app nothing, and shows only its parent the way back", async () => {
    const { o, key, linkId } = await wrapped();
    const { default: GiftPage, generateMetadata } = await import("@/app/gift/[token]/page");
    const params = Promise.resolve({ token: key });
    const meta = JSON.stringify(await generateMetadata({ params }));
    expect(meta).toContain("You have presents to unwrap");
    for (const word of ["Riley", "Grandma", "Puddle"]) expect(meta).not.toContain(word);
    expect(renderToStaticMarkup(await GiftPage({ params }))).toContain(`href="/orders/${o.id}/gift/${linkId}"`);
    session.user = null;
    expect(renderToStaticMarkup(await GiftPage({ params }))).not.toContain(o.id);
    // With one present left, nothing says there are more.
    await savePile(user.id, o.id, { ...SAY, linkId, presents: all().slice(0, 1) });
    expect((await generateMetadata({ params })).title).toBe("You have a gift to unwrap");
    expect(renderToStaticMarkup(await GiftPage({ params }))).toContain("A present to unwrap");
    const { default: PresentPage } = await import("@/app/gift/[token]/[present]/page");
    const alone = async () => renderToStaticMarkup(await PresentPage({ params: Promise.resolve({ token: key, present: "1" }) }));
    expect(await alone()).toContain("Back to the present<");
    await db.page.updateMany({ where: { bookId: books[0].id, index: 2 }, data: { imageKey: null } });
    expect(await alone()).toContain("See the present<");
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
    const { o, key, linkId } = await wrapped();
    await deleteChildEverything(user.id, books[1].childId);
    expect((await openPile(key))!.presents.map((p) => p.n)).toEqual([1, 3]);
    expect(JSON.stringify(await db.orderGift.findMany())).not.toContain("Riley");
    expect((await openPresent(key, 3))!.gift.to).toBe("Murph");
    // The numbers hold when the names are changed afterwards.
    await savePile(user.id, o.id, { ...SAY, linkId, presents: all(["Maddie", "x", "Murph"]) });
    expect((await openPile(key))!.presents.map((p) => [p.n, p.to])).toEqual([[1, "Maddie"], [3, "Murph"]]);
    await deleteChildEverything(user.id, books[0].childId);
    await deleteChildEverything(user.id, books[2].childId);
    expect(await db.orderGift.count()).toBe(0);
  });

  it("an account's links go with it, and don't open while it is turned away", async () => {
    const { o, key } = await wrapped();
    await db.user.update({ where: { id: user.id }, data: { approval: "rejected" } });
    expect(await openPile(key)).toBeNull();
    await db.user.update({ where: { id: user.id }, data: { approval: "approved" } });
    await db.order.update({ where: { id: o.id }, data: { status: "delivered" } });
    expect(await deleteAccount(user.id)).toMatchObject({ ok: true });
    expect(await db.orderGift.count()).toBe(0);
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
    // Each link there is, with who it is for, and the way to make the next.
    expect(html).toContain("Send one link");
    const made = [await savePile(user.id, o.id, { ...SAY, presents: all().slice(0, 2) }), await savePile(user.id, o.id, { ...SAY, presents: all().slice(2) })];
    const listed = await page(o.id);
    for (const l of made) expect(listed).toContain(`href="/orders/${o.id}/gift/${l.ok ? l.id : ""}"`);
    expect(listed).toContain("See link for Madison and Riley");
    expect(listed).toContain("Make another link");
    // Someone else looking at the order (an admin) sees none of it.
    vi.stubEnv("ADMIN_EMAILS", "admin@example.com");
    resetConfigCache();
    session.user = await makeUser("admin@example.com");
    expect(await page(o.id)).not.toContain('data-testid="order-gift"');
    session.user = user;
    // Refunded: nothing new to send, but links that are on can still be found and turned off.
    await db.order.update({ where: { id: o.id }, data: { status: "refunded" } });
    expect(await page(o.id)).toContain("See link for Murph");
    expect(await page(o.id)).not.toContain("order-pile-link");
    for (const l of made) await stopPile(user.id, o.id, l.ok ? l.id : "");
    expect(await page(o.id)).not.toContain('data-testid="order-gift"');
  });

  it("the form, then a page for each link with one main button", async () => {
    const { default: SendTogether } = await import("@/app/orders/[id]/gift/page");
    const { default: PileLinkPage } = await import("@/app/orders/[id]/gift/[link]/page");
    const page = async (id: string, search = {}) => renderToStaticMarkup(await SendTogether({ params: Promise.resolve({ id }), searchParams: Promise.resolve(search) }));
    const linkPage = async (id: string, link: string) => renderToStaticMarkup(await PileLinkPage({ params: Promise.resolve({ id, link }), searchParams: Promise.resolve({}) }));
    const o = await orderOf(user, books);
    const form = await page(o.id);
    expect(form).toContain("Wrap the books");
    expect(form).toContain("more than one family");
    for (const name of ["Madison", "Riley", "Murph"]) expect(form).toMatch(new RegExp(`name="to:[^"]+"[^>]*value="${name}"`));
    const saved = await savePile(user.id, o.id, { ...SAY, presents: all().slice(0, 2) });
    if (!saved.ok) throw new Error(saved.message);
    const live = await linkPage(o.id, saved.id);
    expect(live).toContain(`/gift/${saved.key}"`);
    expect(live).toContain("For Madison and Riley, from Grandma and Grandpa.");
    expect(live).toContain("The book for Murph isn&#x27;t in a link yet.");
    expect(live.match(/ss-btn--primary/g)).toHaveLength(1);
    // The next one has only the rest ticked, and says where the others are.
    const next = await page(o.id);
    expect(next.match(/ss-btn--primary/g)).toHaveLength(1);
    expect(next.match(/data-testid="pile-to-input"/g)).toHaveLength(1);
    expect(next.match(/Also in the link for Madison and Riley/g)).toHaveLength(2);
    // The printed books are mailed to one address: only the first link starts by saying they are coming.
    const saysPrinted = (html: string) => /<input[^>]*name="printed"[^>]*>/.exec(html)![0].includes("checked");
    expect([saysPrinted(form), saysPrinted(next)]).toEqual([true, false]);
    expect(next).toContain("2 books from Grandma and Grandpa, made ");
    const second = await savePile(user.id, o.id, { ...SAY, presents: all().slice(2) });
    expect(await linkPage(o.id, second.ok ? second.id : "")).toContain("Your present is ready to send");
    expect(await linkPage(o.id, saved.id)).not.toContain('data-testid="pile-rest"');
    await stopPile(user.id, o.id, saved.id);
    await expect(linkPage(o.id, saved.id)).rejects.toMatchObject({ digest: expect.stringContaining(`;/orders/${o.id}/gift?off=1;`) });
    expect(await page(o.id, { off: "1" })).toContain("That link is off. Nobody can open the presents with it any more. The link below still works.");
    // Refunded: it says only that, with the link that can still be turned off.
    await db.order.update({ where: { id: o.id }, data: { status: "refunded" } });
    const refunded = await page(o.id);
    expect(refunded).toContain("be sent as gifts");
    expect(refunded).toContain("See link for Murph");
    expect(refunded).not.toContain("more than one family");
    expect(refunded).not.toContain('data-testid="pile-form"');
    session.user = await makeUser("other@example.com");
    await expect(page(o.id)).rejects.toThrow();
    await expect(linkPage(o.id, second.ok ? second.id : "")).rejects.toMatchObject({ digest: expect.stringContaining("404") });
  });
});
