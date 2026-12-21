import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { User } from "@prisma/client";
import { resetConfigCache } from "@/lib/config";

// The layout and the hub read the signed-in person, their cart and credits; here it's whatever the test says.
const session = vi.hoisted(() => ({ user: null as User | null, path: "/", inCart: 0 }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getOptionalUser: async () => session.user, authMode: () => "single" }));
vi.mock("@/lib/orders/cart", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/orders/cart")>()), cartCount: async () => session.inCart }));
vi.mock("@/lib/credits", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/credits")>()), getCredits: async () => ({ enabled: true, balanceUsd: 3 }) }));
// Outside Next.js: "not found" throws as it does there, and the header's current page is the test's.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  notFound: () => {
    throw new Error("not found");
  },
  usePathname: () => session.path,
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));

import { ADMIN_HOME, ADMIN_MENU_LINKS, ADMIN_PAGES } from "@/lib/adminPages";
import RootLayout from "@/app/layout";
import AdminHome, { metadata } from "@/app/admin/page";

const ADMIN = "owner@storystar.test";
const PARENT = "parent@storystar.test";
const user = (email: string) => ({ id: `user_${email.split("@")[0]}`, email, ageConfirmedAt: new Date() }) as User;
const pageFile = (href: string) => `app${href}/page.tsx`;
const thrown = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (err) {
    return (err as Error).message;
  }
  return "rendered";
};

/** House rules: no dashes, and headings start with a capital and have no comma. */
function expectHouseRules(html: string) {
  expect(html).not.toMatch(/[\u2014\u2013]/);
  const headings = [...html.matchAll(/<h[1-3][^>]*>([^<]*)<\/h[1-3]>/g)].map((m) => m[1]);
  expect(headings.length).toBeGreaterThan(0);
  for (const heading of headings) {
    expect(heading).toMatch(/^[A-Z]/);
    expect(heading).not.toContain(",");
  }
}

/** The page as the layout renders it for this person (with this many books in their cart), split into the header's parts. */
async function header(who: string | null, inCart = 0) {
  session.user = who ? user(who) : null;
  session.inCart = inCart;
  const html = renderToStaticMarkup(await RootLayout({ children: createElement("p", null, "The page") }));
  const headerTag = html.match(/<header class="([^"]*)"/)?.[1] ?? "";
  const nav = html.match(/<nav class="ss-nav" id="main-nav"[\s\S]*?<\/nav>/)?.[0] ?? "";
  const group = nav.match(/<div class="ss-nav__group"[\s\S]*?<\/div>/)?.[0] ?? "";
  return { html, headerTag, nav, group, outside: group ? nav.replace(group, "") : nav };
}
/** The links in a piece of markup, as [href, text] (the credits badge, with its amount in a pill, isn't one of them). */
const anchors = (html: string) => [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map((m) => [m[1], m[2]]);
const hrefs = (html: string) => anchors(html).map(([href]) => href);

beforeEach(() => {
  process.env.ADMIN_EMAILS = ADMIN;
  resetConfigCache();
});
afterEach(() => {
  delete process.env.ADMIN_EMAILS;
  resetConfigCache();
  session.user = null;
  session.path = "/";
  session.inCart = 0;
});

describe("the list of admin pages", () => {
  it("names every admin page once, each with a page file, a short label and a purpose", () => {
    const paths = ADMIN_PAGES.map((p) => p.href);
    expect(new Set(paths).size).toBe(paths.length);
    expect(new Set(ADMIN_PAGES.map((p) => p.label)).size).toBe(ADMIN_PAGES.length);
    for (const p of ADMIN_PAGES) {
      expect(existsSync(pageFile(p.href)), p.href).toBe(true);
      // Labels are card titles and menu links: a capital first, no comma, a few words.
      expect(p.label).toMatch(/^[A-Z][^,]*$/);
      expect(p.label.split(" ").length).toBeLessThanOrEqual(3);
      expect(p.purpose.length).toBeGreaterThan(20);
      expect(`${p.label} ${p.purpose}`).not.toMatch(/[\u2014\u2013]/);
    }
  });

  it("covers every page under app/admin and Themes, the owner's Users and Health among them", () => {
    const underAdmin = readdirSync("app/admin", { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(`app/admin/${d.name}/page.tsx`))
      .map((d) => `/admin/${d.name}`);
    expect(underAdmin.length).toBeGreaterThanOrEqual(6);
    const listed = ADMIN_PAGES.map((p) => p.href);
    for (const href of underAdmin) expect(listed, href).toContain(href);
    expect(listed).toEqual(expect.arrayContaining(["/admin/users", "/admin/health", "/admin/accounts", "/admin/orders", "/admin/support", "/admin/spend", "/themes"]));
    expect(ADMIN_HOME).toEqual({ href: "/admin", label: "Admin" });
  });

  it("each admin page turns away non-admins and links back to the hub at its top", () => {
    for (const p of ADMIN_PAGES.filter((p) => p.href.startsWith("/admin/"))) {
      const src = readFileSync(pageFile(p.href), "utf8");
      expect(src, p.href).toMatch(/if \(!isAdmin(Email)?\([^)]*\)\) notFound\(\);/);
      // The back link comes before the page's own heading.
      expect(src.indexOf("<BackToAdmin />"), p.href).toBeGreaterThan(0);
      expect(src.indexOf("<BackToAdmin />"), p.href).toBeLessThan(src.indexOf("<h1"));
    }
    // Themes is for admins only too, so its way back to the hub always shows; its other two pages
    // turn away non-admins the same way and keep their own way back to Themes.
    const themes = readFileSync("app/themes/page.tsx", "utf8");
    expect(themes).toMatch(/if \(!isAdminEmail\(user\.email\)\) notFound\(\);/);
    expect(themes).toMatch(/^\s*<BackToAdmin \/>$/m);
    expect(themes).not.toMatch(/&& <BackToAdmin \/>/);
    expect(themes.indexOf("<BackToAdmin />")).toBeLessThan(themes.indexOf("<h1"));
    for (const file of ["app/themes/new/page.tsx", "app/themes/[id]/page.tsx"]) {
      const src = readFileSync(file, "utf8");
      expect(src, file).toMatch(/if \(!isAdminEmail\(user\.email\)\) notFound\(\);/);
      expect(src.indexOf('href="/themes"'), file).toBeGreaterThan(0);
      expect(src.indexOf('href="/themes"'), file).toBeLessThan(src.indexOf("<h1"));
    }
  });
});

describe("the header's links", () => {
  it("an admin gets one Admin link in place of Themes and Support, and the menu's labelled Admin group with every admin page", async () => {
    session.path = "/admin/health";
    const { headerTag, nav, group, outside } = await header(ADMIN);
    expect(hrefs(outside)).toEqual(["/", "/people/new", "/orders", "/admin", "/account"]);
    expect(outside).toContain('data-testid="credit-balance"');
    // The Admin link is for the nav beside the wordmark; the open menu panel shows the group instead (storystar.css).
    expect(outside).toMatch(/<a class="ss-wavy ss-nav__inline-only" href="\/admin">Admin<\/a>/);
    expect(nav.match(/ss-nav__inline-only/g)).toHaveLength(1);
    // The group is inside the nav the menu button opens, labelled for screen readers too.
    expect(group).toContain('role="group"');
    expect(group).toContain('aria-labelledby="admin-menu-label"');
    expect(group).toMatch(/<p class="ss-nav__group-label" id="admin-menu-label">Admin<\/p>/);
    expect(anchors(group)).toEqual([["/admin", "All admin pages"], ...ADMIN_PAGES.map((p) => [p.href, p.label])]);
    expect(ADMIN_MENU_LINKS.map((l) => l.href)).toEqual(["/admin", ...ADMIN_PAGES.map((p) => p.href)]);
    expect(hrefs(group)).toEqual(expect.arrayContaining(["/admin/users", "/admin/health"]));
    // The page you're on is marked.
    expect(group.match(/<a [^>]*aria-current="page"[^>]*>([^<]*)<\/a>/g)).toEqual([expect.stringMatching(/href="\/admin\/health"[^>]*>Site health<\/a>$/)]);
    // An admin's nav folds into the menu button below desktop width, so the group is there on tablets too.
    expect(headerTag).toContain("ss-header--long-nav");
    expect(headerTag).not.toContain("ss-header--longer-nav");
    expect(nav).not.toMatch(/[\u2014\u2013]/);
  });

  it("with books in the cart the admin's Cart link comes before Admin, and the nav folds up to a wider screen", async () => {
    const { headerTag, outside, group } = await header(ADMIN, 2);
    expect(anchors(outside).map(([, text]) => text)).toEqual(["My books and characters", "Add family members", "Orders", "Cart (2)", "Admin", "Account"]);
    expect(hrefs(group)).toEqual(ADMIN_MENU_LINKS.map((l) => l.href));
    expect(headerTag).toContain("ss-header--long-nav");
    expect(headerTag).toContain("ss-header--longer-nav");
  });

  it("a parent who isn't an admin sees no change: no Admin link, no group, no admin pages", async () => {
    const { html, headerTag, nav, group } = await header(PARENT);
    expect(hrefs(nav)).toEqual(["/", "/people/new", "/orders", "/account"]);
    expect(group).toBe("");
    expect(nav).not.toContain("ss-nav__group");
    expect(nav).not.toContain("ss-nav__inline-only");
    expect(html).not.toContain('data-testid="admin-menu"');
    expect(hrefs(html).some((href) => href.startsWith("/admin") || href.startsWith("/themes"))).toBe(false);
    expect(headerTag).not.toContain("long-nav");
    // Their Cart folds the nav as before.
    const withCart = await header(PARENT, 1);
    expect(hrefs(withCart.nav)).toEqual(["/", "/people/new", "/orders", "/cart", "/account"]);
    expect(withCart.headerTag).toContain("ss-header--long-nav");
    expect(withCart.headerTag).not.toContain("longer-nav");
  });

  it("a visitor sees the homepage links and no admin links", async () => {
    const { nav, group } = await header(null);
    expect(hrefs(nav)).toEqual(["/#how", "/#stories", "/examples"]);
    expect(group).toBe("");
  });
});

describe("the Admin hub at /admin", () => {
  it("lists every admin page for an admin, each card a link with its purpose", async () => {
    session.user = user(ADMIN);
    const html = renderToStaticMarkup(await AdminHome());
    expect(html).toMatch(/<h1 class="heading">Admin<\/h1>/);
    for (const p of ADMIN_PAGES) {
      expect(html).toContain(`href="${p.href}"`);
      expect(html).toContain(`<h2 class="title text-ink">${p.label}</h2>`);
    }
    const cards = [...html.matchAll(/<li[^>]*><a [^>]*href="([^"]*)"[^>]*><h2[^>]*>([^<]*)<\/h2><p[^>]*>([^<]*)<\/p><\/a><\/li>/g)];
    expect(cards.map((m) => m[1])).toEqual(ADMIN_PAGES.map((p) => p.href));
    expect(cards.every((m) => m[3].length > 20)).toBe(true);
    // Nothing on the hub needs the one persimmon button.
    expect(html).not.toContain("ss-btn--primary");
    expectHouseRules(html);
    expect(metadata.title).toBe("Admin | StoryStar");
  });

  it("is not found for anyone else", async () => {
    session.user = user(PARENT);
    expect(await thrown(() => AdminHome())).toBe("not found");
  });
});
