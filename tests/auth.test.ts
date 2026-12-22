import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { getEmailProvider, resetProviders } from "@/lib/providers/registry";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { ResendEmailProvider } from "@/lib/providers/resend/email";
import { IdempotencyKeyReusedError, PermanentProviderError } from "@/lib/providers/types";
import { endSession, hashToken, KEEP_LINKS_MS, pruneSignInRecords, redeemSignInLink, requestSignInLink, userForSession } from "@/lib/auth/magicLink";
import { authMode } from "@/lib/auth";
import { resetDb } from "./helpers";

function linkFrom(to: string) {
  const m = (getEmailProvider() as MockEmailProvider).lastTo(to);
  const url = new URL(/https?:\/\/\S+/.exec(m!.text)![0]);
  return { email: url.searchParams.get("email")!, token: url.searchParams.get("token")!, message: m! };
}

describe("magic-link sign-in", () => {
  beforeEach(async () => {
    resetProviders({ email: new MockEmailProvider() });
    await resetDb();
    await db.loginToken.deleteMany();
  });

  it("emails a one-time link, stores only its hash, and signs in once", async () => {
    const r = await requestSignInLink("  Parent@Example.COM ");
    expect(r.ok).toBe(true);
    const { email, token, message } = linkFrom("parent@example.com");
    expect(email).toBe("parent@example.com");
    expect(message.subject).toMatch(/sign-in link/);
    const row = await db.loginToken.findFirstOrThrow({ where: { email } });
    expect(row.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(row)).not.toContain(token);

    const first = await redeemSignInLink(email, token);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const user = await userForSession(first.sessionToken);
    expect(user?.email).toBe("parent@example.com");
    // The session table holds a hash too.
    expect(await db.session.count({ where: { tokenHash: first.sessionToken } })).toBe(0);

    const again = await redeemSignInLink(email, token);
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.message).toMatch(/expired or was already used/);
  });

  it("two clicks at the same moment start only one session", async () => {
    await requestSignInLink("race@example.com");
    const { email, token } = linkFrom("race@example.com");
    const results = await Promise.all([redeemSignInLink(email, token), redeemSignInLink(email, token), redeemSignInLink(email, token)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await db.session.count()).toBe(1);
  });

  it("rejects expired links, wrong emails and made-up tokens", async () => {
    await requestSignInLink("late@example.com");
    const { email, token } = linkFrom("late@example.com");
    expect((await redeemSignInLink("someone@else.com", token)).ok).toBe(false);
    expect((await redeemSignInLink(email, "made-up")).ok).toBe(false);
    await db.loginToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await redeemSignInLink(email, token)).ok).toBe(false);
  });

  it("limits how many links one address can get, and rejects bad addresses", async () => {
    for (let i = 0; i < 5; i++) expect((await requestSignInLink("busy@example.com")).ok).toBe(true);
    const sixth = await requestSignInLink("busy@example.com");
    expect(sixth.ok).toBe(false);
    expect((await requestSignInLink("not-an-email")).ok).toBe(false);
  });

  it("an existing account signs back in to the same user; sign-out and expiry end the session", async () => {
    const existing = await db.user.create({ data: { email: "back@example.com", ageConfirmedAt: new Date() } });
    await requestSignInLink("back@example.com");
    const { email, token } = linkFrom("back@example.com");
    const r = await redeemSignInLink(email, token);
    if (!r.ok) throw new Error(r.message);
    expect(r.userId).toBe(existing.id);
    await endSession(r.sessionToken);
    expect(await userForSession(r.sessionToken)).toBeNull();

    await requestSignInLink("back@example.com");
    const second = linkFrom("back@example.com");
    const r2 = await redeemSignInLink(second.email, second.token);
    if (!r2.ok) throw new Error(r2.message);
    await db.session.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await userForSession(r2.sessionToken)).toBeNull();
    expect(await userForSession(undefined)).toBeNull();
  });

  it("the clean-up deletes old sign-in links (and the address they went to) and expired sessions, and keeps the rest", async () => {
    // A link nobody used (a mistyped address) and one still inside the links-an-hour window.
    await requestSignInLink("typo@exmaple.com");
    await requestSignInLink("fresh@example.com");
    await db.loginToken.updateMany({ where: { email: "typo@exmaple.com" }, data: { createdAt: new Date(Date.now() - KEEP_LINKS_MS - 60_000) } });
    // Two signed-in browsers: one whose time is up, one still signed in.
    const user = await db.user.create({ data: { email: "kept@example.com", ageConfirmedAt: new Date() } });
    await db.session.create({ data: { tokenHash: "old", userId: user.id, expiresAt: new Date(Date.now() - 1000) } });
    await db.session.create({ data: { tokenHash: "live", userId: user.id, expiresAt: new Date(Date.now() + 86400_000) } });

    expect(await pruneSignInRecords()).toEqual({ links: 1, sessions: 1 });
    expect(await db.loginToken.count({ where: { email: "typo@exmaple.com" } })).toBe(0);
    expect(await db.loginToken.count({ where: { email: "fresh@example.com" } })).toBe(1);
    expect((await db.session.findMany({ select: { tokenHash: true } })).map((s) => s.tokenHash)).toEqual(["live"]);
    // The links-an-hour limit still counts the links it keeps.
    expect(KEEP_LINKS_MS).toBeGreaterThanOrEqual(3600_000);
  });

  it("shows the link on screen only for the offline mock outside production", async () => {
    const r = await requestSignInLink("dev@example.com");
    expect(r.ok && r.devLink).toMatch(/\/signin\/verify\?email=dev%40example.com&token=/);
  });
});

describe("auth mode", () => {
  afterEach(() => {
    delete process.env.AUTH_MODE;
    resetConfigCache();
  });
  it("defaults to sign-in in production and single-user elsewhere", () => {
    expect(authMode()).toBe("single"); // tests run with NODE_ENV=test
    process.env.AUTH_MODE = "email";
    resetConfigCache();
    expect(authMode()).toBe("email");
  });
});

describe("Resend adapter (no network)", () => {
  it("posts the message with the API key and an idempotency key", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Response.json({ id: "email_1" });
    }) as unknown as typeof fetch;
    const p = new ResendEmailProvider({ apiKey: "re_test", from: "StoryStar <hi@example.com>", fetchImpl });
    expect(await p.send({ to: "a@example.com", subject: "Hi", text: "t", html: "<p>h</p>", idempotencyKey: "k1" })).toEqual({ id: "email_1" });
    expect(calls[0].url).toBe("https://api.resend.com/emails");
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer re_test");
    expect(headers["Idempotency-Key"]).toBe("k1");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ from: "StoryStar <hi@example.com>", to: ["a@example.com"], subject: "Hi", html: "<p>h</p>", text: "t" });
  });
  it("gives up on a send that gets no answer", async () => {
    // A stand-in that never answers, only stopping when the request is called off.
    const fetchImpl = ((_url: string, init: RequestInit) => new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))) as unknown as typeof fetch;
    const p = new ResendEmailProvider({ apiKey: "re_test", from: "x@example.com", fetchImpl, timeoutMs: 50 });
    const t = Date.now();
    await expect(p.send({ to: "a@example.com", subject: "s", text: "t", html: "h" })).rejects.toMatchObject({ name: "TimeoutError" });
    expect(Date.now() - t).toBeLessThan(5000);
  });
  it("treats a bad request as permanent", async () => {
    const p = new ResendEmailProvider({ apiKey: "re_test", from: "x@example.com", fetchImpl: (async () => new Response("bad", { status: 422 })) as unknown as typeof fetch });
    await expect(p.send({ to: "a@example.com", subject: "s", text: "t", html: "h" })).rejects.toThrow(/HTTP 422/);
  });
  it("tells a key already used for different content apart from other refusals", async () => {
    const answer = (name: string) => (async () => Response.json({ statusCode: 409, name, message: "x" }, { status: 409 })) as unknown as typeof fetch;
    const m = { to: "a@example.com", subject: "s", text: "t", html: "h", idempotencyKey: "k1" };
    const reused = new ResendEmailProvider({ apiKey: "re_test", from: "x@example.com", fetchImpl: answer("invalid_idempotent_request") });
    await expect(reused.send(m)).rejects.toBeInstanceOf(IdempotencyKeyReusedError);
    // Still running elsewhere: not known to have gone out.
    const running = new ResendEmailProvider({ apiKey: "re_test", from: "x@example.com", fetchImpl: answer("concurrent_idempotent_requests") });
    const err = await running.send(m).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PermanentProviderError);
    expect(err).not.toBeInstanceOf(IdempotencyKeyReusedError);
    // Without a key of ours, a 409 can't be about it.
    await expect(reused.send({ ...m, idempotencyKey: undefined })).rejects.not.toBeInstanceOf(IdempotencyKeyReusedError);
  });
});
