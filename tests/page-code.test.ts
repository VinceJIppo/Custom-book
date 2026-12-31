import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import vm from "node:vm";
import { gunzipSync } from "node:zlib";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { NextRequest } from "next/server";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER } from "next/constants";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { resetConfigCache } from "@/lib/config";
import { makeUser, resetDb } from "./helpers";

// The page and the report route read the signed-in person; here it's whoever the test says.
const session = vi.hoisted(() => ({ user: null as User | null }));
const started = vi.hoisted(() => ({ yes: false }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => session.user, getOptionalUser: async () => session.user, authMode: () => "email" }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), usePathname: () => "/" }));
vi.mock("@/components/useReady", () => ({ useReady: () => started.yes }));

import nextConfig, { deploymentIdFor } from "@/next.config";
import { sendPagesUnchanged } from "@/lib/noTransform";
import { EmailText } from "@/components/EmailText";
import { ContactEmail } from "@/components/ContactEmail";
import { SiteHeader } from "@/components/brand/SiteHeader";
import { CODE_GUARD_SCRIPT } from "@/components/brand/codeGuard";
import { CODE_ERRORS_KEY, CODE_RAN_KEY } from "@/components/brand/codeKeys";
import { caughtError, errorLine, markCause, markWords, packDetails, tidyError, unpackDetails } from "@/components/brand/codeReport";
import { reportsSaved } from "@/lib/siteHealth/reports";
import AdminHealth from "@/app/admin/health/page";
import { POST } from "@/app/api/client-report/route";
import { metadata } from "@/app/layout";

const BUILD = "abc1234aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const EMAIL = "robin.parent+books@mail.example.com";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  started.yes = false;
});

describe("the deploy's id (next.config.ts)", () => {
  const forget = () => delete (globalThis as { __storystarBuildIdChecked?: boolean }).__storystarBuildIdChecked;
  beforeEach(forget);
  afterEach(forget);

  it("goes into the build, and the website runs with the one it was built with", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(deploymentIdFor(PHASE_PRODUCTION_BUILD, "commit1", () => "older")).toBe("commit1");
    expect(deploymentIdFor(PHASE_DEVELOPMENT_SERVER, undefined, () => "older")).toBeUndefined();
    expect(deploymentIdFor(PHASE_PRODUCTION_SERVER, "commit1", () => "commit1")).toBe("commit1");
    // Your own computer: no id anywhere.
    expect(deploymentIdFor(PHASE_PRODUCTION_SERVER, undefined, () => undefined)).toBeUndefined();
    expect(error).not.toHaveBeenCalled();
  });

  it("never runs with an id the build doesn't have (pages would wait for ever for code they have), and says so once", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(deploymentIdFor(PHASE_PRODUCTION_SERVER, "commit1", () => undefined)).toBeUndefined();
    expect(deploymentIdFor(PHASE_PRODUCTION_SERVER, "commit1", () => undefined)).toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).toContain("ARG RENDER_GIT_COMMIT");
    expect(deploymentIdFor(PHASE_PRODUCTION_SERVER, "commit2", () => "commit1")).toBe("commit1");
    // And it is what the config itself uses.
    expect(nextConfig(PHASE_PRODUCTION_SERVER).deploymentId).toBe(deploymentIdFor(PHASE_PRODUCTION_SERVER));
  });

  it("the Dockerfile hands the commit to the build, before it builds", () => {
    const lines = fs.readFileSync("Dockerfile", "utf8").split("\n");
    const arg = lines.indexOf("ARG RENDER_GIT_COMMIT");
    expect(arg).toBeGreaterThan(0);
    expect(arg).toBeLessThan(lines.indexOf("RUN npm run build:production"));
    expect(lines.filter((l) => l.startsWith("FROM "))).toHaveLength(1);
  });
});

describe("pages go out unchanged (lib/noTransform.ts)", () => {
  /** A server like Next's: its own compression first, then the page. */
  async function answer(headers: Record<string, string>, body = "<p>page</p>".repeat(500)) {
    class Response extends http.ServerResponse {}
    // On a class of its own, so the test leaves Node's own alone. Twice, as a module loaded twice would.
    sendPagesUnchanged(Response as unknown as Parameters<typeof sendPagesUnchanged>[0]);
    sendPagesUnchanged(Response as unknown as Parameters<typeof sendPagesUnchanged>[0]);
    const compress = createRequire(import.meta.url)("next/dist/compiled/compression")();
    const server = http.createServer({ ServerResponse: Response as unknown as typeof http.ServerResponse }, (req, res) => {
      compress(req, res, () => {});
      for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
      res.end(body);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      return await new Promise<{ headers: http.IncomingHttpHeaders; body: string; bytes: number }>((resolve, reject) => {
        http
          .get({ port: (server.address() as AddressInfo).port, host: "127.0.0.1", headers: { "accept-encoding": "gzip" }, agent: false }, (res) => {
            const parts: Buffer[] = [];
            res.on("data", (d: Buffer) => parts.push(d));
            res.on("end", () => {
              const raw = Buffer.concat(parts);
              resolve({ headers: res.headers, bytes: raw.length, body: (res.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw).toString() });
            });
          })
          .on("error", reject);
      });
    } finally {
      server.close();
    }
  }

  it("adds no-transform after what Next.js says, and the page still goes out compressed", async () => {
    const page = await answer({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-cache, no-store, max-age=0, must-revalidate" });
    expect(page.headers["cache-control"]).toBe("private, no-cache, no-store, max-age=0, must-revalidate, no-transform");
    expect(page.headers["content-encoding"]).toBe("gzip");
    expect(page.bytes).toBeLessThan(500);
    expect(page.body).toBe("<p>page</p>".repeat(500));
    expect((await answer({ "Content-Type": "text/html", "Cache-Control": "s-maxage=31536000" })).headers["cache-control"]).toBe("s-maxage=31536000, no-transform");
    expect((await answer({ "Content-Type": "text/html" })).headers["cache-control"]).toBe("no-transform");
    expect((await answer({ "Content-Type": "text/html", "Cache-Control": "no-store, no-transform" })).headers["cache-control"]).toBe("no-store, no-transform");
  });

  it("leaves code files, pictures, answers and page data alone", async () => {
    for (const type of ["application/javascript; charset=UTF-8", "image/svg+xml", "application/json", "text/x-component", "text/plain"]) {
      expect((await answer({ "Content-Type": type, "Cache-Control": "public, max-age=31536000, immutable" })).headers["cache-control"], type).toBe("public, max-age=31536000, immutable");
    }
    expect((await answer({ "Content-Type": "application/json" })).headers["cache-control"]).toBeUndefined();
  });

  it("is started with the website", () => {
    expect(fs.readFileSync("instrumentation.ts", "utf8")).toContain("sendPagesUnchanged();");
  });

  it("asks iPhones not to turn words into links before the page's code starts", () => {
    expect(metadata.formatDetection).toEqual({ telephone: false, date: false, address: false, email: false });
  });
});

describe("an email address on a page (components/EmailText.tsx)", () => {
  /** The pieces of text a browser would show, one by one. */
  const texts = (html: string) => html.split(/<[^>]*>/).filter(Boolean);

  it("is sent with no text in it that is a whole address, and reads the same", () => {
    const html = renderToStaticMarkup(createElement("p", null, createElement(EmailText, { email: EMAIL })));
    expect(texts(html).every((t) => !/\S@|@\S/.test(t))).toBe(true);
    expect(texts(html).join("")).toBe(EMAIL);
    // Not an address at all (a deleted account's stand-in): as it is.
    expect(renderToStaticMarkup(createElement(EmailText, { email: "deleted" }))).toBe("deleted");
    // Once the page's code runs it is one piece of text.
    started.yes = true;
    expect(renderToStaticMarkup(createElement("p", null, createElement(EmailText, { email: EMAIL })))).toBe(`<p>${EMAIL}</p>`);
  });

  it("the header and the contact link use it", () => {
    const header = renderToStaticMarkup(createElement(SiteHeader, { links: [], signOut: async () => {}, email: EMAIL, showCta: false }));
    expect(texts(header).some((t) => t.includes(EMAIL))).toBe(false);
    expect(texts(header).join("")).toContain(EMAIL);
    const link = renderToStaticMarkup(createElement(ContactEmail, { email: EMAIL }));
    expect(link).toContain(`href="mailto:${EMAIL}"`);
    expect(texts(link).join("")).toBe(EMAIL);
    expect(texts(link)).not.toContain(EMAIL);
  });
});

/** Runs the page's guard in a stand-in for the browser. `advance` moves its clock on. */
function guardPage(opts: { scripts?: Array<{ src?: string; text?: string }>; html?: { id?: string; theme?: string; lang?: string }; found?: string[]; resources?: string[]; path?: string } = {}) {
  const ORIGIN = "https://storystar.test";
  let now = 1_734_170_000_000;
  let timers: Array<{ at: number; fn: () => void }> = [];
  const listeners: Record<string, Array<(e: unknown) => void>> = {};
  const sent: Array<Record<string, unknown> & { errors: Array<{ what: string; at: string }>; marks: string[] }> = [];
  const sizes: number[] = [];
  const attrs: Record<string, string> = { "data-theme": opts.html?.theme ?? "daytime" };
  const root = { id: opts.html?.id ?? "", lang: opts.html?.lang ?? "en", getAttribute: (n: string) => attrs[n] ?? null, setAttribute: (n: string, v: string) => void (attrs[n] = v) };
  if (opts.html?.theme === "") delete attrs["data-theme"];
  const scripts = (opts.scripts ?? []).map((s) => ({ src: s.src ? ORIGIN + s.src : "", noModule: false, textContent: s.text ?? "", getAttribute: () => s.src ?? null }));
  const on = (type: string, fn: (e: unknown) => void) => void (listeners[type] ??= []).push(fn);
  const window: Record<string, unknown> = { addEventListener: on };
  const document = {
    documentElement: root,
    body: {},
    hidden: false,
    readyState: "complete",
    addEventListener: on,
    getElementById: () => null,
    querySelector: (q: string) => (opts.found?.includes(q) ? {} : null),
    querySelectorAll: (q: string) => (q === "script[src]" ? scripts.filter((s) => s.src) : scripts),
  };
  vm.runInNewContext(CODE_GUARD_SCRIPT, {
    window,
    document,
    location: { origin: ORIGIN, pathname: opts.path ?? "/people/new", reload: () => {} },
    navigator: { sendBeacon: (_url: string, b: { parts: string[] }) => (sizes.push(b.parts[0].length), sent.push(JSON.parse(b.parts[0])), true), userAgent: "Mozilla/5.0 " + "x".repeat(300), connection: { effectiveType: "4g" } },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    performance: { getEntriesByName: () => [{}], getEntriesByType: (t: string) => (t === "navigation" ? [{ type: "navigate" }] : (opts.resources ?? []).map((name) => ({ name: ORIGIN + name }))) },
    Blob: class {
      constructor(public parts: string[]) {}
    },
    Date: { now: () => now },
    setTimeout: (fn: () => void, ms: number) => void timers.push({ at: now + ms, fn }),
  });
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers = timers.filter((t) => t !== next);
      now = Math.max(now, next.at);
      next.fn();
    }
    now = end;
  };
  const fire = (type: string, e: unknown = {}) => (listeners[type] ?? []).forEach((fn) => fn(e));
  return { sent, sizes, attrs, window, advance, fire, ORIGIN };
}

const DEAD = [
  { src: "/_next/static/chunks/main.js" },
  { src: `/_next/static/chunks/3pgigcbl50bqy.js?dpl=${BUILD}` },
  { src: `/_next/static/chunks/both.js?dpl=${BUILD}` },
  { src: "/_next/static/chunks/both.js" },
  { text: String.raw`self.__next_f.push([1,"3:I[1,[\"/_next/static/chunks/3pgigcbl50bqy.js\",\"/_next/static/chunks/both.js\",\"/_next/static/chunks/main.js\"],\"default\"]"])` },
];

describe("a form pressed before the page's code runs", () => {
  const press = (form: Record<string, string>, stopped = false) => {
    const g = guardPage();
    const e = { target: { getAttribute: (n: string) => form[n] ?? null }, defaultPrevented: stopped, preventDefault: vi.fn() };
    g.fire("submit", e);
    return e.preventDefault.mock.calls.length > 0;
  };

  it("is held, so what was typed never goes into the page's address", () => expect(press({})).toBe(true));

  it("is left alone when the form can be sent without code, or its code has it already", () => {
    expect(press({ action: "", method: "POST" })).toBe(false);
    expect(press({ action: "/admin/users" })).toBe(false);
    expect(press({ method: "post" })).toBe(false);
    expect(press({}, true)).toBe(false);
  });
});

describe("what the page's guard reports (components/brand/codeGuard.ts)", () => {
  it("the December 2026 failure: no error, every file there, and the mark that names it", () => {
    const g = guardPage({ scripts: DEAD });
    g.window.next = {};
    g.fire("load");
    g.advance(9000);
    expect(g.attrs["data-code"]).toBe("stuck");
    expect(g.sent).toHaveLength(1);
    expect(g.sent[0]).toMatchObject({ kind: "stuck", why: "not-running", pending: [], failed: [], path: "/people/new", pageBuild: BUILD, errors: [] });
    expect(g.sent[0].marks).toEqual(["start:next", "page-data:1", "mixed:1:3pgigcbl50bqy.js"]);
    expect(markCause(g.sent[0].marks)).toContain("RENDER_GIT_COMMIT");
  });

  it("a page whose files all have one address has no such mark", () => {
    const g = guardPage({ scripts: [{ src: `/_next/static/chunks/a.js?dpl=${BUILD}` }, { text: String.raw`self.__next_f.push([1,"3:I[1,[\"/_next/static/chunks/a.js?dpl=${BUILD}\"],\"default\"]"])` }] });
    g.fire("load");
    g.advance(9000);
    expect(g.sent[0].marks).toEqual(["start:none", "page-data:1"]);
  });

  it("keeps the first 3 errors and failed promises, with where they happened and nothing personal", () => {
    const g = guardPage({ scripts: DEAD });
    const file = `${g.ORIGIN}/_next/static/chunks/3pgigcbl50bqy.js?dpl=${BUILD}`;
    g.fire("error", { target: g.window, message: `Uncaught TypeError: no "Robin" for ${EMAIL} at ${g.ORIGIN}/signin?token=secret now ${"y".repeat(200)}`, filename: file, lineno: 1, colno: 2345 });
    g.fire("error", { target: g.window, message: `Uncaught TypeError: no "Robin" for ${EMAIL} at ${g.ORIGIN}/signin?token=secret now ${"y".repeat(200)}`, filename: file, lineno: 1, colno: 2345 });
    g.fire("unhandledrejection", { reason: { name: "ChunkLoadError", message: "Failed to load chunk", stack: `ChunkLoadError: x\n    at a (${file}:1:77)` } });
    // A script in the page itself, and a picture that didn't load (not an error of the code).
    g.fire("error", { target: { tagName: "IMG", src: `${g.ORIGIN}/a.png` } });
    g.fire("error", { target: g.window, message: "Script error.", filename: `${g.ORIGIN}/people/new`, lineno: 3 });
    g.fire("error", { target: g.window, message: "A fourth", filename: "", lineno: 0 });
    g.fire("load");
    g.advance(9000);
    const [r] = g.sent;
    expect(r.errors).toHaveLength(3);
    expect(r.errors[0].at).toBe("3pgigcbl50bqy.js:1:2345");
    expect(r.errors[0].what).toMatch(/^Uncaught TypeError: no \[text\] for \[email\] at https:\/\/storystar\.test\/signin now y+$/);
    expect(r.errors[0].what).toHaveLength(120);
    expect(r.errors[1]).toEqual({ what: "Promise: ChunkLoadError: Failed to load chunk", at: "3pgigcbl50bqy.js:1:77" });
    expect(r.errors[2]).toEqual({ what: "Script error.", at: "page:3" });
    expect(JSON.stringify(r)).not.toMatch(/robin|secret|\?/i);
  });

  it("takes out all of a quoted text, even one with quotes of its own", () => {
    // What the browser itself says about broken JSON: it quotes the JSON, and the child's name in it.
    let said = "";
    try {
      JSON.parse('{"n":"Robin","a":x}');
    } catch (err) {
      said = String(err);
    }
    expect(said).toContain("Robin");
    const g = guardPage({ scripts: DEAD });
    const texts = [said, 'Error: "Robin" and "Ava" left', 'Error: cut off in the middle of "Robin", "Av', "Error: nothing quoted"];
    for (const message of texts.slice(0, 3)) g.fire("error", { target: g.window, message, filename: "", lineno: 0 });
    g.fire("load");
    g.advance(9000);
    const clean = ["SyntaxError: Unexpected token 'x', [text] is not valid JSON", "Error: [text] left", "Error: cut off in the middle of [text]", "Error: nothing quoted"];
    expect(g.sent[0].errors.map((e) => e.what)).toEqual(clean.slice(0, 3));
    // The server cleans it the same way, once more.
    expect(texts.map((t) => tidyError(t))).toEqual(clean);
    expect(clean.map((t) => tidyError(t))).toEqual(clean);
  });

  it("says when Next.js's own error page had taken over, and counts it as a page that couldn't load", () => {
    const g = guardPage({ html: { id: "__next_error__", theme: "", lang: "" } });
    g.window[CODE_RAN_KEY] = true;
    // An error page hands over the error React kept to itself (app/global-error.tsx).
    (g.window[CODE_ERRORS_KEY] as unknown[]).unshift({ what: "Error: broken", at: "a.js:1:1" });
    g.fire("load");
    g.advance(9000);
    expect(g.sent.map((r) => r.kind)).toEqual(["stuck", "error"]);
    expect(g.sent[0].marks).toEqual(["start:none", "next-error", "ran-before", "no-theme", "no-lang", "page-data:0"]);
    expect(g.sent[0].errors).toEqual([{ what: "Error: broken", at: "a.js:1:1" }]);
    expect(g.sent[1]).toEqual({ kind: "error", digest: "", path: "/people/new", pageBuild: "" });
  });

  it("says when Cloudflare changed the page, even once its script has taken itself away", () => {
    const g = guardPage({ found: ['.__cf_email__,a[href*="/cdn-cgi/l/email-protection"]', 'script[type$="-text/javascript"],script[src*="rocket-loader"]'], resources: ["/cdn-cgi/scripts/5c5dd728/cloudflare-static/email-decode.min.js", "/_next/static/chunks/main.js"] });
    g.fire("load");
    g.advance(9000);
    expect(g.sent[0].marks).toEqual(["start:none", "cf:email", "cf:rocket", "cf:script:email-decode.min.js", "page-data:0"]);
  });

  it("sends nothing from a page that works, whatever errors it had", () => {
    const g = guardPage({ scripts: DEAD });
    g.fire("error", { target: g.window, message: "x", filename: "", lineno: 0 });
    g.attrs["data-code"] = "ready";
    g.fire("load");
    g.advance(200_000);
    expect(g.sent).toEqual([]);
  });

  it("never grows past what the server takes (4000 bytes), at its very biggest", () => {
    const long = "/_next/static/chunks/" + "n".repeat(150);
    const g = guardPage({ path: "/" + "p".repeat(300), html: { theme: "", lang: "" }, scripts: [...Array.from({ length: 12 }, (_, i) => ({ src: `${long}${i}.js?dpl=${"b".repeat(64)}` })), { text: String.raw`__next_f \"${long}1.js\"` }], found: ['.__cf_email__,a[href*="/cdn-cgi/l/email-protection"]', 'script[type$="-text/javascript"],script[src*="rocket-loader"]', "[data-testid=global-error]", "[data-testid^=error-]"], resources: [1, 2, 3].map((n) => `/cdn-cgi/${n}${"c".repeat(80)}`) });
    g.window[CODE_RAN_KEY] = true;
    for (let i = 0; i < 3; i++) g.fire("error", { target: g.window, message: `${i}${"\\é\"".repeat(100)}`, filename: `https://elsewhere.example/${"f".repeat(90)}`, lineno: 123456, colno: 123456 });
    g.fire("load");
    g.advance(9000);
    // Room left for 10 code files still on their way and 10 that failed, at 80 characters each.
    expect(Math.max(...g.sizes)).toBeLessThan(4000 - 20 * 83);
    expect(g.sent[0].marks.length).toBeLessThanOrEqual(20);
    expect(g.sent[0].marks.every((m) => /^[\w.:~-]{1,80}$/.test(m))).toBe(true);
  });
});

describe("the reasons on the server (app/api/client-report, components/brand/codeReport.ts)", () => {
  let clock = Date.now();
  beforeEach(async () => {
    await resetDb();
    session.user = null;
    process.env.RENDER_GIT_COMMIT = BUILD;
    // Each test in a fresh minute of the route's rate limit.
    clock += 61_000;
    vi.useFakeTimers({ toFake: ["Date"], now: clock });
  });
  afterEach(() => {
    vi.useRealTimers();
    delete process.env.RENDER_GIT_COMMIT;
    delete process.env.ADMIN_EMAILS;
    resetConfigCache();
  });
  const post = async (body: unknown) => {
    const res = await POST(new NextRequest("http://localhost/api/client-report", { method: "POST", body: JSON.stringify(body) }));
    await reportsSaved();
    return res.status;
  };
  const sample = { kind: "stuck", why: "not-running", path: "/people/new", ms: 9000, hiddenMs: 0, readyState: "complete", pending: [], failed: ["/_next/static/chunks/app.js"], nav: "navigate", conn: "4g", pageBuild: BUILD, ua: "Mozilla/5.0 (iPhone) Safari/604.1" };

  it("logs them with both builds, cleans them again, and shows them on Site health", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    const errors = [{ what: `TypeError: no "Robin" for ${EMAIL} at /signin?token=secret ${"z".repeat(300)}`, at: "3pgigcbl50bqy.js:1:2345" }];
    expect(await post({ ...sample, errors, marks: ["start:react", "page-data:3", "mixed:4:3pgigcbl50bqy.js", "from:a:newer:build"] })).toBe(204);
    const said = warn.mock.calls.find(([m]) => m === "A page's code didn't start in the browser")![1] as { errors: string[] };
    expect(said).toMatchObject({ why: "not-running", marks: ["start:react", "page-data:3", "mixed:4:3pgigcbl50bqy.js", "from:a:newer:build"], pageBuild: BUILD, serverBuild: BUILD });
    expect(said.errors[0]).toMatch(/^TypeError: no \[text\] for \[email\] at \/signin z+ \(3pgigcbl50bqy\.js:1:2345\)$/);
    expect(JSON.stringify(said)).not.toMatch(/Robin|secret/);
    process.env.ADMIN_EMAILS = "owner@storystar.test";
    resetConfigCache();
    session.user = await makeUser("owner@storystar.test");
    const html = renderToStaticMarkup(await AdminHealth({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("TypeError: no [text] for [email] at /signin");
    expect(html).toContain("The build and the server disagree about this deploy&#x27;s id");
    expect(html).toContain("React started, but never took over the page");
    expect(html).toContain("from:a:newer:build");
    expect(html).toContain("Page from build abc1234 and server on build abc1234");
    // The code file is still listed on its own, and nothing of how the details are kept shows.
    expect(html).toContain("Code files (1)");
    expect(html).not.toContain("details:");
    // Built without its id: the page says what to check.
    expect(html).toContain('data-testid="health-build-id"');
    expect(html).not.toMatch(/[\u2014\u2013]/);
  });

  it("an error page that had taken over is called that, not a note that was shown", async () => {
    vi.spyOn(log, "warn").mockImplementation(() => undefined);
    await post({ ...sample, failed: [], errors: [{ what: "Error: broken", at: "" }], marks: ["start:drawn", "global-error", "page-data:3"] });
    process.env.ADMIN_EMAILS = "owner@storystar.test";
    resetConfigCache();
    session.user = await makeUser("owner@storystar.test");
    const html = renderToStaticMarkup(await AdminHealth({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("An error page had taken the page&#x27;s place");
    expect(html).toContain("A JavaScript error on the page");
    expect(html).not.toContain("the note showed after");
  });

  it("still takes reports from pages built earlier, and odd reasons never cost the report", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    for (const extra of [{}, { errors: "no", marks: 7 }, { errors: [{ what: 1 }], marks: ["<script>"] }, { errors: Array(4).fill({ what: "x", at: "" }) }]) expect(await post({ ...sample, ...extra })).toBe(204);
    const rows = await db.clientReport.findMany();
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => JSON.stringify(r.failed) === '["/_next/static/chunks/app.js"]')).toBe(true);
    expect(warn).toHaveBeenCalledTimes(4);
  });

  it("logs what an error page's browser error said and shows it on Site health, and never an odd one", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => undefined);
    await post({ kind: "error", digest: "", path: "/", error: { what: `Error: ${EMAIL}`, at: "a.js:1:2" } });
    await post({ kind: "page-error", sort: "error", digest: "", path: "/", error: 5 });
    await post({ kind: "page-error", sort: "error", digest: "", path: "/cart", error: { what: 'TypeError: "Robin" is undefined', at: "b.js:3:4" } });
    expect(warn.mock.calls[0]).toEqual(["A page couldn't load and showed the error page", expect.objectContaining({ error: "Error: [email] (a.js:1:2)" })]);
    expect(warn.mock.calls[1][1]).toMatchObject({ sort: "error", error: undefined });
    const rows = await db.clientReport.findMany({ orderBy: { path: "asc" } });
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.kind === "page-error" && r.path === "/")!.failed).toEqual([]);
    process.env.ADMIN_EMAILS = "owner@storystar.test";
    resetConfigCache();
    session.user = await makeUser("owner@storystar.test");
    const html = renderToStaticMarkup(await AdminHealth({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("Error: [email] (a.js:1:2)");
    expect(html).toContain("TypeError: [text] is undefined (b.js:3:4)");
    // These reports hold nothing about the page's looks, and nothing of how the words are kept shows.
    expect(html).not.toMatch(/What the page looked like|details:|Robin/);
  });

  it("reads an error React handed over, but not a server's (its digest names it)", () => {
    const e = Object.assign(new TypeError("x is undefined"), { stack: `TypeError: x is undefined\n    at f (https://storystar.test/_next/static/chunks/3pg.js?dpl=${BUILD}:1:99)` });
    expect(caughtError(e)).toEqual({ what: "TypeError: x is undefined", at: "3pg.js:1:99" });
    expect(caughtError(Object.assign(new Error("safari"), { stack: "f@https://storystar.test/_next/static/chunks/3pg.js:4:5" }))?.at).toBe("3pg.js:4:5");
    expect(caughtError(Object.assign(new Error("server"), { digest: "123" }))).toBeUndefined();
    expect(caughtError("oops")).toEqual({ what: "oops", at: "" });
    expect(caughtError(null)).toEqual({ what: "null", at: "" });
  });

  it("the details fit beside the files that failed, and come apart again", () => {
    const d = { errors: [{ what: "Error: x", at: "a.js:1:2" }], marks: ["start:none"], pageBuild: "p", serverBuild: "s" };
    const files = Array.from({ length: 10 }, (_, i) => `/f${i}.js`);
    const kept = packDetails(d, files);
    expect(kept).toHaveLength(10);
    expect(unpackDetails(kept)).toEqual({ details: d, files: files.slice(0, 9) });
    expect(packDetails({ ...d, errors: [], marks: [] }, files)).toEqual(files);
    expect(unpackDetails(files)).toEqual({ details: null, files });
    expect(unpackDetails(["details:{broken", "/a.js"])).toEqual({ details: null, files: ["/a.js"] });
    expect(errorLine({ what: "x", at: "" })).toBe("x");
    expect(tidyError("Minified React error #418; visit https://react.dev/errors/418?args[]=text&args[]= for the full message")).toBe("Minified React error #418; visit https://react.dev/errors/418 for the full message");
    expect([markWords("page-data:0"), markWords("page-data:1"), markWords("cf:script:rocket.js")]).toEqual(["None of the page's data had arrived", "The page's data came in 1 part", "Cloudflare had added a script (rocket.js)"]);
    expect(markCause(["start:react", "page-data:2"])).toBeNull();
  });
});
