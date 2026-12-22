import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => "/children/abc/character",
}));

import ErrorPage from "@/app/error";
import { reportErrorOnce } from "@/components/clientReport";

const render = (error: unknown) => renderToStaticMarkup(createElement(ErrorPage, { error, retry: () => {} }));

/** House rules: no dashes, and headings start with a capital and have no comma. */
function expectHouseRules(html: string) {
  expect(html).not.toMatch(/[\u2014\u2013]/);
  for (const [, heading] of html.matchAll(/<h[1-3][^>]*>([^<]*)<\/h[1-3]>/g)) {
    expect(heading).toMatch(/^[A-Z]/);
    expect(heading).not.toContain(",");
  }
  expect(html.match(/ss-btn--primary/g) ?? []).toHaveLength(1);
}

describe("the error page", () => {
  it("says the connection dropped (never 'something went wrong on our side') when a request never went through", () => {
    // Safari, Chrome and Firefox name a dropped request differently.
    for (const error of [new TypeError("Load failed"), new TypeError("Failed to fetch"), new TypeError("NetworkError when attempting to fetch resource.")]) {
      const html = render(error);
      expect(html, error.message).toContain('data-testid="error-connection"');
      expect(html).toContain("We couldn&#x27;t reach StoryStar");
      expect(html).toContain("Check your signal and try again. Your books and photos are safe.");
      expect(html).not.toContain("Something went wrong on our side");
      expectHouseRules(html);
    }
  });

  it("an answer that never came (a proxy answered instead) has its own words: it may still finish, so reload and check first", () => {
    const html = render(new Error("An unexpected response was received from the server."));
    expect(html).toContain('data-testid="error-no-answer"');
    expect(html).toContain("We didn&#x27;t get an answer in time");
    expect(html).toContain("It may still finish. Reload to check before trying again.");
    // Never that nothing changed: the server may have done the work.
    expect(html).not.toContain("nothing changed");
    expect(html).not.toContain("Something went wrong on our side");
    expect(html).toMatch(/<button class="ss-btn ss-btn--primary">Reload page<\/button>/);
    expectHouseRules(html);
  });

  it("keeps the other pages as they were: a page from before an update, and a real error with its reference", () => {
    expect(render(Object.assign(new Error("Server Action \"7f\" was not found on the server."), { name: "UnrecognizedActionError" }))).toContain("StoryStar was just updated");
    const real = render(Object.assign(new Error("boom"), { digest: "123abc" }));
    expect(real).toContain("Something went wrong on our side");
    expect(real).toContain("Reference: 123abc");
    // An ordinary TypeError from a bug is not a dropped connection.
    expect(render(new TypeError("Cannot read properties of undefined"))).toContain("Something went wrong on our side");
  });
});

describe("the error pages' report (components/clientReport.ts)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("goes out once per error, however often the page is drawn again, and each new error goes out too", () => {
    const beacon = vi.fn((_url: string, _body: Blob) => true);
    vi.stubGlobal("navigator", { sendBeacon: beacon, userAgent: "test" });
    const first = new Error("An unexpected response was received from the server.");
    const report = () => ({ kind: "page-error", sort: "no-answer", digest: "", path: "/books/b1" });
    expect(reportErrorOnce(first, report)).toBe(true);
    expect(reportErrorOnce(first, report)).toBe(false);
    expect(reportErrorOnce(first, report)).toBe(false);
    expect(beacon).toHaveBeenCalledTimes(1);
    expect(beacon.mock.calls[0][0]).toBe("/api/client-report");
    expect(reportErrorOnce(Object.assign(new Error("boom"), { digest: "77" }), () => ({ kind: "page-error", sort: "error", digest: "77", path: "/" }))).toBe(true);
    expect(beacon).toHaveBeenCalledTimes(2);
  });

  it("sends the report's own words, and falls back to a keepalive fetch where there's no beacon", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("navigator", { userAgent: "test" });
    vi.stubGlobal("fetch", fetcher);
    reportErrorOnce(new Error("x"), () => ({ kind: "page-error", sort: "error", digest: "", path: "/cart" }));
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/client-report");
    expect(init).toMatchObject({ method: "POST", keepalive: true });
    expect(JSON.parse(String(init.body))).toEqual({ kind: "page-error", sort: "error", digest: "", path: "/cart" });
  });

  it("never breaks the error page when the browser can't send it", () => {
    vi.stubGlobal("navigator", {
      sendBeacon: () => {
        throw new Error("blocked");
      },
    });
    vi.stubGlobal("fetch", () => {
      throw new Error("blocked");
    });
    expect(() => reportErrorOnce(new Error("y"), () => ({ kind: "page-error", sort: "error", digest: "", path: "/" }))).not.toThrow();
  });
});
