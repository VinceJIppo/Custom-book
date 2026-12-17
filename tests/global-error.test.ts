import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { db } from "@/lib/db";
import { log } from "@/lib/log";
import { resetConfigCache } from "@/lib/config";
import { THEME_SCRIPT } from "@/components/brand/theme";
import { makeUser, resetDb } from "./helpers";

// The header reads the path; outside Next.js there is none.
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), usePathname: () => "/" }));

import GlobalError from "@/app/global-error";
import RootLayout from "@/app/layout";
import { getCurrentUser, requireUser } from "@/lib/auth";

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

const render = (error: unknown) => renderToStaticMarkup(createElement(GlobalError, { error, reset: () => {}, retry: () => {} }));

describe("the page shown when even the header couldn't be built (app/global-error.tsx)", () => {
  it("is a whole branded document: its own html and body, the theme script, one persimmon Try again and a quiet link home", () => {
    const html = render(Object.assign(new Error("An error occurred in the Server Components render."), { digest: "2283764829" }));
    expect(html).toMatch(/^<html lang="en">/);
    expect(html).toContain("<body");
    expect(html).toContain("bg-paper");
    expect(html).toContain(THEME_SCRIPT.slice(0, 60));
    expect(html).toContain('<symbol id="ss-s"');
    expect(html).toContain("<h1 class=\"heading\">This page couldn&#x27;t load</h1>");
    expect(html).toContain("Something went wrong on our side.");
    expect(html.match(/ss-btn--primary/g) ?? []).toHaveLength(1);
    expect(html).toMatch(/<button type="button" class="ss-btn ss-btn--primary" data-testid="global-error-retry">Try again<\/button>/);
    expect(html).toMatch(/<a href="\/" class="ss-link[^"]*">Go to the home page<\/a>/);
    expect(html).toContain("Reference: 2283764829");
    // Nothing of the real error reaches the page.
    expect(html).not.toContain("Server Components render");
    expectHouseRules(html);
  });

  it("an error in the browser has no reference", () => {
    const html = render(new TypeError("Cannot read properties of undefined"));
    expect(html).toContain("Something went wrong while showing it.");
    expect(html).not.toContain("Reference:");
    expect(html).not.toContain("Cannot read properties");
    expectHouseRules(html);
    // Whatever was thrown, even something that isn't an Error.
    expect(render("oops")).toContain("This page couldn&#x27;t load");
  });
});

describe("the root layout when the session lookup fails", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetConfigCache();
  });

  it("shows the header signed out and logs it, instead of failing the whole page", async () => {
    await resetDb();
    const error = vi.spyOn(log, "error").mockImplementation(() => undefined);
    // Your own computer signs everyone in as one account, looked up in the database each request.
    vi.spyOn(db.user, "upsert").mockRejectedValue(new Error("Timed out fetching a new connection from the connection pool"));
    const html = renderToStaticMarkup(await RootLayout({ children: createElement("p", null, "the page") }));
    expect(html).toContain("the page");
    // The signed-out header: How it works and Stories, not the account's links.
    expect(html).toContain('href="/#how"');
    expect(html).not.toContain('href="/account"');
    expect(error).toHaveBeenCalledWith("Couldn't look up the session for the header, so it shows signed out", { err: "Timed out fetching a new connection from the connection pool" });
    // A page that needs the account still fails (it shows app/error.tsx inside the layout).
    await expect(requireUser()).rejects.toThrow("Timed out fetching");
    await expect(getCurrentUser()).rejects.toThrow("Timed out fetching");
  });

  it("shows the signed-in header when the lookup works", async () => {
    await resetDb();
    await makeUser("parent@storystar.local");
    const html = renderToStaticMarkup(await RootLayout({ children: createElement("p", null, "the page") }));
    expect(html).toContain('href="/account"');
  });

  it("lets Next.js's own signals through (a redirect is never swallowed)", async () => {
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/signin;307;" });
    vi.spyOn(db.user, "upsert").mockRejectedValue(redirect);
    const error = vi.spyOn(log, "error").mockImplementation(() => undefined);
    await expect(RootLayout({ children: null })).rejects.toBe(redirect);
    expect(error).not.toHaveBeenCalled();
  });
});
