import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// The request the pages and actions see: its cookies, its network address and the path proxy.ts passed on.
const req = vi.hoisted(() => ({
  cookies: new Map<string, { value: string; options?: Record<string, unknown> }>(),
  ip: "198.51.100.7",
  path: null as string | null,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (req.cookies.has(name) ? { name, value: req.cookies.get(name)!.value } : undefined),
    set: (name: string, value: string, options?: Record<string, unknown>) => void req.cookies.set(name, { value, options }),
    delete: (arg: string | { name: string }) => void req.cookies.delete(typeof arg === "string" ? arg : arg.name),
  }),
  headers: async () => new Headers({ "x-forwarded-for": req.ip, ...(req.path !== null ? { "x-storystar-path": req.path } : {}) }),
}));
// Outside Next.js a redirect throws, as it does there, saying where it goes.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { getEmailProvider, resetProviders } from "@/lib/providers/registry";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { MAX_NEXT_LENGTH, NEXT_PATH_HEADER, safeNextPath, signInPathFor, withNext } from "@/lib/auth/next";
import { getCurrentUser, SESSION_COOKIE, SIGNIN_EMAIL_COOKIE, whereAfterSignIn } from "@/lib/auth";
import { redeemSignInLink, requestSignInLink } from "@/lib/auth/magicLink";
import { requireOnboardedUser } from "@/lib/session";
import { requestLinkAction, verifyCodeAction, verifyLinkAction } from "@/app/signin/actions";
import SignInPage from "@/app/signin/page";
import VerifyPage from "@/app/signin/verify/page";
import AccountPage from "@/app/account/page";
import { deleteAccountAction } from "@/app/account/actions";
import { proxy } from "@/proxy";
import { makeUser, resetDb } from "./helpers";

const ORDER = "/orders/ord_123?session_id=cs_test_a1B2c3";
const ADMIN = "owner@example.com";

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

function form(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

const thrown = async (fn: () => Promise<unknown>) => {
  try {
    return { returned: await fn() };
  } catch (err) {
    return { thrown: (err as Error).message };
  }
};

const mail = () => getEmailProvider() as MockEmailProvider;

/** The link and the code from the newest email to this address. */
function fromEmail(to: string) {
  const m = mail().lastTo(to)!;
  const url = new URL(/https?:\/\/\S+/.exec(m.text)![0]);
  const shown = /^(\d{3}) (\d{3})$/m.exec(m.text)!;
  return { url, email: url.searchParams.get("email")!, token: url.searchParams.get("token")!, code: shown[1] + shown[2] };
}

beforeEach(async () => {
  resetProviders({ email: new MockEmailProvider() });
  await resetDb();
  req.cookies.clear();
  req.path = null;
  setEnv({ AUTH_MODE: "email" });
});
afterEach(() => {
  setEnv({ AUTH_MODE: undefined, NEW_ACCOUNT_APPROVAL: undefined, ADMIN_EMAILS: undefined, PUBLIC_BASE_URL: undefined });
  resetProviders();
});

describe("the safe-path check for where sign-in lands", () => {
  it("refuses every way to another site, the sign-in pages and /api", () => {
    const refused: unknown[] = [
      "//evil.com",
      "//evil.com/orders/1",
      "/\\evil.com",
      "/\\/evil.com",
      "\\\\evil.com",
      "https://evil.com",
      "http://evil.com/orders",
      "HTTPS://evil.com",
      "evil.com",
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,hi",
      "/%2F%2Fevil.com",
      "/%2f%2fevil.com",
      "/%5Cevil.com",
      "/%5cevil.com",
      "/..//evil.com",
      "/./..//evil.com",
      "/\t/evil.com",
      "/\n/evil.com",
      "/books\r\nSet-Cookie: x=1",
      "/books%0d%0aSet-Cookie:x=1",
      "/books%00",
      "/books/%E0%A4%A",
      " /books",
      "/books with spaces",
      '/books"><script>',
      "/signin",
      "/signin?next=/books",
      "/signin/verify?email=a@example.com&token=x",
      "/SignIn",
      "/%73ignin",
      "/api",
      "/api/x",
      "/API/files/a.pdf",
      "/%61pi/x",
      "/" + "a".repeat(MAX_NEXT_LENGTH),
      "",
      undefined,
      null,
      42,
      ["/books"],
      { toString: () => "/books" },
    ];
    for (const v of refused) expect(safeNextPath(v), JSON.stringify(v) ?? String(v)).toBeNull();
  });

  it("keeps ordinary paths on this site with their query, and resolves dot segments", () => {
    const kept: [string, string][] = [
      ["/", "/"],
      ["/books/abc123", "/books/abc123"],
      [ORDER, ORDER],
      ["/credits?session_id=cs_test_1&x=2", "/credits?session_id=cs_test_1&x=2"],
      ["/books/new?child=abc&kind=pet", "/books/new?child=abc&kind=pet"],
      ["/children/abc/character#photos", "/children/abc/character#photos"],
      ["/family/photos", "/family/photos"],
      ["/a/../orders", "/orders"],
      // Only /api and /signin themselves, and what is under them, are refused.
      ["/apiary", "/apiary"],
      ["/signin-help", "/signin-help"],
      ["/" + "a".repeat(MAX_NEXT_LENGTH - 1), "/" + "a".repeat(MAX_NEXT_LENGTH - 1)],
    ];
    for (const [v, want] of kept) expect(safeNextPath(v), v).toBe(want);
  });

  it("builds the sign-in page's address with next only for a safe page other than the home page", () => {
    expect(signInPathFor(ORDER)).toBe(`/signin?next=${encodeURIComponent(ORDER)}`);
    expect(new URL(signInPathFor(ORDER), "http://x.invalid").searchParams.get("next")).toBe(ORDER);
    for (const v of ["/", "//evil.com", "/api/books", null, undefined]) expect(signInPathFor(v)).toBe("/signin");
    expect(withNext("/signin?error=Expired", "/credits")).toBe("/signin?error=Expired&next=%2Fcredits");
    expect(withNext("/signin?error=Expired", "https://evil.com")).toBe("/signin?error=Expired");
  });

  it("goes to next only for an approved account that has passed the age check", () => {
    setEnv({ ADMIN_EMAILS: ADMIN });
    const ok = { email: "parent@example.com", approval: "approved", ageConfirmedAt: new Date(), deletedAt: null };
    expect(whereAfterSignIn(ok, ORDER)).toBe(ORDER);
    expect(whereAfterSignIn(ok, "//evil.com")).toBe("/");
    expect(whereAfterSignIn(ok, undefined)).toBe("/");
    expect(whereAfterSignIn({ ...ok, ageConfirmedAt: null }, ORDER)).toBe("/");
    expect(whereAfterSignIn({ ...ok, approval: "pending" }, ORDER)).toBe("/");
    expect(whereAfterSignIn({ ...ok, approval: "rejected" }, ORDER)).toBe("/");
    expect(whereAfterSignIn({ ...ok, deletedAt: new Date() }, ORDER)).toBe("/");
    expect(whereAfterSignIn(null, ORDER)).toBe("/");
    // Admins may use the app whatever their approval says, as everywhere else.
    expect(whereAfterSignIn({ ...ok, email: ADMIN, approval: "pending" }, ORDER)).toBe(ORDER);
  });
});

describe("a page that needs an account, signed out", () => {
  it("proxy.ts passes on the path and query asked for, replacing any the browser sent", () => {
    const res = proxy(new NextRequest(`http://localhost:3000${ORDER}`, { headers: { [NEXT_PATH_HEADER]: "//evil.com" } }));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-override-headers")?.split(",")).toContain(NEXT_PATH_HEADER);
    expect(res.headers.get(`x-middleware-request-${NEXT_PATH_HEADER}`)).toBe(ORDER);
    // Never sent back to the browser.
    expect(res.headers.get(NEXT_PATH_HEADER)).toBeNull();
  });

  it("proxy.ts still answers 404 on the public host for anything but signed PDFs, the health check and webhooks", () => {
    setEnv({ PUBLIC_BASE_URL: "https://tunnel.example.com" });
    const on = (path: string, method = "GET") => proxy(new NextRequest(`https://tunnel.example.com${path}`, { method, headers: { host: "tunnel.example.com" } }));
    expect(on("/books/abc").status).toBe(404);
    expect(on("/signin").status).toBe(404);
    const pdf = on("/api/files/a.pdf");
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get(`x-middleware-request-${NEXT_PATH_HEADER}`)).toBe("/api/files/a.pdf");
    expect(on("/api/webhooks/payment", "POST").status).toBe(200);
    // The app's own host is untouched.
    expect(proxy(new NextRequest("http://localhost:3000/books/abc")).headers.get(`x-middleware-request-${NEXT_PATH_HEADER}`)).toBe("/books/abc");
  });

  it("sends the visitor to /signin?next=<the page>, or to plain /signin when the page isn't one to come back to", async () => {
    req.path = ORDER;
    expect(await thrown(() => getCurrentUser())).toEqual({ thrown: `redirect:/signin?next=${encodeURIComponent(ORDER)}` });
    expect(await thrown(() => requireOnboardedUser())).toEqual({ thrown: `redirect:/signin?next=${encodeURIComponent(ORDER)}` });
    for (const path of [null, "/", "//evil.com", "/api/books/1", "/signin"]) {
      req.path = path;
      expect(await thrown(() => getCurrentUser()), String(path)).toEqual({ thrown: "redirect:/signin" });
    }
  });

  it("the account page and its delete form send a signed-out visitor to sign in and back to the account page", async () => {
    req.path = "/account";
    expect(await thrown(() => AccountPage({ searchParams: Promise.resolve({}) }))).toEqual({ thrown: "redirect:/signin?next=%2Faccount" });
    expect(await thrown(() => deleteAccountAction(form({ confirmEmail: "parent@example.com" })))).toEqual({ thrown: "redirect:/signin?next=%2Faccount" });
  });

  it("an account waiting for approval still goes to /pending, whatever page it asked for", async () => {
    setEnv({ NEW_ACCOUNT_APPROVAL: "true" });
    await db.user.create({ data: { email: "waiting@example.com", approval: "pending", ageConfirmedAt: new Date() } });
    await requestSignInLink("waiting@example.com", { ip: "192.0.2.1" });
    const r = await redeemSignInLink("waiting@example.com", fromEmail("waiting@example.com").token);
    if (!r.ok) throw new Error(r.message);
    req.cookies.set(SESSION_COOKIE, { value: r.sessionToken });
    req.path = ORDER;
    expect(await thrown(() => getCurrentUser())).toEqual({ thrown: "redirect:/pending" });
  });
});

describe("signing in comes back to next", () => {
  it("the email form's next goes into the emailed link, and only when it is safe", async () => {
    await requestLinkAction(null, form({ email: "parent@example.com", next: ORDER }));
    const { url } = fromEmail("parent@example.com");
    expect(url.pathname).toBe("/signin/verify");
    expect(url.searchParams.get("next")).toBe(ORDER);
    // The html version has the same link.
    expect(mail().lastTo("parent@example.com")!.html).toContain(`next=${encodeURIComponent(ORDER)}`);
    for (const bad of ["//evil.com", "https://evil.com", "/api/x", "/signin"]) {
      await requestLinkAction(null, form({ email: "other@example.com", next: bad }));
      expect(fromEmail("other@example.com").url.searchParams.has("next"), bad).toBe(false);
    }
    await requestLinkAction(null, form({ email: "plain@example.com" }));
    expect(fromEmail("plain@example.com").url.searchParams.has("next")).toBe(false);
  });

  it("the code and the link each land on next for an approved account that has passed the age check", async () => {
    await makeUser("parent@example.com");
    await requestLinkAction(null, form({ email: "parent@example.com", next: ORDER }));
    expect(await thrown(() => verifyCodeAction(null, form({ code: fromEmail("parent@example.com").code, next: ORDER })))).toEqual({ thrown: `redirect:${ORDER}` });
    expect(req.cookies.has(SESSION_COOKIE)).toBe(true);
    expect(req.cookies.has(SIGNIN_EMAIL_COOKIE)).toBe(false);

    req.cookies.clear();
    await requestLinkAction(null, form({ email: "parent@example.com", next: ORDER }));
    const link = fromEmail("parent@example.com");
    expect(await thrown(() => verifyLinkAction(form({ email: link.email, token: link.token, next: link.url.searchParams.get("next")! })))).toEqual({ thrown: `redirect:${ORDER}` });
    expect(req.cookies.has(SESSION_COOKIE)).toBe(true);
  });

  it("an unsafe next lands on the home page instead, by code and by link", async () => {
    const bads = ["//evil.com", "/\\evil.com", "https://evil.com", "/%2F%2Fevil.com", "javascript:alert(1)", "/signin", "/api/x", "/" + "a".repeat(600)];
    for (const [i, bad] of bads.entries()) {
      // An address each, so no address asks for more than its emails an hour.
      const email = `parent${i}@example.com`;
      await makeUser(email);
      req.cookies.clear();
      await requestLinkAction(null, form({ email }));
      expect(await thrown(() => verifyCodeAction(null, form({ code: fromEmail(email).code, next: bad }))), bad).toEqual({ thrown: "redirect:/" });
      await requestLinkAction(null, form({ email }));
      const link = fromEmail(email);
      expect(await thrown(() => verifyLinkAction(form({ email: link.email, token: link.token, next: bad }))), bad).toEqual({ thrown: "redirect:/" });
    }
  });

  it("never skips the gates: a new account goes to the age check and a waiting or blocked one to /pending, through the home page", async () => {
    setEnv({ NEW_ACCOUNT_APPROVAL: "true", ADMIN_EMAILS: ADMIN });
    // Brand new: the home page sends it on to the age check (and, here, to /pending).
    await requestLinkAction(null, form({ email: "new@example.com", next: ORDER }));
    expect(await thrown(() => verifyCodeAction(null, form({ code: fromEmail("new@example.com").code, next: ORDER })))).toEqual({ thrown: "redirect:/" });
    // Approved but hasn't confirmed the age check yet.
    await db.user.create({ data: { email: "young@example.com", approval: "approved" } });
    await requestLinkAction(null, form({ email: "young@example.com", next: ORDER }));
    const young = fromEmail("young@example.com");
    expect(await thrown(() => verifyLinkAction(form({ email: young.email, token: young.token, next: ORDER })))).toEqual({ thrown: "redirect:/" });
    // Waiting and blocked accounts, age check done.
    for (const approval of ["pending", "rejected"]) {
      const email = `${approval}@example.com`;
      await db.user.create({ data: { email, approval, ageConfirmedAt: new Date() } });
      await requestLinkAction(null, form({ email, next: ORDER }));
      expect(await thrown(() => verifyCodeAction(null, form({ code: fromEmail(email).code, next: ORDER }))), approval).toEqual({ thrown: "redirect:/" });
      await requestLinkAction(null, form({ email, next: ORDER }));
      const link = fromEmail(email);
      expect(await thrown(() => verifyLinkAction(form({ email: link.email, token: link.token, next: ORDER }))), approval).toEqual({ thrown: "redirect:/" });
    }
  });

  it("a coupon's link saves the coupon on the account, also for a new one that never gets back to its page", async () => {
    setEnv({ NEW_ACCOUNT_APPROVAL: "true", ADMIN_EMAILS: ADMIN });
    await db.coupon.deleteMany();
    const coupon = await db.coupon.create({ data: { code: "STAR7KQ4M2XP", note: "Aunt Rose", kind: "book", shipping: true, maxUses: 3 } });
    const saved = async (email: string) => (await db.user.findUniqueOrThrow({ where: { email } })).savedCouponId;
    const next = "/coupon/STAR-7KQ4-M2XP";
    await db.user.create({ data: { email: "rose@example.com", approval: "approved", ageConfirmedAt: new Date() } });
    for (const [email, to] of [["friend@example.com", "/"], ["rose@example.com", next]]) {
      await requestLinkAction(null, form({ email, next }));
      expect(await thrown(() => verifyCodeAction(null, form({ code: fromEmail(email).code, next })))).toEqual({ thrown: `redirect:${to}` });
      expect(await saved(email)).toBe(coupon.id);
    }
    // One that isn't there doesn't stand in the way of signing in.
    await requestLinkAction(null, form({ email: "june@example.com", next: "/coupon/STAR-ABCD-EFG9" }));
    expect((await thrown(() => verifyCodeAction(null, form({ code: fromEmail("june@example.com").code, next: "/coupon/STAR-ABCD-EFG9" }))))).toEqual({ thrown: "redirect:/" });
    expect(await saved("june@example.com")).toBeNull();
    await db.coupon.deleteMany();
  });

  it("a used-up link goes back to the sign-in page with next kept", async () => {
    await makeUser("parent@example.com");
    await requestLinkAction(null, form({ email: "parent@example.com", next: ORDER }));
    const link = fromEmail("parent@example.com");
    await redeemSignInLink(link.email, link.token);
    const r = await thrown(() => verifyLinkAction(form({ email: link.email, token: link.token, next: ORDER })));
    const to = new URL(String(r.thrown).replace(/^redirect:/, ""), "http://x.invalid");
    expect(to.pathname).toBe("/signin");
    expect(to.searchParams.get("error")).toMatch(/expired or was already used/);
    expect(to.searchParams.get("next")).toBe(ORDER);
    // And without a safe next, none is added.
    const again = await thrown(() => verifyLinkAction(form({ email: link.email, token: link.token, next: "//evil.com" })));
    expect(String(again.thrown)).not.toContain("next=");
  });
});

describe("the sign-in pages keep next", () => {
  const signIn = async (sp: Record<string, string>) => renderToStaticMarkup(await SignInPage({ searchParams: Promise.resolve(sp) }));
  const hidden = (html: string) => [...html.matchAll(/<input type="hidden" name="next" value="([^"]*)"\/>/g)].map((m) => m[1].replaceAll("&amp;", "&"));

  it("the email form and, after a reload, the code form carry next in a hidden field", async () => {
    expect(hidden(await signIn({ next: ORDER }))).toEqual([ORDER]);
    // The code box (this browser asked for an email): its form has it too.
    req.cookies.set(SIGNIN_EMAIL_COOKIE, { value: "parent@example.com" });
    const code = await signIn({ next: ORDER });
    expect(code).toContain('autoComplete="one-time-code"');
    expect(hidden(code)).toEqual([ORDER]);
  });

  it("drops a next that isn't safe, and adds none for the home page", async () => {
    for (const bad of ["//evil.com", "https://evil.com", "/api/x", "/signin", "/"]) expect(hidden(await signIn({ next: bad })), bad).toEqual([]);
    expect(hidden(await signIn({}))).toEqual([]);
  });

  it("someone already signed in goes straight to next, or the home page for an account the gates hold", async () => {
    await makeUser("parent@example.com");
    await requestSignInLink("parent@example.com", { ip: "192.0.2.1" });
    const r = await redeemSignInLink("parent@example.com", fromEmail("parent@example.com").token);
    if (!r.ok) throw new Error(r.message);
    req.cookies.set(SESSION_COOKIE, { value: r.sessionToken });
    expect(await thrown(() => signIn({ next: ORDER }))).toEqual({ thrown: `redirect:${ORDER}` });
    expect(await thrown(() => signIn({ next: "//evil.com" }))).toEqual({ thrown: "redirect:/" });
    await db.user.update({ where: { id: r.userId }, data: { ageConfirmedAt: null } });
    expect(await thrown(() => signIn({ next: ORDER }))).toEqual({ thrown: "redirect:/" });
  });

  it("the emailed link's page passes next on to its Sign in button", async () => {
    const verify = async (sp: Record<string, string>) => renderToStaticMarkup(await VerifyPage({ searchParams: Promise.resolve(sp) }));
    expect(hidden(await verify({ email: "parent@example.com", token: "t", next: ORDER }))).toEqual([ORDER]);
    expect(hidden(await verify({ email: "parent@example.com", token: "t", next: "//evil.com" }))).toEqual([]);
    expect(hidden(await verify({ email: "parent@example.com", token: "t" }))).toEqual([]);
    // A link with no email or token: the sign-in page, keeping next.
    expect(await thrown(() => verify({ next: ORDER }))).toEqual({ thrown: `redirect:/signin?next=${encodeURIComponent(ORDER)}` });
  });
});
