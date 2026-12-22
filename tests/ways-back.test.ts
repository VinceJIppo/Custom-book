import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { User } from "@prisma/client";

// StoryStar on a phone's home screen has no browser back button, address bar or reload button:
// the pages that are a step away from somewhere have a back link at the top, and the messages that
// ask for a reload have a Refresh button.
const session = vi.hoisted(() => ({ user: null as User | null, refreshed: 0 }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
// The Refresh buttons' taps are run by hand below (there is no browser here): the transition runs its work at once.
vi.mock("react", async (importOriginal) => ({ ...(await importOriginal<typeof import("react")>()), useTransition: () => [false, (work: () => void) => work()] }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  notFound: () => {
    throw new Error("not found");
  },
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => void session.refreshed++ }),
}));

import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { createAndStartBook } from "@/lib/books/service";
import { createChild, createGrownUp, createPet } from "@/lib/children/service";
import { drainQueue } from "@/lib/jobs/runner";
import { listThemesForUser, syncBuiltInThemes } from "@/lib/themes";
import { BackLink } from "@/components/BackLink";
import { asksForReload, RefreshButton } from "@/components/RefreshButton";
import { NewerDrawing, type NewerDrawingProps } from "@/components/NewerDrawing";
import EditChild from "@/app/children/[id]/edit/page";
import NewChild from "@/app/children/new/page";
import EditGrownUp from "@/app/people/[id]/edit/page";
import EditPet from "@/app/pets/[id]/edit/page";
import FamilyFromPhotos from "@/app/family/photos/page";
import CreditsPage from "@/app/credits/page";
import PrintInterior from "@/app/print/[bookId]/page";
import { makeUser, resetDb } from "./helpers";

const none = { colors: [], animals: [], foods: [], activities: [] };

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

async function created(p: Promise<{ ok: true; id: string } | { ok: false }>) {
  const r = await p;
  if (!r.ok) throw new Error("not saved");
  return r.id;
}

/** Each back link on the page: where it goes and what it says (the arrow, then the words). */
function backLinks(html: string) {
  return [...html.replaceAll("<!-- -->", "").matchAll(/<a ([^>]*data-testid="back-link"[^>]*)>([^<]*)<\/a>/g)].map((m) => ({
    className: /class="([^"]*)"/.exec(m[1])?.[1] ?? "",
    href: /href="([^"]*)"/.exec(m[1])?.[1] ?? "",
    text: m[2].replaceAll("&#x27;", "'"),
  }));
}

/** One back link, first on the page, a real link 44px tall to tap, in the site's back-link style; no dashes anywhere. */
function expectBackLink(html: string, href: string, text: string) {
  const links = backLinks(html);
  expect(links).toEqual([expect.objectContaining({ href, text: `← ${text}` })]);
  expect(links[0].className).toContain("ss-link");
  expect(links[0].className).toContain("min-h-11");
  expect(links[0].className).toContain("inline-flex");
  // At the top: before the page's heading (when it has one) and before any form.
  const at = html.indexOf('data-testid="back-link"');
  for (const later of ["<h1", "<form"]) if (html.includes(later)) expect(at).toBeLessThan(html.indexOf(later));
  expect(html).not.toMatch(/[\u2013\u2014]/);
  expect(html).not.toContain("history.back");
}

let user: User;
beforeEach(async () => {
  resetProviders();
  await resetDb();
  user = await makeUser("parent@example.com");
  session.user = user;
  session.refreshed = 0;
});
afterEach(() => setEnv({ CREDITS_ENABLED: "false" }));

describe("back links at the top of the pages that had none", () => {
  it("the shared link: a real link that names where it goes, 44px tall to tap", () => {
    const html = renderToStaticMarkup(BackLink({ href: "/children/abc/character", children: "Back to Sienna's page" }));
    expect(backLinks(html)).toEqual([{ className: "ss-link body-s inline-flex min-h-11 items-center", href: "/children/abc/character", text: "← Back to Sienna's page" }]);
    expect(html).not.toContain("target=");
  });

  it("a child's, a grown-up's and a pet's edit pages go back to their page", async () => {
    const sienna = await created(createChild(user.id, { firstName: "Sienna", nickname: "Sisi", age: 5, pronouns: "she", favorites: none, friends: [] }));
    expectBackLink(renderToStaticMarkup(await EditChild({ params: Promise.resolve({ id: sienna }) })), `/children/${sienna}/character`, "Back to Sisi's page");
    const rita = await created(createGrownUp(user.id, { firstName: "Rita", relationship: "Mom", pronouns: "she" }));
    expectBackLink(renderToStaticMarkup(await EditGrownUp({ params: Promise.resolve({ id: rita }) })), `/children/${rita}/character`, "Back to Rita's page");
    const biscuit = await created(createPet(user.id, { firstName: "Biscuit", species: "cat" }));
    expectBackLink(renderToStaticMarkup(await EditPet({ params: Promise.resolve({ id: biscuit }), searchParams: Promise.resolve({}) })), `/children/${biscuit}/character`, "Back to Biscuit's page");
  });

  it("the new child page, the family photos page and the credits page go back to My books and characters", async () => {
    expectBackLink(renderToStaticMarkup(await NewChild()), "/", "My books and characters");
    expectBackLink(renderToStaticMarkup(await FamilyFromPhotos()), "/", "My books and characters");
    // Credits off, and on.
    expectBackLink(renderToStaticMarkup(await CreditsPage({ searchParams: Promise.resolve({}) })), "/", "My books and characters");
    setEnv({ CREDITS_ENABLED: "true" });
    const credits = renderToStaticMarkup(await CreditsPage({ searchParams: Promise.resolve({}) }));
    expectBackLink(credits, "/", "My books and characters");
    // The back link is a quiet link: the page keeps at most its one persimmon button.
    expect((credits.match(/ss-btn--primary/g) ?? []).length).toBeLessThanOrEqual(1);
  });

  it("the print layout preview goes back to the book, and the link never prints", async () => {
    await syncBuiltInThemes(true);
    const themeId = (await listThemesForUser(user.id))[0].id;
    const child = await created(createChild(user.id, { firstName: "Charlie", age: 5, pronouns: "she", favorites: none, friends: [] }));
    const res = await createAndStartBook(user.id, { childId: child, themeId, options: { length: 12, readingLevel: "4-6", style: "crayon", trimSize: "square-8.5", includePet: false, includeFriend: false } });
    if (!res.ok) throw new Error(res.message);
    await drainQueue();
    const html = renderToStaticMarkup(await PrintInterior({ params: Promise.resolve({ bookId: res.bookId }) }));
    expectBackLink(html, `/books/${res.bookId}`, "Back to the book");
    expect(backLinks(html)[0].className).toContain("print:hidden");
    // Outside the pages' own box, so the screen-only page sizing (.print-root > div) never touches it.
    expect(html.indexOf('data-testid="back-link"')).toBeLessThan(html.indexOf("print-root"));
  }, 60_000);
});

describe("Refresh buttons for the messages that ask for a reload", () => {
  const newer = (over: Partial<NewerDrawingProps> = {}): NewerDrawingProps => ({ bookId: "b1", personId: "p1", name: "Karla", finished: true, ready: false, pages: [2], cover: false, estimateUsd: 0.4, oldUrl: null, newUrl: null, ...over });

  it("a drawing still being finished says to refresh in a minute, with a small secondary Refresh button", () => {
    const html = renderToStaticMarkup(createElement(NewerDrawing, newer()));
    expect(html).toContain("Refresh this page in a minute to use it in this book.");
    expect(html).toMatch(/<button type="button" class="ss-btn ss-btn--secondary ss-btn--sm" data-testid="newer-drawing-refresh">Refresh<\/button>/);
    expect(html).not.toContain("ss-btn--primary");
    // Once it can be used, the button to use it instead.
    const ready = renderToStaticMarkup(createElement(NewerDrawing, newer({ ready: true })));
    expect(ready).not.toContain("newer-drawing-refresh");
    expect(ready).toContain("newer-drawing-use");
  });

  it("the photo sort's reload messages are the ones that get a Refresh button", () => {
    for (const text of ["This photo sort has ended. Please reload the page to start again.", "This page has changed. Please reload it and tick the box again.", "Something was wrong with what we got. Please reload the page and try again."]) expect(asksForReload(text), text).toBe(true);
    for (const text of ["We couldn’t check this photo just now.", "1 photo didn’t pass: We found 2 faces.", "", null, undefined]) expect(asksForReload(text), String(text)).toBe(false);
  });

  /** The <button> a Refresh button draws, and its tap: RefreshButton picks the kind, and the kind draws the button. */
  function tapRefresh(how: "data" | "page") {
    const kind = RefreshButton({ how }) as ReactElement<Record<string, unknown>, (props: Record<string, unknown>) => ReactElement<{ onClick: () => void }>>;
    kind.type(kind.props).props.onClick();
  }

  it("a tap asks the server for the page again (data), or loads the whole page again (page)", () => {
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });
    try {
      tapRefresh("data");
      expect(session.refreshed).toBe(1);
      expect(reload).not.toHaveBeenCalled();
      tapRefresh("page");
      expect(reload).toHaveBeenCalledTimes(1);
      expect(session.refreshed).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("a whole-page Refresh needs no router, and both kinds are secondary, never persimmon", () => {
    const page = renderToStaticMarkup(createElement(RefreshButton, { how: "page", testId: "x" }));
    expect(page).toBe('<button type="button" class="ss-btn ss-btn--secondary ss-btn--sm" data-testid="x">Refresh</button>');
    const data = renderToStaticMarkup(createElement(RefreshButton, {}));
    expect(data).toContain('class="ss-btn ss-btn--secondary ss-btn--sm"');
    expect(data).toContain('data-testid="refresh"');
  });
});
