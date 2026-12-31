/**
 * Coupons for friends and family (lib/coupons): what they take off, reading a code, how often one can be
 * used, and the admin page and link page around them.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AdminCoupons from "@/app/admin/coupons/page";
import { createCouponAction, setCouponOffAction } from "@/app/admin/coupons/actions";
import { saveCouponAction } from "@/app/coupon/[code]/actions";
import CouponPage from "@/app/coupon/[code]/page";
import { emailKeyHash } from "@/lib/accounts/emailKey";
import { couponMessages } from "@/lib/coupons/messages";
import { CODE_ALPHABET, codeFrom, codeInPath, couponCents, couponLabel, couponPath, readCode, showCode, type CouponBasket } from "@/lib/coupons/rules";
import { resetConfigCache } from "@/lib/config";
import { couponFor, couponUrl, createCoupon, dropSavedCoupon, holdCoupon, listCoupons, saveCoupon, savedCoupon, setCouponOff, spendCoupon } from "@/lib/coupons/service";
import { db } from "@/lib/db";
import { makeUser, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as { id: string; email: string } | null }));
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  getCurrentUser: async () => session.user,
  getOptionalUser: async () => session.user,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));

const ADMIN = "boss@example.com";
type Who = { id: string; email: string };
let rose: Who;
let admin: Who;

beforeEach(async () => {
  vi.stubEnv("ADMIN_EMAILS", ADMIN);
  resetConfigCache();
  await resetDb();
  await db.coupon.deleteMany();
  rose = await makeUser("rose@example.com");
  admin = await makeUser(ADMIN);
  session.user = rose;
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetConfigCache();
});

const make = async (more: Record<string, unknown> = {}, now?: Date) => {
  const r = await createCoupon({ email: ADMIN }, { note: "Aunt Rose", kind: "book", shipping: true, uses: "1", days: "90", ...more }, now);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.coupon;
};
const order = (user: Who, status = "awaiting_payment") => db.order.create({ data: { userId: user.id, bookTitle: "Teddy and the Otter Moon", provider: "mock", status, totalCents: 4000 } });
const hold = async (couponId: string, user: Who, cents = 4000) => {
  const o = await order(user);
  return { order: o, res: await db.$transaction((tx) => holdCoupon(tx, couponId, user.id, o.id, cents)) };
};
const pay = async (id: string) => {
  await db.order.update({ where: { id }, data: { status: "paid" } });
  await db.$transaction((tx) => spendCoupon(tx, id));
};

describe("what a coupon takes off", () => {
  const terms = (more: object) => ({ kind: "book", shipping: true, amountCents: null, percent: null, ...more });
  const basket = (more: Partial<CouponBasket> = {}): CouponBasket => ({ totalCents: 4500, shippingCents: 500, cheapestShippingCents: 500, books: [{ cents: 4000, quantity: 1 }], ...more });

  it("one whole book with standard shipping is free", () => {
    expect(couponCents(terms({}), basket())).toBe(4500);
    // Without shipping, they pay for that.
    expect(couponCents(terms({ shipping: false }), basket())).toBe(4000);
    // A faster way costs them the difference.
    expect(couponCents(terms({}), basket({ totalCents: 6200, shippingCents: 2200 }))).toBe(4500);
  });

  it("covers one copy of the dearest book, whichever comes first", () => {
    const books = [{ cents: 3000, quantity: 1 }, { cents: 8400, quantity: 2 }];
    for (const b of [books, [...books].reverse()]) expect(couponCents(terms({}), basket({ totalCents: 11_900, books: b }))).toBe(4200 + 500);
  });

  it("money and percent off, never more than the order and never leaving too little to charge", () => {
    expect(couponCents(terms({ kind: "amount", amountCents: 2000 }), basket())).toBe(2000);
    expect(couponCents(terms({ kind: "amount", amountCents: 9000 }), basket())).toBe(4500);
    expect(couponCents(terms({ kind: "amount", amountCents: 4460 }), basket())).toBe(4500);
    expect(couponCents(terms({ kind: "amount", amountCents: 4450 }), basket())).toBe(4450);
    // Never the shipping.
    expect(couponCents(terms({ kind: "percent", percent: 25 }), basket())).toBe(1000);
    expect(couponCents(terms({ kind: "percent", percent: 100 }), basket())).toBe(4000);
  });

  it("says what it is worth", () => {
    expect([terms({}), terms({ shipping: false }), terms({ kind: "amount", amountCents: 2000 }), terms({ kind: "amount", amountCents: 1250 }), terms({ kind: "percent", percent: 25 })].map(couponLabel)).toEqual([
      "One free book with shipping",
      "One free book",
      "$20 off",
      "$12.50 off",
      "25% off",
    ]);
  });
});

describe("a code", () => {
  it("is read from its own page's address, and from no other", () => {
    expect(codeInPath(couponPath("STAR7KQ4M2XP"))).toBe("STAR7KQ4M2XP");
    expect(codeInPath("/coupon/star-7kq4-m2xp?saved=1")).toBe("STAR7KQ4M2XP");
    for (const p of [null, "/", "/coupon", "/coupon/hello", "/books/STAR-7KQ4-M2XP"]) expect(codeInPath(p)).toBeNull();
  });

  it("is read however it was typed, and nothing else is taken for one", () => {
    const code = codeFrom([0, 1, 2, 3, 4, 5, 6, 30]);
    expect(code).toBe("STARABCDEFG9");
    expect(showCode(code)).toBe("STAR-ABCD-EFG9");
    for (const typed of ["STAR-ABCD-EFG9", " star abcd efg9 ", "starabcdefg9", "STAR\u2013ABCD\u2014EFG9"]) expect(readCode(typed)).toBe(code);
    for (const not of ["", "STAR", "STAR-ABCD-EFG", "STAR-ABCD-EFG99", "MOON-ABCD-EFG9", "STAR-ABCD-EFG0", null, 7, "x".repeat(99)]) expect(readCode(not)).toBeNull();
    // What people paste: the link Copy link gives, the whole message, and what comes along with a copied code.
    const link = "https://www.storystar-books.com/coupon/STAR-ABCD-EFG9";
    const message = `Here is a coupon for a picture book starring your child. One free book with shipping. Tap to use it: ${link}`;
    for (const pasted of [link, `${link}?saved=1`, link.toLowerCase(), `https://nam02.safelinks.example.com/?url=${encodeURIComponent(link)}&data=05`, `https://www.storystar-books.com/signin?next=${encodeURIComponent("/coupon/STAR-ABCD-EFG9")}`, message, `${message}\nLove, Rose`, "STAR-ABCD-EFG9.", "Code STAR-ABCD-EFG9.", "\u200bSTAR-ABCD-EFG9\u2060", "STAR\u2212ABCD\u2212EFG9", "ABCD-EFG9"]) expect(readCode(pasted), pasted).toBe(code);
    for (const not of [message.split(" Tap")[0], "https://www.storystar-books.com/coupon", "a star that they made", "STAR-ABCD", `${link}9`, "SUPERSTAR-ABCD-EFG9", `${"x ".repeat(600)}${link}`]) expect(readCode(not), not).toBeNull();
    // Nothing that can be mistaken when it is read out or written down.
    expect(CODE_ALPHABET).not.toMatch(/[ILO01]/);
  });

  it("is new every time", async () => {
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await make()).code);
    expect(new Set(codes).size).toBe(5);
    for (const c of codes) expect(readCode(c)).toBe(c);
  });
});

describe("making one", () => {
  it("only an admin can", async () => {
    await expect(createCoupon(rose, { note: "Me", kind: "book", shipping: true, uses: 1, days: 90 })).rejects.toThrow("Not an admin");
    const c = await make();
    await expect(setCouponOff(rose, c.id, true)).rejects.toThrow("Not an admin");
    const fd = new FormData();
    fd.set("id", c.id);
    fd.set("off", "1");
    await expect(setCouponOffAction(fd)).rejects.toMatchObject({ digest: expect.stringContaining(";/;") });
    await expect(createCouponAction(null, fd)).rejects.toMatchObject({ digest: expect.stringContaining(";/;") });
    expect(await db.coupon.findMany()).toMatchObject([{ id: c.id, offAt: null }]);
    session.user = admin;
    await setCouponOffAction(fd);
    expect(await db.coupon.findMany()).toMatchObject([{ id: c.id, offAt: expect.any(Date) }]);
  });

  it("keeps what was chosen, and only that", async () => {
    const now = new Date("2027-01-10T12:00:00Z");
    expect(await make({}, now)).toMatchObject({ note: "Aunt Rose", kind: "book", shipping: true, amountCents: null, percent: null, maxUses: 1, expiresAt: new Date("2027-04-10T12:00:00Z") });
    expect(await make({ kind: "amount", amount: "$12.50", percent: "9", days: "0", uses: "3" })).toMatchObject({ kind: "amount", shipping: false, amountCents: 1250, percent: null, maxUses: 3, expiresAt: null });
    expect(await make({ kind: "percent", percent: "25%" })).toMatchObject({ kind: "percent", shipping: false, percent: 25, amountCents: null });
  });

  it("says what is wrong", async () => {
    const errors = async (more: Record<string, unknown>) => {
      const r = await createCoupon({ email: ADMIN }, { note: "Aunt Rose", kind: "book", shipping: true, uses: "1", days: "90", ...more });
      return r.ok ? [] : Object.keys(r.errors);
    };
    expect(await errors({ note: " " })).toEqual(["note"]);
    expect(await errors({ kind: "everything" })).toEqual(["kind"]);
    for (const amount of ["", "free", "-5", "0", "500", undefined]) expect(await errors({ kind: "amount", amount }), String(amount)).toEqual(["amount"]);
    for (const percent of ["", "0", "101", "2.5", undefined]) expect(await errors({ kind: "percent", percent }), String(percent)).toEqual(["percent"]);
    for (const uses of ["0", "101", "1.5", "many"]) expect(await errors({ uses }), uses).toEqual(["uses"]);
    expect(await errors({ days: "7" })).toEqual(["days"]);
    expect(await db.coupon.count()).toBe(0);
  });
});

describe("using one", () => {
  it("once for each account, for as many as it was made for", async () => {
    const c = await make({ uses: "2" });
    const [june, otis] = [await makeUser("june@example.com"), await makeUser("otis@example.com")];
    const first = await hold(c.id, rose);
    expect(first.res.ok).toBe(true);
    await pay(first.order.id);
    expect((await hold(c.id, rose)).res).toEqual({ ok: false, message: "You have already used this coupon." });
    // Held by a checkout that can still be paid: nobody else can take that place.
    const second = await hold(c.id, june);
    expect(second.res.ok).toBe(true);
    expect((await hold(c.id, otis)).res).toEqual({ ok: false, message: "This coupon has already been used." });
    // Their checkout ran out, and the place is free again.
    await db.order.update({ where: { id: second.order.id }, data: { status: "expired" } });
    expect((await hold(c.id, otis)).res.ok).toBe(true);
    expect((await listCoupons())[0]).toMatchObject({ state: "used", uses: [{ usedAt: expect.any(Date) }, { usedAt: null }] });
  });

  it("a payment the bank refused gives its place back", async () => {
    const c = await make();
    const { order: o } = await hold(c.id, rose);
    expect((await couponFor(c.code, admin.id)).ok).toBe(false);
    await db.order.update({ where: { id: o.id }, data: { status: "payment_failed" } });
    expect((await couponFor(c.code, admin.id)).ok).toBe(true);
    expect((await listCoupons())[0]).toMatchObject({ state: "on", uses: [] });
  });

  it("once for everyone with the same inbox", async () => {
    const c = await make({ uses: "5" });
    const [plus, june] = [await makeUser("rose+two@example.com"), await makeUser("june@example.com")];
    for (const u of [rose, plus, june]) await db.signupEvent.create({ data: { userId: u.id, emailKeyHash: emailKeyHash(u.email), decision: "auto" } });
    await pay((await hold(c.id, rose)).order.id);
    expect(await couponFor(c.code, plus.id)).toEqual({ ok: false, message: "You have already used this coupon." });
    expect((await hold(c.id, plus)).res.ok).toBe(false);
    expect((await hold(c.id, june)).res.ok).toBe(true);
  });

  it("the last one goes to one of two checkouts at the same moment", async () => {
    const c = await make();
    const people = await Promise.all([1, 2, 3, 4].map((n) => makeUser(`p${n}@example.com`)));
    const got = await Promise.allSettled(people.map((p) => hold(c.id, p)));
    expect(got.filter((g) => g.status === "fulfilled" && g.value.res.ok)).toHaveLength(1);
    expect(await db.couponUse.count()).toBe(1);
  });

  it("comes back when the order is refunded, or was never paid and is gone", async () => {
    const c = await make();
    const { order: o } = await hold(c.id, rose);
    await pay(o.id);
    expect((await couponFor(c.code, admin.id)).ok).toBe(false);
    await db.order.update({ where: { id: o.id }, data: { status: "refunded" } });
    expect((await couponFor(c.code, rose.id)).ok).toBe(true);
    expect((await listCoupons())[0]).toMatchObject({ state: "on", uses: [] });
    const open = await hold(c.id, admin);
    expect((await couponFor(c.code, rose.id)).ok).toBe(false);
    await db.order.delete({ where: { id: open.order.id } });
    expect((await couponFor(c.code, rose.id)).ok).toBe(true);
  });

  it("waits on the account from its link until they buy, unless it stops working", async () => {
    const c = await make();
    expect(await savedCoupon(rose.id)).toBeNull();
    expect(await saveCoupon(rose.id, showCode(c.code).toLowerCase())).toMatchObject({ ok: true });
    expect(await savedCoupon(rose.id)).toMatchObject({ ok: true, coupon: { id: c.id } });
    await setCouponOff({ email: ADMIN }, c.id, true);
    expect(await savedCoupon(rose.id)).toEqual({ ok: false, message: "This coupon has been turned off." });
    await setCouponOff({ email: ADMIN }, c.id, false);
    const { order: o } = await hold(c.id, rose);
    // Their own checkout, left open, doesn't stand in the way of the next one.
    expect((await savedCoupon(rose.id))!.ok).toBe(true);
    await pay(o.id);
    expect(await savedCoupon(rose.id)).toBeNull();
    await dropSavedCoupon(rose.id);
  });

  it("not after it ends, and never by guessing", async () => {
    const old = await make({ days: "30" }, new Date(Date.now() - 31 * 86_400_000));
    expect(await couponFor(old.code, rose.id)).toEqual({ ok: false, message: "This coupon has expired." });
    for (let i = 0; i < 19; i++) expect((await saveCoupon(rose.id, "STAR-ABCD-EFG9")).ok).toBe(false);
    const c = await make();
    expect((await saveCoupon(rose.id, c.code)).ok).toBe(true);
    expect(await saveCoupon(rose.id, c.code)).toMatchObject({ ok: false, message: expect.stringContaining("lot of tries") });
  });
});

describe("its pages", () => {
  const adminPage = async (sp = {}) => {
    session.user = admin;
    return renderToStaticMarkup(await AdminCoupons({ searchParams: Promise.resolve(sp) }));
  };
  const linkPage = async (code: string) => renderToStaticMarkup(await CouponPage({ params: Promise.resolve({ code }) }));

  it("the admin page makes one, shows its link and who used it", async () => {
    expect(await adminPage()).toContain("Make a coupon");
    const c = await make({ uses: "2" });
    const made = await adminPage({ show: c.id, made: "1" });
    expect(made).toContain("Your coupon is ready");
    expect(made).toContain(couponPath(c.code));
    // One main button at a time.
    expect(made.match(/ss-btn--primary/g)).toHaveLength(1);
    const { order: o } = await hold(c.id, rose);
    await pay(o.id);
    const used = await adminPage();
    expect(used).toContain("Used 1 of 2.");
    expect(used).toContain(`href="/orders/${o.id}"`);
    expect(used).toContain("$40.00 off");
    await setCouponOff({ email: ADMIN }, c.id, true);
    expect(await adminPage({ show: c.id })).not.toContain('data-testid="coupon-share"');
    expect(await adminPage()).toContain("Turned off.");
  });

  it("has a long and a short text ready for a test order and a free book, with the link in them", async () => {
    for (const [terms, says, never] of [
      [{ kind: "test" }, ["free test book", "Send feedback"], ["hardcover"]],
      [{ kind: "book", shipping: true }, ["and standard shipping:"], ["Send feedback", "only pay for shipping"]],
      [{ kind: "book", shipping: false }, ["you only pay for shipping:"], ["Send feedback", "standard shipping", "nothing to pay"]],
    ] as const) {
      const c = await make({ ...terms });
      const messages = couponMessages(c, couponUrl(c.code));
      expect(messages.map((m) => m.name)).toEqual(["long text", "short text"]);
      for (const { text } of messages) {
        for (const s of says) expect(text).toContain(s);
        for (const s of never) expect(text).not.toContain(s);
        expect(text.split(couponUrl(c.code))).toHaveLength(2);
        // The whole message can be pasted at checkout.
        expect(readCode(text)).toBe(c.code);
        expect(text).not.toMatch(/[\u2013\u2014]|undefined|null/);
      }
      const page = await adminPage({ show: c.id });
      expect(page).toContain("Read both texts");
      expect(page.match(/ss-btn--primary/g)).toHaveLength(1);
    }
    const off = await make({ kind: "amount", amount: "5" });
    expect(couponMessages(off, couponUrl(off.code))).toEqual([]);
    expect(await adminPage({ show: off.id })).not.toContain("Read both texts");
  });

  it("isn't there for anyone else", async () => {
    session.user = rose;
    await expect(AdminCoupons({ searchParams: Promise.resolve({}) })).rejects.toMatchObject({ digest: expect.stringContaining("404") });
  });

  it("the link says what it is worth, and saves it once they are signed in", async () => {
    const c = await make();
    session.user = null;
    const out = await linkPage(showCode(c.code));
    expect(out).toContain("one hardcover copy and standard shipping");
    expect(out).toContain(`href="/signin?next=${encodeURIComponent(couponPath(c.code))}"`);
    // Who it was made for is the admin's own note.
    expect(out).not.toContain("Aunt Rose");
    session.user = rose;
    expect(await linkPage(showCode(c.code))).toContain('data-testid="coupon-save"');
    const fd = new FormData();
    fd.set("code", c.code);
    await expect(saveCouponAction(fd)).rejects.toMatchObject({ digest: expect.stringContaining(`${couponPath(c.code)}?saved=1`) });
    expect(await linkPage(showCode(c.code))).toContain('data-testid="coupon-start"');
    for (const wrong of ["STAR-ABCD-EFG9", "hello", "%F0%9F"]) expect(await linkPage(wrong).catch(() => "threw")).toMatch(/find that coupon/);
  });
});
