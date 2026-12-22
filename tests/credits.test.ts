import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { createChild } from "@/lib/children/service";
import { createAndStartBook } from "@/lib/books/service";
import { approveStory } from "@/lib/books/pictures";
import { bookSpentSoFar, jobEstimate } from "@/lib/credits/hold";
import { buildBookView } from "@/lib/books/view";
import { drainQueue } from "@/lib/jobs/runner";
import { getStorage } from "@/lib/storage";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { getPaymentProvider, resetProviders } from "@/lib/providers/registry";
import { PrintRouter } from "@/lib/providers/print/router";
import { MockPrintProvider } from "@/lib/providers/print/mock";
import { MockPaymentProvider } from "@/lib/providers/payment/mock";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { MockImageProvider } from "@/lib/providers/image/mock";
import { MockUpscaler } from "@/lib/providers/upscale/mock";
import { MockStoryProvider } from "@/lib/providers/story/mock";
import { MockModerationProvider } from "@/lib/providers/moderation/mock";
import { fulfillCheckout, handlePaymentEvent, refundOrder, startCheckout } from "@/lib/orders/service";
import { chargeUsage, creditProblem, ensureSignupCredits, getCredits, grantCredits } from "@/lib/credits";
import { fulfillCreditPurchase, startCreditPurchase } from "@/lib/credits/purchase";
import { addPhoto, startCharacterSheet } from "@/lib/characters/service";
import { requestNewArt } from "@/lib/books/pages";
import sharp from "sharp";
import { moderate } from "@/lib/safety/moderate";
import { resetConfigCache } from "@/lib/config";
import type { IllustrationRequest } from "@/lib/providers/image/types";
import { makeUser, resetDb } from "./helpers";

const address = { name: "Grandma Rose", street1: "12 Elm Street", city: "Springfield", stateCode: "IL", postcode: "62704", countryCode: "US", phone: "217-555-0100" };
const options = { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false };

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

const balance = async (userId: string) => (await getCredits(userId)).balanceUsd;

describe("usage credits", () => {
  let userId: string;
  beforeEach(async () => {
    setEnv({ CREDITS_ENABLED: "true", ADMIN_EMAILS: "boss@example.com" });
    resetProviders({ printRouter: new PrintRouter([new MockPrintProvider(60)]), payment: new MockPaymentProvider(), email: new MockEmailProvider() });
    await resetDb();
    userId = (await makeUser("parent@example.com")).id;
  });
  afterEach(() => {
    setEnv({ CREDITS_ENABLED: "false", ADMIN_EMAILS: undefined });
    resetProviders();
  });

  it("every account starts with $5, once", async () => {
    expect(await balance(userId)).toBe(5);
    await ensureSignupCredits(userId);
    await Promise.all([ensureSignupCredits(userId), getCredits(userId)]);
    expect(await balance(userId)).toBe(5);
    expect(await db.creditLot.count({ where: { userId } })).toBe(1);
  });

  it("charges actual costs from the credits that expire first, runs into a deficit, and the next grant pays it off", async () => {
    await getCredits(userId); // $5 welcome credits
    await grantCredits(userId, 10, "admin", { note: "test" });
    const lots = await db.creditLot.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
    // Make the $10 lot expire sooner than the $5 one.
    await db.creditLot.update({ where: { id: lots[1].id }, data: { expiresAt: new Date(Date.now() + 86400_000) } });
    await chargeUsage(userId, 3.25, { note: "page.illustrate" });
    expect((await db.creditLot.findUniqueOrThrow({ where: { id: lots[1].id } })).remainingUsd).toBeCloseTo(6.75, 6);
    expect((await db.creditLot.findUniqueOrThrow({ where: { id: lots[0].id } })).remainingUsd).toBe(5);
    await chargeUsage(userId, 13, { note: "book.pages" });
    expect(await balance(userId)).toBeCloseTo(-1.25, 6);
    expect(await creditProblem(userId, 0.5)).toMatch(/out of credits/);
    await grantCredits(userId, 5, "purchase");
    expect(await balance(userId)).toBeCloseTo(3.75, 6);
  });

  it("expired credits drop out of the balance and show in the history", async () => {
    await getCredits(userId);
    await db.creditLot.updateMany({ where: { userId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const c = await getCredits(userId);
    expect(c.balanceUsd).toBe(0);
    expect(await db.creditEntry.count({ where: { userId, kind: "expire" } })).toBe(1);
    await getCredits(userId);
    expect(await db.creditEntry.count({ where: { userId, kind: "expire" } })).toBe(1);
  });

  describe("the set picture's hold", () => {
    let childId: string;
    let themeId: string;
    beforeEach(async () => {
      setEnv({ STORY_REVIEW: "true", SET_PICTURE: "true" });
      resetProviders({ image: new MockImageProvider(), upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation: new MockModerationProvider(), email: new MockEmailProvider() });
      await syncBuiltInThemes(true);
      themeId = (await listThemesForUser(userId)).find((t) => t.slug === "red-rock-loop")!.id;
      const child = await createChild(userId, { firstName: "Ava", age: 5, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
      if (!child.ok) throw new Error("child");
      childId = child.id;
    });
    afterEach(() => setEnv({ STORY_REVIEW: "false", SET_PICTURE: "false" }));
    const storyForReview = async () => {
      const res = await createAndStartBook(userId, { childId, themeId, options });
      if (!res.ok) throw new Error(res.message);
      await drainQueue();
      return res.bookId;
    };
    /** Approval prices the pictures as for Gemini (the pictures themselves stay the free mock). */
    const approveAtGeminiPrices = async (bookId: string, speed: string) => {
      setEnv({ IMAGE_PROVIDER: "gemini" });
      try {
        return await approveStory(userId, bookId, speed);
      } finally {
        setEnv({ IMAGE_PROVIDER: undefined });
      }
    };

    it("approval sets aside the set picture at the full price, whichever speed is picked", async () => {
      setEnv({ IMAGE_PROVIDER: "gemini" });
      const setFigure = jobEstimate("book.set");
      setEnv({ IMAGE_PROVIDER: undefined });
      expect(setFigure).toBeCloseTo(0.115 + 0.03, 9);
      const now = await storyForReview();
      const overnight = await storyForReview();
      expect((await approveAtGeminiPrices(now, "now")).ok).toBe(true);
      expect((await approveAtGeminiPrices(overnight, "overnight")).ok).toBe(true);
      const held = async (bookId: string) => (await db.book.findUniqueOrThrow({ where: { id: bookId } })).estimatedCostUsd! - (await bookSpentSoFar(bookId)) - jobEstimate("book.artdirect");
      // 12 pages and the cover, half price overnight; the set picture is never halved.
      expect(await held(now)).toBeCloseTo(13 * 0.115 + setFigure, 9);
      expect(await held(overnight)).toBeCloseTo(13 * 0.115 * 0.5 + setFigure, 9);
    });

    it("a balance that covers the pages but not the set picture is refused before anything is drawn", async () => {
      const bookId = await storyForReview();
      // $1.55 left: enough for 13 pictures ($1.495), not with the set picture ($1.64).
      await chargeUsage(userId, (await balance(userId)) - 1.55, { note: "x" });
      const res = await approveAtGeminiPrices(bookId, "now");
      expect(res).toMatchObject({ ok: false, message: expect.stringMatching(/needs about \$1\.64 of credits and you have \$1\.55/) });
      expect((await db.book.findUniqueOrThrow({ where: { id: bookId } })).status).toBe("story_review");
      expect(await db.generationJob.count({ where: { bookId, type: { in: ["book.set", "book.artdirect", "page.illustrate", "book.cover"] } } })).toBe(0);
    });
  });

  it("blocks new work the balance can't cover, but never blocks admins", async () => {
    expect(await creditProblem(userId, 4)).toBeNull();
    expect(await creditProblem(userId, 6)).toMatch(/needs about \$6\.00 of credits and you have \$5\.00/);
    const admin = (await makeUser("boss@example.com")).id;
    await chargeUsage(admin, 50, { note: "x" });
    expect(await creditProblem(admin, 10)).toBeNull();
  });

  it("only credits limit a new account: no count of books, characters or redraws", async () => {
    await syncBuiltInThemes(true);
    const themeId = (await listThemesForUser(userId)).find((t) => t.slug === "space-explorer")!.id;
    const photo = await sharp({ create: { width: 800, height: 1000, channels: 3, background: "#d0b090" } }).jpeg().toBuffer();
    const kids: string[] = [];
    for (const firstName of ["Mia", "Theo"]) {
      const c = await createChild(userId, { firstName, age: 5, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
      if (!c.ok) throw new Error("child");
      kids.push(c.id);
      expect((await addPhoto(userId, c.id, photo, true)).ok).toBe(true);
    }
    // More characters than the old first-try 4 (each person's own tries per style still apply).
    for (const childId of [...kids, ...kids, kids[0]]) {
      expect(await startCharacterSheet(userId, childId, { style: "crayon" })).toMatchObject({ ok: true });
      await drainQueue();
    }
    // More than the old 1 book, and more than its 8 redraws.
    let bookId = "";
    for (let i = 0; i < 2; i++) {
      const r = await createAndStartBook(userId, { childId: kids[0], themeId, options });
      if (!r.ok) throw new Error(r.message);
      bookId = r.bookId;
    }
    await drainQueue();
    const pages = await db.page.findMany({ where: { bookId, kind: "story" }, orderBy: { index: "asc" } });
    for (const p of pages.slice(0, 9)) expect(await requestNewArt(userId, p.id, "redraw")).toEqual({ ok: true });
  });

  it("making a book charges every API call, including failed tries and moderation", async () => {
    await syncBuiltInThemes(true);
    const image = new MockImageProvider();
    const draw = image.generateIllustration.bind(image);
    let n = 0;
    image.generateIllustration = async (req: IllustrationRequest) => {
      const r = await draw(req);
      // The 3rd picture fails once after being drawn (the provider still billed it).
      if (++n === 3) throw Object.assign(new Error("network dropped"), { usage: { provider: "fake", costUsd: 0.05, imageCalls: 1 } });
      return { ...r, usage: { provider: "fake", costUsd: 0.05, imageCalls: 1 } };
    };
    const moderation = new MockModerationProvider();
    moderation.check = async () => ({ ok: true, categories: [], usage: { provider: "anthropic", costUsd: 0.002 } });
    resetProviders({ image, upscaler: new MockUpscaler(), story: new MockStoryProvider(), moderation });
    const themeId = (await listThemesForUser(userId)).find((t) => t.slug === "space-explorer")!.id;
    const child = await createChild(userId, { firstName: "Oliver", age: 5, pronouns: "he", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok) throw new Error("child");
    const res = await createAndStartBook(userId, { childId: child.id, themeId, options: { ...options, instructions: "Grandma's garden" } });
    if (!res.ok) throw new Error(res.message);
    for (let i = 0; i < 3; i++) {
      await drainQueue();
      await db.generationJob.updateMany({ where: { status: "queued" }, data: { runAfter: new Date(0) } });
    }
    const jobs = await db.generationJob.findMany({ where: { userId } });
    const spent = jobs.reduce((s, j) => s + j.costUsd, 0);
    const modCalls = jobs.filter((j) => j.type === "moderation.check").length;
    expect(modCalls).toBeGreaterThanOrEqual(1);
    expect(spent).toBeCloseTo(13 * 0.05 + 0.05 + modCalls * 0.002, 6); // 13 pictures, 1 failed try, the moderation calls
    expect(await balance(userId)).toBeCloseTo(5 - spent, 6);
    const usage = await db.creditEntry.findMany({ where: { userId, kind: "usage" } });
    expect(usage.some((u) => u.note?.includes("failed try"))).toBe(true);
    expect(usage.filter((u) => u.bookId === res.bookId).length).toBeGreaterThanOrEqual(14);
    // Moderation called directly is charged too.
    await moderate("a gentle note", { userId });
    expect(await db.generationJob.count({ where: { userId, type: "moderation.check" } })).toBe(modCalls + 1);
  });

  describe("orders and purchases", () => {
    let bookId: string;
    let exportId: string;
    beforeEach(async () => {
      await syncBuiltInThemes(true);
      const themeId = (await listThemesForUser(userId)).find((t) => t.slug === "space-explorer")!.id;
      const child = await createChild(userId, { firstName: "Oliver", age: 5, pronouns: "he", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
      if (!child.ok) throw new Error("child");
      const res = await createAndStartBook(userId, { childId: child.id, themeId, options });
      if (!res.ok) throw new Error(res.message);
      bookId = res.bookId;
      await drainQueue();
      const book = await db.book.findUniqueOrThrow({ where: { id: bookId }, include: { pages: true } });
      const view = await buildBookView(book);
      const exp = await db.bookExport.create({
        data: { bookId, userId, productId: "hardcover-square-8.5", provider: "mock", sku: "0850X0850.FC.PRE.CW.080CW444.GXX", status: "ready", pageCount: 24, preflightOk: true, contentKey: view.contentKey },
      });
      const base = `users/${userId}/children/${child.id}/books/${bookId}/exports/${exp.id}`;
      await getStorage().put(`${base}-interior.pdf`, Buffer.from("%PDF-i"), "application/pdf");
      await getStorage().put(`${base}-cover.pdf`, Buffer.from("%PDF-c"), "application/pdf");
      await db.bookExport.update({ where: { id: exp.id }, data: { interiorKey: `${base}-interior.pdf`, coverKey: `${base}-cover.pdf` } });
      exportId = exp.id;
    });

    it("a paid book adds $5, and credits pay toward it keeping $5 in the account", async () => {
      await grantCredits(userId, 15, "admin"); // $20 in total
      const start = await startCheckout(userId, { bookId, exportId, address, shippingLevel: "MAIL", useCredits: true });
      if (!start.ok) throw new Error(start.message);
      const order = await db.order.findUniqueOrThrow({ where: { id: start.orderId } });
      expect(order.creditCents).toBe(1500);
      const payment = getPaymentProvider() as MockPaymentProvider;
      expect(payment.session(order.checkoutSessionId!)?.amountCents).toBe(order.totalCents - 1500);
      // Credits aren't taken until the payment goes through.
      expect(await balance(userId)).toBe(20);
      payment.pay(order.checkoutSessionId!);
      await fulfillCheckout(order.checkoutSessionId!);
      await fulfillCheckout(order.checkoutSessionId!);
      expect(await balance(userId)).toBe(10); // 20 - 15 used + 5 for buying a book
      // Refund: credits come back, and the unspent book reward is removed.
      const refund = await refundOrder(order.id);
      expect(refund.ok).toBe(true);
      expect(await balance(userId)).toBe(20);
      // The refund webhook arriving afterwards changes nothing.
      const paid = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      await handlePaymentEvent({ type: "payment.reversed", paymentRef: paid.paymentRef!, reason: "refunded" });
      expect(await balance(userId)).toBe(20);
    });

    it("credits that cover the whole order skip the card checkout", async () => {
      await grantCredits(userId, 500, "admin");
      const start = await startCheckout(userId, { bookId, exportId, address, shippingLevel: "MAIL", useCredits: true });
      if (!start.ok) throw new Error(start.message);
      const order = await db.order.findUniqueOrThrow({ where: { id: start.orderId } });
      expect(order).toMatchObject({ status: "paid", paymentProvider: "credits", checkoutSessionId: null });
      expect(order.creditCents).toBe(order.totalCents);
      expect(await balance(userId)).toBeCloseTo(505 - order.totalCents / 100 + 5, 6);
    });

    it("a refund message can't give back the credits used on an order paid fully with credits", async () => {
      await grantCredits(userId, 500, "admin");
      const start = await startCheckout(userId, { bookId, exportId, address, shippingLevel: "MAIL", useCredits: true });
      if (!start.ok) throw new Error(start.message);
      const order = await db.order.findUniqueOrThrow({ where: { id: start.orderId } });
      expect(order.paymentProvider).toBe("credits");
      const before = await balance(userId);
      // The reference is easy to work out from the order's own address, so a forged message could name it.
      await handlePaymentEvent({ type: "payment.reversed", paymentRef: `credits_${order.id}`, reason: "refunded" });
      await handlePaymentEvent({ type: "payment.reversed", paymentRef: `credits_${order.id}`, reason: "disputed" });
      expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("paid");
      expect(await balance(userId)).toBe(before);
      expect(await db.creditEntry.count({ where: { userId, kind: "refund" } })).toBe(0);
    });

    it("an admin can refund an order paid fully with credits: no card refund is asked for, and the credits come back once", async () => {
      await grantCredits(userId, 500, "admin");
      const start = await startCheckout(userId, { bookId, exportId, address, shippingLevel: "MAIL", useCredits: true });
      if (!start.ok) throw new Error(start.message);
      const order = await db.order.findUniqueOrThrow({ where: { id: start.orderId } });
      // Stripe rejects a credits_ reference as an unknown payment.
      class CardOnly extends MockPaymentProvider {
        async refund(): Promise<{ id: string }> {
          throw new Error("No such payment_intent");
        }
      }
      resetProviders({ printRouter: new PrintRouter([new MockPrintProvider(60)]), payment: new CardOnly(), email: new MockEmailProvider() });
      const r = await refundOrder(order.id);
      expect(r.ok).toBe(true);
      const refunded = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(refunded.status).toBe("refunded");
      expect((refunded.statusHistory as Array<{ message?: string }>).at(-1)?.message).toBe("Refunded (credits returned)");
      expect(await balance(userId)).toBe(505); // the credits used come back; the book's own $5 goes
      expect((await refundOrder(order.id)).ok).toBe(false);
      expect(await balance(userId)).toBe(505);
    });

    it("an order paid fully with credits counts as live only while the site takes real payments and the account has paid real money", async () => {
      await grantCredits(userId, 500, "admin");
      const creditsOnly = async () => {
        const start = await startCheckout(userId, { bookId, exportId, address, shippingLevel: "MAIL", useCredits: true });
        if (!start.ok) throw new Error(start.message);
        return db.order.findUniqueOrThrow({ where: { id: start.orderId } });
      };
      // Test payments: never live.
      expect(await creditsOnly()).toMatchObject({ paymentProvider: "credits", live: false });
      await db.order.deleteMany({ where: { userId } });
      setEnv({ STRIPE_SECRET_KEY: "sk_live_x", ALLOW_LIVE_ORDERS: "true" });
      try {
        // Real payments, but an account that never paid: welcome or goodwill credits don't make a
        // paying customer, and neither does another book paid the same way.
        expect((await creditsOnly()).live).toBe(false);
        expect((await creditsOnly()).live).toBe(false);
        // Once it has paid by card (outside production every payment counts), spending credits counts too.
        const card = await startCheckout(userId, { bookId, exportId, address, shippingLevel: "MAIL" });
        if (!card.ok) throw new Error(card.message);
        const cardOrder = await db.order.findUniqueOrThrow({ where: { id: card.orderId } });
        (getPaymentProvider() as MockPaymentProvider).pay(cardOrder.checkoutSessionId!);
        await fulfillCheckout(cardOrder.checkoutSessionId!);
        expect((await creditsOnly()).live).toBe(true);
      } finally {
        setEnv({ STRIPE_SECRET_KEY: undefined, ALLOW_LIVE_ORDERS: undefined });
      }
    });

    it("an admin refund of an order paid through an earlier payment provider asks no card provider and returns the credits used", async () => {
      await grantCredits(userId, 15, "admin"); // $20 in total
      const start = await startCheckout(userId, { bookId, exportId, address, shippingLevel: "MAIL", useCredits: true });
      if (!start.ok) throw new Error(start.message);
      const order = await db.order.findUniqueOrThrow({ where: { id: start.orderId } });
      (getPaymentProvider() as MockPaymentProvider).pay(order.checkoutSessionId!);
      await fulfillCheckout(order.checkoutSessionId!);
      expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "paid", paymentProvider: "mock" });
      expect(await balance(userId)).toBe(10); // 20 - 15 used + 5 for the book
      // The site has since moved to Stripe, which knows nothing of the offline checkout's payments.
      class Stripeish extends MockPaymentProvider {
        async refund(): Promise<{ id: string }> {
          throw new Error("No such payment_intent");
        }
      }
      const stripe = new Stripeish();
      Object.defineProperty(stripe, "name", { value: "stripe" });
      resetProviders({ printRouter: new PrintRouter([new MockPrintProvider(60)]), payment: stripe, email: new MockEmailProvider() });
      const r = await refundOrder(order.id);
      expect(r).toEqual({ ok: true, refundId: "mock" });
      const refunded = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(refunded.status).toBe("refunded");
      expect((refunded.statusHistory as Array<{ message?: string }>).at(-1)?.message).toBe("Refunded (no card refund: paid through mock)");
      expect(await balance(userId)).toBe(20); // the $15 used comes back; the book's own $5 goes
      expect((await refundOrder(order.id)).ok).toBe(false);
      expect(await balance(userId)).toBe(20);
    });

    it("with $5 or less, nothing can be used at checkout, and the order still earns $5", async () => {
      const start = await startCheckout(userId, { bookId, exportId, address, shippingLevel: "MAIL", useCredits: true });
      if (!start.ok) throw new Error(start.message);
      const order = await db.order.findUniqueOrThrow({ where: { id: start.orderId } });
      expect(order.creditCents).toBe(0);
      (getPaymentProvider() as MockPaymentProvider).pay(order.checkoutSessionId!);
      await handlePaymentEvent({ type: "checkout.completed", sessionId: order.checkoutSessionId! });
      expect(await balance(userId)).toBe(10); // $5 for signing up + $5 for buying a book
    });

    it("buying a credit pack adds it once, by return page or webhook", async () => {
      expect((await startCreditPurchase(userId, 7)).ok).toBe(false); // not a pack
      const r = await startCreditPurchase(userId, 10);
      if (!r.ok) throw new Error(r.message);
      const purchase = await db.creditPurchase.findFirstOrThrow({ where: { userId } });
      expect(r.url).toBe(`/checkout/mock/${purchase.checkoutSessionId}`);
      // Not paid yet: nothing added.
      await fulfillCreditPurchase(purchase.checkoutSessionId!);
      expect(await balance(userId)).toBe(5);
      (getPaymentProvider() as MockPaymentProvider).pay(purchase.checkoutSessionId!);
      await Promise.all([fulfillCreditPurchase(purchase.checkoutSessionId!), handlePaymentEvent({ type: "checkout.completed", sessionId: purchase.checkoutSessionId! })]);
      expect(await balance(userId)).toBe(15);
      const paid = await db.creditPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
      expect(paid).toMatchObject({ status: "paid", live: false }); // the offline checkout never takes real money
      // Refunded in the payment dashboard (the webhook may arrive twice): the pack's credits go, once.
      await handlePaymentEvent({ type: "payment.reversed", paymentRef: paid.paymentRef!, reason: "refunded" });
      await handlePaymentEvent({ type: "payment.reversed", paymentRef: paid.paymentRef!, reason: "refunded" });
      expect(await balance(userId)).toBe(5);
      expect((await db.creditPurchase.findUniqueOrThrow({ where: { id: purchase.id } })).status).toBe("refunded");
      // Opening the return page again never makes a refunded pack paid again.
      await fulfillCreditPurchase(purchase.checkoutSessionId!);
      expect((await db.creditPurchase.findUniqueOrThrow({ where: { id: purchase.id } })).status).toBe("refunded");
      expect(await balance(userId)).toBe(5);
    });
  });
});
