import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { getEmailProvider, resetProviders } from "@/lib/providers/registry";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { redeemSignInLink, requestSignInLink } from "@/lib/auth/magicLink";
import { approveAccount, declineAccount, isApproved, notifyAdminsOfRequest, sendApprovalDigest } from "@/lib/accounts/approval";
import { creditProblem, getCredits } from "@/lib/credits";
import { deleteAccount } from "@/lib/accounts/deleteAccount";
import { HOUR } from "@/lib/rateLimit";
import { RecordingEmail, resetDb } from "./helpers";

const ADMIN = "owner@example.com";

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

async function signUp(email: string) {
  await requestSignInLink(email);
  const m = (getEmailProvider() as MockEmailProvider).lastTo(email)!;
  const url = new URL(/https?:\/\/\S+/.exec(m.text)![0]);
  const r = await redeemSignInLink(url.searchParams.get("email"), url.searchParams.get("token")!);
  if (!r.ok) throw new Error(r.message);
  return db.user.findUniqueOrThrow({ where: { id: r.userId } });
}

describe("new accounts need approval", () => {
  beforeEach(async () => {
    setEnv({ NEW_ACCOUNT_APPROVAL: "true", CREDITS_ENABLED: "true", ADMIN_EMAILS: ADMIN, AUTH_MODE: "email" });
    resetProviders({ email: new MockEmailProvider() });
    await resetDb();
    await db.loginToken.deleteMany();
  });
  afterEach(() => {
    setEnv({ NEW_ACCOUNT_APPROVAL: undefined, CREDITS_ENABLED: "false", ADMIN_EMAILS: undefined, AUTH_MODE: undefined });
    resetProviders();
  });

  it("a new account waits, the admin is emailed once, and nothing that costs money works yet", async () => {
    const user = await signUp("new.parent@example.com");
    expect(user.approval).toBe("pending");
    expect(isApproved(user)).toBe(false);
    const mail = new MockEmailProvider().lastTo(ADMIN);
    expect(mail?.subject).toBe("[StoryStar] 1 new account to approve");
    expect(mail?.text).toContain("new.parent@example.com");
    expect(mail?.text).toContain("/admin/accounts");
    // Signing in again doesn't email the admin again.
    const before = mail;
    await signUp("new.parent@example.com");
    expect(new MockEmailProvider().lastTo(ADMIN)).toBe(before);
    // No welcome credits, and paid work is refused.
    expect((await getCredits(user.id)).balanceUsd).toBe(0);
    expect(await creditProblem(user.id, 0.5)).toMatch(/waiting for approval/);
  });

  it("approving gives the welcome credits and emails the parent; only admins can decide", async () => {
    const user = await signUp("new.parent@example.com");
    expect((await approveAccount({ email: "someone@example.com" }, user.id)).ok).toBe(false);
    expect((await approveAccount({ email: ADMIN }, user.id)).ok).toBe(true);
    const fresh = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(isApproved(fresh)).toBe(true);
    expect((await getCredits(user.id)).balanceUsd).toBe(5);
    expect(new MockEmailProvider().lastTo("new.parent@example.com")?.subject).toBe("Your StoryStar account is ready");
    expect(await creditProblem(user.id, 0.5)).toBeNull();
  });

  it("declined accounts stay blocked; admins and existing accounts are never held up", async () => {
    const user = await signUp("spammy@example.com");
    expect((await declineAccount({ email: ADMIN }, user.id)).ok).toBe(true);
    expect(isApproved(await db.user.findUniqueOrThrow({ where: { id: user.id } }))).toBe(false);
    const admin = await signUp(ADMIN);
    expect(admin.approval).toBe("approved");
    // Accounts that existed before approval was turned on default to approved.
    const old = await db.user.create({ data: { email: "old@example.com" } });
    expect(isApproved(old)).toBe(true);
  });
});

describe("the hourly accounts-are-waiting email", () => {
  const SECOND_ADMIN = "helper@example.com";
  let email: RecordingEmail;

  /** A waiting account that asked for approval `secondsAgo` seconds ago. */
  const waiting = (address: string, secondsAgo = 0) =>
    db.user.create({ data: { email: address, approval: "pending", approvalRequestedAt: new Date(Date.now() - secondsAgo * 1000) } });
  const reportedAt = async (id: string) => (await db.user.findUniqueOrThrow({ where: { id } })).approvalReportedAt;
  const sentRows = () => db.rateEvent.count({ where: { kind: "admin.approval.email", key: "sent" } });
  /** The worker's next run, 5 minutes on: the last send's claim has run out. */
  const nextWorkerRun = () => db.rateEvent.updateMany({ where: { kind: "admin.approval.email", key: { not: "sent" } }, data: { createdAt: new Date(Date.now() - 5 * 60_000) } });
  /** An hour on: the last email and every claim are older than the hourly limit. */
  const anHourLater = () => db.rateEvent.updateMany({ data: { createdAt: new Date(Date.now() - HOUR - 1000) } });

  beforeEach(async () => {
    setEnv({ NEW_ACCOUNT_APPROVAL: "true", ADMIN_EMAILS: ADMIN, AUTH_MODE: "email" });
    email = new RecordingEmail();
    resetProviders({ email });
    await resetDb();
  });
  afterEach(() => {
    setEnv({ NEW_ACCOUNT_APPROVAL: undefined, ADMIN_EMAILS: undefined, AUTH_MODE: undefined });
    resetProviders();
  });

  it("an email that fails to send is sent again on the next run, with the same key", async () => {
    const a = await waiting("first@example.com");
    email.failAll = true;
    expect(await sendApprovalDigest()).toBe(false);
    expect(email.attempts).toHaveLength(1);
    expect(await sentRows()).toBe(0);
    expect(await reportedAt(a.id)).toBeNull();
    // While that send's claim lasts, nobody else sends.
    expect(await sendApprovalDigest()).toBe(false);
    expect(email.attempts).toHaveLength(1);
    // The email service is back by the worker's next run.
    email.failAll = false;
    await nextWorkerRun();
    expect(await sendApprovalDigest()).toBe(true);
    const mail = email.to(ADMIN);
    expect(mail).toHaveLength(1);
    expect(mail[0].text).toContain("first@example.com");
    expect(mail[0].idempotencyKey).toBe(email.attempts[0].idempotencyKey);
    expect(await reportedAt(a.id)).not.toBeNull();
    expect(await sentRows()).toBe(1);
  });

  it("accounts past the first 20 are named in the next hourly email", async () => {
    const name = (i: number) => `parent-${String(i).padStart(2, "0")}@example.com`;
    const users = [];
    for (let i = 1; i <= 25; i++) users.push(await waiting(name(i), 100 - i));
    expect(await sendApprovalDigest()).toBe(true);
    const first = email.to(ADMIN)[0];
    expect(first.subject).toBe("[StoryStar] 20 new accounts to approve");
    expect(first.text).toContain("(and 5 more not named here)");
    for (let i = 1; i <= 25; i++) expect(first.text.includes(name(i))).toBe(i <= 20);
    for (const [i, u] of users.entries()) expect(await reportedAt(u.id)).toEqual(i < 20 ? expect.any(Date) : null);

    await anHourLater();
    expect(await sendApprovalDigest()).toBe(true);
    const second = email.to(ADMIN)[1];
    expect(second.subject).toBe("[StoryStar] 5 new accounts to approve");
    expect(second.text).not.toContain("more not named");
    for (let i = 1; i <= 25; i++) expect(second.text.includes(name(i))).toBe(i > 20);
    for (const u of users) expect(await reportedAt(u.id)).not.toBeNull();

    await anHourLater();
    expect(await sendApprovalDigest()).toBe(false);
    expect(email.to(ADMIN)).toHaveLength(2);
  });

  it("the hourly limit holds and the worker run catches up a later sign-up", async () => {
    await waiting("early@example.com");
    expect(await sendApprovalDigest()).toBe(true);
    const later = await waiting("later@example.com");
    expect(await sendApprovalDigest()).toBe(false);
    expect(await reportedAt(later.id)).toBeNull();
    await anHourLater();
    expect(await sendApprovalDigest()).toBe(true);
    const mail = email.to(ADMIN);
    expect(mail).toHaveLength(2);
    expect(mail[1].text).toContain("later@example.com");
    expect(mail[1].text).not.toContain("early@example.com");
    expect(await reportedAt(later.id)).not.toBeNull();
  });

  it("an account that signs up while the email is going out is named next time", async () => {
    await waiting("first@example.com");
    let midSend: string | null = null;
    email.during = async () => {
      if (!midSend) midSend = (await waiting("mid-send@example.com")).id;
    };
    expect(await sendApprovalDigest()).toBe(true);
    expect(email.to(ADMIN)[0].text).not.toContain("mid-send@example.com");
    expect(await reportedAt(midSend!)).toBeNull();
    await anHourLater();
    expect(await sendApprovalDigest()).toBe(true);
    expect(email.to(ADMIN)[1].text).toContain("mid-send@example.com");
    expect(await reportedAt(midSend!)).not.toBeNull();
  });

  it("an account deleted while the email is going out keeps no approval history", async () => {
    const a = await waiting("first@example.com");
    const b = await waiting("leaving@example.com");
    let deleted = false;
    email.during = async (m) => {
      // Once, during the digest (deleting sends its own goodbye email through here too).
      if (deleted || m.to !== ADMIN) return;
      deleted = true;
      expect((await deleteAccount(b.id)).ok).toBe(true);
    };
    expect(await sendApprovalDigest()).toBe(true);
    expect(email.to(ADMIN)[0].text).toContain("leaving@example.com");
    expect(await reportedAt(a.id)).not.toBeNull();
    const gone = await db.user.findUniqueOrThrow({ where: { id: b.id } });
    expect(gone.deletedAt).toBeInstanceOf(Date);
    expect(gone).toMatchObject({ approvalRequestedAt: null, approvalReportedAt: null });
  });

  it("one admin address failing still counts as sent, and no ADMIN_EMAILS marks nothing", async () => {
    setEnv({ ADMIN_EMAILS: `${ADMIN}, ${SECOND_ADMIN}` });
    email.failFor.add(SECOND_ADMIN);
    const a = await waiting("first@example.com");
    expect(await sendApprovalDigest()).toBe(true);
    expect(email.to(ADMIN)).toHaveLength(1);
    expect(await reportedAt(a.id)).not.toBeNull();
    expect(await sentRows()).toBe(1);

    setEnv({ ADMIN_EMAILS: undefined });
    const b = await waiting("second@example.com");
    await anHourLater();
    expect(await sendApprovalDigest()).toBe(false);
    expect(await reportedAt(b.id)).toBeNull();
    // Once an admin is set, the account is named.
    setEnv({ ADMIN_EMAILS: ADMIN });
    expect(await sendApprovalDigest()).toBe(true);
    expect(email.to(ADMIN)[1].text).toContain("second@example.com");
    expect(await reportedAt(b.id)).not.toBeNull();
  });

  it("10 digest calls at the same moment send exactly one email per admin", async () => {
    setEnv({ ADMIN_EMAILS: `${ADMIN}, ${SECOND_ADMIN}` });
    for (let i = 0; i < 10; i++) await waiting(`burst-${i}@example.com`, 10 - i);
    const results = await Promise.all(Array.from({ length: 10 }, () => sendApprovalDigest()));
    // One racing caller always gets the send, so sign-ups timed to race can't hold the email back.
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(email.to(ADMIN)).toHaveLength(1);
    expect(email.to(SECOND_ADMIN)).toHaveLength(1);
    for (let i = 0; i < 10; i++) expect(email.to(ADMIN)[0].text).toContain(`burst-${i}@example.com`);
    await nextWorkerRun();
    expect(await sendApprovalDigest()).toBe(false);
    expect(email.to(ADMIN)).toHaveLength(1);
  });

  it("a burst of sign-ups sends one email per admin and names each account once", async () => {
    const users = await Promise.all(Array.from({ length: 10 }, (_, i) => db.user.create({ data: { email: `burst-${i}@example.com`, approval: "pending" } })));
    await Promise.all(users.map((u) => notifyAdminsOfRequest(u)));
    expect(email.to(ADMIN)).toHaveLength(1);
    await nextWorkerRun();
    await sendApprovalDigest();
    expect(email.to(ADMIN)).toHaveLength(1);
    // An account that asked while that email was going out is named in the next hourly one.
    await anHourLater();
    await sendApprovalDigest();
    const named = email.to(ADMIN).map((m) => m.text).join("\n");
    for (let i = 0; i < 10; i++) expect(named.split(`burst-${i}@example.com`)).toHaveLength(2);
    for (const u of users) expect(await reportedAt(u.id)).not.toBeNull();
  });
});
