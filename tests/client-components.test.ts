import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

// The components' hooks run in a small stand-in for React (tests/hookHarness.ts): there is no browser here.
const harness = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import("./hookHarness").makeHookHarness> }));
const nav = vi.hoisted(() => ({ path: "/", refresh: () => {} }));
vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  const pick = <K extends "useState" | "useRef" | "useEffect" | "useTransition">(name: K) => ((...args: unknown[]) => (harness.current!.hooks[name] as (...a: unknown[]) => unknown)(...args)) as unknown as (typeof real)[K];
  return { ...real, useState: pick("useState"), useRef: pick("useRef"), useEffect: pick("useEffect"), useTransition: pick("useTransition") };
});
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => nav.path,
  useRouter: () => ({ refresh: () => nav.refresh() }),
}));

import { makeHookHarness } from "./hookHarness";
import { CreditBadge } from "@/components/CreditBadge";
import { AutoRefresh, REFRESH_MS, WATCH_LIMIT_MS } from "@/components/AutoRefresh";

/** A stand-in for the browser's document: shown, with its visibilitychange listeners. */
class FakeDocument {
  hidden = false;
  private listeners = new Set<() => void>();
  addEventListener(_type: string, fn: () => void) {
    this.listeners.add(fn);
  }
  removeEventListener(_type: string, fn: () => void) {
    this.listeners.delete(fn);
  }
  // The page's code files, read for a report's build (components/clientReport.ts pageBuild).
  querySelectorAll() {
    return [{ src: "https://storystar.test/_next/static/chunks/app.js?dpl=abc123" }];
  }
}

beforeEach(() => {
  harness.current = makeHookHarness();
  nav.path = "/";
  nav.refresh = () => {};
});
afterEach(() => {
  harness.current?.unmount();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const html = (el: unknown) => renderToStaticMarkup(el as ReactElement);
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("the header's credit balance (components/CreditBadge.tsx)", () => {
  it("asks for nothing on the page that brought its balance, and asks again on each later page", async () => {
    const fetcher = vi.fn(async () => Response.json({ balanceUsd: 3.25 }));
    vi.stubGlobal("fetch", fetcher);
    const h = harness.current!;
    nav.path = "/books/b1";
    expect(html(h.render(CreditBadge, { initial: 5 }))).toContain("$5.00");
    // Drawn again on the same page (a re-render, React's double run of effects): still nothing.
    h.render(CreditBadge, { initial: 5 });
    expect(fetcher).not.toHaveBeenCalled();
    // Another page (the header isn't drawn again on the way): the balance is asked for.
    nav.path = "/cart";
    h.render(CreditBadge, { initial: 5 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await flush();
    expect(html(h.render(CreditBadge, { initial: 5 }))).toContain("$3.25");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("a header drawn again by the server (a refresh) shows the balance it brings", () => {
    vi.stubGlobal("fetch", vi.fn());
    const h = harness.current!;
    expect(html(h.render(CreditBadge, { initial: 5 }))).toContain("$5.00");
    expect(html(h.render(CreditBadge, { initial: 0.5 }))).toContain("$0.50");
  });
});

describe("a page waiting for its work (components/AutoRefresh.tsx)", () => {
  /** Answers app/api/busy the way `answer` says, counting each ask. */
  function busyRoute(answer: () => Response | Promise<Response>) {
    const asks: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        asks.push(url);
        return answer();
      }),
    );
    return asks;
  }

  it("asks app/api/busy for what the page watches, and re-renders the page only once the stamp changes", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("document", new FakeDocument());
    const refresh = vi.fn();
    nav.refresh = refresh;
    let stamp = "a";
    const asks = busyRoute(() => Response.json({ busy: true, stamp }));
    const h = harness.current!;
    expect(h.render(AutoRefresh, { active: true, what: "book", id: "b1" })).toBeNull();
    await vi.advanceTimersByTimeAsync(3 * REFRESH_MS);
    expect(asks).toEqual(Array(3).fill("/api/busy?what=book&id=b1"));
    expect(refresh).not.toHaveBeenCalled();
    stamp = "b";
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    // A busy server's 503 never re-renders the page (and never turns it into an error page); the third in a row is reported, once.
    const beacon = vi.fn((_url: string, _body: Blob) => true);
    vi.stubGlobal("navigator", { sendBeacon: beacon, userAgent: "Mozilla/5.0 (iPhone)" });
    vi.stubGlobal("location", { pathname: "/books/b1/edit" });
    busyRoute(() => new Response(JSON.stringify({ error: "Busy" }), { status: 503, headers: { "Retry-After": "10" } }));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(beacon).toHaveBeenCalledTimes(1);
    expect(beacon.mock.calls[0][0]).toBe("/api/client-report");
    expect(JSON.parse(await beacon.mock.calls[0][1].text())).toMatchObject({ kind: "poll", what: "refresh", why: "http-503", asks: 3, path: "/books/b1/edit", pageBuild: "abc123", ua: "Mozilla/5.0 (iPhone)" });
  });

  it("a report the browser can't send never stops the checks", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("document", new FakeDocument());
    vi.stubGlobal("location", undefined);
    const asks = busyRoute(() => new Response(null, { status: 502 }));
    harness.current!.render(AutoRefresh, { active: true, what: "cart" });
    await vi.advanceTimersByTimeAsync(5000 + 5000 + 10_000 + 20_000 + 40_000);
    expect(asks).toHaveLength(5);
    expect(asks[0]).toBe("/api/busy?what=cart&id=");
  });

  it("stops after 30 minutes with nothing new, with a quiet Check again that asks at once", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("document", new FakeDocument());
    const refresh = vi.fn();
    nav.refresh = refresh;
    let stamp = "a";
    const asks = busyRoute(() => Response.json({ busy: true, stamp }));
    const h = harness.current!;
    h.render(AutoRefresh, { active: true, what: "drawing", id: "c1" });
    await vi.advanceTimersByTimeAsync(WATCH_LIMIT_MS + REFRESH_MS);
    const stopped = h.render(AutoRefresh, { active: true, what: "drawing", id: "c1" }) as ReactElement;
    const markup = html(stopped);
    expect(markup).toContain('data-testid="auto-refresh-stopped"');
    expect(markup).toContain("This page has stopped checking for news.");
    // Held at the bottom of the window, so a parent scrolled to the status sees it and nothing on the page moves.
    expect(markup).toMatch(/<p class="[^"]*\bfixed inset-x-4 bottom-4\b[^"]*\bmax-w-md\b[^"]*"/);
    expect(markup).toMatch(/<button type="button" class="ss-link [^"]*"[^>]*>Check again<\/button>/);
    // Quiet: never a persimmon button.
    expect(markup).not.toContain("ss-btn");
    const asked = asks.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(asks).toHaveLength(asked);
    // The drawing finished meanwhile: Check again asks at once and re-renders the page.
    stamp = "b";
    const button = (stopped.props as { children: ReactElement[] }).children[1] as ReactElement<{ onClick: () => void }>;
    button.props.onClick();
    expect(h.render(AutoRefresh, { active: true, what: "drawing", id: "c1" })).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    expect(asks).toHaveLength(asked + 1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("asks nothing once the page says its work is done", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("document", new FakeDocument());
    const asks = busyRoute(() => Response.json({ busy: false, stamp: "z" }));
    const h = harness.current!;
    h.render(AutoRefresh, { active: false, what: "order", id: "o1" });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(asks).toEqual([]);
  });
});

describe("the print files' wait note on the order page (components/WaitNote.tsx)", () => {
  it("moves from a few minutes to taking longer than usual as the clock passes, without the page being drawn again", async () => {
    const { WaitNote, waitNoteText } = await import("@/components/WaitNote");
    const since = Date.UTC(2026, 11, 21, 12, 0);
    expect(waitNoteText(since, since + 30_000)).toBe("This usually takes a few minutes.");
    expect(waitNoteText(since, since + 60_000)).toBe("This usually takes a few minutes (started 1 minute ago).");
    expect(waitNoteText(since, since + 9 * 60_000)).toBe("This usually takes a few minutes (started 9 minutes ago).");
    expect(waitNoteText(since, since + 10 * 60_000)).toBe("This is taking longer than usual (started 10 minutes ago).");
    expect(waitNoteText(null, since)).toBe("This usually takes a few minutes.");

    vi.useFakeTimers({ now: since + 2 * 60_000 });
    const h = harness.current!;
    const props = { since: new Date(since).toISOString(), serverNow: since + 2 * 60_000 };
    // The first text is the server's, the same in the browser.
    expect(html(h.render(WaitNote, props))).toBe("This usually takes a few minutes (started 2 minutes ago).");
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(html(h.render(WaitNote, props))).toBe("This is taking longer than usual (started 11 minutes ago).");
  });
});
