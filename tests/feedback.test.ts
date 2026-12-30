/** Feedback from the people testing the site (lib/feedback): the button, the short questions and the admin's page. What is kept of a book is in feedback-record.test.ts. */
import sharp from "sharp";
import type { Prisma, User } from "@prisma/client";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AdminFeedback from "@/app/admin/feedback/page";
import AdminFeedbackItem from "@/app/admin/feedback/[id]/page";
import { addTesterAction, deleteFeedbackAction, sortFeedbackAction } from "@/app/admin/feedback/actions";
import BookPage from "@/app/books/[id]/page";
import { answerQuestionAction, sendFeedbackAction } from "@/app/feedback/actions";
import FeedbackPage from "@/app/feedback/page";
import RootLayout from "@/app/layout";
import OrderPage from "@/app/orders/[id]/page";
import { ShortQuestion } from "@/components/feedback/ShortQuestion";
import { deleteAccount, sweepDeletedAccount, userPrefix } from "@/lib/accounts/deleteAccount";
import { createChild } from "@/lib/children/service";
import { resetConfigCache } from "@/lib/config";
import { createCoupon, saveCoupon } from "@/lib/coupons/service";
import { db } from "@/lib/db";
import { aboutPage, askedAbout, FEEDBACK_KINDS, gist, pageName, QUESTIONS, type Question } from "@/lib/feedback/rules";
import { addFeedback, answerQuestion, couldBeSame, deleteFeedback, feedbackBoard, getFeedback, peopleWho, questionForOrder, sendFeedback, shouldAsk, sortFeedback } from "@/lib/feedback/service";
import { addTester, listTesters, startTesting, stopTesting } from "@/lib/feedback/testers";
import { hasMetadata } from "@/lib/images/process";
import { notifyOrderStatus } from "@/lib/orders/notify";
import type { MockEmailProvider } from "@/lib/providers/email/mock";
import { getEmailProvider, resetProviders } from "@/lib/providers/registry";
import { getStorage } from "@/lib/storage";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { makeUser, resetDb, sampleChild, sampleOptions } from "./helpers";

const session = vi.hoisted(() => ({ user: null as unknown, path: "/", headers: {} as Record<string, string> }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<typeof import("@/lib/auth")>()), getCurrentUser: async () => session.user, getOptionalUser: async () => session.user }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", async (original) => ({ ...(await original<typeof import("next/headers")>()), headers: async () => new Headers(session.headers) }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  usePathname: () => session.path,
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

const ADMIN = "boss@storystar.test";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
let tester: User;
let parent: User;
let admin: User;

const fresh = (id: string) => db.user.findUniqueOrThrow({ where: { id } });
const say = async (user: User, message: string, more: Partial<Parameters<typeof sendFeedback>[0]> = {}) => {
  const res = await sendFeedback({ user, kind: "problem", about: "site", message, ...more });
  if (!res.ok) throw new Error(res.message);
  return res.id;
};
const picture = (width = 390, height = 844) =>
  sharp({ create: { width, height, channels: 3, background: "#8899aa" } })
    .withMetadata({ exif: { IFD0: { Copyright: "Family" } } })
    .png()
    .toBuffer();
const order = (userId: string, more: Partial<Prisma.OrderUncheckedCreateInput> = {}) =>
  db.order.create({ data: { userId, provider: "mock", providerOrderId: `LULU-${Math.random()}`, bookTitle: "Theo and the Snow House", status: "created", paidAt: new Date(), totalCents: 4500, ...more } });
let books = 0;
const book = async (user: User, more: Partial<Prisma.BookUncheckedCreateInput> = {}) => {
  const child = await createChild(user.id, { firstName: "Theo", age: 5, pronouns: "he", favorites: {}, friends: [] } as never);
  const theme = (await listThemesForUser(user.id))[0];
  if (!child.ok) throw new Error("no child");
  return db.book.create({
    data: { userId: user.id, childId: child.id, themeId: theme.id, themeSnapshot: theme.config, childSnapshot: sampleChild, options: sampleOptions, style: "bold-comic", trimSize: "square-8.5", title: `Theo ${++books}`, status: "ready", ...more } as never,
  });
};
const page = async (el: Promise<unknown> | unknown) => renderToStaticMarkup((await el) as never);
const form = (o: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(o)) fd.set(k, v);
  return fd;
};
/** Where an action sent the browser. */
const sentTo = async (run: Promise<unknown>) => {
  try {
    await run;
  } catch (err) {
    return decodeURIComponent(String((err as { digest?: string }).digest).split(";")[2]);
  }
  throw new Error("no redirect");
};

beforeEach(async () => {
  await resetDb();
  await syncBuiltInThemes();
  vi.stubEnv("ADMIN_EMAILS", ADMIN);
  resetConfigCache();
  resetProviders();
  admin = await makeUser(ADMIN);
  parent = await makeUser("parent@example.com");
  tester = await makeUser("tester@example.com");
  await startTesting(tester.id);
  tester = await fresh(tester.id);
  session.user = tester;
  session.path = "/";
  session.headers = {};
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetConfigCache();
  resetProviders();
});

describe("who is a tester", () => {
  it("an admin adds an account by its email, once it exists, and the day it started stays", async () => {
    expect(await addTester("nobody@example.com")).toMatchObject({ ok: false, message: expect.stringContaining("No account uses that email yet") });
    expect(await addTester("  ")).toMatchObject({ ok: false });
    expect(await addTester(" Parent@Example.com ")).toEqual({ ok: true });
    const since = (await fresh(parent.id)).testerAt!;
    expect(since).toBeInstanceOf(Date);
    await addTester("parent@example.com");
    expect((await fresh(parent.id)).testerAt).toEqual(since);
    expect((await listTesters()).map((t) => t.email).sort()).toEqual(["parent@example.com", "tester@example.com"]);
    await stopTesting(parent.id);
    expect((await listTesters()).map((t) => t.email)).toEqual(["tester@example.com"]);
  });

  it("saving a test coupon makes someone a tester, and no other coupon does", async () => {
    const coupon = async (kind: string) => {
      const r = await createCoupon({ email: ADMIN }, { note: "Aunt Rose", kind, shipping: false, uses: "5", days: "90" });
      if (!r.ok) throw new Error(JSON.stringify(r.errors));
      return r.coupon.code;
    };
    expect((await saveCoupon(parent.id, await coupon("book"))).ok).toBe(true);
    expect((await fresh(parent.id)).testerAt).toBeNull();
    expect((await saveCoupon(parent.id, await coupon("test"))).ok).toBe(true);
    expect((await fresh(parent.id)).testerAt).toBeInstanceOf(Date);
  });
});

describe("the Send feedback button", () => {
  it("is on every page for a tester, and on none for a parent, an admin or a visitor", async () => {
    const layout = async (user: User | null, path = "/orders") => {
      session.user = user;
      session.path = path;
      return page(RootLayout({ children: createElement("p", null, "The page") }));
    };
    const html = await layout(tester);
    expect(html).toMatch(/<a [^>]*href="\/feedback\?from=%2Forders"[^>]*class="ss-feedback ss-btn ss-btn--secondary ss-btn--sm"[^>]*>Send feedback<\/a>/);
    // The form isn't drawn until the button is tapped, and the one form there is never the page's main button.
    expect(html).not.toContain("feedback-form");
    for (const who of [parent, admin, null]) expect(await layout(who)).not.toContain("ss-feedback");
    // Its own page has the form already. A gift's address never goes into ours.
    expect(await layout(tester, "/feedback")).not.toContain("ss-feedback");
    expect(await layout(tester, "/gift/abcdefghijklmnopqrstuvwx")).toContain('href="/feedback?from=%2Fgift%2F%5Bkey%5D"');
  });

  it("saves the words with the page, their own book and the kind of phone filled in", async () => {
    vi.stubEnv("RENDER_GIT_COMMIT", "0123456789abcdef");
    const mine = await book(tester);
    const id = await say(tester, "  The button did nothing.\r\nI tapped it twice.  ", { path: `/books/${mine.id}/order?coupon=1`, userAgent: IPHONE });
    expect(await db.feedback.findUniqueOrThrow({ where: { id } })).toMatchObject({
      userId: tester.id,
      kind: "problem",
      source: "button",
      message: "The button did nothing.\nI tapped it twice.",
      path: `/books/${mine.id}/order`,
      bookId: mine.id,
      orderId: null,
      device: "iPhone Safari",
      appVersion: "0123456789ab",
      status: "new",
      photoKeys: [],
    });
  });

  it("never links someone else's book or order, and keeps no gift's key, sign-in code or outside address", async () => {
    const theirs = await book(parent);
    const bought = await order(parent.id);
    const of = async (path: string, message = "Hm") => db.feedback.findUniqueOrThrow({ where: { id: await say(tester, message, { path }) } });
    expect((await of(`/books/${theirs.id}`)).bookId).toBeNull();
    expect((await of(`/orders/${bought.id}`)).orderId).toBeNull();
    expect((await of("/gift/abcdefghijklmnopqrstuvwx/0")).path).toBe("/gift/[key]/0");
    expect((await of("https://example.com/x")).path).toBe("");
    expect((await of("//example.com/x")).path).toBe("");
    expect((await of("/", "I used https://storystar.example/signin/verify?email=a%40b.com&token=abc123DEF_- twice")).message).toContain("token=[removed]");
  });

  it("says what is missing or wrong, and saves nothing then", async () => {
    const tried = (more: Partial<Parameters<typeof sendFeedback>[0]>) => sendFeedback({ user: tester, kind: "idea", about: "story", message: "More dragons", ...more });
    expect(await tried({ user: parent })).toMatchObject({ ok: false, message: expect.stringContaining("isn't testing the site any more") });
    expect(await tried({ kind: "" })).toMatchObject({ ok: false, field: "kind" });
    expect(await tried({ about: "" })).toMatchObject({ ok: false, field: "about" });
    expect(await tried({ message: " \n " })).toMatchObject({ ok: false, field: "message" });
    expect(await tried({ message: "x".repeat(2001) })).toMatchObject({ ok: false, field: "message" });
    expect(await tried({ message: "my card is 4242 4242 4242 4242" })).toMatchObject({ ok: false, field: "message", message: expect.stringContaining("card number") });
    const shot = await picture(20, 20);
    expect(await tried({ photos: [shot, shot, shot, shot] })).toMatchObject({ ok: false, field: "photos", message: "Please choose up to 3 pictures." });
    expect(await tried({ photos: [Buffer.from("not a picture")] })).toMatchObject({ ok: false, field: "photos" });
    expect(await db.feedback.count()).toBe(0);
  });

  it("keeps screenshots with the tester's own files, with nothing hidden in them", async () => {
    const id = await say(tester, "Look", { photos: [await picture(), await picture(200, 100)] });
    const keys = (await db.feedback.findUniqueOrThrow({ where: { id } })).photoKeys as string[];
    expect(keys).toEqual([1, 2].map((n) => `${userPrefix(tester.id)}feedback/${id}/${n}.jpg`));
    const kept = await getStorage().get(keys[0]);
    expect(kept?.meta.contentType).toBe("image/jpeg");
    expect(await hasMetadata(kept!.data)).toBe(false);
  });

  it("keeps a screenshot of a whole long page wide enough to read, and an ordinary one as it was", async () => {
    const sizes = async (width: number, height: number) => {
      const id = await say(tester, "Look", { photos: [await picture(width, height)] });
      const [key] = (await db.feedback.findUniqueOrThrow({ where: { id } })).photoKeys as string[];
      const { width: w, height: h } = await sharp((await getStorage().get(key))!.data).metadata();
      return [w, h];
    };
    expect(await sizes(1080, 9000)).toEqual([1080, 9000]);
    expect(await sizes(2400, 9600)).toEqual([1200, 4800]);
    // A whole long page from a sharp computer screen: 55 million dots.
    expect(await sizes(3456, 16_000)).toEqual([1200, 5556]);
    expect(await sizes(1179, 2556)).toEqual([945, 2048]);
    expect(await sizes(2880, 1800)).toEqual([2048, 1280]);
  });

  it("saves the words even when a screenshot can't be stored, and says so", async () => {
    const put = vi.spyOn(getStorage(), "put").mockRejectedValue(new Error("storage is down"));
    const res = await sendFeedback({ user: tester, kind: "problem", about: "site", message: "Look", photos: [await picture(20, 20)] });
    put.mockRestore();
    expect(res).toMatchObject({ ok: true, lost: 1 });
    expect(await db.feedback.findFirstOrThrow()).toMatchObject({ message: "Look", photoKeys: [] });
  });

  it("stops at 40 an hour from one tester", async () => {
    await db.rateEvent.createMany({ data: Array.from({ length: 39 }, () => ({ kind: "feedback.send", key: tester.id })) });
    await say(tester, "The fortieth");
    expect(await sendFeedback({ user: tester, kind: "idea", about: "site", message: "One more" })).toMatchObject({ ok: false, message: expect.stringContaining("a lot in one hour") });
    expect(await db.feedback.count()).toBe(1);
  });

  it("the form's action thanks a tester, counts each send, and tells someone signed out", async () => {
    session.headers = { "user-agent": IPHONE };
    const first = await sendFeedbackAction(null, form({ kind: "loved", about: "pictures", message: "The fox", path: "/examples", screen: "390x844" }));
    expect(first).toEqual({ sent: 1, lost: false });
    expect(await sendFeedbackAction(first, form({ kind: "loved", about: "story", message: "" }))).toMatchObject({ sent: 1, field: "message" });
    // Without the page's code the form comes back new, so what was filled in goes back with the answer.
    expect((await sendFeedbackAction(first, form({ kind: "loved", about: "nothing", message: "The fox runs", storyPage: "4" }))).typed).toEqual({ kind: "loved", about: undefined, message: "The fox runs", storyPage: 4 });
    expect(await sendFeedbackAction(first, form({ kind: "loved", about: "story", message: "And the owl", screen: "big" }))).toMatchObject({ sent: 2 });
    expect((await db.feedback.findMany({ orderBy: { createdAt: "asc" } })).map((f) => [f.device, f.path])).toEqual([["iPhone Safari, 390 x 844", "/examples"], ["iPhone Safari", ""]]);
    session.user = null;
    // The count stays, so the send after signing in again says thank you.
    expect(await sendFeedbackAction(first, form({ kind: "idea", message: "Hm" }))).toMatchObject({ sent: 1, message: expect.stringContaining("signed out"), typed: { kind: "idea", message: "Hm" } });
  });

  it("has a page of its own with the same form, for testers only", async () => {
    const at = (from?: string) => page(FeedbackPage({ searchParams: Promise.resolve({ from }) }));
    const html = await at("/orders/abc");
    expect(html).toContain('<input type="hidden" name="path" value="/orders/abc"/>');
    expect(html).toContain('href="/orders/abc"');
    expect(html.match(/name="kind"/g)).toHaveLength(FEEDBACK_KINDS.length);
    // It has to send before the page's code has loaded, so its button is never off.
    expect(html).not.toMatch(/<button[^>]*disabled/);
    // Never a way to another site: browsers leave tabs and new lines out of an address.
    for (const bad of ["//evil.example", "https://evil.example", "/\\evil.example", "/\t/evil.example/x", "/\n/evil.example/x", "/.//evil.example/x", undefined]) {
      const html = await at(bad);
      expect(html, String(bad)).toMatch(/<a [^>]*href="\/"[^>]*>[^<]*(<[^>]*>)*[^<]*Back to where you were/);
      expect(html.match(/<a [^>]*href="([^"]*)"/g), String(bad)).toHaveLength(1);
    }
    expect(await at("/gift/[key]")).toContain('name="path" value="/gift/[key]"');
    session.user = parent;
    expect(await sentTo(at("/"))).toBe("/contact");
  });
});

describe("the short questions", () => {
  const answer = (question: Question, id: string, more: Partial<Parameters<typeof answerQuestion>[0]> = {}) => answerQuestion({ user: tester, question, id, skip: false, message: "Page 4 was odd", ...more });

  it("asks a tester about each story once, whether they answer or skip", async () => {
    const [one, two] = [await book(tester), await book(tester)];
    expect(await shouldAsk(parent, "story", one.id)).toBe(false);
    expect(await shouldAsk(tester, "story", one.id)).toBe(true);
    expect((await answer("story", one.id, { userAgent: IPHONE })).ok).toBe(true);
    expect(await db.feedback.findFirstOrThrow()).toMatchObject({ source: "story", kind: "confusing", message: "Page 4 was odd", bookId: one.id, path: `/books/${one.id}`, device: "iPhone Safari" });
    expect(await shouldAsk(tester, "story", one.id)).toBe(false);
    expect(await shouldAsk(tester, "story", two.id)).toBe(true);
    expect((await answer("story", two.id, { skip: true, message: "" })).ok).toBe(true);
    expect(await shouldAsk(tester, "story", two.id)).toBe(false);
    expect(await db.feedback.count()).toBe(1);
    // A second tap on the way changes nothing.
    expect((await answer("story", two.id, { skip: true, message: "" })).ok).toBe(true);
  });

  it("asks how ordering went once, not again for the next order", async () => {
    const [one, two] = [await order(tester.id), await order(tester.id)];
    expect(await questionForOrder(tester, one)).toBe("order");
    expect(await questionForOrder(parent, one)).toBeNull();
    expect(await questionForOrder(tester, await order(parent.id))).toBeNull();
    expect(await questionForOrder(tester, await order(tester.id, { paidAt: null, status: "awaiting_payment" }))).toBeNull();
    await answer("order", one.id, { message: "Paying" });
    expect(await db.feedback.findFirstOrThrow()).toMatchObject({ source: "order", orderId: one.id, path: `/orders/${one.id}` });
    expect(await questionForOrder(tester, two)).toBeNull();
  });

  it("asks how reading it went for each order that has arrived, and never for a test order", async () => {
    const here = await order(tester.id, { status: "delivered" });
    // First how reading it went, then how ordering went.
    expect(await questionForOrder(tester, here)).toBe("arrived");
    await answer("arrived", here.id, { message: "She laughed" });
    expect(await db.feedback.findFirstOrThrow()).toMatchObject({ source: "arrived", kind: "loved" });
    expect(await questionForOrder(tester, here)).toBe("order");
    await answer("order", here.id, { skip: true });
    expect(await questionForOrder(tester, here)).toBeNull();
    // Some carriers never say so: a few days after its day it has probably arrived. Many are a little late.
    const yesterday = new Date(Date.now() - 2 * 86400_000).toISOString().slice(0, 10);
    expect(await questionForOrder(tester, await order(tester.id, { status: "shipped", estimatedArrival: yesterday }))).toBeNull();
    expect(await questionForOrder(tester, await order(tester.id, { status: "shipped", estimatedArrival: "2020-01-01" }))).toBe("arrived");
    expect(await questionForOrder(tester, await order(tester.id, { status: "shipped", estimatedArrival: "2999-01-01" }))).toBeNull();
    expect(await questionForOrder(tester, await order(tester.id, { status: "in_production", estimatedArrival: "2020-01-01" }))).toBeNull();
    expect(await questionForOrder(tester, await order(tester.id, { status: "delivered", provider: "test" }))).toBeNull();
  });

  it("only takes answers about their own book or order, and needs words unless it is skipped", async () => {
    const theirs = await book(parent);
    expect(await answer("story", theirs.id)).toMatchObject({ ok: false });
    expect(await answer("arrived", (await order(parent.id, { status: "delivered" })).id)).toMatchObject({ ok: false });
    const mine = await book(tester);
    expect(await answer("story", mine.id, { message: " " })).toMatchObject({ ok: false, field: "message" });
    expect(await answer("story", mine.id, { user: parent })).toMatchObject({ ok: false });
    expect(await db.askedQuestion.count()).toBe(0);
    expect(await answerQuestionAction(null, form({ question: "toString", id: mine.id, message: "x" }))).toMatchObject({ message: expect.any(String) });
    expect(await answerQuestionAction(null, form({ question: "story", id: mine.id, skip: "1", message: "" }))).toEqual({ sent: 1, skipped: true });
    expect(await db.askedQuestion.findMany({ select: { userId: true, about: true } })).toEqual([{ userId: tester.id, about: askedAbout("story", mine.id) }]);
  });

  it("shows on the pages it is about, with a way to skip it, and only to a tester", async () => {
    const at = (id: string) => page(OrderPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }));
    const bought = await order(tester.id);
    const html = await at(bought.id);
    expect(html).toContain(QUESTIONS.order.ask);
    expect(html).toMatch(/<button[^>]*name="skip"[^>]*>Skip<\/button>/);
    // Never under a problem.
    expect(await at((await order(tester.id, { status: "refunded" })).id)).not.toContain(QUESTIONS.order.ask);
    expect(await at((await order(tester.id, { status: "rejected" })).id)).not.toContain(QUESTIONS.order.ask);
    // Paid for after its book was deleted, and stopped by us: their money is on its way back.
    expect(await at((await order(tester.id, { status: "failed", prepaid: true })).id)).not.toContain(QUESTIONS.order.ask);
    expect(await at((await order(tester.id, { status: "cancelled", prepaid: true })).id)).not.toContain(QUESTIONS.order.ask);

    const read = (id: string) => page(BookPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }));
    const story = await book(tester, { status: "story_review" });
    await order(tester.id, { bookId: story.id, prepaid: true, status: "paid" });
    const itsOrder = await db.order.findFirstOrThrow({ where: { bookId: story.id } });
    expect(await at(itsOrder.id)).toContain(QUESTIONS.order.ask);
    await db.book.update({ where: { id: story.id }, data: { status: "failed" } });
    expect(await at(itsOrder.id)).not.toContain(QUESTIONS.order.ask);
    await db.book.update({ where: { id: story.id }, data: { status: "story_review" } });
    const shown = await read(story.id);
    expect(shown).toContain(QUESTIONS.story.ask);
    // After the pages, before the bar that approves them.
    expect(shown.indexOf(QUESTIONS.story.ask)).toBeLessThan(shown.indexOf('data-testid="approve-story"'));
    // Still there when the pictures are done, so what they are typing stays. Not on a book from before they were a tester.
    for (const status of ["generating", "ready"]) {
      await db.book.update({ where: { id: story.id }, data: { status } });
      if (status === "ready") expect(await read(story.id), status).toContain(QUESTIONS.story.ask);
    }
    // One started before they typed their test code at checkout is still theirs to test, until it is approved.
    await db.book.update({ where: { id: story.id }, data: { createdAt: new Date(Date.now() - 86400_000) } });
    expect(await read(story.id)).toContain(QUESTIONS.story.ask);
    await db.order.updateMany({ where: { bookId: story.id }, data: { printApprovedAt: new Date(), status: "created" } });
    expect(await read(story.id)).not.toContain(QUESTIONS.story.ask);
    await db.order.updateMany({ where: { bookId: story.id }, data: { printApprovedAt: null, status: "paid" } });
    await db.book.update({ where: { id: story.id }, data: { status: "story_review" } });
    await stopTesting(tester.id);
    session.user = await fresh(tester.id);
    expect(await at(bought.id)).not.toContain(QUESTIONS.order.ask);
    expect(await read(story.id)).not.toContain(QUESTIONS.story.ask);
  });

  it("the Delivered email points a tester to it, and nobody else", async () => {
    const sent = async (user: User, more: Partial<Prisma.OrderUncheckedCreateInput> = {}, skipped = false) => {
      const mail = getEmailProvider() as MockEmailProvider;
      const before = mail.sent.length;
      const o = await order(user.id, { status: "delivered", ...more });
      if (skipped) await answerQuestion({ user, question: "arrived", id: o.id, skip: true, message: "" });
      await notifyOrderStatus(o, "delivered");
      expect(mail.sent).toHaveLength(before + 1);
      return mail.sent.at(-1)!;
    };
    const LINE = "open your order and tell us what your child did";
    const mine = await sent(tester);
    expect(mine.text).toContain(LINE);
    expect(mine.html).toContain(LINE);
    expect((await sent(parent)).text).not.toContain(LINE);
    expect((await sent(tester, { provider: "test" })).text).not.toContain(LINE);
    // Asked on the order's page already, when it was late: not a second time.
    expect((await sent(tester, {}, true)).text).not.toContain(LINE);
  });

  it("follows the house rules", () => {
    for (const [q, { ask, hint }] of Object.entries(QUESTIONS)) {
      expect(ask, q).toMatch(/^[A-Z][^,]*\?$/);
      const html = renderToStaticMarkup(createElement(ShortQuestion, { question: q as Question, id: "x" }));
      expect(`${html} ${hint}`).not.toMatch(/[\u2013\u2014]|ss-btn--primary/);
      expect(html).toContain(`<label class="title block" for="question-${q}">`);
    }
  });
});

describe("sorting it", () => {
  it("adds what someone said in person, under a name or their account", async () => {
    const add = (more: Partial<Parameters<typeof addFeedback>[1]> = {}) => addFeedback(admin, { who: "Aunt  Rose ", kind: "idea", about: "story", message: "More dragons", ...more });
    const rose = await add({ photos: [await picture(20, 20)] });
    expect(rose.ok).toBe(true);
    expect(await db.feedback.findFirstOrThrow()).toMatchObject({ saidBy: "Aunt Rose", userId: null, source: "admin", photoKeys: [expect.stringContaining(userPrefix(admin.id))] });
    const known = await add({ who: "Tester@example.com", photos: [await picture(20, 20)] });
    // Their screenshots are with their own files, so both go when the account does.
    expect(await db.feedback.findUniqueOrThrow({ where: { id: (known as { id: string }).id } })).toMatchObject({ saidBy: "", userId: tester.id, photoKeys: [expect.stringContaining(userPrefix(tester.id))] });
    expect(await add({ who: "rose@example.com" })).toMatchObject({ ok: false, field: "who" });
    expect(await add({ who: " " })).toMatchObject({ ok: false, field: "who" });
    expect(await add({ kind: "x" })).toMatchObject({ ok: false, field: "kind" });
    expect(await add({ about: "x" })).toMatchObject({ ok: false, field: "about" });
    expect(await add({ message: "" })).toMatchObject({ ok: false, field: "message" });
    expect(await db.feedback.count()).toBe(2);
  });

  it("lists each thing once, by how many different people raised it", async () => {
    const other = await fresh((await makeUser("other@example.com")).id);
    await startTesting(other.id);
    const lonely = await say(tester, "I love the fox");
    const lead = await say(tester, "Paying was confusing");
    const again = await say(tester, "Still confused about paying");
    const theirs = await say(await fresh(other.id), "Could not work out how to pay");
    const said = await addFeedback(admin, { who: "Rose", kind: "confusing", about: "site", message: "Paying" });
    const saidAgain = await addFeedback(admin, { who: "rose", kind: "confusing", about: "site", message: "Paying!" });
    const newest = await say(tester, "A typo on the home page");
    for (const id of [again, theirs, (said as { id: string }).id, (saidAgain as { id: string }).id]) expect((await sortFeedback(id, { sameAsId: lead })).ok).toBe(true);
    const { rows, counts, total } = await feedbackBoard("new");
    expect(rows.map((r) => [r.id, peopleWho(r)])).toEqual([
      [lead, 3],
      [newest, 1],
      [lonely, 1],
    ]);
    expect(counts).toEqual({ new: 3, planned: 0, fixed: 0, not_now: 0 });
    expect(total).toBe(3);
    expect((await couldBeSame(lead)).map((o) => o.id)).toEqual([newest, lonely]);
  });

  it("one put with another takes its status, brings its own along, and can be taken out again", async () => {
    const [a, b, c] = [await say(tester, "A"), await say(tester, "B"), await say(tester, "C")];
    await sortFeedback(c, { sameAsId: b });
    await sortFeedback(a, { status: "planned" });
    await sortFeedback(b, { sameAsId: a, status: "fixed", kind: "idea", adminNote: " Ask them. " });
    const lead = (await getFeedback(a))!;
    expect(lead.repeats.map((r) => [r.id, r.status]).sort()).toEqual([[b, "planned"], [c, "planned"]].sort());
    expect(await getFeedback(b)).toMatchObject({ kind: "idea", adminNote: "Ask them.", repeats: [] });
    // The whole group moves together.
    await sortFeedback(a, { status: "fixed", sameAsId: "" });
    expect((await db.feedback.findMany()).map((f) => f.status)).toEqual(["fixed", "fixed", "fixed"]);
    await sortFeedback(b, { sameAsId: "" });
    expect(await getFeedback(b)).toMatchObject({ sameAsId: null, status: "fixed" });
    // Never with itself, nor with one that is itself put with another.
    expect(await sortFeedback(a, { sameAsId: a })).toMatchObject({ ok: false });
    expect(await sortFeedback(b, { sameAsId: c })).toMatchObject({ ok: false });
    expect(await sortFeedback("gone", { status: "new" })).toMatchObject({ ok: false });
    // An unknown status or kind changes nothing.
    await sortFeedback(b, { status: "done", kind: "rant" });
    expect(await getFeedback(b)).toMatchObject({ status: "fixed", kind: "idea" });
  });

  it("deletes one with its screenshots, and the ones put with it stand on their own", async () => {
    const lead = await say(tester, "Lead", { photos: [await picture(20, 20)] });
    const other = await say(tester, "Same");
    await sortFeedback(other, { sameAsId: lead });
    const [key] = (await getFeedback(lead))!.photoKeys as string[];
    expect(await deleteFeedback(lead)).toBe(true);
    expect(await getStorage().exists(key)).toBe(false);
    expect(await getFeedback(other)).toMatchObject({ sameAsId: null });
    expect(await deleteFeedback(lead)).toBe(false);
  });

  it("outlives the book and the order it was about, and goes with the account, the tester mark too", async () => {
    const mine = await book(tester);
    const about = await say(tester, "Odd", { path: `/books/${mine.id}`, photos: [await picture(20, 20)] });
    const test = await order(tester.id, { paidAt: null, status: "expired" });
    const bought = await say(tester, "Hm", { path: `/orders/${test.id}` });
    const theirs = await addFeedback(admin, { who: "Rose", kind: "idea", about: "site", message: "Same" });
    await sortFeedback((theirs as { id: string }).id, { sameAsId: about });
    await answerQuestion({ user: tester, question: "story", id: mine.id, skip: true, message: "" });
    await db.book.delete({ where: { id: mine.id } });
    await db.order.delete({ where: { id: test.id } });
    expect(await getFeedback(about)).toMatchObject({ bookId: null, message: "Odd" });
    expect(await getFeedback(bought)).toMatchObject({ orderId: null });
    const [key] = (await getFeedback(about))!.photoKeys as string[];
    expect((await deleteAccount(tester.id)).ok).toBe(true);
    expect((await db.feedback.findMany()).map((f) => [f.saidBy, f.sameAsId])).toEqual([["Rose", null]]);
    expect(await db.askedQuestion.count()).toBe(0);
    expect(await getStorage().exists(key)).toBe(false);
    expect((await fresh(tester.id)).testerAt).toBeNull();
    // One that was on its way while the account was being deleted is swept up later.
    await db.feedback.create({ data: { userId: tester.id, kind: "idea", message: "Late" } });
    await sweepDeletedAccount(tester.id, "job");
    expect(await db.feedback.count({ where: { userId: tester.id } })).toBe(0);
  });
});

describe("the admin's pages", () => {
  const list = (sp: Record<string, string> = {}) => page(AdminFeedback({ searchParams: Promise.resolve(sp) }));
  const item = (id: string, sp: Record<string, string> = {}) => page(AdminFeedbackItem({ params: Promise.resolve({ id }), searchParams: Promise.resolve(sp) }));

  it("are not found for anyone else, whose sends to them change nothing", async () => {
    const id = await say(tester, "Hm");
    for (const who of [tester, parent]) {
      session.user = who;
      await expect(list()).rejects.toThrow();
      await expect(item(id)).rejects.toThrow();
      expect(await sentTo(addTesterAction(form({ email: "parent@example.com" })))).toBe("/");
      expect(await sentTo(sortFeedbackAction(form({ id, status: "fixed" })))).toBe("/");
      expect(await sentTo(deleteFeedbackAction(form({ id })))).toBe("/");
    }
    expect(await getFeedback(id)).toMatchObject({ status: "new" });
    expect((await fresh(parent.id)).testerAt).toBeNull();
  });

  it("list what was said with its tabs, and say so when there is nothing or nobody", async () => {
    session.user = admin;
    const id = await say(tester, "The button did nothing", { path: "/cart", photos: [await picture(20, 20)] });
    const same = await addFeedback(admin, { who: "Rose", kind: "problem", about: "site", message: "Button" });
    await sortFeedback((same as { id: string }).id, { sameAsId: id });
    const html = await list();
    expect(html).toContain("New (1)");
    expect(html).toContain("2 people");
    expect(html).toContain("The button did nothing");
    expect(html).toContain("Cart and checkout");
    expect(html).toContain("1 screenshot<");
    expect(html).not.toContain('data-testid="no-testers"');
    expect(await list({ status: "fixed" })).toContain("Nothing marked as fixed yet.");
    expect(await list({ status: "all" })).toContain("The button did nothing");
    await stopTesting(tester.id);
    expect(await list()).toContain('data-testid="no-testers"');
    for (const h of [html, await item(id), await item((same as { id: string }).id)]) {
      expect(h).not.toMatch(/[\u2013\u2014]/);
      expect(h.match(/ss-btn--primary/g)).toHaveLength(1);
      for (const [, heading] of h.matchAll(/<h[1-3][^>]*>([^<]*)<\/h[1-3]>/g)) expect(heading).toMatch(/^[A-Z][^,]*$/);
    }
  });

  it("show one in full, and sort it from there", async () => {
    session.user = admin;
    const bought = await order(tester.id);
    const id = await say(tester, "Line one\nLine two", { path: `/orders/${bought.id}`, userAgent: IPHONE, photos: [await picture(20, 20)] });
    const other = await say(tester, "Another thing altogether");
    const html = await item(id);
    for (const s of ["Line one\nLine two", "iPhone Safari", "An order", `href="/orders/${bought.id}"`, "Send feedback button", "Another thing altogether", "Screenshot 1, opens full size"]) expect(html, s).toContain(s);
    expect(await sentTo(sortFeedbackAction(form({ id, status: "planned", kind: "confusing", adminNote: "Soon", sameAsId: "" })))).toBe(`/admin/feedback/${id}?saved=1`);
    expect(await getFeedback(id)).toMatchObject({ status: "planned", kind: "confusing", adminNote: "Soon" });
    await sortFeedbackAction(form({ id: other, kind: "problem", adminNote: "", sameAsId: id })).catch(() => undefined);
    const repeat = await item(other);
    expect(repeat).toContain('data-testid="counted-with"');
    expect(repeat).not.toContain('name="status"');
    expect(await item(id)).toContain("Said 2 times by one person");
    expect(await sentTo(sortFeedbackAction(form({ id: other, sameAsId: "gone" })))).toContain("error=");
    expect(await sentTo(deleteFeedbackAction(form({ id })))).toBe("/admin/feedback?deleted=1");
    await expect(item(id)).rejects.toThrow();
  });
});

describe("the emails about it", () => {
  const SHOP = "hello@storystar.test";
  const mail = () => getEmailProvider() as MockEmailProvider;
  /** The emails sent to someone about feedback, once those on their way have gone. */
  const to = async (email: string) => {
    await new Promise((done) => setTimeout(done, 60));
    return mail().sent.filter((m) => m.to === email && m.idempotencyKey?.startsWith("feedback-"));
  };
  const cleared = () => ((globalThis as { __mockOutbox?: unknown[] }).__mockOutbox!.length = 0);
  const item = (id: string, sp: Record<string, string> = {}) => page(AdminFeedbackItem({ params: Promise.resolve({ id }), searchParams: Promise.resolve(sp) }));
  /** Saves the form on its page as an admin, and where that leads. */
  const save = async (id: string, fields: Record<string, string>) => {
    session.user = admin;
    return new URL(await sentTo(sortFeedbackAction(form({ id, ...fields }))), "https://x").searchParams;
  };
  beforeEach(cleared);

  it("a problem reaches the support inbox in the tester's words, and a reply goes to them", async () => {
    const b = await book(tester);
    const id = await say(tester, "The fox <b>vanished</b>\nThen the page went white", { about: "pictures", path: `/books/${b.id}`, userAgent: IPHONE, storyPage: "0", photos: [await picture(20, 20)] });
    const [sent, ...more] = await to(ADMIN);
    expect(more).toHaveLength(0);
    expect(sent).toMatchObject({ subject: "[StoryStar] A tester reported a problem: the pictures, the cover", replyTo: "tester@example.com" });
    for (const s of ["The fox <b>vanished</b>\nThen the page went white", "From: tester@example.com", "About: The pictures, the cover", `Page: A book: ${b.title}`, "Using: iPhone Safari", "1 screenshot, which you can see on its page", `/admin/feedback/${id}`]) expect(sent.text, s).toContain(s);
    expect(sent.html).toContain("The fox &lt;b&gt;vanished&lt;/b&gt;<br>Then");
    expect(sent.html).toContain("A tester reported a problem</h1>");
    // Neither a screenshot nor anything of the copy goes along.
    const f = (await getFeedback(id))!;
    expect(sent.html + sent.text).not.toContain((f.photoKeys as string[])[0]);
    expect(sent.html).not.toMatch(/<img(?![^>]*\/brand\/email\/)/);
  });

  it("goes to the shop's own address when there is one, with the question it answers", async () => {
    vi.stubEnv("SUPPORT_EMAIL", SHOP);
    resetConfigCache();
    const b = await book(tester);
    await answerQuestion({ user: tester, question: "pictures", id: b.id, skip: false, message: "Her ears are gone" });
    const [sent] = await to(SHOP);
    // They may have answered that nothing is wrong, so it isn't called a problem.
    expect(sent.subject).toBe("[StoryStar] A tester answered about the pictures");
    expect(sent.text).toMatch(/^Asked: Does anything look wrong in the pictures\?\n\nHer ears are gone/);
    expect(sent.html).toContain("A tester answered a question</h1>");
    expect(await to(ADMIN)).toHaveLength(0);
  });

  it("only a tester's problem is emailed, and a mail service that is down loses nothing", async () => {
    for (const kind of FEEDBACK_KINDS) if (kind !== "problem") await say(tester, `It is ${kind}`, { kind });
    const b = await book(tester);
    await answerQuestion({ user: tester, question: "story", id: b.id, skip: false, message: "Page two" });
    await answerQuestion({ user: tester, question: "pictures", id: b.id, skip: true, message: "" });
    await addFeedback(admin, { who: "Rose", kind: "problem", about: "site", message: "Rose says it is slow" });
    expect(await to(ADMIN)).toHaveLength(0);
    const down = vi.spyOn(mail(), "send").mockRejectedValue(new Error("down"));
    const id = await say(tester, "Nothing happens");
    expect(await to(ADMIN)).toHaveLength(0);
    expect(down).toHaveBeenCalled();
    expect(await getFeedback(id)).toMatchObject({ message: "Nothing happens" });
  });

  it("each person who raised it is told once that it is fixed, with the admin's line and never the private note", async () => {
    const id = await say(tester, "The Send button <does> nothing");
    const again = await say(tester, "Still nothing");
    await startTesting(parent.id);
    const idea = await say(await fresh(parent.id), "Make the button bigger", { kind: "idea" });
    await stopTesting(parent.id);
    const rose = await addFeedback(admin, { who: "Rose", kind: "problem", about: "site", message: "Button" });
    for (const other of [again, idea, (rose as { id: string }).id]) await sortFeedback(other, { sameAsId: id });
    await to(ADMIN);
    cleared();

    session.user = admin;
    const before = await item(id);
    // Nothing about it until Fixed is picked.
    expect(before).not.toContain('data-testid="tell-them"');
    const went = await save(id, { status: "fixed", adminNote: "SECRET", tellThem: "on", fixedNote: "It was a loose wire." });
    expect(went.get("saved")).toBe("1");
    expect(went.get("told")).toBe("2");
    const [mine, ...rest] = await to("tester@example.com");
    expect(rest).toHaveLength(0);
    expect(mine.subject).toBe("We fixed what you told us about");
    for (const s of ['You told us: "The Send button <does> nothing"', "It's fixed now, thanks to you.", "It was a loose wire.", "press Send feedback and tell us"]) expect(mine.text, s).toContain(s);
    expect(mine.html).toContain("We fixed it</h1>");
    expect(mine.html).toContain("&lt;does&gt;");
    const [theirs] = await to("parent@example.com");
    expect(theirs.subject).toBe("We used your idea");
    // They stopped testing, so there is no button to send them to.
    expect(theirs.text).toContain("just reply to this email");
    for (const m of [mine, theirs]) {
      expect(m.html + m.text).not.toContain("SECRET");
      expect(m.html + m.text).not.toMatch(/[\u2013\u2014]/);
      expect(m.text.match(/!/g)).toBeNull();
      expect(m.replyTo).toBe(ADMIN);
    }

    const after = await item(id, { saved: "1", told: "2" });
    expect(after).toContain("Saved. We emailed 2 people that it&#x27;s fixed.");
    expect(after).toContain("Told it&#x27;s fixed");
    expect(after).toContain("It was a loose wire.");
    // Saved again: nobody hears it twice, even from an old page with the box still ticked.
    expect(after).not.toContain('data-testid="tell-them"');
    expect((await save(id, { status: "fixed", tellThem: "on" })).get("told")).toBeNull();
    expect(await to("tester@example.com")).toHaveLength(1);
  });

  it("nobody is told without the tick, or before it is fixed, and someone who joins later can still be", async () => {
    const id = await say(tester, "Too slow");
    await to(ADMIN);
    await save(id, { status: "planned", tellThem: "on" });
    await save(id, { status: "fixed" });
    expect(await to("tester@example.com")).toHaveLength(0);
    // Marked as fixed before: the box is there, and only an admin ticks it now.
    const html = await item(id);
    expect(html).toContain('data-testid="tell-them"');
    expect(html).toContain("To tester@example.com, when you save.");
    expect(html).not.toMatch(/name="tellThem"[^>]*checked/);
    expect((await save(id, { status: "fixed", tellThem: "on" })).get("told")).toBe("1");
    expect(await to("tester@example.com")).toHaveLength(1);

    await startTesting(parent.id);
    const late = await say(await fresh(parent.id), "Slow for me too", { kind: "confusing" });
    await sortFeedback(late, { sameAsId: id });
    expect(await item(id)).toContain("To parent@example.com, when you save.");
    expect((await save(id, { status: "fixed", tellThem: "on" })).get("told")).toBe("1");
    expect(await to("tester@example.com")).toHaveLength(1);
    expect((await to("parent@example.com"))[0].text).toContain("We've made it clearer");
  });

  it("an email that doesn't go is said so, and can be tried again", async () => {
    const id = await say(tester, "It is stuck");
    await to(ADMIN);
    const down = vi.spyOn(mail(), "send").mockRejectedValue(new Error("down"));
    const went = await save(id, { status: "fixed", tellThem: "on", fixedNote: "New books only." });
    expect([went.get("saved"), went.get("told"), went.get("missed")]).toEqual(["1", null, "1"]);
    const html = await item(id, { saved: "1", missed: "1" });
    expect(html).toContain("didn&#x27;t go to everyone");
    // The line they wrote is still there.
    expect(html).toContain("New books only.</textarea>");
    expect(html).not.toContain("Told it&#x27;s fixed");
    down.mockRestore();
    expect((await save(id, { status: "fixed", tellThem: "on", fixedNote: "New books only." })).get("told")).toBe("1");
    expect(await to("tester@example.com")).toHaveLength(1);
  });

  it("when only some of the emails go, the line is kept for the others, and each keeps the line they got", async () => {
    const id = await say(tester, "It is stuck");
    await startTesting(parent.id);
    const other = await say(await fresh(parent.id), "Stuck here too");
    await sortFeedback(other, { sameAsId: id });
    await to(ADMIN);
    const real = mail().send.bind(mail());
    const half = vi.spyOn(mail(), "send").mockImplementation(async (m) => (m.to === "parent@example.com" ? Promise.reject(new Error("busy")) : real(m)));
    const went = await save(id, { status: "fixed", tellThem: "on", fixedNote: "First line." });
    expect([went.get("told"), went.get("missed")]).toEqual(["1", "1"]);
    const html = await item(id, { saved: "1", told: "1", missed: "1" });
    expect(html).toContain("To parent@example.com, when you save.");
    expect(html).toContain("First line.</textarea>");
    half.mockRestore();
    await save(id, { status: "fixed", tellThem: "on", fixedNote: "Second line." });
    expect((await to("parent@example.com")).map((m) => m.text.includes("Second line."))).toEqual([true]);
    expect(await getFeedback(id)).toMatchObject({ fixedNote: "First line.", repeats: [{ fixedNote: "Second line." }] });
    expect(await item(id)).toContain("told it&#x27;s fixed");
  });

  it("put with another one in the same go, nobody is emailed and the page says so", async () => {
    const lead = await say(tester, "It is stuck");
    const id = await say(tester, "Stuck again");
    const went = await save(id, { status: "fixed", tellThem: "on", sameAsId: lead });
    expect([went.get("saved"), went.get("told"), went.get("elsewhere")]).toEqual(["1", null, "1"]);
    expect(await item(id, { saved: "1", elsewhere: "1" })).toContain("Nobody was emailed.");
    expect(await to("tester@example.com")).toHaveLength(0);
  });

  it("never says a book they already have has changed, and opens a sample where they can read it", async () => {
    const b = await book(tester);
    const pictures = await say(tester, "Her eyes are wrong", { about: "pictures", path: `/books/${b.id}` });
    await save(pictures, { status: "fixed", tellThem: "on" });
    const [sent] = await to("tester@example.com");
    expect(sent.text).toContain("It helps the books you make from now on, and any you already have stay as they are.");
    expect(sent.text).not.toContain("It's fixed now");
    expect(sent.text).not.toContain(b.id);
    // A sample's source belongs to the samples' account, so its book page isn't theirs to open.
    const source = await book(parent);
    const sample = await say(tester, "The fox has no tail", { about: "pictures", path: "/examples/pinecone-pond" });
    await db.feedback.update({ where: { id: sample }, data: { bookId: source.id } });
    await save(sample, { status: "fixed", tellThem: "on" });
    const second = (await to("tester@example.com")).at(-1)!;
    expect(second.text).toContain("It's fixed now, thanks to you.");
    expect(second.text).toMatch(/\/examples\/pinecone-pond$/);
    expect(second.text).not.toContain("/books/");
  });

  it("one that turned out not to be fixed can be told about again, in the same words too", async () => {
    const id = await say(tester, "It is stuck");
    await save(id, { status: "fixed", tellThem: "on", fixedNote: "All done." });
    await save(id, { status: "new" });
    expect(await getFeedback(id)).toMatchObject({ fixedToldAt: null, fixedNote: "" });
    await new Promise((done) => setTimeout(done, 5));
    await save(id, { status: "fixed", tellThem: "on", fixedNote: "All done." });
    expect(await to("tester@example.com")).toHaveLength(2);
  });

  it("points to their book or order, and never quotes what an admin wrote down for them", async () => {
    const b = await book(tester);
    const about = await say(tester, "Her hat is gone", { path: `/books/${b.id}` });
    await save(about, { status: "fixed", tellThem: "on" });
    expect((await to("tester@example.com")).at(-1)!.text).toContain(`/books/${b.id}`);
    const told = await addFeedback(admin, { who: "tester@example.com", kind: "problem", about: "site", message: "They grumbled about the cart" });
    const id = (told as { id: string }).id;
    await save(id, { status: "fixed", tellThem: "on", fixedNote: "The cart is quicker." });
    const sent = (await to("tester@example.com")).at(-1)!;
    expect(sent.text).toContain("The cart is quicker.");
    expect(sent.text).not.toContain("grumbled");
    // Someone without an account can't be emailed.
    const rose = (await addFeedback(admin, { who: "Rose", kind: "problem", about: "site", message: "Slow" })) as { id: string };
    const went = await save(rose.id, { status: "fixed", tellThem: "on" });
    expect([went.get("told"), went.get("missed")]).toEqual([null, null]);
  });
});

describe("the words for it", () => {
  it("know which book, order, person or sample a page is about, and name the page", () => {
    const id = "cmy8x03gw000pnx0dygdmiq3c";
    expect(aboutPage(`/books/${id}/order`)).toEqual({ bookId: id });
    expect(aboutPage(`/orders/${id}`)).toEqual({ orderId: id });
    expect(aboutPage(`/books/${id}/pages/${id}`)).toEqual({ bookId: id, pageId: id });
    for (const p of ["children", "people", "pets"]) expect(aboutPage(`/${p}/${id}/edit`)).toEqual({ personId: id });
    expect(aboutPage("/examples/before-the-tide")).toEqual({ sampleOf: "before-the-tide" });
    expect(aboutPage(`/print/${id}`)).toEqual({ bookId: id });
    expect(pageName(`/print/${id}`)).toBe("Print layout preview");
    for (const p of ["/books/new", "/orders", "/", "/examples", "/children/new", `/books/${id}x"`]) expect(aboutPage(p), p).toEqual({});
    expect(["/", "/books/new", `/books/${id}`, `/books/${id}/order`, `/orders/${id}`, "/family/photos", "/admin/orders", "/nowhere"].map(pageName)).toEqual([
      "Bookshelf",
      "Making a new book",
      "A book",
      "Checkout",
      "An order",
      "Adding family from photos",
      "Admin",
      "/nowhere",
    ]);
    expect(gist("One\n\ntwo   three", 40)).toBe("One two three");
    expect(gist("x".repeat(50), 20)).toBe(`${"x".repeat(17)}...`);
  });
});
