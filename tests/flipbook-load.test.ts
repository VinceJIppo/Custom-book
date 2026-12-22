import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

// The component's hooks run in a small stand-in for React (tests/hookHarness.ts): there is no browser here.
const harness = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import("./hookHarness").makeHookHarness> }));
vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  const pick = <K extends "useState" | "useRef" | "useEffect">(name: K) => ((...args: unknown[]) => (harness.current!.hooks[name] as (...a: unknown[]) => unknown)(...args)) as unknown as (typeof real)[K];
  return { ...real, useState: pick("useState"), useRef: pick("useRef"), useEffect: pick("useEffect"), useCallback: (fn: unknown) => fn, useSyncExternalStore: (_sub: unknown, now: () => unknown) => now() };
});
vi.mock("@/lib/print/fitText", () => ({ fitTextIn: () => {} }));

import { makeHookHarness } from "./hookHarness";
import { Flipbook } from "@/components/flipbook/Flipbook";

type Props = Record<string, unknown> & { children?: unknown };
const book = { contentKey: "k1", title: "Robin", coverLine: "", trim: { heightIn: 8, widthIn: 8 }, pages: [], backBlurb: "", theme: {}, cover: {} };

/** Every element in a drawn tree, components not opened. */
function* elements(node: unknown): Generator<ReactElement<Props>> {
  if (Array.isArray(node)) for (const n of node) yield* elements(n);
  else if (node && typeof node === "object" && "props" in node) {
    yield node as ReactElement<Props>;
    yield* elements((node as ReactElement<Props>).props.children);
  }
}
const byTestId = (tree: unknown, id: string) => [...elements(tree)].find((e) => e.props["data-testid"] === id);

const reload = vi.fn();
let sent: Array<Record<string, unknown>> = [];
beforeEach(() => {
  harness.current = makeHookHarness();
  sent = [];
  reload.mockClear();
  const box = () => ({ className: "", appendChild: () => {}, remove: () => {}, querySelectorAll: () => [] });
  vi.stubGlobal("window", { matchMedia: () => ({ matches: false }), addEventListener: () => {}, removeEventListener: () => {}, location: { reload } });
  vi.stubGlobal("document", { createElement: box, fonts: { ready: Promise.resolve() }, querySelectorAll: () => [{ src: "https://storystar.test/_next/static/chunks/app.js?dpl=abc123" }] });
  vi.stubGlobal("location", { pathname: "/books/b1" });
  vi.stubGlobal("navigator", { onLine: true, sendBeacon: (_url: string, b: { parts: string[] }) => (sent.push(JSON.parse(b.parts[0])), true) });
  vi.stubGlobal(
    "Blob",
    class {
      constructor(public parts: string[]) {}
    },
  );
});
afterEach(() => {
  harness.current?.unmount();
  vi.unstubAllGlobals();
});

/** Draws the page-turning book, gives it its two places on the page, and lets it load its code. */
async function open() {
  const shell = Flipbook({ book: book as never }) as ReactElement<Props>;
  const PageTurner = shell.type as (p: Props) => unknown;
  const h = harness.current!;
  const place = { appendChild: () => {}, querySelectorAll: () => [] };
  const first = h.render(PageTurner, { book });
  for (const e of elements(first)) if (e.props.ref && (e.props["data-testid"] === "flipbook" || e.props.className === "flip-source")) (e.props.ref as { current: unknown }).current = place;
  // Another content key builds the book again, now that both places are there.
  h.render(PageTurner, { book: { ...book, contentKey: "k2" } });
  await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0));
  return h.render(PageTurner, { book: { ...book, contentKey: "k2" } });
}

describe("the book preview when its page-turning code doesn't come (components/flipbook/Flipbook.tsx)", () => {
  afterEach(() => vi.doUnmock("page-flip"));

  /** The code file is gone or can't be reached: the import itself fails. */
  const gone = () =>
    vi.doMock("page-flip", () => {
      throw new Error("Failed to load chunk /_next/static/chunks/flip.js?dpl=abc123");
    });

  it.each([
    ["a deploy replaced it", true, "stale", "StoryStar was just updated. Reload the page and try again."],
    ["there is no connection", false, "offline", "We couldn&#x27;t reach StoryStar. Check your signal, then reload the page."],
  ])("%s: says so with a Reload button instead of a blank preview, and reports it once", async (_name, onLine, sort, words) => {
    Object.assign(navigator, { onLine });
    gone();
    const tree = await open();
    const note = byTestId(tree, "flipbook-problem");
    const html = renderToStaticMarkup(note!);
    expect(html).toContain(words);
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("ss-btn--primary");
    expect(html).not.toMatch(/[\u2014\u2013]/);
    ([...elements(note)].find((e) => e.type === "button")!.props.onClick as () => void)();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "page-error", sort, digest: "", path: "/books/b1", pageBuild: "abc123" });
    expect(JSON.stringify(sent[0])).not.toContain("?");
  });

  it("code that came but broke while opening the book isn't called an update", async () => {
    vi.doMock("page-flip", () => ({
      PageFlip: class {
        constructor() {
          throw new TypeError("nodes is undefined");
        }
      },
    }));
    const tree = await open();
    expect(renderToStaticMarkup(byTestId(tree, "flipbook-problem")!)).toContain("The preview didn&#x27;t open. Reload the page and try again.");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ sort: "error", error: { what: "TypeError: nodes is undefined" } });
  });

  it("shows no note while all is well", () => {
    const shell = Flipbook({ book: book as never }) as ReactElement<Props>;
    const tree = harness.current!.render(shell.type as (p: Props) => unknown, { book });
    expect(byTestId(tree, "flipbook")).toBeTruthy();
    expect(byTestId(tree, "flipbook-problem")).toBeUndefined();
  });
});
