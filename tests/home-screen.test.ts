import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { create } from "qrcode";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { getConfig } from "@/lib/config";
import { createChild } from "@/lib/children/service";
import { resetProviders } from "@/lib/providers/registry";
import { makeUser, RecordingEmail, resetDb } from "./helpers";

// The help page and the account page read the signed-in parent, the sign-in mode and the browser's name.
const session = vi.hoisted(() => ({ user: null as User | null, mode: "email" as "email" | "single", ua: "" }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getOptionalUser: async () => session.user, authMode: () => session.mode }));
vi.mock("next/headers", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/headers")>()), headers: async () => new Headers(session.ua ? { "user-agent": session.ua } : {}) }));
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => {} }) }));

import HomeScreenPage, { metadata as pageMetadata } from "@/app/home-screen/page";
import AccountPage from "@/app/account/page";
import { metadata as layoutMetadata, viewport } from "@/app/layout";
import { SiteFooter } from "@/components/brand/SiteFooter";
import { HomeScreenTip } from "@/components/HomeScreenTip";
import { BookLive } from "@/components/BookLive";
import { INSTALLED_APP_SCRIPT } from "@/components/brand/installedApp";
import { deviceFrom, HOME_SCREEN_PATH } from "@/lib/homeScreen/device";
import { homeScreenUrl } from "@/lib/homeScreen/address";
import { QR_QUIET_ZONE, qrCode } from "@/lib/homeScreen/qr";
import { HOME_SCREEN_TIP, notifyBookReady } from "@/lib/books/notify";
import type { BookProgress } from "@/lib/books/progress";

const UA = {
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  // iPad's Safari names itself as a Mac.
  ipad: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
  android: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36",
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
};

/** The page's words as a reader sees them (entities decoded, tags removed). */
const decode = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const textOf = (html: string) => decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
/** The words as a screen reader says them: a drawn button by its name, a picture beside its name left out. */
const spoken = (html: string) => textOf(html.replace(/<svg[^>]*aria-label="([^"]+)"[^>]*>[\s\S]*?<\/svg>/g, " $1 ")).replace(/ ([,.?])/g, "$1");
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const headingsOf = (html: string) => [...html.matchAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/g)].map((m) => textOf(m[2]));
const openSections = (html: string) => [...html.matchAll(/<details id="(\w+)"([^>]*)>/g)].filter((m) => /\sopen=""/.test(m[2])).map((m) => m[1]);
const page = async (ua: string) => {
  session.ua = ua;
  return renderToStaticMarkup(await HomeScreenPage());
};

beforeEach(() => {
  session.user = null;
  session.mode = "email";
  session.ua = "";
});
afterEach(() => resetProviders());

describe("Daytime stays light and Bedtime is dark", () => {
  // Safari 27.3's automatic dark mode repaints pages that say only "light"; "only light" opts out.
  for (const file of ["app/brand/tokens.css", "storystar-brand/tokens/tokens.css"]) {
    it(`${file}: Daytime is "only light", Bedtime "dark", and nothing else sets a color scheme`, () => {
      const css = fs.readFileSync(file, "utf8");
      const block = (selector: string) => css.slice(css.indexOf(selector)).split("}")[0];
      expect(block(':root,\n[data-theme="daytime"] {')).toMatch(/\n\s*color-scheme: only light;/);
      expect(block('[data-theme="bedtime"] {')).toMatch(/\n\s*color-scheme: dark;/);
      expect(css.match(/color-scheme:/g)).toHaveLength(2);
    });
  }

  it("no stylesheet or page setting gives the site another color scheme", () => {
    for (const file of ["app/globals.css", "app/brand/storystar.css", "components/book/book.css"]) expect(fs.readFileSync(file, "utf8"), file).not.toMatch(/color-scheme/);
    expect(viewport).not.toHaveProperty("colorScheme");
    expect(layoutMetadata).not.toHaveProperty("colorScheme");
    expect(fs.readFileSync("app/layout.tsx", "utf8")).not.toMatch(/color-scheme|colorScheme/);
  });
});

describe("spotting the home screen app", () => {
  /** Runs the head script against a pretend browser and returns the attributes it set on <html>. */
  function run(env: { standalone?: boolean; modes?: string[]; matchMedia?: "missing" | "throws"; userAgent?: string }) {
    const attrs: Record<string, string> = {};
    const document = { documentElement: { setAttribute: (k: string, v: string) => void (attrs[k] = v) } };
    const matchMedia =
      env.matchMedia === "missing"
        ? undefined
        : (q: string) => {
            if (env.matchMedia === "throws") throw new Error("no media queries here");
            return { matches: (env.modes ?? []).some((m) => q === `(display-mode: ${m})`) };
          };
    const window = { navigator: { standalone: env.standalone, userAgent: env.userAgent }, matchMedia };
    new Function("window", "document", INSTALLED_APP_SCRIPT)(window, document);
    return attrs;
  }

  it("marks <html> in an installed app: standalone, minimal-ui, fullscreen on an iPhone (what it reports), or iPhone's navigator.standalone", () => {
    for (const mode of ["standalone", "minimal-ui"]) expect(run({ modes: [mode] }), mode).toEqual({ "data-app": "installed" });
    expect(run({ modes: ["fullscreen"], userAgent: UA.iphone })).toEqual({ "data-app": "installed" });
    // A computer's browser in full screen (F11) is not the app.
    expect(run({ modes: ["fullscreen"], userAgent: UA.windows })).toEqual({});
    expect(run({ standalone: true })).toEqual({ "data-app": "installed" });
    expect(run({ standalone: true, matchMedia: "missing" })).toEqual({ "data-app": "installed" });
  });

  it("leaves a browser tab alone, and never breaks the page in an old browser", () => {
    expect(run({ modes: ["browser"] })).toEqual({});
    expect(run({ standalone: false })).toEqual({});
    expect(run({ matchMedia: "missing" })).toEqual({});
    expect(run({ matchMedia: "throws" })).toEqual({});
    expect(() => new Function("window", "document", INSTALLED_APP_SCRIPT)({}, {})).not.toThrow();
    expect(INSTALLED_APP_SCRIPT).toMatch(/^\(function\(\)\{try\{.*\}catch\(e\)\{\}\}\)\(\);$/);
  });

  it("runs in <head> before first paint, and the stylesheet hides every home screen tip there", () => {
    const layout = fs.readFileSync("app/layout.tsx", "utf8");
    const head = layout.slice(layout.indexOf("<head>"), layout.indexOf("</head>"));
    expect(head).toContain("__html: INSTALLED_APP_SCRIPT");
    // Outside the layers, so no display utility on a tip can win over it.
    const css = fs.readFileSync("app/brand/storystar.css", "utf8");
    const rule = css.indexOf('html[data-app="installed"] .ss-home-tip {');
    expect(rule).toBeGreaterThan(css.lastIndexOf("@layer"));
    expect(css.slice(rule).split("}")[0]).toMatch(/display: none;/);
  });
});

describe("which steps open", () => {
  it("knows the device from the browser's name, and an iPad from its touch screen", () => {
    expect(deviceFrom(UA.iphone, null)).toBe("iphone");
    expect(deviceFrom(UA.android, null)).toBe("android");
    expect(deviceFrom(UA.windows, null)).toBe("computer");
    // A Mac or an iPad: the server can't tell, the browser can.
    expect(deviceFrom(UA.ipad, null)).toBeNull();
    expect(deviceFrom(UA.ipad, 5)).toBe("iphone");
    expect(deviceFrom(UA.ipad, 0)).toBe("computer");
    expect(deviceFrom("", null)).toBeNull();
  });

  it("opens the visitor's own steps on the server when the browser's name is clear, and none for a Mac or iPad", async () => {
    expect(openSections(await page(UA.iphone))).toEqual(["iphone"]);
    expect(openSections(await page(UA.android))).toEqual(["android"]);
    expect(openSections(await page(UA.windows))).toEqual(["computer"]);
    expect(openSections(await page(UA.ipad))).toEqual([]);
    expect(openSections(await page(""))).toEqual([]);
  });
});

describe("the help page", () => {
  it("is titled StoryStar on your home screen, with a heading for each device and no comma in any heading", async () => {
    const html = await page(UA.iphone);
    expect(pageMetadata.title).toBe("StoryStar on your home screen");
    const headings = headingsOf(html);
    expect(headings).toEqual(["StoryStar on your home screen", "On an iPhone or iPad", "Add StoryStar to your Home Screen", "On an Android phone", "On a computer"]);
    for (const h of [pageMetadata.title, ...headings]) {
      expect(h, h).not.toContain(",");
      expect(h[0], h).toMatch(/[A-Z]/);
    }
    // Every set of steps folds, under its own heading.
    expect(html.match(/<details /g)).toHaveLength(3);
    expect(html.match(/<summary class="ss-summary"><h2 /g)).toHaveLength(3);
  });

  it("gives the iPhone steps for every Safari layout and iOS version, Chrome on iPhone, and email apps", async () => {
    const text = spoken(await page(UA.iphone));
    for (const words of [
      "Before you start: Sign in first so StoryStar opens already signed in.",
      "Tap the ••• button next to the web address, then tap Share.",
      "Don't see the ••• button? Tap the Share button, the square with an arrow.",
      "Scroll down and tap Add to Home Screen.",
      "Not in the list? Tap Edit Actions at the bottom and add it.",
      "If you see Open as Web App, leave it on.",
      "Tap Add, then open StoryStar from its new icon.",
      "Signed out in the app? Ask for a sign-in email and type the 6-digit code.",
      "Using Chrome on iPhone? Tap Share at the right of the address bar, then Add to Home Screen.",
      "Don't see Add to Home Screen? Open this page in Safari.",
    ])
      expect(text, words).toContain(words);
  });

  it("names the drawn buttons for screen readers and draws them in a brand token color", async () => {
    const html = await page(UA.iphone);
    expect(html).toContain('role="img" aria-label="the ••• button"');
    const icons = [...html.matchAll(/<svg[^>]*data-testid="home-screen-icon"[^>]*>/g)].map((m) => m[0]);
    expect(icons.length).toBe(4);
    for (const svg of icons) {
      expect(svg).toContain('stroke="currentColor"');
      expect(svg).toContain("text-delft");
    }
  });

  it("signs a signed-out parent in and back to these steps", async () => {
    const html = await page(UA.iphone);
    const iphone = html.slice(html.indexOf('id="iphone"'), html.indexOf('id="android"'));
    const link = iphone.match(/Before you start:[\s\S]*?<a [^>]*>Sign in<\/a>/);
    expect(link, "the Sign in link").not.toBeNull();
    expect(link![0]).toContain('href="/signin?next=%2Fhome-screen"');
  });

  it("tells a signed-in parent nothing about signing in first, and leaves sign-in out where there is none", async () => {
    session.user = { id: "u1", email: "parent@example.com" } as User;
    const signedIn = textOf(await page(UA.iphone));
    expect(signedIn).not.toContain("Sign in first");
    expect(signedIn).toContain("type the 6-digit code");
    session.user = null;
    session.mode = "single";
    const single = textOf(await page(UA.iphone));
    expect(single).not.toContain("Sign in first");
    expect(single).not.toContain("6-digit code");
  });

  it("gives Android's two names for the menu item", async () => {
    const text = spoken(await page(UA.android));
    expect(text).toContain("Tap Add to home screen or Install app.");
    expect(text).toContain("The words differ between Chrome versions");
    // The Install button after the steps is drawn only in the browser, once Chrome can install (e2e/home-screen.spec.ts).
  });

  it("shows a computer a QR code of this page, made on our own server as an inline SVG on a tile that stays light", async () => {
    const html = await page(UA.windows);
    const address = homeScreenUrl();
    expect(address).toBe(`${getConfig().APP_URL.replace(/\/$/, "")}${HOME_SCREEN_PATH}`);
    const tile = html.match(/<div data-theme="daytime" class="([^"]*)" data-testid="home-screen-qr-tile"><svg ([^>]*)><path fill="currentColor" d="([^"]+)"(?:\/>|><\/path>)<\/svg><\/div>/);
    expect(tile, "the QR tile").not.toBeNull();
    // Dark modules (ink) on a light tile (paper-raised): the Daytime tokens apply inside it in Bedtime too.
    expect(tile![1]).toContain("bg-paper-raised");
    expect(tile![1]).toContain("text-ink");
    expect(tile![2]).toContain(`aria-label="QR code for ${address.replace(/^https?:\/\//, "")}"`);
    expect(tile![3]).toBe(qrCode(address).path);
    expect(textOf(html)).toContain("Point your phone's camera at the code to open StoryStar there");
    // Never an image or a link to anywhere else: no outside QR service, no outside address at all.
    expect(html).not.toMatch(/<img|<iframe|<script|https?:\/\//);
    expect(fs.readFileSync("app/home-screen/page.tsx", "utf8")).not.toMatch(/https?:\/\//);
  });

  it("draws exactly the code's modules, with a quiet zone around them", () => {
    const text = "https://storystar.example/home-screen";
    const { modules } = create(text, { errorCorrectionLevel: "M" });
    const { size, path } = qrCode(text);
    expect(size).toBe(modules.size + QR_QUIET_ZONE * 2);
    const drawn = new Set<string>();
    for (const m of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\3z/g)) for (let i = 0; i < Number(m[3]); i++) drawn.add(`${Number(m[1]) + i},${m[2]}`);
    expect(path.replace(/M(\d+) (\d+)h(\d+)v1h-\3z/g, "")).toBe("");
    const dark = new Set<string>();
    for (let r = 0; r < modules.size; r++) for (let c = 0; c < modules.size; c++) if (modules.get(r, c)) dark.add(`${c + QR_QUIET_ZONE},${r + QR_QUIET_ZONE}`);
    expect(drawn).toEqual(dark);
  });

  it("has no button at all (so never a second persimmon one), and no em or en dash", async () => {
    const html = await page(UA.iphone);
    expect(html).not.toContain("ss-btn");
    expect(textOf(html)).not.toMatch(/[\u2013\u2014]/);
    for (const file of ["app/home-screen/page.tsx", "components/homeScreen/OpenForThisDevice.tsx", "components/homeScreen/icons.tsx", "components/HomeScreenTip.tsx", "components/brand/installedApp.ts", "lib/homeScreen/device.ts", "lib/homeScreen/qr.ts", "lib/homeScreen/address.ts"])
      expect(fs.readFileSync(file, "utf8"), file).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("links to the help page", () => {
  it("the footer's Help column has StoryStar on your phone, signed in or out", () => {
    for (const signedIn of [false, true]) {
      const html = renderToStaticMarkup(createElement(SiteFooter, { signedIn }));
      const help = html.slice(html.indexOf('aria-label="Help"'), html.indexOf('aria-label="About"'));
      expect(help).toContain('<a href="/home-screen">StoryStar on your phone</a>');
    }
  });

  it("the account page has a quiet StoryStar on your phone card with a Show me how link", async () => {
    await resetDb();
    session.user = await makeUser();
    const html = renderToStaticMarkup(await AccountPage({ searchParams: Promise.resolve({}) }));
    const card = html.match(/<section class="ss-card ss-home-tip[^"]*"[^>]*data-testid="account-phone-card">([\s\S]*?)<\/section>/);
    expect(card, "the card").not.toBeNull();
    expect(headingsOf(card![1])).toEqual(["StoryStar on your phone"]);
    const link = card![1].match(/<a [^>]*href="\/home-screen"[^>]*>Show me how<\/a>/);
    expect(link, "the Show me how link").not.toBeNull();
    expect(link![0]).toContain("ss-link");
    expect(card![1]).not.toContain("ss-btn");
    // The Install button after Show me how is drawn only in the browser, once Chrome can install (e2e/home-screen.spec.ts).
  });
});

describe("the tip on the book page", () => {
  it("is a quiet note with a Show me how link, hidden in the home screen app, with room for a hide control", () => {
    // The words go in as the tip's children, after "Tip:".
    const tip = (props: Omit<ComponentProps<typeof HomeScreenTip>, "children">) => renderToStaticMarkup(createElement(HomeScreenTip, props as ComponentProps<typeof HomeScreenTip>, "keep StoryStar close."));
    const plain = tip({});
    expect(plain).toMatch(/^<div class="ss-note ss-home-tip /);
    expect(textOf(plain)).toBe("Tip: keep StoryStar close. Show me how");
    expect(plain).toContain('href="/home-screen"');
    expect(plain).not.toContain("ss-btn");
    const hideable = tip({ dismiss: createElement("button", { type: "button", className: "ss-link" }, "Hide this tip") });
    expect(textOf(hideable)).toBe("Tip: keep StoryStar close. Show me how · Hide this tip");
  });

  const progress = (phase: "story" | "pictures"): BookProgress => ({ steps: [{ id: "art", label: "Painting the pictures", state: "working" }], illustrations: { done: 1, failed: 0, total: 12 }, failedJobs: 0, costUsd: 0, phase, percent: 30 });
  const live = (status: string, phase: "story" | "pictures", homeScreenTips = true) => renderToStaticMarkup(createElement(BookLive, { bookId: "b1", initial: { status, title: "Mia and the Moon", progress: progress(phase), view: null }, emailsWhenDone: true, homeScreenTips }));

  it("shows under the You can close this page line while the pictures are painted, and only then", () => {
    const painting = live("generating", "pictures");
    const close = painting.indexOf("You can close this page");
    const tip = painting.indexOf('data-testid="home-screen-tip"');
    expect(close).toBeGreaterThan(0);
    expect(tip).toBeGreaterThan(close);
    expect(textOf(painting)).toContain("Tip: put StoryStar on your home screen and this book is one tap away when it's ready. Show me how");
    expect(painting).not.toContain("Hide this tip");
    expect(live("generating", "story")).not.toContain("home-screen-tip");
    expect(live("failed", "pictures")).not.toContain("home-screen-tip");
    // Not once the parent hid the tips or opened the installed app (lib/homeScreen/tips.ts).
    expect(live("generating", "pictures", false)).not.toContain("home-screen-tip");
  });
});

describe("the first Your book is ready email", () => {
  let rec: RecordingEmail;
  let userId: string;
  let childId: string;
  let themeId: string;
  beforeEach(async () => {
    await resetDb();
    rec = new RecordingEmail();
    resetProviders({ email: rec });
    userId = (await makeUser("parent@example.com")).id;
    const child = await createChild(userId, { firstName: "Mia", age: 5, pronouns: "she", favorites: { colors: [], animals: [], foods: [], activities: [] }, friends: [] });
    if (!child.ok || !child.id) throw new Error(JSON.stringify(child));
    childId = child.id;
    themeId = (await db.theme.create({ data: { slug: "test-world", name: "Test world", config: {}, isBuiltIn: false, ownerId: userId } })).id;
  });
  const book = (title: string, status = "ready") => db.book.create({ data: { userId, childId, themeId, themeSnapshot: {}, childSnapshot: {}, title, status, style: "painted-whimsy", trimSize: "square-8.5", options: {} } });
  const persimmonButtons = (html: string) => html.match(/background:#c03f27;padding:4px/g)?.length ?? 0;

  it("carries one small line with the help page's address under the only button, in the text and the html", async () => {
    const first = await book("Mia and the Moon");
    await notifyBookReady(first.id);
    const [mail] = rec.to("parent@example.com");
    const url = homeScreenUrl();
    expect(mail.text).toBe(`The pictures for "Mia and the Moon" are finished. Open it to read it, change any page, or order a printed copy.\n\n${getConfig().APP_URL.replace(/\/$/, "")}/books/${first.id}\n\n${HOME_SCREEN_TIP}\n${url}`);
    expect(HOME_SCREEN_TIP).toBe("Tip: keep StoryStar one tap away on your phone. How to add it to your home screen:");
    const html = mail.html!;
    expect(persimmonButtons(html)).toBe(1);
    const button = html.indexOf("Open your book</a>");
    const tip = html.indexOf(HOME_SCREEN_TIP);
    expect(tip).toBeGreaterThan(button);
    // Small grey fine print, with the address as a delft link.
    expect(html.slice(html.lastIndexOf("<p ", tip), tip)).toContain("font-size:14px");
    expect(html.slice(tip)).toMatch(new RegExp(`^${escapeRe(HOME_SCREEN_TIP)} <a href="${escapeRe(url)}" style="color:#2e4c9e;[^"]*">${escapeRe(url.replace(/^https?:\/\//, ""))}</a></p>`));
  });

  it("is left out once the account has another ready book, and counts only books that are ready", async () => {
    await book("The failed one", "failed");
    const first = await book("Mia and the Moon");
    await notifyBookReady(first.id);
    const second = await book("Mia and the Sea");
    await notifyBookReady(second.id);
    const [a, b] = rec.to("parent@example.com");
    expect(a.text).toContain(HOME_SCREEN_TIP);
    expect(a.html).toContain(HOME_SCREEN_TIP);
    expect(b.subject).toBe("Ready to read: Mia and the Sea");
    expect(b.text).not.toContain(HOME_SCREEN_TIP);
    expect(b.html).not.toContain(HOME_SCREEN_TIP);
    expect(b.html).not.toContain(HOME_SCREEN_PATH);
    expect(persimmonButtons(b.html!)).toBe(1);
    // Another parent's ready book never counts.
    const other = await makeUser("other@example.com");
    const theirs = await db.book.create({ data: { userId: other.id, childId, themeId, themeSnapshot: {}, childSnapshot: {}, title: "Their book", status: "ready", style: "painted-whimsy", trimSize: "square-8.5", options: {} } });
    await notifyBookReady(theirs.id);
    expect(rec.to("other@example.com")[0].text).toContain(HOME_SCREEN_TIP);
  });

  it("is left out for an account that has opened the installed app, as the tips on the pages are", async () => {
    await db.user.update({ where: { id: userId }, data: { homeScreenAppAt: new Date() } });
    const first = await book("Mia and the Moon");
    await notifyBookReady(first.id);
    const [mail] = rec.to("parent@example.com");
    expect(mail.subject).toBe("Ready to read: Mia and the Moon");
    expect(mail.text).not.toContain(HOME_SCREEN_TIP);
    expect(mail.html).not.toContain(HOME_SCREEN_TIP);
  });

  /** A book.cover job for this book; a redraw (only ever of a finished book) carries `redraw`. */
  const coverJob = (bookId: string, redraw: boolean) => db.generationJob.create({ data: { type: "book.cover", status: "succeeded", payload: redraw ? { redraw: true } : {}, userId, bookId } });

  it("comes once: not again when the same book is ready again after its cover is redrawn or its drawing switched", async () => {
    const only = await book("Mia and the Moon");
    await coverJob(only.id, false);
    await notifyBookReady(only.id);
    expect(rec.to("parent@example.com")[0].text).toContain(HOME_SCREEN_TIP);
    // A new cover: the book goes back to generating, then ready, and the email comes again without the tip.
    await coverJob(only.id, true);
    await db.book.update({ where: { id: only.id }, data: { title: "Mia and the Moon again" } });
    await notifyBookReady(only.id);
    const again = rec.to("parent@example.com")[1];
    expect(again.subject).toBe("Ready to read: Mia and the Moon again");
    expect(again.text).not.toContain(HOME_SCREEN_TIP);
    // A switch to someone's current drawing, with no new cover.
    const switched = await db.book.create({ data: { userId, childId, themeId, themeSnapshot: {}, childSnapshot: {}, title: "Mia and the Sea", status: "ready", style: "painted-whimsy", trimSize: "square-8.5", options: {}, outline: { drawingSwitch: { at: new Date().toISOString(), personId: "p1", sheetId: "s1", name: "Mia", oldCover: null } } } });
    await db.book.update({ where: { id: only.id }, data: { status: "failed" } });
    await notifyBookReady(switched.id);
    expect(rec.to("parent@example.com")[2].text).not.toContain(HOME_SCREEN_TIP);
  });

  it("is left out while an earlier book is being drawn again, but a book still being made for the first time doesn't count", async () => {
    const earlier = await book("Mia and the Moon", "generating");
    await coverJob(earlier.id, false);
    await book("Mia and the Stars", "generating");
    const first = await book("Mia and the Sea");
    await notifyBookReady(first.id);
    expect(rec.to("parent@example.com")[0].text).toContain(HOME_SCREEN_TIP);
    // The earlier one was finished and its cover is being redrawn: it reached the parent first.
    await coverJob(earlier.id, true);
    await db.book.update({ where: { id: first.id }, data: { title: "Mia and the Sea again" } });
    await notifyBookReady(first.id);
    expect(rec.to("parent@example.com")[1].text).not.toContain(HOME_SCREEN_TIP);
  });
});
