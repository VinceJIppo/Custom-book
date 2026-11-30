import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetConfigCache, getConfig } from "@/lib/config";
import { getEmailProvider, resetProviders } from "@/lib/providers/registry";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { requestSignInLink, redeemSignInLink } from "@/lib/auth/magicLink";
import { emailKey, isThrowawayEmail } from "@/lib/accounts/emailKey";
import { isApproved } from "@/lib/accounts/mode";
import { blockAccount } from "@/lib/accounts/approval";
import { creditProblem, getCredits, rewardForOrder } from "@/lib/credits";
import { startCreditPurchase, PACKS_NOT_OPEN } from "@/lib/credits/purchase";
import { paymentsGiveCredits } from "@/lib/payments/realMoney";
import { dailyUsage } from "@/lib/cost/usage";
import { inlineCallProblem } from "@/lib/cost/inlineGuard";
import { checkSpendAlerts } from "@/lib/cost/alerts";
import { startOfToday } from "@/lib/cost/siteBudget";
import { hit, HOUR } from "@/lib/rateLimit";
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
});

describe("free credits from test payments", () => {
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
