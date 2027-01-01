import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// The request the sign-in actions see: its cookies and its network address are whatever the test says.
const req = vi.hoisted(() => ({
  cookies: new Map<string, { value: string; options?: Record<string, unknown> }>(),
  deleted: [] as unknown[],
  ip: "198.51.100.7" as string | null,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (req.cookies.has(name) ? { name, value: req.cookies.get(name)!.value } : undefined),
    set: (name: string, value: string, options?: Record<string, unknown>) => void req.cookies.set(name, { value, options }),
    delete: (arg: string | { name: string }) => {
      req.deleted.push(arg);
      req.cookies.delete(typeof arg === "string" ? arg : arg.name);
    },
  }),
  headers: async () => new Headers(req.ip ? { "x-forwarded-for": req.ip } : {}),
}));
// Outside Next.js a redirect throws, as it does there, saying where it goes.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { getConfig, resetConfigCache } from "@/lib/config";
import { getEmailProvider, resetProviders } from "@/lib/providers/registry";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import {
  CODE_MESSAGES,
  formatSignInCode,
  hashSignInCode,
  hashToken,
  KEEP_LINKS_MS,
  LINK_MINUTES,
  MAX_CODE_TRIES,
  MAX_CODE_TRIES_PER_ACCOUNT,
  MAX_CODE_TRIES_PER_EMAIL_PER_DAY,
  MAX_CODE_TRIES_PER_EMAIL_PER_HOUR,
  NEVER_SHARE,
  NO_CODE,
  newSignInCode,
  normalizeSignInCode,
  pruneSignInRecords,
  redeemSignInCode,
  redeemSignInLink,
  requestSignInLink,
  userForSession,
  wrongCodeMessage,
} from "@/lib/auth/magicLink";
import { SESSION_COOKIE, SIGNIN_EMAIL_COOKIE, sessionCookieOptions } from "@/lib/auth";
import { isApproved } from "@/lib/accounts/approval";
import { deletedEmailFor } from "@/lib/accounts/deleted";
import { DAY, HOUR } from "@/lib/rateLimit";
import { requestLinkAction, verifyCodeAction, verifyLinkAction } from "@/app/signin/actions";
import { SignInForm } from "@/components/SignInForm";
import SignInPage from "@/app/signin/page";
import { emailInHtml, makeUser, resetDb } from "./helpers";

const ADMIN = "owner@example.com";

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

const mail = () => getEmailProvider() as MockEmailProvider;

/** The link and the code from the newest email to this address. */
function fromEmail(to: string) {
  const m = mail().lastTo(to)!;
  const url = new URL(/https?:\/\/\S+/.exec(m.text)![0]);
  const shown = /^(\d{3}) (\d{3})$/m.exec(m.text)!;
  return { email: url.searchParams.get("email")!, token: url.searchParams.get("token")!, code: shown[1] + shown[2], shown: shown[0], message: m };
}

/** Asks for an email and returns its link and code. */
async function ask(email: string, ip = "192.0.2.1") {
  const r = await requestSignInLink(email, { ip });
  if (!r.ok) throw new Error(r.message);
  return fromEmail(email);
}

/** A code that isn't this one. */
const other = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

const thrown = async (fn: () => Promise<unknown>) => {
  try {
    return { returned: await fn() };
  } catch (err) {
    return { thrown: (err as Error).message };
  }
};

beforeEach(async () => {
  resetProviders({ email: new MockEmailProvider() });
  await resetDb();
  req.cookies.clear();
  req.deleted = [];
  req.ip = "198.51.100.7";
});
afterEach(() => {
  vi.restoreAllMocks();
  setEnv({ NEW_ACCOUNT_APPROVAL: undefined, ADMIN_EMAILS: undefined, AUTH_MODE: undefined, SIGNIN_CODE_TRIES_PER_NETWORK_PER_HOUR: undefined, SIGNIN_CODE_TRIES_PER_HOUR: undefined, STORAGE_SIGNING_SECRET: "test-signing-secret-test-signing-secret" });
  resetProviders();
});

describe("making a sign-in code", () => {
  it("is 6 digits from the secure random source, any of the million, leading zeros kept", () => {
    const spy = vi.spyOn(crypto, "randomInt");
    const code = newSignInCode();
    expect(code).toMatch(/^\d{6}$/);
    // crypto.randomInt draws without bias from the operating system's secure source: 0 to 999999.
    expect(spy).toHaveBeenCalledWith(0, 1_000_000);
    spy.mockReturnValueOnce(42 as never);
    expect(newSignInCode()).toBe("000042");
    spy.mockReturnValueOnce(999_999 as never);
    expect(newSignInCode()).toBe("999999");
    spy.mockReturnValueOnce(0 as never);
    expect(newSignInCode()).toBe("000000");
  });

  it("spreads evenly: every digit in every place, and codes under 100000", () => {
    const n = 20_000;
    const counts = Array.from({ length: 6 }, () => new Array(10).fill(0));
    let small = 0;
    for (let i = 0; i < n; i++) {
      const code = newSignInCode();
      expect(code).toHaveLength(6);
      [...code].forEach((d, place) => counts[place][Number(d)]++);
      if (code.startsWith("0")) small++;
    }
    // Each digit is expected 2000 times per place (a spread of about 42): far outside this means a bias.
    for (const place of counts) {
      for (const c of place) {
        expect(c).toBeGreaterThan(1700);
        expect(c).toBeLessThan(2300);
      }
    }
    expect(small).toBeGreaterThan(1700);
  });

  it("reads a code typed with spaces or a dash, and nothing else", () => {
    expect(normalizeSignInCode("123456")).toBe("123456");
    expect(normalizeSignInCode(" 123 456 ")).toBe("123456");
    expect(normalizeSignInCode("123-456")).toBe("123456");
    expect(normalizeSignInCode("1 2-3 4\u00a056")).toBe("123456");
    for (const bad of ["12345", "1234567", "12a456", "", null, undefined, "123.456"]) expect(normalizeSignInCode(bad), String(bad)).toBeNull();
    expect(formatSignInCode("012345")).toBe("012 345");
  });
});

describe("the code in the email", () => {
  it("comes with the link in the same email, big and in two halves, with a line on when to type it", async () => {
    const { code, shown, message } = await ask("parent@example.com");
    expect(shown).toBe(`${code.slice(0, 3)} ${code.slice(3)}`);
    expect(message.subject).toBe("Your StoryStar sign-in link and code");
    expect(message.text).toContain("Click this link to sign in to StoryStar:");
    expect(message.text).toContain("Or type this code on the sign-in page instead of using the link, for example in StoryStar on your phone's Home Screen:");
    // The html keeps the button and the link, and shows the digits in a panel.
    expect(message.html).toContain(">Sign in to StoryStar</a>");
    expect(message.html).toContain(">Your sign-in link and code</h1>");
    expect(message.html).toContain("for example in StoryStar on your phone&#39;s Home Screen:");
    expect(message.html).toMatch(new RegExp(`font-size:34px[^"]*">${code.slice(0, 3)}<span style="padding-left:\\.45em">${code.slice(3)}</span></td>`));
    expect(message.html).toContain("Button not working? Copy this address into your browser:");
    // Lock screens and inbox lists show the preheader: the code itself isn't in it, or in the subject.
    expect(message.html.slice(0, message.html.indexOf("<h1"))).not.toContain(code.slice(3));
    expect(message.subject).not.toMatch(/\d/);
    for (const part of [message.text, message.html!, message.subject]) expect(part).not.toMatch(/[\u2013\u2014]/);
  });

  it("says right next to the code never to share it, in the text and the html", async () => {
    const { shown, message } = await ask("share@example.com");
    expect(NEVER_SHARE).toBe("Never share this code with anyone. StoryStar will never call, text or email to ask for it.");
    // The text: the line straight after the code.
    expect(message.text).toContain(`${shown}\n\n${NEVER_SHARE}\n\n`);
    // The html: a bold line right under the code's panel, before the fine print.
    const html = message.html!;
    const panelEnd = html.indexOf("</table>", html.indexOf("padding-left:.45em"));
    const note = html.indexOf(NEVER_SHARE);
    expect(note).toBeGreaterThan(panelEnd);
    expect(html.slice(panelEnd, note)).toMatch(/^<\/table>\n<p style="[^"]*font-weight:700;">$/);
    expect(note).toBeLessThan(html.indexOf("The link and the code work once"));
    expect(NEVER_SHARE).not.toMatch(/[\u2013\u2014]/);
  });

  it("is never kept: the row holds an HMAC keyed with the server's secret, and a count of tries", async () => {
    const { email, code } = await ask("parent@example.com");
    const row = await db.loginToken.findFirstOrThrow({ where: { email } });
    expect(row.codeTries).toBe(0);
    expect(row.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.codeHash).toBe(hashSignInCode(email, code));
    for (const value of Object.values(row)) expect(String(value)).not.toBe(code);
    // Not a plain hash anyone could undo by trying the million codes.
    for (const plain of [code, `${email}\n${code}`, `${email}:${code}`]) expect(row.codeHash).not.toBe(crypto.createHash("sha256").update(plain).digest("hex"));
    // The key is the server's: another secret makes another hash, and so does another address.
    expect(hashSignInCode("someone@example.com", code)).not.toBe(row.codeHash);
    setEnv({ STORAGE_SIGNING_SECRET: "another-secret-another-secret-another" });
    expect(hashSignInCode(email, code)).not.toBe(row.codeHash);
  });

  it("is shown on screen only for the offline mock outside production, like the link", async () => {
    const r = await requestSignInLink("dev@example.com");
    expect(r.ok && r.devCode).toBe(fromEmail("dev@example.com").code);
  });

  it("the clean-up deletes a sign-in email's row with its code's hash and tries, and keeps the newer ones", async () => {
    await ask("old@example.com");
    await ask("fresh@example.com");
    await db.loginToken.updateMany({ where: { email: "old@example.com" }, data: { createdAt: new Date(Date.now() - KEEP_LINKS_MS - 60_000), codeTries: 3 } });
    expect(await pruneSignInRecords()).toEqual({ links: 1, sessions: 0 });
    expect(await db.loginToken.count({ where: { codeHash: { not: null }, email: "old@example.com" } })).toBe(0);
    expect(await db.loginToken.count({ where: { email: "fresh@example.com", codeHash: { not: null } } })).toBe(1);
  });
});

describe("signing in with the code", () => {
  it("signs in, with the same kind of session the link starts", async () => {
    const a = await ask("first@example.com");
    const byCode = await redeemSignInCode(a.email, a.code, { ip: "192.0.2.5" });
    if (!byCode.ok) throw new Error(byCode.message);
    const b = await ask("second@example.com");
    const byLink = await redeemSignInLink(b.email, b.token, { ip: "192.0.2.5" });
    if (!byLink.ok) throw new Error(byLink.message);
    expect((await userForSession(byCode.sessionToken))?.email).toBe("first@example.com");
    const [codeSession, linkSession] = await Promise.all([byCode, byLink].map((r) => db.session.findUniqueOrThrow({ where: { tokenHash: hashToken(r.sessionToken) } })));
    expect(codeSession.userId).toBe(byCode.userId);
    // Same token size, same stored hash, same length of sign-in.
    expect(byCode.sessionToken).toHaveLength(byLink.sessionToken.length);
    expect(Math.abs(codeSession.expiresAt.getTime() - linkSession.expiresAt.getTime())).toBeLessThan(60_000);
    expect(codeSession.expiresAt.getTime() - Date.now()).toBeGreaterThan(getConfig().SESSION_DAYS * 86400_000 - 60_000);
    expect(await db.session.count({ where: { tokenHash: byCode.sessionToken } })).toBe(0);
    // An existing account signs back in to itself.
    const again = await ask("first@example.com");
    const back = await redeemSignInCode(again.email, again.code);
    expect(back.ok && back.userId).toBe(byCode.userId);
  });

  it("ignores spaces and a dash typed inside the code", async () => {
    for (const [i, typed] of [(c: string) => `${c.slice(0, 3)} ${c.slice(3)}`, (c: string) => `${c.slice(0, 3)}-${c.slice(3)}`, (c: string) => ` ${c} `].entries()) {
      const { email, code } = await ask(`typed${i}@example.com`);
      expect((await redeemSignInCode(email, typed(code))).ok, typed(code)).toBe(true);
    }
  });

  it("something that isn't 6 digits is not a try", async () => {
    const { email } = await ask("short@example.com");
    for (const typed of ["12345", "abcdef", ""]) expect(await redeemSignInCode(email, typed)).toMatchObject({ ok: false, problem: "format", message: CODE_MESSAGES.format });
    expect((await db.loginToken.findFirstOrThrow({ where: { email } })).codeTries).toBe(0);
    expect(await db.rateEvent.count({ where: { kind: { startsWith: "signin.code" } } })).toBe(0);
  });

  it("a wrong code says so, with the tries left, and the right one still works after it", async () => {
    const { email, code } = await ask("typo@example.com");
    expect(await redeemSignInCode(email, other(code))).toEqual({ ok: false, problem: "wrong", message: wrongCodeMessage(4) });
    expect(wrongCodeMessage(4)).toBe("That code isn't right. Check it against the newest email from us and try again. 4 tries left.");
    expect(wrongCodeMessage(1)).toMatch(/ 1 try left\.$/);
    expect((await redeemSignInCode(email, code)).ok).toBe(true);
  });

  it("stops a code after 5 tries, even the right one, and says to ask for a new email; its link still works", async () => {
    const { email, code, token } = await ask("guess@example.com");
    for (let i = 1; i < MAX_CODE_TRIES; i++) expect(await redeemSignInCode(email, other(code))).toMatchObject({ problem: "wrong", message: wrongCodeMessage(MAX_CODE_TRIES - i) });
    expect(await redeemSignInCode(email, other(code))).toEqual({ ok: false, problem: "tries", message: CODE_MESSAGES.tries });
    expect(await redeemSignInCode(email, code)).toMatchObject({ ok: false, problem: "tries" });
    expect(CODE_MESSAGES.tries).toMatch(/Ask for a new email/);
    expect((await db.loginToken.findFirstOrThrow({ where: { email } })).codeTries).toBe(MAX_CODE_TRIES);
    // A guesser can't lock the person out: the link can't be guessed, so it keeps working.
    expect((await redeemSignInLink(email, token)).ok).toBe(true);
  });

  it("tries sent at the same moment still get only 5 between them", async () => {
    const { email, code } = await ask("burst@example.com");
    const results = await Promise.all(Array.from({ length: 12 }, () => redeemSignInCode(email, other(code))));
    expect(results.every((r) => !r.ok && (r.problem === "wrong" || r.problem === "tries"))).toBe(true);
    // Each try takes one of the code's 5 before it is compared, so only 5 were ever compared.
    expect((await db.loginToken.findFirstOrThrow({ where: { email } })).codeTries).toBe(MAX_CODE_TRIES);
    expect(await redeemSignInCode(email, code)).toMatchObject({ ok: false, problem: "tries" });
  });

  it("expires with the link", async () => {
    const { email, code } = await ask("late@example.com");
    await db.loginToken.updateMany({ where: { email }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await redeemSignInCode(email, code)).toEqual({ ok: false, problem: "expired", message: CODE_MESSAGES.expired });
    expect(LINK_MINUTES).toBe(15);
  });

  it("is one sign-in with the link: the link then the code, or the code then the link, works once", async () => {
    const a = await ask("linkfirst@example.com");
    expect((await redeemSignInLink(a.email, a.token)).ok).toBe(true);
    expect(await redeemSignInCode(a.email, a.code)).toMatchObject({ ok: false, problem: "expired" });

    const b = await ask("codefirst@example.com");
    expect((await redeemSignInCode(b.email, b.code)).ok).toBe(true);
    expect(await redeemSignInLink(b.email, b.token)).toMatchObject({ ok: false, message: expect.stringMatching(/expired or was already used/) });
    expect(await redeemSignInCode(b.email, b.code)).toMatchObject({ ok: false, problem: "expired" });

    // Both at the same moment: one session.
    const c = await ask("both@example.com");
    const both = await Promise.all([redeemSignInLink(c.email, c.token), redeemSignInCode(c.email, c.code), redeemSignInCode(c.email, c.code)]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(await db.session.count({ where: { user: { email: "both@example.com" } } })).toBe(1);
  });

  it("is only for its own address", async () => {
    const { code } = await ask("mine@example.com");
    await ask("yours@example.com");
    const r = await redeemSignInCode("yours@example.com", code);
    expect(r.ok).toBe(false);
    expect(await redeemSignInCode("nobody@example.com", code)).toMatchObject({ problem: "expired" });
  });

  it("with several emails, only the newest code works, so more emails never mean more chances per guess", async () => {
    const first = await ask("several@example.com");
    const second = await ask("several@example.com");
    expect(first.code === second.code || (await redeemSignInCode("several@example.com", first.code)).ok === false).toBe(true);
    expect((await redeemSignInCode("several@example.com", second.code)).ok).toBe(true);
    // The older email's link still works on its own (a link can't be guessed), until it is used or expires.
    expect((await redeemSignInLink(first.email, first.token)).ok).toBe(true);
  });

  it("an address gets at most 25 tries an hour, all its emails together, even when its old emails are gone", async () => {
    expect(MAX_CODE_TRIES_PER_EMAIL_PER_HOUR).toBe(25);
    const email = "target@example.com";
    // Five emails an hour (the per-address limit), five tries each.
    for (let i = 0; i < 5; i++) {
      const { code } = await ask(email, `203.0.113.${i + 1}`);
      for (let t = 0; t < MAX_CODE_TRIES; t++) {
        req.ip = `198.51.100.${10 * i + t}`;
        expect((await redeemSignInCode(email, other(code), { ip: req.ip })).ok).toBe(false);
      }
    }
    expect((await requestSignInLink(email)).ok).toBe(false);
    // Even if the rows go (the tidy-up after a sign-in elsewhere), the tries already made still count.
    await db.loginToken.deleteMany({ where: { email } });
    const fresh = await ask(email);
    expect(await redeemSignInCode(email, fresh.code, { ip: "192.0.2.99" })).toEqual({ ok: false, problem: "email", message: CODE_MESSAGES.email });
    // The link in that email still signs in.
    expect((await redeemSignInLink(email, fresh.token)).ok).toBe(true);
  });

  it("a network gets a limited number of code tries an hour, for every address together", async () => {
    setEnv({ SIGNIN_CODE_TRIES_PER_NETWORK_PER_HOUR: "5" });
    const ip = "203.0.113.77";
    const sent = [];
    for (let i = 0; i < 6; i++) {
      await makeUser(`fam${i}@example.com`);
      sent.push(await ask(`fam${i}@example.com`));
    }
    for (let i = 0; i < 5; i++) expect(await redeemSignInCode(sent[i].email, other(sent[i].code), { ip })).toMatchObject({ problem: "wrong" });
    // Over the network's limit, even the right code waits; another network is fine.
    expect(await redeemSignInCode(sent[5].email, sent[5].code, { ip })).toEqual({ ok: false, problem: "network", message: CODE_MESSAGES.network });
    expect((await redeemSignInCode(sent[5].email, sent[5].code, { ip: "198.51.100.200" })).ok).toBe(true);
    // The default: 30 tries a network an hour.
    setEnv({ SIGNIN_CODE_TRIES_PER_NETWORK_PER_HOUR: undefined });
    expect(getConfig().SIGNIN_CODE_TRIES_PER_NETWORK_PER_HOUR).toBe(30);
  });

  it("gives every problem its own message", () => {
    expect(new Set(Object.values(CODE_MESSAGES)).size).toBe(Object.keys(CODE_MESSAGES).length);
    // When codes are off or paused, the link is the way in.
    for (const p of ["locked", "paused", "email", "network"] as const) expect(CODE_MESSAGES[p]).toMatch(/tap the link/i);
    for (const m of Object.values(CODE_MESSAGES)) expect(m).not.toMatch(/[\u2013\u2014]/);
  });
});

/** A new IPv6 /64 network for each try: free to anyone holding a /48. */
let nextNet = 0;
const freshNet = () => `2001:db8:77:${(nextNet++).toString(16)}::1`;

/** Moves every code counter and sign-in email back by `ms`, as if that much time had passed. */
async function timePasses(ms: number) {
  const then = new Date(Date.now() - ms);
  await db.rateEvent.updateMany({ where: { kind: { startsWith: "signin.code" } }, data: { createdAt: then } });
  await db.loginToken.updateMany({ data: { createdAt: then } });
}

/**
 * `n` wrong guesses for this address, asking for a new email whenever its code's tries run out,
 * each guess from `ip` or else a new network. Returns the answers.
 */
async function guess(email: string, n: number, ip?: string) {
  const answers: Awaited<ReturnType<typeof redeemSignInCode>>[] = [];
  let code = "";
  for (let i = 0; i < n; i++) {
    if (i % MAX_CODE_TRIES === 0) code = (await ask(email, `203.0.113.${(i / MAX_CODE_TRIES) % 250 + 1}`)).code;
    answers.push(await redeemSignInCode(email, other(code), { ip: ip ?? freshNet() }));
  }
  return answers;
}

const compared = (answers: Awaited<ReturnType<typeof redeemSignInCode>>[]) => answers.filter((a) => !a.ok && (a.problem === "wrong" || a.problem === "tries")).length;
const triedOn = async (email: string) => (await db.loginToken.aggregate({ where: { email }, _sum: { codeTries: true } }))._sum.codeTries ?? 0;
const sentWith = (spy: { mock: { calls: unknown[][] } }, subject: string) => spy.mock.calls.filter(([m]) => (m as { subject: string }).subject === subject);

describe("guessing codes for many addresses, or for one over days", () => {
  it("the whole site gets SIGNIN_CODE_TRIES_PER_HOUR tries an hour, whatever the addresses and networks; past it codes pause, the admins hear once, and links still work", async () => {
    setEnv({ SIGNIN_CODE_TRIES_PER_HOUR: "20", ADMIN_EMAILS: ADMIN });
    const send = vi.spyOn(mail(), "send");
    // The attack: existing accounts, emails asked for with no bot check, a new /64 for every guess
    // (so no network ever reaches its limit) and 5 guesses an address (so none reaches its own).
    const sent = [];
    for (let i = 0; i < 12; i++) {
      await makeUser(`many${i}@example.com`);
      sent.push(await ask(`many${i}@example.com`, "192.0.2.1"));
    }
    const answers = [];
    for (const s of sent) for (let t = 0; t < MAX_CODE_TRIES; t++) answers.push(await redeemSignInCode(s.email, other(s.code), { ip: freshNet() }));
    // Of 60 guesses only 20 were ever compared with a code; the rest were told codes are paused.
    expect(compared(answers)).toBe(20);
    expect(answers.filter((a) => !a.ok && a.problem === "paused")).toHaveLength(40);
    expect((await db.loginToken.aggregate({ _sum: { codeTries: true } }))._sum.codeTries).toBe(20);
    expect(answers.at(-1)).toEqual({ ok: false, problem: "paused", message: CODE_MESSAGES.paused });
    // Even the right code waits, from a network that tried nothing.
    expect(await redeemSignInCode(sent[11].email, sent[11].code, { ip: freshNet() })).toMatchObject({ ok: false, problem: "paused" });
    // The admins heard once, however many guesses were refused.
    const alerts = sentWith(send, "[StoryStar] Sign-in codes are paused");
    expect(alerts).toHaveLength(1);
    expect((alerts[0][0] as { to: string; text: string }).to).toBe(ADMIN);
    expect((alerts[0][0] as { text: string }).text).toContain("20 sign-in codes were tried in the last hour across the whole site");
    expect((alerts[0][0] as { text: string }).text).toContain("Sign-in links still work.");
    // Links keep working while codes are paused.
    expect((await redeemSignInLink(sent[11].email, sent[11].token)).ok).toBe(true);
    // An hour on, codes work again.
    await db.rateEvent.updateMany({ where: { kind: "signin.code.all" }, data: { createdAt: new Date(Date.now() - HOUR - 60_000) } });
    expect((await redeemSignInCode(sent[10].email, sent[10].code, { ip: freshNet() })).ok).toBe(true);
    // The default: 100 an hour, a 1 in 10,000 chance an hour that any account is guessed.
    setEnv({ SIGNIN_CODE_TRIES_PER_HOUR: undefined });
    expect(getConfig().SIGNIN_CODE_TRIES_PER_HOUR).toBe(100);
  });

  it("an address gets at most 50 tries a day: the hourly limit starting over gives it no more", async () => {
    expect(MAX_CODE_TRIES_PER_EMAIL_PER_DAY).toBe(50);
    const email = "patient@example.com";
    const hour1 = await guess(email, MAX_CODE_TRIES_PER_EMAIL_PER_HOUR);
    expect(compared(hour1)).toBe(25);
    expect(await redeemSignInCode(email, "000000", { ip: freshNet() })).toMatchObject({ problem: "email" });
    await timePasses(HOUR + 60_000);
    const hour2 = await guess(email, MAX_CODE_TRIES_PER_EMAIL_PER_HOUR);
    expect(compared(hour2)).toBe(25);
    await timePasses(HOUR + 60_000);
    // The third hour: nothing more is compared, the right code included.
    const hour3 = await guess(email, 3);
    expect(compared(hour3)).toBe(0);
    expect(hour3[0]).toEqual({ ok: false, problem: "locked", message: CODE_MESSAGES.locked });
    const { code } = await ask(email);
    expect(await redeemSignInCode(email, code, { ip: freshNet() })).toMatchObject({ ok: false, problem: "locked" });
    expect(await triedOn(email)).toBe(50);
    // A day on, the address may be tried again.
    await timePasses(DAY + 60_000);
    expect((await redeemSignInCode(email, code, { ip: freshNet() })).ok).toBe(true);
  });

  it("an account's codes stay off after 50 tries since it last signed in, however long someone waits, until a link signs in; the owner is emailed and the admins hear", async () => {
    expect(MAX_CODE_TRIES_PER_ACCOUNT).toBe(50);
    setEnv({ ADMIN_EMAILS: ADMIN });
    const send = vi.spyOn(mail(), "send");
    const email = "valuable@example.com";
    const user = await makeUser(email);
    // A patient script on one IPv4 address: 25 guesses (under the network's 30), then a day's wait, then 25 more.
    const ip = "198.51.100.9";
    expect(compared(await guess(email, 25, ip))).toBe(25);
    await timePasses(DAY + 60_000);
    expect(sentWith(send, "Sign-in codes are off for your StoryStar account")).toHaveLength(0);
    expect(compared(await guess(email, 25, ip))).toBe(25);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).signinCodeTries).toBe(50);
    // The 50th wrong guess turned codes off: the owner hears, once, and so do the admins.
    const notices = sentWith(send, "Sign-in codes are off for your StoryStar account");
    expect(notices).toHaveLength(1);
    const notice = notices[0][0] as { to: string; text: string; html: string };
    expect(notice.to).toBe(email);
    expect(notice.text).toContain("None of them was right.");
    expect(notice.text).toContain("tap the link in it. Codes will work again after that.");
    expect(notice.text).toContain(NEVER_SHARE);
    expect(notice.html).toContain(">Sign-in codes are off for now</h1>");
    for (const part of [notice.text, notice.html]) expect(part).not.toMatch(/[\u2013\u2014]/);
    const adminAlerts = sentWith(send, "[StoryStar] Sign-in codes turned off for an account");
    expect(adminAlerts).toHaveLength(1);
    expect((adminAlerts[0][0] as { to: string; text: string }).text).toContain(`Sign-in codes for ${email} were turned off after 50 wrong tries`);
    // Waiting never helps: days on (the limit counters long gone), even the right code is refused.
    await timePasses(3 * DAY);
    await db.rateEvent.deleteMany({ where: { kind: { startsWith: "signin.code" } } });
    const a = await ask(email);
    expect(await redeemSignInCode(email, a.code, { ip: freshNet() })).toEqual({ ok: false, problem: "locked", message: CODE_MESSAGES.locked });
    // Refused before anything is counted: the code still has all its tries.
    expect((await db.loginToken.findUniqueOrThrow({ where: { tokenHash: hashToken(a.token) } })).codeTries).toBe(0);
    // The same words as an address's day limit, so neither says whether the address has an account.
    expect(CODE_MESSAGES.locked).toMatch(/Tap the link in your newest email to sign in/);
    // More guesses don't email the owner again.
    await guess(email, 5);
    expect(sentWith(send, "Sign-in codes are off for your StoryStar account")).toHaveLength(1);
    expect(sentWith(send, "[StoryStar] Sign-in codes turned off for an account")).toHaveLength(1);
    // The owner taps the link: codes work again straight away.
    const b = await ask(email);
    expect((await redeemSignInLink(email, b.token)).ok).toBe(true);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).signinCodeTries).toBe(0);
    const c = await ask(email);
    expect((await redeemSignInCode(email, c.code, { ip: freshNet() })).ok).toBe(true);
  });

  it("an account's count starts again at each sign-in, so a parent's typos never add up", async () => {
    const email = "typos@example.com";
    const user = await makeUser(email);
    const a = await ask(email);
    for (let i = 0; i < 3; i++) await redeemSignInCode(email, other(a.code));
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).signinCodeTries).toBe(3);
    expect((await redeemSignInCode(email, a.code)).ok).toBe(true);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).signinCodeTries).toBe(0);
  });

  it("tries sent at the same moment for one account still get only 50 between them", async () => {
    const email = "burst.account@example.com";
    const user = await makeUser(email);
    await db.user.update({ where: { id: user.id }, data: { signinCodeTries: MAX_CODE_TRIES_PER_ACCOUNT - 2 } });
    const { code } = await ask(email);
    const results = await Promise.all(Array.from({ length: 5 }, () => redeemSignInCode(email, other(code), { ip: freshNet() })));
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).signinCodeTries).toBe(MAX_CODE_TRIES_PER_ACCOUNT);
    // The two that were compared hear "wrong", or "tries" when all five had used up the code's own tries by then.
    expect(results.filter((r) => !r.ok && (r.problem === "wrong" || r.problem === "tries"))).toHaveLength(2);
    expect(results.filter((r) => !r.ok && r.problem === "locked")).toHaveLength(3);
  });

  it("an admin gets a code like anyone else, and it signs them in under the same limits", async () => {
    setEnv({ ADMIN_EMAILS: ADMIN });
    await makeUser(ADMIN);
    const r = await requestSignInLink(ADMIN, { ip: "192.0.2.1" });
    expect(r).toMatchObject({ ok: true, devLink: expect.any(String), devCode: expect.stringMatching(/^\d{6}$/) });
    const { code, message } = fromEmail(ADMIN);
    expect(message.subject).toBe("Your StoryStar sign-in link and code");
    expect(message.text).toContain(NEVER_SHARE);
    const row = await db.loginToken.findFirstOrThrow({ where: { email: ADMIN } });
    expect(row.codeHash).not.toBe(NO_CODE);
    // A wrong guess counts the same as for anyone.
    expect(await redeemSignInCode(ADMIN, other(code), { ip: freshNet() })).toEqual({ ok: false, problem: "wrong", message: wrongCodeMessage(4) });
    // The right code signs the admin in.
    expect((await redeemSignInCode(ADMIN, code, { ip: freshNet() })).ok).toBe(true);
    expect(await db.session.count()).toBe(1);
  });

  it("in production without STORAGE_SIGNING_SECRET the site still starts: codes are off, an error is logged once, and the link signs in", async () => {
    const prod = { NODE_ENV: "production", APP_URL: "https://storystar.test", STORAGE_DRIVER: "s3", S3_BUCKET: "b", S3_ACCESS_KEY_ID: "a", S3_SECRET_ACCESS_KEY: "s" };
    const before = Object.fromEntries(Object.keys(prod).map((k) => [k, process.env[k]]));
    const errors = vi.spyOn(log, "error");
    try {
      setEnv({ ...prod, STORAGE_SIGNING_SECRET: undefined });
      expect(getConfig().signinCodesOn).toBe(false);
      const r = await requestSignInLink("parent@example.com", { ip: "192.0.2.1" });
      expect(r).toMatchObject({ ok: true });
      expect(r.ok && r.devCode).toBeUndefined();
      const m = mail().lastTo("parent@example.com")!;
      expect(m.subject).toBe("Your StoryStar sign-in link");
      expect(m.text).not.toMatch(/^\d{3} \d{3}$/m);
      expect(m.text).not.toContain(NEVER_SHARE);
      expect(m.html).toContain(">Your sign-in link</h1>");
      const row = await db.loginToken.findFirstOrThrow({ where: { email: "parent@example.com" } });
      expect(row.codeHash).toBe(NO_CODE);
      // A code try is answered before anything is counted.
      expect(await redeemSignInCode("parent@example.com", "123456", { ip: freshNet() })).toEqual({ ok: false, problem: "paused", message: CODE_MESSAGES.paused });
      expect((await db.loginToken.findUniqueOrThrow({ where: { id: row.id } })).codeTries).toBe(0);
      // The sign-in page offers only the link.
      req.cookies.set(SIGNIN_EMAIL_COOKIE, { value: "parent@example.com" });
      const html = renderToStaticMarkup(await SignInPage({ searchParams: Promise.resolve({}) }));
      expect(html).toContain("We sent a sign-in link to <strong");
      expect(html).not.toContain('autoComplete="one-time-code"');
      // One error, however many emails and tries.
      expect(errors.mock.calls.filter(([msg]) => String(msg).startsWith("Sign-in codes are off"))).toHaveLength(1);
      // The link signs in.
      const token = new URL(/https?:\/\/\S+/.exec(m.text)![0]).searchParams.get("token")!;
      expect((await redeemSignInLink("parent@example.com", token)).ok).toBe(true);
      // With the secret set, codes are on again.
      setEnv({ STORAGE_SIGNING_SECRET: "a-real-secret-a-real-secret-a-real-secret" });
      expect(getConfig().signinCodesOn).toBe(true);
    } finally {
      setEnv(before);
    }
  });
});

describe("the accounts a code signs in", () => {
  beforeEach(() => setEnv({ NEW_ACCOUNT_APPROVAL: "true", ADMIN_EMAILS: ADMIN }));

  it("a new account waits for approval and the admins hear of it once, as with the link", async () => {
    const a = await ask("new.parent@example.com");
    const r = await redeemSignInCode(a.email, a.code, { ip: "192.0.2.40" });
    if (!r.ok) throw new Error(r.message);
    const user = await db.user.findUniqueOrThrow({ where: { id: r.userId } });
    expect(user.approval).toBe("pending");
    expect(isApproved(user)).toBe(false);
    expect(mail().lastTo(ADMIN)?.subject).toBe("[StoryStar] 1 new account to approve");
    expect(await db.signupEvent.count({ where: { userId: user.id } })).toBe(1);
    // Signing in again with a code: the same account, and no second admin email.
    const before = mail().lastTo(ADMIN);
    const b = await ask("new.parent@example.com");
    const again = await redeemSignInCode(b.email, b.code);
    expect(again.ok && again.userId).toBe(user.id);
    expect(mail().lastTo(ADMIN)).toBe(before);
  });

  it("a blocked account gets the same as with the link: signed in to the page that says it can't open", async () => {
    const blocked = await db.user.create({ data: { email: "blocked@example.com", approval: "rejected", ageConfirmedAt: new Date() } });
    const a = await ask("blocked@example.com");
    const byLink = await redeemSignInLink(a.email, a.token);
    const b = await ask("blocked@example.com");
    const byCode = await redeemSignInCode(b.email, b.code);
    for (const r of [byLink, byCode]) {
      if (!r.ok) throw new Error(r.message);
      expect(r.userId).toBe(blocked.id);
      const user = await userForSession(r.sessionToken);
      expect(user?.approval).toBe("rejected");
      expect(isApproved(user!)).toBe(false);
    }
  });

  it("a deleted account's placeholder address can never sign in with a code", async () => {
    const user = await db.user.create({ data: { email: deletedEmailFor("abc"), deletedAt: new Date() } });
    await db.loginToken.create({ data: { email: user.email, tokenHash: "x", codeHash: hashSignInCode(user.email, "123456"), expiresAt: new Date(Date.now() + 60_000) } });
    expect(await redeemSignInCode(user.email, "123456")).toMatchObject({ ok: false, problem: "expired" });
    expect(await db.session.count()).toBe(0);
  });
});

describe("the sign-in page's code box", () => {
  beforeEach(() => setEnv({ AUTH_MODE: "email" }));

  it("asking for an email remembers the address in a short-lived cookie for the sign-in pages only, never the page address", async () => {
    const state = await requestLinkAction(null, form({ email: "  Parent@Example.COM " }));
    expect(state).toMatchObject({ sent: true, email: "parent@example.com" });
    const cookie = req.cookies.get(SIGNIN_EMAIL_COOKIE)!;
    expect(cookie.value).toBe("parent@example.com");
    expect(cookie.options).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/signin", maxAge: LINK_MINUTES * 60 });
    // A failed request leaves no cookie.
    req.cookies.clear();
    expect((await requestLinkAction(null, form({ email: "not-an-email" }))).sent).toBeUndefined();
    expect(req.cookies.has(SIGNIN_EMAIL_COOKIE)).toBe(false);
  });

  it("the right code signs this browser in exactly as the link does: the same cookie, then the home page", async () => {
    await requestLinkAction(null, form({ email: "parent@example.com" }));
    const { code, token } = fromEmail("parent@example.com");
    expect(await thrown(() => verifyCodeAction(null, form({ code: `${code.slice(0, 3)} ${code.slice(3)}` })))).toEqual({ thrown: "redirect:/" });
    const byCode = req.cookies.get(SESSION_COOKIE)!;
    expect((await userForSession(byCode.value))?.email).toBe("parent@example.com");
    // The code box's cookie is gone once it has done its job.
    expect(req.cookies.has(SIGNIN_EMAIL_COOKIE)).toBe(false);
    expect(req.deleted).toContainEqual({ name: SIGNIN_EMAIL_COOKIE, path: "/signin" });

    // The link: the same cookie options and the same place to go (with no ?next=, the home page, which
    // sends waiting accounts to /pending and new ones to the age check; next has tests/signin-next.test.ts).
    req.cookies.clear();
    await requestLinkAction(null, form({ email: "other@example.com" }));
    const link = fromEmail("other@example.com");
    expect(await thrown(() => verifyLinkAction(form({ email: link.email, token: link.token })))).toEqual({ thrown: "redirect:/" });
    const byLink = req.cookies.get(SESSION_COOKIE)!;
    const strip = (o: Record<string, unknown> | undefined) => ({ ...o, expires: undefined });
    expect(strip(byCode.options)).toEqual(strip(byLink.options));
    expect(strip(byCode.options)).toEqual(strip(sessionCookieOptions(new Date())));
    expect(token).not.toBe(link.token);
  });

  it("a wrong, expired or over-tried code gets its message on the screen, and nothing is signed in", async () => {
    await requestLinkAction(null, form({ email: "parent@example.com" }));
    const { code } = fromEmail("parent@example.com");
    expect(await verifyCodeAction(null, form({ code: other(code) }))).toEqual({ problem: "wrong", message: wrongCodeMessage(4) });
    expect(await verifyCodeAction(null, form({ code: "12" }))).toEqual({ problem: "format", message: CODE_MESSAGES.format });
    expect(req.cookies.has(SESSION_COOKIE)).toBe(false);
    // No cookie (it ran out with the code, or this browser never asked): expired.
    req.cookies.delete(SIGNIN_EMAIL_COOKIE);
    expect(await verifyCodeAction(null, form({ code }))).toEqual({ problem: "expired", message: CODE_MESSAGES.expired });
    // The address comes from the cookie, never from the form.
    expect(await verifyCodeAction(null, form({ code, email: "parent@example.com" }))).toMatchObject({ problem: "expired" });
  });

  it("shows the code box with a clear label, a numeric one-time-code field and one persimmon Sign in button", () => {
    const html = renderToStaticMarkup(createElement(SignInForm, { pendingEmail: "parent@example.com" }));
    expect(html).toContain("We sent a sign-in link and a 6-digit code to <strong");
    expect(html).toContain(`>${emailInHtml("parent@example.com")}</strong>`);
    expect(html).toContain("6-digit code from the email");
    const input = /<input[^>]*name="code"[^>]*>/.exec(html)![0];
    expect(input).toContain('inputMode="numeric"');
    expect(input).toContain('autoComplete="one-time-code"');
    expect(input).toContain('maxLength="6"');
    expect(input).toContain('type="text"');
    expect(html.match(/ss-btn--primary/g)).toHaveLength(1);
    expect(html).toMatch(/class="ss-btn ss-btn--primary ss-btn--block"[^>]*>Sign in<\/button>/);
    expect(html).toContain("ask for a new one");
    expect(html).not.toMatch(/[\u2013\u2014]/);
    // With ?next= (tests/signin-next.test.ts) the code form carries it in a hidden field; without, there is none.
    expect(html).not.toContain('name="next"');
    expect(renderToStaticMarkup(createElement(SignInForm, { pendingEmail: "parent@example.com", next: "/credits" }))).toContain('<input type="hidden" name="next" value="/credits"/>');
    // The email address is never in a link or the page address.
    expect(html).not.toMatch(/href="[^"]*parent(%40|@)example\.com/);
  });

  it("opens on the code box after a reload while the code still works, and on the email form otherwise", async () => {
    const page = async () => renderToStaticMarkup(await SignInPage({ searchParams: Promise.resolve({}) }));
    expect(await page()).toContain("Email me a sign-in link");
    req.cookies.set(SIGNIN_EMAIL_COOKIE, { value: "parent@example.com" });
    const withCookie = await page();
    expect(withCookie).toContain('autoComplete="one-time-code"');
    expect(withCookie).toContain(`>${emailInHtml("parent@example.com")}</strong>`);
    expect(withCookie).not.toContain("Email me a sign-in link");
    // Something that isn't an address in the cookie is ignored.
    req.cookies.set(SIGNIN_EMAIL_COOKIE, { value: "<script>" });
    expect(await page()).toContain("Email me a sign-in link");
  });
});

function form(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}
