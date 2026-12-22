import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { createChild } from "@/lib/children/service";
import { makeUser, resetDb } from "./helpers";

// The pages read the signed-in person; here it's whoever the test says.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getOptionalUser: async () => session.user, getCurrentUser: async () => session.user, authMode: () => "email" }));
// The request's cookies, which the hide action writes and the pages read.
const jar = vi.hoisted(() => new Map<string, { value: string; options?: Record<string, unknown> }>());
vi.mock("next/headers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/headers")>()),
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)!.value } : undefined),
    set: (name: string, value: string, options?: Record<string, unknown>) => void jar.set(name, { value, options }),
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => {} }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// Need the browser, which isn't there when a page is drawn on its own.
vi.mock("@/components/AutoRefresh", () => ({ AutoRefresh: () => null }));
vi.mock("@/components/flipbook/Flipbook", () => ({ Flipbook: () => createElement("div", { "data-testid": "flipbook" }) }));

import { APP_INSTALLED_EVENT, HOME_SCREEN_APP_ENDPOINT, INSTALL_PROMPT_KEY, INSTALL_READY_EVENT, INSTALLED_APP_SCRIPT, INSTALLED_KEY, markedInstalled } from "@/components/brand/installedApp";
import { canOfferInstall, installFromTap, type InstallFacts, type InstallPrompt } from "@/lib/homeScreen/install";
import { NO_TIP_PLACES, TIP_ORDER_STATUSES, TIP_PLACES, TIPS_COOKIE, TIPS_COOKIE_MAX_AGE, TIPS_HIDDEN, homeScreenTipsWanted, orderShowsTip, tipsCookieOptions, tipsWanted } from "@/lib/homeScreen/tips";
import { ORDER_STATUSES } from "@/lib/orders/status";
import { rememberHomeScreenApp } from "@/lib/homeScreen/appMemory";
import { hideHomeScreenTipsAction } from "@/app/home-screen/actions";
import { POST as rememberApp } from "@/app/api/home-screen-app/route";
import { forgetToldServer, tellServerOnce } from "@/components/homeScreen/RememberInstalledApp";
import { keepInstalledMark } from "@/components/homeScreen/KeepInstalledMark";
import { InstallButton } from "@/components/homeScreen/InstallButton";
import { HideTips } from "@/components/homeScreen/HideTips";
import { HomeScreenTip } from "@/components/HomeScreenTip";
import { BookLive } from "@/components/BookLive";
import OrderPage from "@/app/orders/[id]/page";
import Home from "@/app/page";
import AccountPage from "@/app/account/page";
import type { BookProgress } from "@/lib/books/progress";
import type { BookView } from "@/lib/books/viewTypes";

const UA = {
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
  android: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36",
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
};

/** The words a reader sees: tags and React's own form script left out. */
const textOf = (html: string) =>
  html
    .replace(/<script>[\s\S]*?<\/script>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
const primaryButtons = (html: string) => html.match(/ss-btn--primary/g)?.length ?? 0;

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

beforeEach(() => {
  session.user = null;
  jar.clear();
});
afterEach(() => setEnv({ APP_URL: undefined }));

describe("the head script catches Chrome's install signals", () => {
  /** A pretend browser: the script's listeners, what it set on <html>, the events it sent. */
  function browser(env: { modes?: string[]; listeners?: boolean; userAgent?: string; touchPoints?: number } = {}) {
    const attrs: Record<string, string> = {};
    const on: Record<string, (e: unknown) => void> = {};
    const sent: string[] = [];
    const document = { documentElement: { setAttribute: (k: string, v: string) => void (attrs[k] = v) } };
    const window: Record<string, unknown> = {
      navigator: { userAgent: env.userAgent, maxTouchPoints: env.touchPoints },
      matchMedia: (q: string) => ({ matches: (env.modes ?? []).some((m) => q === `(display-mode: ${m})`) }),
      Event: class {
        constructor(public type: string) {}
      },
    };
    if (env.listeners !== false) {
      window.addEventListener = (type: string, fn: (e: unknown) => void) => void (on[type] = fn);
      window.dispatchEvent = (e: { type: string }) => void sent.push(e.type);
    }
    // The script makes `new Event(...)`: give it the pretend one.
    new Function("window", "document", "Event", INSTALLED_APP_SCRIPT)(window, document, window.Event);
    return { attrs, on, sent, window };
  }

  it("keeps beforeinstallprompt on window, holds back Chrome's own bar, and tells a button already on the page", () => {
    const b = browser();
    expect(Object.keys(b.on).sort()).toEqual(["appinstalled", "beforeinstallprompt"]);
    let prevented = false;
    const event = { preventDefault: () => void (prevented = true), prompt: () => undefined };
    b.on.beforeinstallprompt(event);
    expect(prevented).toBe(true);
    expect(b.window[INSTALL_PROMPT_KEY]).toBe(event);
    expect(b.sent).toEqual([INSTALL_READY_EVENT]);
    expect(b.attrs).toEqual({});
  });

  it("on appinstalled marks this tab installed, forgets the kept event and says so", () => {
    const b = browser();
    b.on.beforeinstallprompt({ preventDefault: () => {} });
    expect(b.window[INSTALLED_KEY]).toBeUndefined();
    b.on.appinstalled({});
    expect(b.window[INSTALL_PROMPT_KEY]).toBeNull();
    expect(b.attrs).toEqual({ "data-app": "installed" });
    // Kept where React never redraws, so the mark can be put back (KeepInstalledMark).
    expect(b.window[INSTALLED_KEY]).toBe(true);
    expect(b.sent).toEqual([INSTALL_READY_EVENT, APP_INSTALLED_EVENT]);
  });

  it("counts display-mode fullscreen only on an iPhone or iPad, never a computer in full screen", () => {
    expect(browser({ modes: ["fullscreen"], userAgent: UA.iphone }).attrs).toEqual({ "data-app": "installed" });
    // iPad's Safari names itself as a Mac; its touch screen gives it away.
    expect(browser({ modes: ["fullscreen"], userAgent: UA.mac, touchPoints: 5 }).attrs).toEqual({ "data-app": "installed" });
    for (const [name, userAgent, touchPoints] of [
      ["a Mac", UA.mac, 0],
      ["Windows", UA.windows, 0],
      ["Android", UA.android, 5],
      ["no name", undefined, 0],
    ] as const) {
      const b = browser({ modes: ["fullscreen"], userAgent, touchPoints });
      expect(b.attrs, name).toEqual({});
      expect(b.window[INSTALLED_KEY], name).toBeUndefined();
    }
    // Standalone is the installed app anywhere.
    expect(browser({ modes: ["standalone"], userAgent: UA.windows }).window[INSTALLED_KEY]).toBe(true);
  });

  it("still marks the installed app when the browser has no listeners, and is one try-wrapped line", () => {
    expect(browser({ modes: ["standalone"], listeners: false }).attrs).toEqual({ "data-app": "installed" });
    expect(browser({ modes: ["fullscreen"], userAgent: UA.iphone }).attrs).toEqual({ "data-app": "installed" });
    expect(INSTALLED_APP_SCRIPT).not.toMatch(/\n|<\/script/i);
    expect(INSTALLED_APP_SCRIPT.match(/try\{/g)?.length).toBeGreaterThanOrEqual(2);
    expect(() => new Function("window", "document", INSTALLED_APP_SCRIPT)({}, {})).not.toThrow();
  });

  it("runs in <head> of the layout, before React", () => {
    const layout = fs.readFileSync("app/layout.tsx", "utf8");
    const head = layout.slice(layout.indexOf("<head>"), layout.indexOf("</head>"));
    expect(head).toContain("__html: INSTALLED_APP_SCRIPT");
  });
});

describe("the Install StoryStar button", () => {
  const facts = (f: Partial<InstallFacts>): InstallFacts => ({ userAgent: UA.android, touchPoints: 5, installed: false, savedPrompt: false, installMethod: false, ...f });

  it("shows on Android only once Chrome has said it can install, by its kept beforeinstallprompt event", () => {
    expect(canOfferInstall(facts({ savedPrompt: true }))).toBe(true);
    expect(canOfferInstall(facts({ savedPrompt: true, installMethod: true }))).toBe(true);
    // navigator.install alone is in every Chrome tab, installable or not, installed or not: never enough.
    expect(canOfferInstall(facts({ installMethod: true }))).toBe(false);
    // Firefox on Android: neither, so the written steps stay.
    expect(canOfferInstall(facts({}))).toBe(false);
  });

  it("never on an iPhone, an iPad, a computer, or once StoryStar is installed", () => {
    const both = { savedPrompt: true, installMethod: true };
    expect(canOfferInstall(facts({ ...both, userAgent: UA.iphone }))).toBe(false);
    // iPad's Safari names itself as a Mac; its touch screen gives it away.
    expect(canOfferInstall(facts({ ...both, userAgent: UA.mac, touchPoints: 5 }))).toBe(false);
    expect(canOfferInstall(facts({ ...both, userAgent: UA.mac, touchPoints: 0 }))).toBe(false);
    expect(canOfferInstall(facts({ ...both, userAgent: UA.windows, touchPoints: 0 }))).toBe(false);
    expect(canOfferInstall(facts({ ...both, installed: true }))).toBe(false);
  });

  /** A kept prompt that records what was asked of it. */
  function keptPrompt() {
    const calls: string[] = [];
    const prompt: InstallPrompt = { prompt: () => void calls.push("prompt"), userChoice: Promise.resolve({ outcome: "accepted" }) };
    return { prompt, calls };
  }
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("a tap without navigator.install calls the kept prompt at once, only once, and forgets it", async () => {
    const { prompt, calls } = keptPrompt();
    let saved: InstallPrompt | null = prompt;
    let done = 0;
    const tap = () => installFromTap({ saved, forget: () => void (saved = null), done: () => void done++ });
    expect(tap()).toBe("prompt");
    // Called during the tap itself, before anything is waited for.
    expect(calls).toEqual(["prompt"]);
    expect(saved).toBeNull();
    await settle();
    expect(done).toBe(1);
    expect(tap()).toBe("nothing");
    expect(calls).toEqual(["prompt"]);
  });

  it("uses navigator.install where the browser has it, and falls back to the kept prompt only when it can't install that way", async () => {
    const { prompt, calls } = keptPrompt();
    let saved: InstallPrompt | null = prompt;
    const forget = () => void (saved = null);
    const fail = (name: string) => () => Promise.reject(Object.assign(new Error(name), { name }));
    expect(installFromTap({ install: () => Promise.resolve(), saved, forget, done: () => {} })).toBe("install");
    await settle();
    expect(calls).toEqual([]);
    // The parent closed the sheet: that's the end of it.
    installFromTap({ install: fail("AbortError"), saved, forget, done: () => {} });
    await settle();
    expect(calls).toEqual([]);
    // No manifest id or another failure: Chrome's kept prompt instead.
    installFromTap({ install: fail("DataError"), saved, forget, done: () => {} });
    await settle();
    expect(calls).toEqual(["prompt"]);
    expect(saved).toBeNull();
  });

  // Its words and looks once it shows are checked in a real browser (e2e/home-screen.spec.ts).
  it("is never drawn on the server, nor in a tip", () => {
    expect(renderToStaticMarkup(createElement(InstallButton))).toBe("");
    expect(renderToStaticMarkup(createElement(InstallButton, { variant: "secondary", lead: "Or" }))).toBe("");
    const tip = renderToStaticMarkup(createElement(HomeScreenTip, { label: null, install: true } as ComponentProps<typeof HomeScreenTip>, "Read it again at bedtime in one tap."));
    expect(textOf(tip)).toBe("Read it again at bedtime in one tap. Show me how");
  });
});

describe("Hide this tip", () => {
  it("sets the ss-tips cookie from our server: hidden, about a year, SameSite Lax, the whole site, unreadable by page scripts", async () => {
    await hideHomeScreenTipsAction();
    expect(jar.get(TIPS_COOKIE)).toEqual({ value: TIPS_HIDDEN, options: { httpOnly: true, sameSite: "lax", secure: false, path: "/", maxAge: TIPS_COOKIE_MAX_AGE } });
    expect([TIPS_COOKIE, TIPS_HIDDEN, TIPS_COOKIE_MAX_AGE]).toEqual(["ss-tips", "hidden", 365 * 24 * 60 * 60]);
  });

  it("is Secure on the live https site", () => {
    setEnv({ APP_URL: "https://storystar.example" });
    expect(tipsCookieOptions().secure).toBe(true);
    setEnv({ APP_URL: "http://localhost:3000" });
    expect(tipsCookieOptions().secure).toBe(false);
  });

  it("is a form our server answers, styled as a link, that works before the page's code loads", () => {
    const html = renderToStaticMarkup(createElement(HideTips));
    // In the app, Next.js points the form at the server action (here, outside Next.js, React stands in for it).
    // At least 44px to tap (min-h-11), like the site's other link buttons.
    expect(html).toMatch(/^<form class="inline" action="[^"]*"><button type="submit" class="ss-link inline-flex min-h-11 items-center whitespace-nowrap" data-testid="hide-tips">Hide this tip<\/button><\/form>/);
    expect(fs.readFileSync("app/home-screen/actions.ts", "utf8")).toMatch(/^"use server";/);
  });

  it("stops every tip: the cookie, or an account that opened the installed app", async () => {
    expect(tipsWanted(undefined, null)).toBe(true);
    expect(tipsWanted(undefined, { homeScreenAppAt: null })).toBe(true);
    expect(tipsWanted("something else", { homeScreenAppAt: null })).toBe(true);
    expect(tipsWanted(TIPS_HIDDEN, { homeScreenAppAt: null })).toBe(false);
    expect(tipsWanted(undefined, { homeScreenAppAt: new Date() })).toBe(false);
    expect(await homeScreenTipsWanted(null)).toBe(true);
    await hideHomeScreenTipsAction();
    expect(await homeScreenTipsWanted(null)).toBe(false);
  });
});

describe("where tips may and may never show", () => {
  /** Every source file that draws a home screen tip or its hide control. */
  function filesWithTips() {
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.posix.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name) && /<HomeScreenTip\b|<HideTips\b|className=\{?[`"][^`"]*\bss-home-tip\b/.test(fs.readFileSync(p, "utf8"))) found.push(p);
      }
    };
    for (const dir of ["app", "components"]) walk(dir);
    return found.sort();
  }

  it("only the book page, the order page, the home page and the account card draw one", () => {
    // HomeScreenTip itself, and the account page's always-there card (hidden only inside the app).
    expect(filesWithTips()).toEqual([...Object.keys(TIP_PLACES), "app/account/page.tsx", "components/HomeScreenTip.tsx"].sort());
    expect(fs.readFileSync("app/books/[id]/page.tsx", "utf8")).toMatch(/homeScreenTipsWanted\(user\)[\s\S]*homeScreenTips=\{tips\}/);
  });

  it("never on sign-in or a first visit, the cart and checkout, the photo sorter, editing, print, admin or error pages", () => {
    const drawing = filesWithTips();
    for (const place of NO_TIP_PLACES) {
      expect(fs.existsSync(place), `${place} exists`).toBe(true);
      expect(
        drawing.filter((f) => f === place || f.startsWith(`${place}/`)),
        place,
      ).toEqual([]);
    }
    // A first visit: the visitor landing page, and the age check for a new account.
    expect(NO_TIP_PLACES).toEqual(expect.arrayContaining(["components/Landing.tsx", "app/welcome", "app/signin", "app/cart", "app/checkout", "app/family/photos", "app/admin", "app/print", "app/error.tsx", "app/global-error.tsx"]));
  });

  it("every tip is hidden inside the installed app, and none is a button", () => {
    const props = { label: null, dismiss: createElement(HideTips) } as ComponentProps<typeof HomeScreenTip>;
    const tip = renderToStaticMarkup(createElement(HomeScreenTip, props, "Read it again at bedtime in one tap."));
    expect(tip).toMatch(/^<div class="ss-note ss-home-tip /);
    expect(textOf(tip)).toBe("Read it again at bedtime in one tap. Show me how · Hide this tip");
    expect(tip).not.toContain("ss-btn");
  });

  it("keeps its links in one row of their own after the words, each at least 44px to tap", () => {
    const props = { label: null, dismiss: createElement(HideTips) } as ComponentProps<typeof HomeScreenTip>;
    // React's own form script (outside Next.js) follows the tip; left out here.
    const tip = renderToStaticMarkup(createElement(HomeScreenTip, props, "Check on this order in one tap.")).replace(/<script>[\s\S]*?<\/script>/g, "");
    const row = tip.match(/^<div class="ss-note ss-home-tip [^"]*" data-testid="home-screen-tip">Check on this order in one tap\. <div class="flex flex-wrap items-center gap-x-2">([\s\S]*)<\/div><\/div>$/);
    expect(row, "the row").not.toBeNull();
    expect(row![1]).toMatch(/^<a class="ss-link inline-flex min-h-11 items-center whitespace-nowrap" href="\/home-screen">Show me how<\/a><span aria-hidden="true"> · <\/span><form /);
    expect(row![1]).toContain('class="ss-link inline-flex min-h-11 items-center whitespace-nowrap" data-testid="hide-tips"');
  });

  describe("under a finished book, and while its pictures are painted", () => {
    const progress = (phase: "story" | "pictures"): BookProgress => ({ steps: [{ id: "art", label: "Painting the pictures", state: "working" }], illustrations: { done: 1, failed: 0, total: 12 }, failedJobs: 0, costUsd: 0, phase, percent: 30 });
    const view = { id: "b1", title: "Mia and the Moon", childName: "Mia", themeName: "Moon", voiceLabel: "Gentle", pages: [], warnings: [] } as unknown as BookView;
    const live = (status: string, homeScreenTips: boolean, phase: "story" | "pictures" = "pictures") =>
      renderToStaticMarkup(createElement(BookLive, { bookId: "b1", initial: { status, title: "Mia and the Moon", progress: progress(phase), view }, emailsWhenDone: true, homeScreenTips }));

    it("a finished book: Read it again at bedtime in one tap, with Show me how and Hide this tip, under the flipbook", () => {
      const html = live("ready", true);
      const tip = html.match(/<div class="ss-note ss-home-tip [^"]*" data-testid="book-ready-tip">[\s\S]*?<\/form><\/div>\s*<\/div>/);
      expect(tip, "the tip").not.toBeNull();
      expect(textOf(tip![0])).toBe("Read it again at bedtime in one tap. Show me how · Hide this tip");
      expect(html.indexOf('data-testid="book-ready-tip"')).toBeGreaterThan(html.indexOf('data-testid="flipbook"'));
      // "Order a printed copy" stays the one persimmon button.
      expect(primaryButtons(html)).toBe(1);
      expect(html).toMatch(/ss-btn--primary[^"]*" data-testid="order-book"/);
    });

    it("not once hidden, and not while the book is still being made", () => {
      expect(live("ready", false)).not.toContain("book-ready-tip");
      expect(live("generating", true)).not.toContain("book-ready-tip");
      expect(live("failed", true)).not.toContain("book-ready-tip");
      // While painting: the tip without a hide link, and only when tips are wanted.
      expect(live("generating", true)).toContain('data-testid="home-screen-tip"');
      expect(live("generating", true)).not.toContain("Hide this tip");
      expect(live("generating", false)).not.toContain("home-screen-tip");
    });

    it("opens the print layout preview in the same window, since a new window in the installed app is a browser sheet that isn't signed in", () => {
      const html = live("ready", true);
      const link = html.match(/<a [^>]*href="\/print\/b1"[^>]*>/);
      expect(link, "the preview link").not.toBeNull();
      expect(link![0]).not.toContain("target=");
    });
  });

  describe("on the order page once paid, and on the home page for a returning parent", () => {
    let user: User;
    let childId: string;
    let themeId: string;
    beforeEach(async () => {
      await resetDb();
      user = await makeUser("parent@example.com");
      session.user = user;
      const child = await createChild(user.id, { firstName: "Mia", age: 5, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
      if (!child.ok || !child.id) throw new Error(JSON.stringify(child));
      childId = child.id;
      themeId = (await db.theme.create({ data: { slug: "test-world", name: "Test world", config: {}, isBuiltIn: false, ownerId: user.id } })).id;
    });
    const book = (status: string) => db.book.create({ data: { userId: user.id, childId, themeId, themeSnapshot: {}, childSnapshot: {}, title: "Mia and the Moon", status, style: "painted-whimsy", trimSize: "square-8.5", options: {} } });
    const order = (paid: boolean, status = paid ? "in_production" : "awaiting_payment") => db.order.create({ data: { userId: user.id, provider: "mock", bookTitle: "Mia and the Moon", status, paidAt: paid ? new Date() : null } });
    const orderPage = async (id: string) => renderToStaticMarkup(await OrderPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }));
    const home = async () => renderToStaticMarkup(await Home({ searchParams: Promise.resolve({}) }));

    it("the order page shows it below the status once the order is paid", async () => {
      const html = await orderPage((await order(true)).id);
      const tip = html.match(/<div class="ss-note ss-home-tip [^"]*" data-testid="order-tip">[\s\S]*?<\/form><\/div>\s*<\/div>/);
      expect(tip, "the tip").not.toBeNull();
      expect(textOf(tip![0])).toBe("Check on this order in one tap from your phone's home screen. Show me how · Hide this tip");
      // Right after the status card.
      expect(html.slice(0, html.indexOf('data-testid="order-tip"'))).toMatch(/<\/section><div class="ss-note ss-home-tip [^"]*"\s*$/);
      expect(primaryButtons(html)).toBeLessThanOrEqual(1);
    });

    it("not before paying, once hidden, or once the account opened the installed app", async () => {
      expect(await orderPage((await order(false)).id)).not.toContain("order-tip");
      const paid = (await order(true)).id;
      await hideHomeScreenTipsAction();
      expect(await orderPage(paid)).not.toContain("order-tip");
      jar.clear();
      expect(await orderPage(paid)).toContain("order-tip");
      session.user = { ...user, homeScreenAppAt: new Date() };
      expect(await orderPage(paid)).not.toContain("order-tip");
    });

    it("never under a problem: a paid order that failed, was rejected or cancelled, refunded or disputed", async () => {
      expect(TIP_ORDER_STATUSES).toEqual(["paid", "created", "in_production", "shipped", "delivered"]);
      for (const status of ORDER_STATUSES) expect(orderShowsTip({ status, paidAt: new Date() }), status).toBe((TIP_ORDER_STATUSES as readonly string[]).includes(status));
      expect(orderShowsTip({ status: "paid", paidAt: null })).toBe(false);
      for (const status of ["failed", "rejected", "cancelled", "refunded", "disputed"]) {
        const html = await orderPage((await order(true, status)).id);
        expect(html, status).toContain('data-testid="report-order-problem"');
        expect(html, status).not.toContain("order-tip");
        expect(html, status).not.toContain("ss-home-tip");
      }
      for (const status of ["paid", "shipped", "delivered"]) expect(await orderPage((await order(true, status)).id), status).toContain('data-testid="order-tip"');
    });

    it("the home page shows it below the shelves once there is a ready book, and Make a new book stays the one persimmon button", async () => {
      await book("ready");
      const html = await home();
      const tip = html.match(/<div class="ss-note ss-home-tip [^"]*" data-testid="home-tip">[\s\S]*?<\/form><\/div>\s*<\/div>/);
      expect(tip, "the tip").not.toBeNull();
      expect(textOf(tip![0])).toBe("Keep your bookshelf one tap away on your phone's home screen. Show me how · Hide this tip");
      const at = html.indexOf('data-testid="home-tip"');
      expect(at).toBeGreaterThan(html.lastIndexOf('data-testid="child-shelf"'));
      expect(at).toBeLessThan(html.indexOf('data-testid="grownups"'));
      expect(primaryButtons(html)).toBe(1);
    });

    it("not on the home page without a ready book, once hidden, or for a visitor", async () => {
      await book("generating");
      expect(await home()).not.toContain("home-tip");
      await book("ready");
      await hideHomeScreenTipsAction();
      expect(await home()).not.toContain("home-tip");
      jar.clear();
      session.user = { ...user, homeScreenAppAt: new Date() };
      expect(await home()).not.toContain("home-tip");
      // The visitor landing page (a first visit) never has one.
      session.user = null;
      const landing = await home();
      expect(landing).not.toContain("ss-home-tip");
      expect(landing).not.toContain("Hide this tip");
    });

    it("the account page's StoryStar on your phone card stays for anyone who hid the tips", async () => {
      await hideHomeScreenTipsAction();
      session.user = { ...user, homeScreenAppAt: new Date() };
      const html = renderToStaticMarkup(await AccountPage({ searchParams: Promise.resolve({}) }));
      expect(html).toContain('data-testid="account-phone-card"');
      expect(html).not.toContain("Hide this tip");
    });
  });
});

describe("remembering that the account opened the installed app", () => {
  const post = (headers: Record<string, string> = {}) => rememberApp(new NextRequest(`http://localhost${HOME_SCREEN_APP_ENDPOINT}`, { method: "POST", headers }));
  beforeEach(async () => {
    await resetDb();
  });

  it("refuses a signed-out visitor and writes nothing", async () => {
    const res = await post({ "sec-fetch-site": "same-origin" });
    expect(res.status).toBe(401);
    expect(await db.user.count({ where: { homeScreenAppAt: { not: null } } })).toBe(0);
  });

  it("refuses a request another site's page sent, even signed in", async () => {
    session.user = await makeUser();
    for (const site of ["cross-site", "same-site"]) expect((await post({ "sec-fetch-site": site })).status).toBe(403);
    expect((await db.user.findUniqueOrThrow({ where: { id: session.user.id } })).homeScreenAppAt).toBeNull();
  });

  it("keeps the date of the first time only, however often it is told", async () => {
    session.user = await makeUser();
    expect((await post({ "sec-fetch-site": "same-origin" })).status).toBe(204);
    const first = (await db.user.findUniqueOrThrow({ where: { id: session.user.id } })).homeScreenAppAt;
    expect(first).toBeInstanceOf(Date);
    await new Promise((r) => setTimeout(r, 5));
    expect((await post()).status).toBe(204);
    expect((await db.user.findUniqueOrThrow({ where: { id: session.user.id } })).homeScreenAppAt).toEqual(first);
    expect(await rememberHomeScreenApp(session.user.id)).toBe(false);
    // Another account is its own.
    const other = await makeUser("other@example.com");
    expect(await rememberHomeScreenApp(other.id)).toBe(true);
    expect(await rememberHomeScreenApp(other.id)).toBe(false);
  });

  it("leaves a deleted account alone", async () => {
    const gone = await makeUser("gone@example.com");
    await db.user.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    expect(await rememberHomeScreenApp(gone.id)).toBe(false);
    expect((await db.user.findUniqueOrThrow({ where: { id: gone.id } })).homeScreenAppAt).toBeNull();
  });

  /** A page as tellServerOnce reads it: data-app on <html>, the window's mark, the browser's name and touch screen. */
  const appPage = (attr: string | null, userAgent = UA.iphone, maxTouchPoints = 5, win: object = {}) => ({ doc: { documentElement: { getAttribute: () => attr } } as unknown as Document, win, nav: { userAgent, maxTouchPoints } });

  it("the installed app tells the server once per page load, and a browser tab never does", async () => {
    const posted: string[] = [];
    const ok = async (url: string) => void posted.push(url);
    forgetToldServer();
    expect(tellServerOnce(appPage(null), ok)).toBe(false);
    expect(tellServerOnce(appPage("installed"), ok)).toBe(true);
    expect(tellServerOnce(appPage("installed"), ok)).toBe(false);
    expect(posted).toEqual([HOME_SCREEN_APP_ENDPOINT]);
    // A failed call can go again.
    forgetToldServer();
    expect(tellServerOnce(appPage("installed"), () => Promise.reject(new Error("offline")))).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(tellServerOnce(appPage("installed"), ok)).toBe(true);
  });

  it("only from a phone or tablet: StoryStar installed on a computer, or a computer in full screen, never tells it", () => {
    const posted: string[] = [];
    const ok = async (url: string) => void posted.push(url);
    for (const [name, ua, touch] of [
      ["Windows", UA.windows, 0],
      ["a Mac", UA.mac, 0],
      ["Linux", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36", 0],
      ["no name", "", 0],
    ] as const) {
      forgetToldServer();
      expect(tellServerOnce(appPage("installed", ua, touch), ok), name).toBe(false);
    }
    expect(posted).toEqual([]);
    for (const [name, ua, touch] of [
      ["an iPhone", UA.iphone, 5],
      ["an iPad, which names itself as a Mac", UA.mac, 5],
      ["an Android phone", UA.android, 5],
    ] as const) {
      forgetToldServer();
      expect(tellServerOnce(appPage("installed", ua, touch), ok), name).toBe(true);
    }
    expect(posted).toHaveLength(3);
    // Inside the app after React redrew <html>, before the mark is back: the window still knows.
    forgetToldServer();
    expect(tellServerOnce(appPage(null, UA.iphone, 5, { [INSTALLED_KEY]: true }), ok)).toBe(true);
  });

  it("has a production migration that adds only the nullable date, and both schemas agree", () => {
    const dir = "prisma/postgres/migrations";
    const mine = fs.readdirSync(dir).filter((d) => d.endsWith("_home_screen_app"));
    expect(mine).toHaveLength(1);
    const sql = fs.readFileSync(`${dir}/${mine[0]}/migration.sql`, "utf8");
    expect(sql.replace(/^--.*\n/gm, "").trim()).toBe('ALTER TABLE "User" ADD COLUMN     "homeScreenAppAt" TIMESTAMP(3);');
    for (const schema of ["prisma/schema.prisma", "prisma/postgres/schema.prisma"]) expect(fs.readFileSync(schema, "utf8"), schema).toMatch(/\n {2}homeScreenAppAt {2}DateTime\?\n/);
  });
});

describe("the installed app's mark on <html>", () => {
  /** A pretend <html> and MutationObserver: the test removes the attribute, as React redrawing <html> does, and tells the watcher. */
  function page(win: object) {
    const attrs = new Map<string, string>();
    const root = { getAttribute: (k: string) => attrs.get(k) ?? null, setAttribute: (k: string, v: string) => void attrs.set(k, v) };
    const watched: { fn?: () => void; filter?: string[]; stopped: boolean } = { stopped: false };
    class Observer {
      constructor(fn: () => void) {
        watched.fn = fn;
      }
      observe(_: unknown, opts: { attributeFilter?: string[] }) {
        watched.filter = opts.attributeFilter;
      }
      disconnect() {
        watched.stopped = true;
      }
    }
    const stop = keepInstalledMark(root, win, Observer as unknown as typeof MutationObserver);
    return { attrs, watched, stop, root };
  }

  it("is put back whenever it goes inside the installed app, and watches only that attribute", () => {
    const p = page({ [INSTALLED_KEY]: true });
    expect(p.attrs.get("data-app")).toBe("installed");
    expect(p.watched.filter).toEqual(["data-app"]);
    p.attrs.clear();
    p.watched.fn!();
    expect(p.attrs.get("data-app")).toBe("installed");
    p.stop();
    expect(p.watched.stopped).toBe(true);
  });

  it("is never added to a browser tab", () => {
    const p = page({});
    p.watched.fn!();
    expect(p.attrs.size).toBe(0);
    expect(markedInstalled({ documentElement: p.root } as unknown as Document, {})).toBe(false);
    expect(markedInstalled({ documentElement: p.root } as unknown as Document, { [INSTALLED_KEY]: true })).toBe(true);
    expect(markedInstalled({} as Document, {})).toBe(false);
  });

  // That every page puts it back is checked in a real browser (e2e/home-screen.spec.ts).
});

describe("the words", () => {
  it("have no em or en dash anywhere in this work", () => {
    for (const file of [
      "app/manifest.ts",
      "app/layout.tsx",
      "app/home-screen/actions.ts",
      "app/api/home-screen-app/route.ts",
      "components/brand/installedApp.ts",
      "components/homeScreen/InstallButton.tsx",
      "components/homeScreen/HideTips.tsx",
      "components/homeScreen/RememberInstalledApp.tsx",
      "components/homeScreen/KeepInstalledMark.tsx",
      "lib/books/notify.ts",
      "components/HomeScreenTip.tsx",
      "lib/homeScreen/install.ts",
      "lib/homeScreen/tips.ts",
      "lib/homeScreen/appMemory.ts",
      "tests/installed-app.test.ts",
    ])
      expect(fs.readFileSync(file, "utf8"), file).not.toMatch(/[\u2013\u2014]/);
  });
});
