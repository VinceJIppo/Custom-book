import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement, type ReactElement, type ReactNode } from "react";
import type { ThemeFormState } from "@/app/actions";

// With a harness set, the editor's hooks run in a small stand-in for React (tests/hookHarness.ts): there is no
// browser here. Without one they are React's own, and the form shows the answer in `answered`.
const harness = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import("./hookHarness").makeHookHarness> }));
const answered = vi.hoisted(() => ({ state: null as ThemeFormState | null, save: (async () => ({})) as (prev: ThemeFormState | null, fd: FormData) => Promise<ThemeFormState> }));
vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  const pick = <K extends "useState" | "useRef" | "useEffect">(name: K) => ((...args: unknown[]) => ((harness.current?.hooks ?? real)[name] as (...a: unknown[]) => unknown)(...args)) as unknown as (typeof real)[K];
  const useActionState = (action: (prev: unknown, fd: FormData) => Promise<unknown>, first: unknown) => {
    if (!harness.current) return [answered.state, () => {}, false];
    const [state, set] = harness.current.hooks.useState(first);
    return [state, async (fd: FormData) => set(await action(state, fd)), false];
  };
  return { ...real, useState: pick("useState"), useRef: pick("useRef"), useEffect: pick("useEffect"), useActionState, startTransition: (fn: () => void) => fn() };
});
vi.mock("@/app/actions", () => ({ draftThemeAction: async () => ({}), saveThemeAction: (prev: ThemeFormState | null, fd: FormData) => answered.save(prev, fd) }));

import { makeHookHarness } from "./hookHarness";
import { showFirstProblem, ThemeEditor } from "@/components/ThemeForms";
import { askBeforeLeaving, LEAVE_WITHOUT_SAVING, type LeaveWindow } from "@/components/useAskBeforeLeaving";
import { boxErrors, firstProblem } from "@/lib/themeBoxes";
import { ThemeConfigSchema, type ThemeConfig } from "@/lib/schemas/theme";

const planned = ThemeConfigSchema.parse(JSON.parse(fs.readFileSync("workshop/story-maker/phase-1/telling-the-moon-planned.json", "utf8")));

afterEach(() => {
  harness.current?.unmount();
  harness.current = null;
  answered.state = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a refused save in the editor", () => {
  const partner: ThemeConfig = { ...planned, familyParts: { ...planned.familyParts, partner: "Hums along from the big chair by the window." } };
  /** Every box, down the page: its place in the theme, and the name of the box it outlines. */
  const BOXES: Array<[at: string, box: string]> = [
    ["name", "name"],
    ["genre", "genre"],
    ["pitch", "pitch"],
    ["setting", "setting"],
    ["ageRange", "ageMin"],
    ["ageRange.1", "ageMax"],
    ["starters.0.title", "storyTitle"],
    ["starters.0.trait", "storyTrait"],
    ["starters.0.summary", "storySummary"],
    ["starters.0.voice", "storyVoice"],
    ["starters.0.whimsy", "storyWhimsy"],
    ["starters.0.idea", "storyIdea"],
    ["starters.0.openingPages", "storyOpeningPages"],
    ["familyParts.grownUp", "part_grownUp"],
    ["familyParts.partner", "part_partner"],
    ["familyParts.youngerChild", "part_youngerChild"],
    ["familyParts.olderChild", "part_olderChild"],
    ["familyParts.withoutGrownUp", "part_withoutGrownUp"],
    ["starters.0.plan.pages.8", "planPages"],
    ["starters.0.plan.samples.1.page", "sample1page"],
    ["starters.0.plan.samples.1.text", "sample1text"],
    ["starters.0.plan.notes.0", "planNotes"],
    ["supportingCast.3.name", "cast3name"],
    ["supportingCast.3.role", "cast3role"],
    ["supportingCast.3.look", "cast3look"],
    ["storyBeats.2", "storyBeats"],
    ["contentRules.1", "contentRules"],
    ["powerIdeas", "powerIdeas"],
    ["artDirection.defaultStyle", "defaultStyle"],
    ["artDirection.mood", "mood"],
    ["artDirection.palette", "palette0"],
  ];
  const draw = (state: ThemeFormState) => {
    answered.state = state;
    return renderToStaticMarkup(createElement(ThemeEditor, { themeId: "t1", config: partner, filledFrom: "a" }));
  };
  const outlined = (html: string) => [...html.matchAll(/<(?:input|textarea|select)[^>]*aria-invalid="true"[^>]*>/g)].map(([tag]) => / name="([^"]*)"/.exec(tag)![1]);

  it("has a place for what is wrong with every box there is, above the box, and outlines it", () => {
    const html = draw({});
    // No browser puts old words back into boxes that say they hold the theme as it is now.
    expect(html).toMatch(/<form autoComplete="off"/i);
    const boxes = [...html.matchAll(/<(?:input|textarea|select)[^>]* name="([^"]*)"/g)].map((m) => m[1]).filter((name) => !["themeId", "filledFrom", "storySections"].includes(name));
    const known = BOXES.map(([, box]) => box.replace(/^(cast|sample|palette)\d/, "$1"));
    for (const name of boxes) expect(known, name).toContain(name.replace(/^(cast|sample|palette)\d/, "$1"));
    for (const [at, box] of BOXES) {
      const shown = draw({ message: "No.", errors: { [at]: "Something about this one." } });
      expect(outlined(shown)[0], at).toBe(box);
      expect(shown.split("Something about this one."), at).toHaveLength(2);
      if (!at.startsWith("ageRange")) expect(shown.indexOf("Something about this one."), at).toBeLessThan(shown.indexOf(` name="${box}"`));
      const tag = new RegExp(`<(?:input|textarea|select)[^>]* name="${box}"[^>]*>`).exec(shown)![0];
      expect(tag, at).toMatch(/aria-invalid:border-persimmon aria-invalid:outline-2 aria-invalid:outline-persimmon/);
      // A box with no name on the page says what is wrong when it is reached.
      const by = /aria-describedby="([^"]*)"/.exec(tag)?.[1];
      if (/aria-label="/.test(tag)) expect(shown, at).toContain(`<span id="${by}"`);
    }
  });

  it("names the same first problem as the page goes to, whichever two boxes are wrong", () => {
    const names: string[] = [];
    for (const [i, [at, box]] of BOXES.entries()) {
      // With the last box on the page first in the list, so the order is the page's own.
      const problems = [...BOXES.slice(i)].reverse().map(([p]) => ({ at: p, text: "This is wrong." }));
      expect(outlined(draw({ errors: boxErrors(problems, partner) }))[0], at).toBe(box);
      expect(firstProblem(problems, partner), at).toBe(firstProblem([{ at, text: "This is wrong." }], partner));
      names.push(firstProblem(problems, partner));
    }
    // The two ages are one question on the page.
    expect(new Set(names).size).toBe(BOXES.length - 1);
    expect(names[17]).toBe("Family parts, a book with no grown-up: it is wrong.");
    expect(names[18]).toBe("Page plan, page 9: it is wrong.");
    expect(names[21]).toBe("Page plan notes, line 1: it is wrong.");
  });

  it("brings the first of them into view with its name, ready to type in", () => {
    const row = { scrollIntoView: vi.fn() };
    const box = { focus: vi.fn(), scrollIntoView: vi.fn(), closest: vi.fn(() => row as unknown) };
    const form = { querySelector: vi.fn(() => box as unknown) };
    showFirstProblem(form as unknown as HTMLFormElement);
    expect(form.querySelector).toHaveBeenCalledWith('[aria-invalid="true"]');
    expect(box.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(row.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    expect(box.scrollIntoView).not.toHaveBeenCalled();
    form.querySelector.mockReturnValue(null);
    showFirstProblem(form as unknown as HTMLFormElement);
    showFirstProblem(null);
  });

  it("because the theme changed leads to the theme as it is now, in a tab of its own", () => {
    const html = draw({ message: "It changed.", changed: true });
    expect(html).toMatch(/It changed\.<a href="\/themes\/t1" target="_blank" rel="noopener" class="[^"]*min-h-11[^"]*">Open the theme in a new tab<\/a>/);
    expect(draw({ message: "Fix it." })).not.toContain("_blank");
  });
});

/** A window without a browser: it hands out events, and answers the question with `yes`. */
function fakeWindow(yes = false) {
  const win = Object.assign(new EventTarget(), {
    confirm: vi.fn((_: string) => win.yes),
    yes,
    location: { href: "https://storystar.test/themes/t1", origin: "https://storystar.test", pathname: "/themes/t1", search: "" },
    navigation: new EventTarget(),
  });
  /** Sends an event as if from this element. False when it was stopped. */
  const send = (type: string, from: object | null, more: object = {}, to: EventTarget = win) => {
    const e = new Event(type, { cancelable: true });
    Object.defineProperty(e, "target", { value: from });
    Object.assign(e, more);
    to.dispatchEvent(e);
    return !e.defaultPrevented;
  };
  const link = (href: string, { target = "", download = false } = {}) => {
    const a = { href: new URL(href, win.location.href).href, target, hasAttribute: (name: string) => name === "download" && download };
    return { closest: (what: string) => (what === "a[href]" ? a : null) };
  };
  return { win: win as typeof win & LeaveWindow, send, link };
}

describe("leaving the editor with changes that aren't saved", () => {
  it("asks before a link or another form's button takes the page away, and a no stops it", () => {
    const { win, send, link } = fakeWindow();
    const editor = {} as EventTarget;
    const stop = askBeforeLeaving(win, () => editor);
    for (const href of ["/books/new?story=t1", "/themes/stories/p1?v=0", "/themes", "/themes/t1?saved=1"]) expect(send("click", link(href)), href).toBe(false);
    // Duplicate and Delete are forms of their own.
    expect(send("submit", {})).toBe(false);
    expect(win.confirm.mock.calls).toEqual(Array(5).fill([LEAVE_WITHOUT_SAVING]));
    expect(LEAVE_WITHOUT_SAVING).toBe("You have changes you haven't saved, and they will be lost. Go on without them?");
    win.yes = true;
    expect(send("click", link("/themes"))).toBe(true);
    expect(send("submit", {})).toBe(true);
    stop();
    win.yes = false;
    win.confirm.mockClear();
    expect(send("click", link("/themes"))).toBe(true);
    expect(send("submit", {})).toBe(true);
    expect(send("beforeunload", null)).toBe(true);
    expect(win.confirm).not.toHaveBeenCalled();
  });

  it("never asks about what loses nothing: saving, a new tab, a download, a button, or a place on this page", () => {
    const { win, send, link } = fakeWindow();
    const editor = {} as EventTarget;
    askBeforeLeaving(win, () => editor);
    expect(send("submit", editor)).toBe(true);
    expect(send("click", link("/themes/t1", { target: "_blank" }))).toBe(true);
    expect(send("click", link("/file", { download: true }))).toBe(true);
    expect(send("click", link("/themes"), { metaKey: true })).toBe(true);
    expect(send("click", link("/themes"), { button: 1 })).toBe(true);
    expect(send("click", link("#top"))).toBe(true);
    expect(send("click", link("mailto:hello@storystar.test"))).toBe(true);
    expect(send("click", { closest: () => null })).toBe(true);
    // The testers' feedback window: its button (a link), its form, and the step back that closes it.
    const feedback = link("/feedback");
    const over = { closest: (what: string) => (what.includes(".ss-feedback") ? {} : feedback.closest(what)) };
    expect(send("click", over)).toBe(true);
    expect(send("submit", over)).toBe(true);
    expect(send("navigate", null, { navigationType: "traverse", destination: { sameDocument: true, url: win.location.href } }, win.navigation)).toBe(true);
    expect(win.confirm).not.toHaveBeenCalled();
    // The same address loaded again is another matter: the words would be lost.
    expect(send("navigate", null, { navigationType: "traverse", destination: { sameDocument: false, url: win.location.href } }, win.navigation)).toBe(false);
  });

  it("has the browser ask when the page is closed or loaded again, but never twice for one yes", () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { win, send, link } = fakeWindow(true);
    askBeforeLeaving(win, () => null);
    expect(send("beforeunload", null)).toBe(false);
    // A yes to a link that loads a whole new page.
    expect(send("click", link("/themes"))).toBe(true);
    expect(send("beforeunload", null)).toBe(true);
    // Still here a while later (a delete that was refused): it asks again.
    vi.setSystemTime(1_020_000);
    expect(send("beforeunload", null)).toBe(false);
  });

  it("asks on Back too, where the browser lets a page do so", () => {
    const { win, send } = fakeWindow();
    askBeforeLeaving(win, () => null);
    expect(send("navigate", null, { navigationType: "traverse" }, win.navigation)).toBe(false);
    expect(win.confirm).toHaveBeenCalledTimes(1);
    // A link's own step was asked about when it was pressed.
    expect(send("navigate", null, { navigationType: "push" }, win.navigation)).toBe(true);
    expect(win.confirm).toHaveBeenCalledTimes(1);
    // A browser without it goes on as before.
    const older = fakeWindow();
    askBeforeLeaving(Object.assign(older.win, { navigation: undefined }) as unknown as LeaveWindow, () => null)();
    expect(older.send("click", older.link("/themes"))).toBe(true);
  });
});

describe("the editor's boxes and what they were filled from", () => {
  type El = ReactElement<{ children?: ReactNode; name?: string; value?: string; config?: ThemeConfig; onChange?: () => void; onEdit?: () => void; onSubmit?: (e: object) => void }>;
  const parts = (tree: unknown) => ((tree as El).props.children as unknown as El[]).flat();
  let page: ReturnType<typeof fakeWindow>;
  beforeEach(() => {
    harness.current = makeHookHarness();
    page = fakeWindow();
    vi.stubGlobal("window", page.win);
  });
  /** The editor drawn with what the server last sent: what its form would send, and which boxes it shows. */
  function draw(config: ThemeConfig, filledFrom: string) {
    const tree = harness.current!.render(ThemeEditor, { themeId: "t1", config, filledFrom }) as El;
    const [, holds, boxes] = parts(tree);
    return {
      holds: holds.props.value,
      fill: boxes.key,
      shows: boxes.props.config!.name,
      type: tree.props.onChange!,
      color: boxes.props.onEdit!,
      asks: () => !page.send("click", page.link("/themes")),
      save: () => {
        // The browser would read the form's boxes here.
        vi.stubGlobal("FormData", class {});
        tree.props.onSubmit!({ preventDefault() {}, currentTarget: {} });
      },
    };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const before = { ...planned, name: "Before" };
  const after = { ...planned, name: "After" };

  it("ask only once something was typed, a color button included, and no more once it is saved", async () => {
    expect(draw(before, "a").asks()).toBe(false);
    draw(before, "a").type();
    expect(draw(before, "a").asks()).toBe(true);
    answered.save = async () => ({ ok: true, message: "Theme saved.", filledFrom: "b" });
    draw(before, "a").save();
    await flush();
    expect(draw(before, "a").asks()).toBe(false);
    draw(before, "a").color();
    expect(draw(before, "a").asks()).toBe(true);
    // Refused: still not saved.
    answered.save = async () => ({ message: "Page plan: it has 19 lines and needs 20." });
    draw(before, "a").save();
    await flush();
    expect(draw(before, "a").asks()).toBe(true);
  });

  it("are filled afresh with the theme as it was stored, once the save's own page comes back", async () => {
    const first = draw(before, "a");
    first.type();
    answered.save = async () => ({ ok: true, filledFrom: "b" });
    draw(before, "a").save();
    await flush();
    // Saved, and the page still has the old theme: the typed words stay in view, and the next save starts from them.
    const waiting = draw(before, "a");
    expect([waiting.holds, waiting.fill]).toEqual(["b", first.fill]);
    const fresh = draw(after, "b");
    expect([fresh.holds, fresh.shows]).toEqual(["b", "After"]);
    expect(fresh.fill).not.toBe(first.fill);
    // Drawn again, nothing moves.
    expect(draw(after, "b").fill).toBe(fresh.fill);
  });

  it("the same when the page comes back before the answer does, or when nothing new was stored", async () => {
    const first = draw(before, "a");
    first.type();
    let answer!: (s: ThemeFormState) => void;
    answered.save = () => new Promise((r) => (answer = r));
    draw(before, "a").save();
    expect(draw(after, "b").fill).toBe(first.fill);
    answer({ ok: true, filledFrom: "b" });
    await flush();
    const fresh = draw(after, "b");
    expect(fresh.fill).not.toBe(first.fill);
    // A line with Theo in it, saved as the line that was there already: the box shows that line.
    fresh.type();
    answered.save = async () => ({ ok: true, filledFrom: "b" });
    draw(after, "b").save();
    await flush();
    expect(draw(after, "b").fill).not.toBe(fresh.fill);
  });

  it("never lose what is typed while a save is on its way", async () => {
    const first = draw(before, "a");
    first.type();
    let answer!: (s: ThemeFormState) => void;
    answered.save = () => new Promise((r) => (answer = r));
    draw(before, "a").save();
    draw(before, "a").type();
    answer({ ok: true, filledFrom: "b" });
    await flush();
    const now = draw(after, "b");
    // The boxes keep the new words, still to be saved, and the save starts from the one that worked.
    expect([now.fill, now.holds, now.asks()]).toEqual([first.fill, "b", true]);
    answered.save = async () => ({ ok: true, filledFrom: "c" });
    now.save();
    await flush();
    // Not filled from the page of the save before.
    expect(draw(after, "b").fill).toBe(first.fill);
    expect(draw({ ...after, name: "Later" }, "c")).toMatchObject({ holds: "c", shows: "Later" });
    expect(draw({ ...after, name: "Later" }, "c").fill).not.toBe(first.fill);
  });

  it("keep saying what they were filled from when the theme changes somewhere else, so the save is refused", () => {
    const first = draw(before, "a");
    first.type();
    const now = draw(after, "z");
    expect([now.holds, now.fill]).toEqual(["a", first.fill]);
  });

  it("take the theme as it is now when nothing was typed", () => {
    const first = draw(before, "a");
    const now = draw(after, "z");
    expect([now.holds, now.shows]).toEqual(["z", "After"]);
    expect(now.fill).not.toBe(first.fill);
  });
});
