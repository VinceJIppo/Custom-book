import crypto from "node:crypto";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetConfigCache, getConfig } from "@/lib/config";
import { getEmailProvider, getPaymentProvider, resetProviders } from "@/lib/providers/registry";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { MockPaymentProvider, MOCK_PAYMENT_WEBHOOK_SECRET } from "@/lib/providers/payment/mock";
import { WebhookSignatureError } from "@/lib/providers/print/types";
import { requestSignInLink, redeemSignInLink } from "@/lib/auth/magicLink";
import { emailKey, emailKeyHash, isThrowawayEmail } from "@/lib/accounts/emailKey";
import { isApproved } from "@/lib/accounts/mode";
import { blockAccount } from "@/lib/accounts/approval";
import { creditProblem, getCredits, rewardForOrder } from "@/lib/credits";
import { startCreditPurchase, PACKS_NOT_OPEN } from "@/lib/credits/purchase";
import { paymentsAreReal, paymentsGiveCredits } from "@/lib/payments/realMoney";
import { isPayer, resetPayerCache, paidCounts, paidCountsFor } from "@/lib/payments/payer";
import { handlePaymentEvent, handlePaymentWebhook, refundOrder } from "@/lib/orders/service";
import { dailyUsage } from "@/lib/cost/usage";
import { inlineCallProblem } from "@/lib/cost/inlineGuard";
import { checkSpendAlerts } from "@/lib/cost/alerts";
import { startOfToday } from "@/lib/cost/siteBudget";
import { hit, HOUR, recent } from "@/lib/rateLimit";
import { LOCK_BUSY } from "@/lib/credits/lock";
import { addPhoto, approveSheetOption, PHOTO_REFUSED } from "@/lib/characters/service";
import { COULDNT_CHECK, moderate } from "@/lib/safety/moderate";
import { AnthropicModerationProvider } from "@/lib/providers/anthropic/moderation";
import { AnthropicVisionProvider } from "@/lib/providers/anthropic/vision";
import type { ModelCaller } from "@/lib/providers/anthropic/client";
import { CostCeilingError } from "@/lib/providers/types";
import { ceilingReached, noteSpend, spentUnderCeiling, withCostCeiling } from "@/lib/cost/ceiling";
import { getStorage } from "@/lib/storage";
import { claimNext, enqueue } from "@/lib/jobs/queue";
import { runJob } from "@/lib/jobs/runner";
import { retryProblem } from "@/lib/books/service";
import { deleteAccount } from "@/lib/accounts/deleteAccount";
import { claimAdminSend } from "@/lib/adminMail";
import { ResendEmailProvider } from "@/lib/providers/resend/email";
import { makeUser, RecordingEmail, resetDb } from "./helpers";

const ADMIN = "owner@storystar.test";
const mail = () => getEmailProvider() as MockEmailProvider;

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

const KEYS = [
  "NEW_ACCOUNT_APPROVAL",
  "ADMIN_EMAILS",
  "AUTH_MODE",
  "CREDITS_ENABLED",
  "SIGNUP_AUTO_APPROVE_PER_DAY",
  "SIGNUP_MAX_PER_NETWORK_PER_DAY",
  "SIGNIN_LINKS_PER_NETWORK_PER_HOUR",
  "SIGNIN_NEW_EMAIL_LINKS_PER_HOUR",
  "FREE_DAILY_BUDGET_USD",
  "SITE_DAILY_ALERT_USD",
  "MODERATION_CHECKS_PER_HOUR",
  "FREE_RETRIES_PER_BOOK_PER_DAY",
  "BLOCKED_EMAIL_DOMAINS",
  "TURNSTILE_SITE_KEY",
  "TURNSTILE_SECRET_KEY",
];

/** A book being made, for an account (with the child and theme it needs). */
async function makeBook(userId: string, data: { status?: string; estimatedCostUsd?: number } = {}) {
  const child = await db.childProfile.create({ data: { userId, firstName: "Isla", age: 5, pronouns: "she", favorites: {}, friends: [] } });
  const theme = await db.theme.create({ data: { slug: `t-${child.id}`, name: "Test world", config: {}, isBuiltIn: false, ownerId: userId } });
  return db.book.create({
    data: { userId, childId: child.id, themeId: theme.id, themeSnapshot: {}, childSnapshot: {}, style: "crayon", trimSize: "square-8.5", options: {}, status: data.status ?? "generating", estimatedCostUsd: data.estimatedCostUsd ?? null },
  });
}

/** A character drawing (or a set of options) waiting for the parent to use it, with the child it belongs to. */
async function makeDraftSheet(userId: string, options = 1) {
  const child = await db.childProfile.create({ data: { userId, firstName: "Isla", age: 5, pronouns: "she", favorites: {}, friends: [] } });
  const imageKeys = Array.from({ length: options }, (_, i) => `sheets/${child.id}/${i}.png`);
  return db.characterSheet.create({ data: { childId: child.id, style: "crayon", status: "draft", imageKeys } });
}

const bibleJobs = () => db.generationJob.count({ where: { type: "character.bible" } });
const sheetStatus = async (id: string) => (await db.characterSheet.findUniqueOrThrow({ where: { id } })).status;

/** Asks for a link and uses it, like a person clicking the email. */
async function signUp(email: string, ip = "198.51.100.10") {
  const asked = await requestSignInLink(email, { ip });
  if (!asked.ok) return { asked };
  const m = mail().lastTo(email);
  const url = new URL(/https?:\/\/\S+/.exec(m!.text)![0]);
  const used = await redeemSignInLink(url.searchParams.get("email"), url.searchParams.get("token")!, { ip });
  if (!used.ok) throw new Error(used.message);
  const user = await db.user.findUniqueOrThrow({ where: { id: used.userId } });
  return { asked, user, event: await db.signupEvent.findFirst({ where: { userId: user.id } }) };
}

beforeEach(async () => {
  await resetDb();
  resetProviders({ email: new MockEmailProvider() });
  setEnv({ ADMIN_EMAILS: ADMIN, AUTH_MODE: "email", CREDITS_ENABLED: "true" });
});
afterEach(() => {
  vi.restoreAllMocks();
  setEnv(Object.fromEntries(KEYS.map((k) => [k, undefined])));
});

describe("recognising one inbox and throwaway email", () => {
  it("treats Gmail dots, googlemail and '+tags' as the same inbox, without merging accounts", () => {
    expect(emailKey("Jo.Ann+books@GoogleMail.com")).toBe("joann@gmail.com");
    expect(emailKey("j.o.a.n.n@gmail.com")).toBe("joann@gmail.com");
    expect(emailKey("sam+kids@example.com")).toBe("sam@example.com");
    // Dots matter outside Gmail.
    expect(emailKey("sam.lee@example.com")).toBe("sam.lee@example.com");
  });

  it("spots throwaway email services, plus any domain the owner adds", () => {
    expect(isThrowawayEmail("x@mailinator.com")).toBe(true);
    expect(isThrowawayEmail("parent@gmail.com")).toBe(false);
    expect(isThrowawayEmail("abc@privaterelay.appleid.com")).toBe(false);
    setEnv({ BLOCKED_EMAIL_DOMAINS: "spam.example, @junk.example" });
    expect(isThrowawayEmail("a@spam.example")).toBe(true);
    expect(isThrowawayEmail("a@mail.junk.example")).toBe(true);
  });
});

describe("approval modes", () => {
  it("reads all, auto and off (true and false still work)", () => {
    for (const [v, mode] of [["true", "all"], ["all", "all"], ["auto", "auto"], ["false", "off"], [undefined, "off"]] as const) {
      setEnv({ NEW_ACCOUNT_APPROVAL: v });
      expect(getConfig().NEW_ACCOUNT_APPROVAL, String(v)).toBe(mode);
    }
  });

  it("never lets a declined or blocked account back in, even with approval off, and a waiting one still waits", () => {
    setEnv({ NEW_ACCOUNT_APPROVAL: "off" });
    expect(isApproved({ email: "a@example.com", approval: "rejected" })).toBe(false);
    expect(isApproved({ email: "a@example.com", approval: "pending" })).toBe(false);
    expect(isApproved({ email: "a@example.com", approval: "approved" })).toBe(true);
    expect(isApproved({ email: ADMIN, approval: "rejected" })).toBe(true);
  });

  it("auto: approves normal sign-ups straight away and holds risky ones for review, with the reasons", async () => {
    setEnv({ NEW_ACCOUNT_APPROVAL: "auto", SIGNUP_MAX_PER_NETWORK_PER_DAY: "2", SIGNUP_AUTO_APPROVE_PER_DAY: "4" });
    const first = await signUp("parent@gmail.com", "203.0.113.1");
    expect(first.user!.approval).toBe("approved");
    expect(first.event).toMatchObject({ decision: "auto" });
    expect((await getCredits(first.user!.id)).balanceUsd).toBe(5);

    // The same Gmail inbox, spelled differently: held, and no second welcome credit.
    const twin = await signUp("pa.rent+2@gmail.com", "203.0.113.2");
    expect(twin.user!.approval).toBe("pending");
    expect(twin.event!.reasons).toContain("Same inbox as another account");

    // A throwaway email service: held.
    const temp = await signUp("someone@mailinator.com", "203.0.113.3");
    expect(temp.event!.reasons).toContain("Throwaway email service");

    // A third account from one network in a day: held.
    await signUp("a1@example.com", "198.51.100.77");
    await signUp("a2@example.com", "198.51.100.77");
    const third = await signUp("a3@example.com", "198.51.100.77");
    expect(third.user!.approval).toBe("pending");
    expect(String(third.event!.reasons)).toMatch(/accounts from this network/);

    // The day's automatic approvals are used up (parent, a1, a2 and one more): later ones wait.
    await signUp("fourth@example.com", "192.0.2.4");
    const late = await signUp("fifth@example.com", "192.0.2.5");
    expect(late.user!.approval).toBe("pending");
    expect(String(late.event!.reasons)).toMatch(/automatic approvals is reached/);
  });

  it("auto: holds sign-ups once the free budget is used up", async () => {
    setEnv({ NEW_ACCOUNT_APPROVAL: "auto", FREE_DAILY_BUDGET_USD: "1" });
    await db.spendLog.create({ data: { userId: null, costUsd: 1.5, kind: "test", payer: false } });
    const r = await signUp("late@example.com");
    expect(r.user!.approval).toBe("pending");
    expect(r.event!.reasons).toContain("Today's budget for free accounts is used up");
  });

  it("keeps a blocked inbox blocked when it signs up again with a variant, even after deleting the account", async () => {
    setEnv({ NEW_ACCOUNT_APPROVAL: "auto" });
    const bad = await signUp("bot@gmail.com");
    expect((await blockAccount({ email: ADMIN }, bad.user!.id)).ok).toBe(true);
    expect((await deleteAccount(bad.user!.id)).ok).toBe(true);
    // The sign-up log outlives the account.
    expect(await db.signupEvent.count({ where: { userId: bad.user!.id } })).toBe(1);
    const again = await signUp("b.o.t+again@gmail.com", "192.0.2.99");
    expect(again.user!.approval).toBe("rejected");
  });
});

describe("the sign-in form's bot checks", () => {
  it("says 'sent' to a bot that fills the hidden field, and sends nothing", async () => {
    expect(await requestSignInLink("bot@example.com", { honeypot: "http://spam" })).toEqual({ ok: true });
    expect(mail().lastTo("bot@example.com")).toBeNull();
    expect(await db.loginToken.count({ where: { email: "bot@example.com" } })).toBe(0);
  });

  it("limits links to new addresses per network and across the site, never for existing accounts", async () => {
    setEnv({ SIGNIN_LINKS_PER_NETWORK_PER_HOUR: "2", SIGNIN_NEW_EMAIL_LINKS_PER_HOUR: "3" });
    const ip = "203.0.113.50";
    expect((await requestSignInLink("n1@example.com", { ip })).ok).toBe(true);
    expect((await requestSignInLink("n2@example.com", { ip })).ok).toBe(true);
    expect(await requestSignInLink("n3@example.com", { ip })).toMatchObject({ ok: false, message: expect.stringMatching(/your network/) });
    // An existing account on the same busy network still gets its link.
    await makeUser("existing@example.com");
    expect((await requestSignInLink("existing@example.com", { ip })).ok).toBe(true);
    // Across the site: 3 new-address links an hour in this test (n1 and n2 above, then n4).
    expect((await requestSignInLink("n4@example.com", { ip: "192.0.2.1" })).ok).toBe(true);
    expect(await requestSignInLink("n5@example.com", { ip: "192.0.2.2" })).toMatchObject({ ok: false, message: expect.stringMatching(/new sign-ups/) });
  });

  it("needs Turnstile when it's set up; if Cloudflare can't be reached the person gets in and the new account is held", async () => {
    setEnv({ TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "secret", NEW_ACCOUNT_APPROVAL: "auto" });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ success: false }), { status: 200 }));
    expect(await requestSignInLink("robot@example.com", { turnstileToken: "bad", ip: "192.0.2.10" })).toMatchObject({ ok: false, message: expect.stringMatching(/robot/) });
    // No check at all (it couldn't load in that browser): the link still goes out, for an
    // existing account (an admin here) and for a new address, whose account then waits.
    await makeUser(ADMIN);
    expect((await requestSignInLink(ADMIN, { ip: "192.0.2.10" })).ok).toBe(true);
    const noCheck = await signUp("nocheck@example.com", "192.0.2.12");
    expect(noCheck.user!.approval).toBe("pending");
    expect(noCheck.event!.reasons).toContain("The bot check couldn't run when the link was sent");

    fetchSpy.mockRejectedValueOnce(new Error("network down"));
    expect((await requestSignInLink("person@example.com", { turnstileToken: "tok", ip: "192.0.2.11" })).ok).toBe(true);
    const m = mail().lastTo("person@example.com")!;
    const url = new URL(/https?:\/\/\S+/.exec(m.text)![0]);
    const used = await redeemSignInLink(url.searchParams.get("email"), url.searchParams.get("token")!, { ip: "192.0.2.11" });
    if (!used.ok) throw new Error(used.message);
    const event = await db.signupEvent.findFirstOrThrow({ where: { userId: used.userId } });
    expect(event.decision).toBe("pending");
    expect(event.reasons).toContain("The bot check couldn't run when the link was sent");
  });

  const notes = () => db.rateEvent.count({ where: { kind: "signin.unchecked" } });

  it("a sign-in without the bot check leaves at most two notes per inbox an hour", async () => {
    setEnv({ TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "secret" });
    let sent = 0;
    for (let i = 0; i < 12; i++) if ((await requestSignInLink("repeat@example.com", { ip: "192.0.2.20" })).ok) sent++;
    expect(sent).toBe(5);
    expect(await notes()).toBe(2);
  });

  it("no bot-check note when no link is sent", async () => {
    setEnv({ TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "secret", SIGNIN_LINKS_PER_NETWORK_PER_HOUR: "2" });
    let sent = 0;
    for (let i = 0; i < 10; i++) if ((await requestSignInLink(`cycle${i}@example.com`, { ip: "192.0.2.21" })).ok) sent++;
    expect(sent).toBe(2);
    expect(await notes()).toBe(2);
  });

  it("an account is still held when its bot-check note was written earlier in the hour", async () => {
    setEnv({ TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "secret" });
    const earlier = new Date(Date.now() - 55 * 60_000);
    const key = emailKeyHash("held@example.com");
    await db.rateEvent.createMany({ data: [0, 1].map(() => ({ kind: "signin.unchecked", key, createdAt: earlier })) });
    const r = await signUp("held@example.com");
    expect(await notes()).toBe(2);
    expect(r.user!.approval).toBe("pending");
    expect(r.event!.reasons).toContain("The bot check couldn't run when the link was sent");
  });
});

/** The settings the live site runs with (the production start-up checks pass with these). */
const PROD = { NODE_ENV: "production", APP_URL: "https://storystar.test", STORAGE_SIGNING_SECRET: "s".repeat(32), STORAGE_ENCRYPTION_KEY: "k".repeat(32) };
/** Checkout taking real money. */
const LIVE = { STRIPE_SECRET_KEY: "sk_live_x", ALLOW_LIVE_ORDERS: "true" };

/** Runs with these settings, then puts back what was there before. */
async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  setEnv(vars);
  try {
    return await fn();
  } finally {
    setEnv(before);
  }
}

describe("free credits from test payments", () => {
  it("counts payments as real only with a live key, restricted keys included, and live orders on", async () => {
    await withEnv({ ...PROD, STRIPE_SECRET_KEY: undefined, ALLOW_LIVE_ORDERS: undefined }, async () => {
      for (const [key, allow, real] of [
        ["sk_test_x", "true", false],
        ["rk_test_x", "true", false],
        ["rk_live_x", "false", false],
        ["sk_live_x", "false", false],
        ["rk_live_x", "true", true],
        ["sk_live_x", "true", true],
      ] as const) {
        setEnv({ STRIPE_SECRET_KEY: key, ALLOW_LIVE_ORDERS: allow });
        expect(paymentsAreReal(), `${key} ${allow}`).toBe(real);
        expect(paymentsGiveCredits("buyer@example.com"), `${key} ${allow}`).toBe(real);
      }
    });
  });

  it("only live payments make a paying customer or count as a printed order on the live site", async () => {
    const user = await makeUser("buyer@example.com");
    resetProviders({ email: new MockEmailProvider(), payment: new MockPaymentProvider() });
    await withEnv({ ...PROD, ...LIVE }, async () => {
      expect(paymentsAreReal()).toBe(true);
      // Test-card payments from before the switch to real money.
      await db.order.create({ data: { userId: user.id, provider: "mock", bookTitle: "T", status: "shipped", paidAt: new Date(), live: false } });
      await db.creditPurchase.create({ data: { userId: user.id, amountUsd: 10, priceCents: 1000, paymentProvider: "stripe", status: "paid", paidAt: new Date(), live: false } });
      resetPayerCache();
      expect(await isPayer(user.id)).toBe(false);
      expect((await paidCounts(user.id)).orders).toBe(0);
      // A live pack makes a paying customer; a live book order also counts as a printed order.
      await db.creditPurchase.create({ data: { userId: user.id, amountUsd: 10, priceCents: 1000, paymentProvider: "stripe", status: "paid", paidAt: new Date(), live: true } });
      resetPayerCache();
      expect(await isPayer(user.id)).toBe(true);
      expect((await paidCounts(user.id)).orders).toBe(0);
      await db.order.create({ data: { userId: user.id, provider: "mock", bookTitle: "T", status: "shipped", paidAt: new Date(), live: true } });
      expect((await paidCounts(user.id)).orders).toBe(1);
    });
  });

  it("outside production a test-card order still counts, so paying customers can be tried locally", async () => {
    const user = await makeUser("buyer@example.com");
    await db.order.create({ data: { userId: user.id, provider: "mock", bookTitle: "T", status: "shipped", paidAt: new Date(), live: false } });
    expect(await isPayer(user.id)).toBe(true);
    expect((await paidCounts(user.id)).orders).toBe(1);
  });

  it("a chargeback on a book order ends paying status after real payments start", async () => {
    const user = await makeUser("buyer@example.com");
    resetProviders({ email: new MockEmailProvider(), payment: new MockPaymentProvider() });
    await withEnv({ ...PROD, ...LIVE }, async () => {
      const order = await db.order.create({
        data: { userId: user.id, provider: "mock", bookTitle: "T", status: "in_production", paidAt: new Date(), live: true, paymentProvider: "mock", paymentRef: "pi_live_1" },
      });
      expect(await isPayer(user.id)).toBe(true);
      expect((await paidCounts(user.id)).orders).toBe(1);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      await handlePaymentEvent({ type: "payment.reversed", paymentRef: "pi_live_1", reason: "disputed" });
      // No cache reset here: the chargeback itself drops the cached answer.
      expect(await isPayer(user.id)).toBe(false);
      expect((await paidCounts(user.id)).orders).toBe(0);
      const disputed = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(disputed.status).toBe("disputed");
      expect((disputed.statusHistory as Array<{ status: string }>).filter((h) => h.status === "disputed")).toHaveLength(1);
      // The same event again changes nothing.
      await handlePaymentEvent({ type: "payment.reversed", paymentRef: "pi_live_1", reason: "disputed" });
      expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).statusHistory).toEqual(disputed.statusHistory);
    });
  });

  it("a chargeback takes back what's left of the book's own credits, once; a won dispute gives them back and the order counts again", async () => {
    const user = await makeUser("buyer@example.com");
    resetProviders({ email: new MockEmailProvider(), payment: new MockPaymentProvider() });
    await withEnv({ ...PROD, ...LIVE }, async () => {
      const order = await db.order.create({
        data: {
          userId: user.id,
          provider: "mock",
          bookTitle: "T",
          status: "in_production",
          statusHistory: [{ at: new Date().toISOString(), status: "in_production", message: "Printing" }],
          paidAt: new Date(),
          live: true,
          paymentProvider: "mock",
          paymentRef: "pi_live_2",
        },
      });
      await db.$transaction((tx) => rewardForOrder(user.id, order.id, tx));
      // Some of the book's own credits are already spent.
      const reward = await db.creditLot.findUniqueOrThrow({ where: { sourceKey: `order:${order.id}` } });
      await db.creditLot.update({ where: { id: reward.id }, data: { remainingUsd: reward.amountUsd - 2 } });
      const unspent = reward.amountUsd - 2;
      expect(unspent).toBeGreaterThan(0);
      const balance = async () => (await getCredits(user.id)).balanceUsd;
      const before = await balance();
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      await handlePaymentEvent({ type: "payment.reversed", paymentRef: "pi_live_2", reason: "disputed" });
      await handlePaymentEvent({ type: "payment.reversed", paymentRef: "pi_live_2", reason: "disputed" });
      expect(await balance()).toBeCloseTo(before - unspent, 6);
      expect(await db.creditEntry.findMany({ where: { userId: user.id, kind: "refund" }, select: { amountUsd: true, note: true } })).toEqual([
        { amountUsd: -unspent, note: "Order charged back: book credits removed" },
      ]);
      expect((await paidCounts(user.id)).orders).toBe(0);

      // The bank sides with us (the message may come twice): the order is back where it was, counts
      // again, and its credits come back once.
      await handlePaymentEvent({ type: "payment.dispute_closed", paymentRef: "pi_live_2", won: true });
      await handlePaymentEvent({ type: "payment.dispute_closed", paymentRef: "pi_live_2", won: true });
      expect(await balance()).toBeCloseTo(before, 6);
      const o = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(o.status).toBe("in_production");
      expect((o.statusHistory as Array<{ message?: string }>).at(-1)?.message).toBe("Payment dispute closed: the payment stands");
      expect(await isPayer(user.id)).toBe(true);
      expect((await paidCounts(user.id)).orders).toBe(1);
    });
  });

  it("a lost chargeback marks the order refunded: the credits used on it stay spent and it never counts again", async () => {
    const user = await makeUser("buyer@example.com");
    resetProviders({ email: new MockEmailProvider(), payment: new MockPaymentProvider() });
    await withEnv({ ...PROD, ...LIVE }, async () => {
      const order = await db.order.create({
        data: { userId: user.id, provider: "mock", bookTitle: "T", status: "shipped", paidAt: new Date(), live: true, paymentProvider: "mock", paymentRef: "pi_live_3", creditCents: 1000, totalCents: 4000 },
      });
      await db.$transaction(async (tx) => {
        await tx.creditEntry.create({ data: { userId: user.id, kind: "redeem", amountUsd: -10, orderId: order.id, note: "Used toward a printed book" } });
        await rewardForOrder(user.id, order.id, tx);
      });
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      await handlePaymentEvent({ type: "payment.reversed", paymentRef: "pi_live_3", reason: "disputed" });
      const afterDispute = (await getCredits(user.id)).balanceUsd;
      await handlePaymentEvent({ type: "payment.dispute_closed", paymentRef: "pi_live_3", won: false });
      const o = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(o.status).toBe("refunded");
      expect((await getCredits(user.id)).balanceUsd).toBe(afterDispute);
      expect(await db.creditEntry.count({ where: { userId: user.id, kind: "grant", note: { contains: "returned" } } })).toBe(0);
      expect(await isPayer(user.id)).toBe(false);
      expect((await paidCounts(user.id)).orders).toBe(0);
      // Nor can an admin then refund it a second time.
      expect((await refundOrder(order.id)).ok).toBe(false);
    });
  });

  it("books paid with credits stop counting once the card payment behind them is charged back", async () => {
    const user = await makeUser("buyer@example.com");
    resetProviders({ email: new MockEmailProvider(), payment: new MockPaymentProvider() });
    await withEnv({ ...PROD, ...LIVE }, async () => {
      // A live pack, its credits spent on a book paid fully with credits (live, since the account had paid).
      await db.creditPurchase.create({ data: { userId: user.id, amountUsd: 100, priceCents: 10000, paymentProvider: "mock", paymentRef: "pi_pack", status: "paid", paidAt: new Date(), live: true } });
      await db.order.create({ data: { userId: user.id, provider: "mock", bookTitle: "T", status: "shipped", paidAt: new Date(), live: true, paymentProvider: "credits", paymentRef: "credits_1" } });
      expect(await isPayer(user.id)).toBe(true);
      expect((await paidCounts(user.id)).orders).toBe(1);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      // The pack is charged back after its credits were spent (nothing is left to take back).
      await handlePaymentEvent({ type: "payment.reversed", paymentRef: "pi_pack", reason: "disputed" });
      expect(await isPayer(user.id)).toBe(false);
      expect((await paidCounts(user.id)).orders).toBe(0);

      // The same when the card payment was a printed book: the books its credits paid for go with it.
      const other = await makeUser("second@example.com");
      await db.order.create({ data: { userId: other.id, provider: "mock", bookTitle: "T", status: "delivered", paidAt: new Date(), live: true, paymentProvider: "mock", paymentRef: "pi_card" } });
      await db.order.create({ data: { userId: other.id, provider: "mock", bookTitle: "T", status: "shipped", paidAt: new Date(), live: true, paymentProvider: "credits", paymentRef: "credits_2" } });
      await db.order.create({ data: { userId: other.id, provider: "mock", bookTitle: "T", status: "shipped", paidAt: new Date(), live: true, paymentProvider: "credits", paymentRef: "credits_3" } });
      expect((await paidCounts(other.id)).orders).toBe(3);
      await handlePaymentEvent({ type: "payment.reversed", paymentRef: "pi_card", reason: "disputed" });
      expect(await isPayer(other.id)).toBe(false);
      expect((await paidCounts(other.id)).orders).toBe(0);
    });
  });

  it("the customer list's grouped counts give every account the same answer as paidCounts", async () => {
    resetProviders({ email: new MockEmailProvider(), payment: new MockPaymentProvider() });
    const order = (userId: string, data: { status?: string; live?: boolean; paymentProvider?: string; paid?: boolean }) =>
      db.order.create({ data: { userId, provider: "mock", bookTitle: "T", status: data.status ?? "shipped", paidAt: data.paid === false ? null : new Date(), live: data.live ?? true, paymentProvider: data.paymentProvider ?? "mock" } });
    const pack = (userId: string, live = true, status = "paid") => db.creditPurchase.create({ data: { userId, amountUsd: 10, priceCents: 1000, paymentProvider: "mock", status, paidAt: new Date(), live } });
    const nobody = await makeUser("nobody@example.com");
    const card = await makeUser("card@example.com");
    await order(card.id, {});
    await order(card.id, { paymentProvider: "credits" });
    await order(card.id, { status: "refunded" });
    await order(card.id, { paid: false, status: "awaiting_payment" });
    const creditsOnly = await makeUser("credits-only@example.com");
    await order(creditsOnly.id, { paymentProvider: "credits" });
    const packer = await makeUser("packer@example.com");
    await pack(packer.id);
    await pack(packer.id, true, "refunded");
    await order(packer.id, { paymentProvider: "credits" });
    await order(packer.id, { paymentProvider: "credits", status: "disputed" });
    const testCard = await makeUser("test-card@example.com");
    await order(testCard.id, { live: false });
    await pack(testCard.id, false);
    const ids = [nobody.id, card.id, creditsOnly.id, packer.id, testCard.id];
    const compare = async () => {
      const grouped = await paidCountsFor([...ids, card.id]);
      expect([...grouped.keys()].sort()).toEqual([...ids].sort());
      for (const id of ids) expect(grouped.get(id), id).toEqual(await paidCounts(id));
      return ids.map((id) => grouped.get(id));
    };
    // Outside production every payment counts; on the live site only live ones.
    expect(await compare()).toEqual([
      { payer: false, orders: 0 },
      { payer: true, orders: 2 },
      { payer: false, orders: 0 },
      { payer: true, orders: 1 },
      { payer: true, orders: 1 },
    ]);
    await withEnv({ ...PROD, ...LIVE }, async () => {
      expect((await compare())[4]).toEqual({ payer: false, orders: 0 });
    });
    expect(await paidCountsFor([])).toEqual(new Map());
  });

  it("a refund ends paying status straight away, from the admin button or the payment dashboard", async () => {
    const user = await makeUser("buyer@example.com");
    resetProviders({ email: new MockEmailProvider(), payment: new MockPaymentProvider() });
    await withEnv({ ...PROD, ...LIVE }, async () => {
      const paid = (ref: string) =>
        db.order.create({ data: { userId: user.id, provider: "mock", bookTitle: "T", status: "paid", paidAt: new Date(), live: true, paymentProvider: "mock", paymentRef: ref } });
      const first = await paid("pi_r1");
      expect(await isPayer(user.id)).toBe(true); // now cached
      expect((await refundOrder(first.id)).ok).toBe(true);
      // No cache reset: the refund drops the cached answer.
      expect(await isPayer(user.id)).toBe(false);

      await paid("pi_r2");
      resetPayerCache(); // the order above was written straight to the database, not paid through checkout
      expect(await isPayer(user.id)).toBe(true);
      await handlePaymentEvent({ type: "payment.reversed", paymentRef: "pi_r2", reason: "refunded" });
      expect(await isPayer(user.id)).toBe(false);
    });
  });

  it("the live site's offline checkout refuses every payment webhook, since its signing secret is public", async () => {
    const sign = (body: string) => crypto.createHmac("sha256", MOCK_PAYMENT_WEBHOOK_SECRET).update(body).digest("hex");
    await withEnv({ ...PROD, STRIPE_SECRET_KEY: undefined, PAYMENT_PROVIDER: undefined }, async () => {
      resetProviders({ email: new MockEmailProvider() });
      expect(getPaymentProvider()).toBeInstanceOf(MockPaymentProvider);
      for (const event of [
        { type: "payment.reversed", paymentRef: "credits_someorder", reason: "refunded" },
        { type: "checkout.completed", sessionId: "mock_cs_someone" },
      ]) {
        const body = JSON.stringify(event);
        await expect(handlePaymentWebhook(body, { "x-mock-signature": sign(body) })).rejects.toBeInstanceOf(WebhookSignatureError);
      }
    });
    resetProviders({ email: new MockEmailProvider() });
  });

  it("are only for admins on the live site until checkout takes real money", async () => {
    const prod = { NODE_ENV: "production", APP_URL: "https://storystar.test", STORAGE_SIGNING_SECRET: "s".repeat(32), STORAGE_ENCRYPTION_KEY: "k".repeat(32) };
    const before = Object.fromEntries(Object.keys(prod).map((k) => [k, process.env[k]]));
    const user = await makeUser("buyer@example.com");
    setEnv(prod);
    try {
      expect(paymentsGiveCredits("buyer@example.com")).toBe(false);
      expect(paymentsGiveCredits(ADMIN)).toBe(true);
      expect(await startCreditPurchase(user.id, 5)).toEqual({ ok: false, message: PACKS_NOT_OPEN });
      // A test-card book order adds no credits either.
      const order = await db.order.create({ data: { userId: user.id, provider: "mock", bookTitle: "T", status: "paid", paidAt: new Date() } });
      await db.$transaction((tx) => rewardForOrder(user.id, order.id, tx));
      expect(await db.creditLot.count({ where: { userId: user.id, kind: "order" } })).toBe(0);
    } finally {
      setEnv(before);
    }
  });
});

describe("spending limits", () => {
  it("sets credits aside for work under way, so two books can't start on the same balance", async () => {
    const user = await makeUser("parent@example.com");
    expect((await getCredits(user.id)).balanceUsd).toBe(5);
    await makeBook(user.id, { estimatedCostUsd: 3.13 });
    expect(await creditProblem(user.id, 3.13)).toMatch(/set aside for work that's still being made/);
    expect(await creditProblem(user.id, 0.5)).toBeNull();
  });

  it("pauses free accounts' new work once the site's free budget is spent, never admins or paying customers", async () => {
    setEnv({ FREE_DAILY_BUDGET_USD: "2" });
    const free = await makeUser("free@example.com");
    const admin = await makeUser(ADMIN);
    await db.spendLog.create({ data: { userId: null, costUsd: 1.9, kind: "test", payer: false } });
    expect(await creditProblem(free.id, 0.5)).toMatch(/very busy today/);
    expect(await creditProblem(admin.id, 0.5)).toBeNull();
  });

  it("counts today's spend from the log, so deleting a book doesn't reset the daily cap", async () => {
    const user = await makeUser("parent@example.com");
    await db.spendLog.create({ data: { userId: user.id, costUsd: 4, kind: "book.pages", payer: false } });
    await db.rateEvent.create({ data: { kind: "book.start", key: user.id } });
    expect(await dailyUsage(user.id)).toEqual({ costUsd: 4, books: 1 });
  });

  it("limits paid word checks per account per hour, counting before the call", async () => {
    setEnv({ MODERATION_CHECKS_PER_HOUR: "2" });
    const user = await makeUser("parent@example.com");
    expect(await inlineCallProblem(user.id, "moderation.check", 0.02)).toBeNull();
    expect(await inlineCallProblem(user.id, "moderation.check", 0.02)).toBeNull();
    expect(await inlineCallProblem(user.id, "moderation.check", 0.02)).toMatch(/last hour/);
    // Photo checks also need credits.
    await getCredits(user.id);
    await db.creditLot.updateMany({ where: { userId: user.id }, data: { remainingUsd: 0 } });
    expect(await inlineCallProblem(user.id, "photo.check", 0.02)).toMatch(/out of credits/);
  });

  it("gives accounts that haven't paid a few 'Try again's per book a day", async () => {
    setEnv({ FREE_RETRIES_PER_BOOK_PER_DAY: "1" });
    const user = await makeUser("parent@example.com");
    const book = await makeBook(user.id, { status: "failed" });
    // A failure that cost nothing (a provider outage) can be tried again freely.
    const outage = await db.generationJob.create({ data: { type: "page.illustrate", status: "failed", userId: user.id, bookId: book.id, payload: {} } });
    for (let i = 0; i < 3; i++) expect(await retryProblem(user.id, book.id)).toBeNull();
    // Failures that were billed (pictures drawn, then rejected) count.
    await db.generationJob.update({ where: { id: outage.id }, data: { costUsd: 0.2 } });
    expect(await retryProblem(user.id, book.id)).toBeNull();
    expect(await retryProblem(user.id, book.id)).toMatch(/several times in the last day/);
  });
});

describe("approving a character drawing", () => {
  it("five approvals of one drawing at once queue one description", async () => {
    const user = await makeUser("parent@example.com");
    const sheet = await makeDraftSheet(user.id);
    const results = await Promise.all(Array.from({ length: 5 }, () => approveSheetOption(user.id, sheet.id, 0)));
    expect(results.some((r) => r.ok)).toBe(true);
    for (const r of results) if (!r.ok) expect(r.message).toBe(LOCK_BUSY);
    expect(await sheetStatus(sheet.id)).toBe("approved");
    expect(await bibleJobs()).toBe(1);
  });

  it("a second click on the drawing just used says it's done and queues and deletes nothing", async () => {
    const user = await makeUser("parent@example.com");
    const sheet = await makeDraftSheet(user.id, 2);
    expect(await approveSheetOption(user.id, sheet.id, 0)).toEqual({ ok: true, deletedPhotos: 0 });
    // A photo added since then stays, even though originals are deleted on approval.
    await db.childPhoto.create({ data: { childId: sheet.childId, storageKey: `photos/${sheet.childId}.jpg`, width: 10, height: 10 } });
    const deleted = vi.spyOn(getStorage(), "delete");
    expect(await approveSheetOption(user.id, sheet.id, 0)).toEqual({ ok: true, deletedPhotos: 0 });
    // The other option was erased by the first click, so it can't be used now.
    expect(await approveSheetOption(user.id, sheet.id, 1)).toEqual({ ok: false, message: "That drawing can't be used any more." });
    expect(await bibleJobs()).toBe(1);
    expect(deleted).not.toHaveBeenCalled();
    expect(await db.childPhoto.count({ where: { childId: sheet.childId } })).toBe(1);
    expect((await db.characterSheet.findUniqueOrThrow({ where: { id: sheet.id } })).selectedIndex).toBe(0);
  });

  it("only a drawing still waiting can be claimed, even when the first read was out of date", async () => {
    const user = await makeUser("parent@example.com");
    const sheet = await makeDraftSheet(user.id, 2);
    const stale = await db.characterSheet.findFirstOrThrow({ where: { id: sheet.id }, include: { child: true } });
    expect(await approveSheetOption(user.id, sheet.id, 0)).toEqual({ ok: true, deletedPhotos: 0 });
    // Later approvals read the drawing as it was before the first one saved (as when a lease lapses mid-way).
    const read = vi.spyOn(db.characterSheet, "findFirst");
    const deleted = vi.spyOn(getStorage(), "delete");
    read.mockResolvedValueOnce(stale as never);
    expect(await approveSheetOption(user.id, sheet.id, 1)).toEqual({ ok: false, message: "That drawing can't be used any more." });
    read.mockResolvedValueOnce(stale as never);
    expect(await approveSheetOption(user.id, sheet.id, 0)).toEqual({ ok: true, deletedPhotos: 0 });
    expect(read).toHaveBeenCalledTimes(2);
    expect(await bibleJobs()).toBe(1);
    expect(deleted).not.toHaveBeenCalled();
    expect((await db.characterSheet.findUniqueOrThrow({ where: { id: sheet.id } })).selectedIndex).toBe(0);
  });

  it("lets go of the money lock before erasing the unused option and the photos", async () => {
    const user = await makeUser("parent@example.com");
    const sheet = await makeDraftSheet(user.id, 2);
    await db.childPhoto.create({ data: { childId: sheet.childId, storageKey: `photos/${sheet.childId}.jpg`, width: 10, height: 10 } });
    const lockDuringDelete: Array<Date | null> = [];
    vi.spyOn(getStorage(), "delete").mockImplementation(async () => {
      lockDuringDelete.push((await db.user.findUniqueOrThrow({ where: { id: user.id } })).moneyLockUntil);
    });
    expect(await approveSheetOption(user.id, sheet.id, 1)).toEqual({ ok: true, deletedPhotos: 1 });
    // The unused option and its screen copy, then the photo, all after the lock was released.
    expect(lockDuringDelete).toEqual([null, null, null]);
    expect(await db.childPhoto.count({ where: { childId: sheet.childId } })).toBe(0);
  });

  it("waits while another money decision is running", async () => {
    const user = await makeUser("parent@example.com");
    const sheet = await makeDraftSheet(user.id);
    await db.user.update({ where: { id: user.id }, data: { moneyLockUntil: new Date(Date.now() + 60_000) } });
    expect(await approveSheetOption(user.id, sheet.id, 0)).toEqual({ ok: false, message: LOCK_BUSY });
    expect(await sheetStatus(sheet.id)).toBe("draft");
    expect(await bibleJobs()).toBe(0);
  });

  it("needs credits and room under the daily cap for its description, never for admins", async () => {
    const broke = await makeUser("broke@example.com");
    await getCredits(broke.id);
    await db.creditLot.updateMany({ where: { userId: broke.id }, data: { remainingUsd: 0 } });
    const brokeSheet = await makeDraftSheet(broke.id);
    expect(await approveSheetOption(broke.id, brokeSheet.id, 0)).toMatchObject({ ok: false, message: expect.stringMatching(/out of credits/) });
    expect(await sheetStatus(brokeSheet.id)).toBe("draft");

    const busy = await makeUser("busy@example.com");
    await db.spendLog.create({ data: { userId: busy.id, costUsd: 9.99, kind: "book.pages", payer: false } });
    const busySheet = await makeDraftSheet(busy.id);
    expect(await approveSheetOption(busy.id, busySheet.id, 0)).toMatchObject({ ok: false, message: expect.stringMatching(/today's generation budget/) });
    expect(await sheetStatus(busySheet.id)).toBe("draft");
    expect(await bibleJobs()).toBe(0);

    const admin = await makeUser(ADMIN);
    await getCredits(admin.id);
    await db.creditLot.updateMany({ where: { userId: admin.id }, data: { remainingUsd: 0 } });
    const adminSheet = await makeDraftSheet(admin.id);
    expect(await approveSheetOption(admin.id, adminSheet.id, 0)).toMatchObject({ ok: true });
    expect(await bibleJobs()).toBe(1);
  });
});

describe("AI calls a parent waits on that fail", () => {
  const spent = async (userId: string) => (await db.spendLog.aggregate({ where: { userId }, _sum: { costUsd: true } }))._sum.costUsd ?? 0;
  const paidError = (costUsd: number, message = "fetch failed") => Object.assign(new Error(message), { usage: { provider: "anthropic", costUsd } });
  afterEach(() => resetProviders());

  it("charges a photo check that fails after the AI answered, and keeps nothing", async () => {
    const user = await makeUser("parent@example.com");
    const child = await db.childProfile.create({ data: { userId: user.id, firstName: "Isla", age: 5, pronouns: "she", favorites: {}, friends: [] } });
    const vision = {
      name: "anthropic",
      model: "claude-sonnet-5-5",
      checkPhoto: async () => {
        throw paidError(0.03);
      },
      checkPage: async () => {
        throw new Error("not used");
      },
    };
    resetProviders({ email: new MockEmailProvider(), vision });
    const photo = await sharp({ create: { width: 640, height: 640, channels: 3, background: "#c0a080" } }).jpeg().toBuffer();
    const r = await addPhoto(user.id, child.id, photo, true);
    expect(r).toMatchObject({ ok: false, message: "We couldn't check this photo just now. Please try again in a few minutes." });
    expect(await db.childPhoto.count({ where: { childId: child.id } })).toBe(0);
    const row = await db.generationJob.findFirstOrThrow({ where: { userId: user.id, type: "photo.check" } });
    expect(row.costUsd).toBe(0.03);
    expect((row.payload as { childId?: string; failed?: string })).toEqual({ childId: child.id, failed: "fetch failed" });
    expect(await spent(user.id)).toBeCloseTo(0.03, 6);
    expect((await getCredits(user.id)).balanceUsd).toBeCloseTo(5 - 0.03, 6);
  });

  describe("photo checks by Claude", () => {
    const good = { faces: 1, faceClearlyVisible: true, problems: [], mainFace: null };
    async function withCaller(replies: Array<Partial<{ text: string; stopReason: string; output: number }>>) {
      const user = await makeUser("parent@example.com");
      const child = await db.childProfile.create({ data: { userId: user.id, firstName: "Isla", age: 5, pronouns: "she", favorites: {}, friends: [] } });
      let calls = 0;
      const caller: ModelCaller = async () => {
        const r = replies[Math.min(calls++, replies.length - 1)];
        return { text: r.text ?? "{", stopReason: r.stopReason ?? "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 2000, output_tokens: r.output ?? 1000 } };
      };
      resetProviders({ email: new MockEmailProvider(), vision: new AnthropicVisionProvider({ model: "claude-sonnet-5-5", effort: "medium", fallbacks: false, caller }) });
      const photo = await sharp({ create: { width: 640, height: 640, channels: 3, background: "#c0a080" } }).jpeg().toBuffer();
      const r = await addPhoto(user.id, child.id, photo, true);
      return { r, calls: () => calls, user, child };
    }

    it("a photo the AI service refuses to look at gets a final answer, not 'try again'", async () => {
      const { r, calls, user, child } = await withCaller([{ text: "", stopReason: "refusal", output: 100 }]);
      expect(r).toMatchObject({ ok: false, message: PHOTO_REFUSED });
      expect(calls()).toBe(1);
      expect(await db.childPhoto.count({ where: { childId: child.id } })).toBe(0);
      // 2,000 in and 100 out: charged.
      expect(await spent(user.id)).toBeCloseTo(0.005, 6);
    });

    it("a check cut off at its full room (8,000 tokens) still gets its one retry under the ceiling", async () => {
      const { r, calls, user } = await withCaller([{ stopReason: "max_tokens", output: 8000 }, { text: JSON.stringify(good), output: 1000 }]);
      expect(r).toMatchObject({ ok: true });
      expect(calls()).toBe(2);
      expect(await spent(user.id)).toBeCloseTo(0.084 + 0.014, 6);
    });

    it("a check that keeps running out of room stops at its ceiling after the retry, with a final answer", async () => {
      const { r, calls, user } = await withCaller([{ stopReason: "max_tokens", output: 8000 }]);
      expect(r).toMatchObject({ ok: false, message: PHOTO_REFUSED });
      expect(calls()).toBe(2);
      expect(await spent(user.id)).toBeCloseTo(2 * 0.084, 6);
    });
  });

  it("a word check that fails for a moment is charged, refuses the words for now and is not remembered", async () => {
    const user = await makeUser("parent@example.com");
    let calls = 0;
    const moderation = {
      name: "anthropic",
      async check() {
        if (++calls === 1) throw paidError(0.003);
        return { ok: true, categories: [], usage: { provider: "anthropic", costUsd: 0.002 } };
      },
    };
    resetProviders({ email: new MockEmailProvider(), moderation });
    const first = await moderate("Our puppy Biscuit loves the beach", { userId: user.id });
    expect(first).toEqual({ ok: false, categories: [], message: COULDNT_CHECK, limited: true });
    const failed = await db.generationJob.findFirstOrThrow({ where: { userId: user.id, type: "moderation.check" } });
    expect(failed.costUsd).toBe(0.003);
    // The next save checks the same words again (and they pass).
    expect(await moderate("Our puppy Biscuit loves the beach", { userId: user.id })).toMatchObject({ ok: true });
    expect(calls).toBe(2);
    expect(await spent(user.id)).toBeCloseTo(0.005, 6);
    // With the service down and nothing spent, the words are still refused (never let through unchecked) and nothing is charged.
    moderation.check = async () => {
      throw new Error("fetch failed");
    };
    expect(await moderate("A new note for the dedication", { userId: user.id })).toMatchObject({ ok: false, limited: true });
    expect(await spent(user.id)).toBeCloseTo(0.005, 6);
  });

  it("when the AI refuses the words themselves, that is a normal 'not allowed' answer: charged once and remembered", async () => {
    const user = await makeUser("parent@example.com");
    let calls = 0;
    const caller: ModelCaller = async () => {
      calls++;
      return { text: "", stopReason: "refusal", model: "claude-sonnet-5-5", usage: { input_tokens: 500, output_tokens: 100 } };
    };
    resetProviders({ email: new MockEmailProvider(), moderation: new AnthropicModerationProvider({ model: "claude-sonnet-5-5", effort: "low", fallbacks: false, caller }) });
    const first = await moderate("Some words the service won't read", { userId: user.id });
    expect(first).toMatchObject({ ok: false, message: "Please rephrase so it suits a children's book." });
    expect((first as { limited?: boolean }).limited).toBeUndefined();
    expect(await moderate("Some words the service won't read", { userId: user.id })).toMatchObject({ ok: false, message: "Please rephrase so it suits a children's book." });
    expect(calls).toBe(1);
    expect(await spent(user.id)).toBeCloseTo(0.002, 6);
  });

  it("a word check stopped for good (its cost ceiling) is a final answer too, written for parents", async () => {
    const user = await makeUser("parent@example.com");
    const moderation = {
      name: "anthropic",
      async check(): Promise<never> {
        throw Object.assign(new CostCeilingError("moderation.check", 0.04, 0.05), { usage: { provider: "anthropic", costUsd: 0.05 } });
      },
    };
    resetProviders({ email: new MockEmailProvider(), moderation });
    const r = await moderate("A long note", { userId: user.id });
    expect(r).toEqual({ ok: false, categories: [], message: "This took much longer than usual, so we stopped it to keep costs down. Please try again with shorter or simpler wording." });
    expect(await spent(user.id)).toBeCloseTo(0.05, 6);
  });

  it("two pieces of work running at once keep separate cost ceilings", async () => {
    const tick = () => new Promise((r) => setTimeout(r, 2));
    const run = (label: string, cap: number, costs: number[]) =>
      withCostCeiling(label, cap, async () => {
        const seen: boolean[] = [];
        for (const c of costs) {
          await tick();
          seen.push(!!ceilingReached());
          noteSpend(c);
        }
        return { seen, spent: spentUnderCeiling() };
      });
    const [a, b] = await Promise.all([run("a", 0.1, [0.06, 0.06, 0.06]), run("b", 1, [0.01, 0.01, 0.01])]);
    expect(a.seen).toEqual([false, false, true]);
    expect(a.spent).toBeCloseTo(0.18, 6);
    expect(b.seen).toEqual([false, false, false]);
    expect(b.spent).toBeCloseTo(0.03, 6);
    // Outside any ceiling nothing is metered, and a null ceiling switches it off inside another one.
    expect(ceilingReached()).toBeNull();
    expect(await withCostCeiling("outer", 0, () => withCostCeiling("inner", null, async () => ceilingReached()))).toBeNull();
  });
});

describe("blocking and the worker", () => {
  it("blocks an account: signed out, queued work stopped, nothing new, and the worker skips its jobs", async () => {
    const user = await makeUser("spender@example.com");
    await db.session.create({ data: { userId: user.id, tokenHash: "x", expiresAt: new Date(Date.now() + 86400_000) } });
    await enqueue("page.illustrate", {}, { userId: user.id });
    expect((await blockAccount({ email: "someone@example.com" }, user.id)).ok).toBe(false);
    expect((await blockAccount({ email: ADMIN }, user.id)).ok).toBe(true);
    expect(await db.session.count({ where: { userId: user.id } })).toBe(0);
    expect(await db.generationJob.count({ where: { userId: user.id, status: "queued" } })).toBe(0);
    expect(await creditProblem(user.id, 0.1)).toMatch(/can't make new books/);

    // A job queued some other way still doesn't run.
    const job = await db.generationJob.create({ data: { type: "page.illustrate", status: "running", userId: user.id, payload: {} } });
    await runJob(job);
    expect((await db.generationJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("failed");
  });

  it("takes turns between accounts instead of running one account's long queue first", async () => {
    const busy = await makeUser("busy@example.com");
    const other = await makeUser("other@example.com");
    await db.generationJob.create({ data: { type: "page.illustrate", status: "running", userId: busy.id, payload: {} } });
    for (let i = 0; i < 3; i++) await enqueue("page.illustrate", { i }, { userId: busy.id });
    await new Promise((r) => setTimeout(r, 5));
    await enqueue("page.illustrate", {}, { userId: other.id });
    const next = await claimNext("w1", 60);
    expect(next?.userId).toBe(other.id);
  });

  it("an account with a very long queue can't crowd others out of the claim", async () => {
    const flood = await makeUser("flood@example.com");
    const other = await makeUser("other@example.com");
    await db.generationJob.createMany({ data: Array.from({ length: 80 }, (_, i) => ({ type: "page.illustrate", status: "queued", userId: flood.id, payload: { i } })) });
    await new Promise((r) => setTimeout(r, 5));
    await enqueue("page.illustrate", {}, { userId: other.id });
    const first = await claimNext("w1", 60);
    const second = await claimNext("w1", 60);
    expect([first?.userId, second?.userId].sort()).toEqual([flood.id, other.id].sort());
  });

  it("a rate limit stops writing once a key is over it", async () => {
    for (let i = 0; i < 10; i++) await hit("book.retry", "same-key", 3, HOUR);
    expect(await db.rateEvent.count({ where: { kind: "book.retry", key: "same-key" } })).toBe(4);
    expect(await hit("book.retry", "same-key", 3, HOUR)).toBe(false);
    // A read can stop counting early when all it needs is "any?".
    expect(await recent("book.retry", "same-key", HOUR)).toBe(4);
    expect(await recent("book.retry", "same-key", HOUR, 1)).toBe(1);
  });

  it("emails the admins once a day when spend passes the alert level", async () => {
    setEnv({ SITE_DAILY_ALERT_USD: "5" });
    await db.spendLog.create({ data: { userId: null, costUsd: 6, kind: "test", payer: true } });
    expect(await checkSpendAlerts()).toEqual(["site-spend-x1"]);
    expect(mail().lastTo(ADMIN)?.subject).toMatch(/AI spend today has passed \$5\.00/);
    expect(await checkSpendAlerts()).toEqual([]);
    // A runaway day comes back at the next step instead of staying quiet after one email.
    await db.spendLog.create({ data: { userId: null, costUsd: 20, kind: "test", payer: true } });
    expect(await checkSpendAlerts()).toEqual(["site-spend-x5"]);
    expect(mail().lastTo(ADMIN)?.subject).toMatch(/AI spend today has passed \$25\.00/);
    expect(await checkSpendAlerts()).toEqual([]);
  });

  it("warns when free accounts are well past their budget", async () => {
    setEnv({ SITE_DAILY_ALERT_USD: "0", FREE_DAILY_BUDGET_USD: "10" });
    await db.spendLog.create({ data: { userId: null, costUsd: 16, kind: "test" } });
    expect(await checkSpendAlerts()).toEqual(["free-budget", "free-over-x1"]);
    expect(mail().lastTo(ADMIN)?.subject).toMatch(/Free accounts are \$6\.00 over/);
  });
});

describe("admin alerts that fail to send", () => {
  let email: RecordingEmail;
  const alertKey = (kind: string) => `${startOfToday().toISOString().slice(0, 10)}:${kind}`;
  const recorded = (kind: string) => db.rateEvent.count({ where: { kind: "admin.alert", key: alertKey(kind) } });
  /** The worker's next check, 5 minutes on: the last send's claim has run out. */
  const nextCheck = () => db.rateEvent.updateMany({ where: { kind: "admin.alert", key: { startsWith: "sending:" } }, data: { createdAt: new Date(Date.now() - 5 * 60_000) } });

  beforeEach(async () => {
    email = new RecordingEmail();
    resetProviders({ email });
    setEnv({ SITE_DAILY_ALERT_USD: "5" });
    await db.spendLog.create({ data: { userId: null, costUsd: 6, kind: "test", payer: true } });
  });
  // SITE_DAILY_ALERT_USD is in KEYS, so the file's afterEach clears it.
  afterEach(() => resetProviders());

  it("a spend alert that fails to send goes out on the next check, with the same key", async () => {
    email.failAll = true;
    expect(await checkSpendAlerts()).toEqual([]);
    expect(email.attempts).toHaveLength(1);
    expect(await recorded("site-spend-x1")).toBe(0);
    // While that send's claim lasts, nobody else sends.
    expect(await checkSpendAlerts()).toEqual([]);
    expect(email.attempts).toHaveLength(1);
    email.failAll = false;
    await nextCheck();
    expect(await checkSpendAlerts()).toEqual(["site-spend-x1"]);
    expect(email.to(ADMIN)).toHaveLength(1);
    expect(email.to(ADMIN)[0].idempotencyKey).toBe(email.attempts[0].idempotencyKey);
    expect(await recorded("site-spend-x1")).toBe(1);
    // Then it's done for the day.
    await nextCheck();
    expect(await checkSpendAlerts()).toEqual([]);
    expect(email.to(ADMIN)).toHaveLength(1);
  });

  it("one admin address failing still counts as sent", async () => {
    setEnv({ ADMIN_EMAILS: `${ADMIN}, second@storystar.test` });
    email.failFor.add("second@storystar.test");
    expect(await checkSpendAlerts()).toEqual(["site-spend-x1"]);
    expect(email.to(ADMIN)).toHaveLength(1);
    await nextCheck();
    expect(await checkSpendAlerts()).toEqual([]);
  });

  it("checks at the same moment send each alert exactly once", async () => {
    setEnv({ ADMIN_EMAILS: `${ADMIN}, second@storystar.test` });
    const results = await Promise.all(Array.from({ length: 10 }, () => checkSpendAlerts()));
    // One of the racing checks always gets the send, so racing can't hold the alert back.
    expect(results.filter((r) => r.includes("site-spend-x1"))).toHaveLength(1);
    expect(email.to(ADMIN)).toHaveLength(1);
    expect(email.to("second@storystar.test")).toHaveLength(1);
    await nextCheck();
    await checkSpendAlerts();
    expect(email.to(ADMIN)).toHaveLength(1);
  });

  it("exactly one of the callers racing for a send claim gets it, and it runs out after 4 minutes", async () => {
    const won = await Promise.all(Array.from({ length: 10 }, () => claimAdminSend("admin.alert", "race")));
    expect(won.filter(Boolean)).toHaveLength(1);
    expect(await claimAdminSend("admin.alert", "race")).toBe(false);
    // 3 minutes on it still holds; 5 minutes on, one new caller takes it over.
    const age = (ms: number) => db.rateEvent.updateMany({ where: { key: "sending:race" }, data: { createdAt: new Date(Date.now() - ms) } });
    await age(3 * 60_000);
    expect(await claimAdminSend("admin.alert", "race")).toBe(false);
    await age(5 * 60_000);
    const again = await Promise.all(Array.from({ length: 10 }, () => claimAdminSend("admin.alert", "race")));
    expect(again.filter(Boolean)).toHaveLength(1);
    // One row per claim, however often it is tried.
    expect(await db.rateEvent.count({ where: { key: "sending:race" } })).toBe(1);
  });

  it("a retry the email service already delivered (a reused key) counts as sent and stops the retries", async () => {
    // A small stand-in for Resend's idempotency: the first request with a key is delivered but
    // its answer is lost (a connection reset), the same key with the same body gets the first
    // answer again, and with a different body a 409 invalid_idempotent_request.
    const seen = new Map<string, string>();
    const delivered: string[] = [];
    let requests = 0;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      requests++;
      const key = (init.headers as Record<string, string>)["Idempotency-Key"];
      const body = String(init.body);
      const first = seen.get(key);
      if (first === undefined) {
        seen.set(key, body);
        delivered.push(body);
        throw new TypeError("fetch failed: socket hang up");
      }
      if (first === body) return Response.json({ id: "email_1" });
      return Response.json({ statusCode: 409, name: "invalid_idempotent_request", message: "Same idempotency key used with a different request payload." }, { status: 409 });
    }) as unknown as typeof fetch;
    resetProviders({ email: new ResendEmailProvider({ apiKey: "re_test", from: "StoryStar <hi@storystar.test>", fetchImpl }) });

    expect(await checkSpendAlerts()).toEqual([]);
    expect(delivered).toHaveLength(1);
    expect(await recorded("site-spend-x1")).toBe(0);
    // By the next check the spend has moved on, so the alert's text differs under the same key.
    await db.spendLog.create({ data: { userId: null, costUsd: 1, kind: "test", payer: true } });
    await nextCheck();
    expect(await checkSpendAlerts()).toEqual(["site-spend-x1"]);
    expect(requests).toBe(2);
    expect(await recorded("site-spend-x1")).toBe(1);
    // Done for the day: no more tries, and the admin got it once.
    await nextCheck();
    expect(await checkSpendAlerts()).toEqual([]);
    expect(requests).toBe(2);
    expect(delivered).toHaveLength(1);
  });

  it("with no ADMIN_EMAILS the alert is logged once and still emailed once an admin is set", async () => {
    setEnv({ ADMIN_EMAILS: undefined });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await checkSpendAlerts()).toEqual([]);
    expect(await checkSpendAlerts()).toEqual([]);
    expect(warn.mock.calls.filter(([line]) => String(line).includes("ADMIN_EMAILS is empty"))).toHaveLength(1);
    expect(email.attempts).toHaveLength(0);
    setEnv({ ADMIN_EMAILS: ADMIN });
    expect(await checkSpendAlerts()).toEqual(["site-spend-x1"]);
    expect(email.to(ADMIN)).toHaveLength(1);
  });
});
