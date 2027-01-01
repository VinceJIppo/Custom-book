import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FaceMenu, type FaceMenuProps } from "@/components/familyPhotos/FaceMenu";
import { PersonCard, type PersonCardProps } from "@/components/familyPhotos/PersonCard";
import { PILL_TEXT, type CardCheck, type PillKind } from "@/lib/familyPhotos/contract";
import { emptyPicker, pickerReducer, type Card, type Pick } from "@/lib/familyPhotos/picker";
import { cardCheck } from "@/lib/familyPhotos/checks";
import { PHOTO_CHECKS_PAUSED } from "@/lib/ai/accountBlocked";

// The sorter's card and face menu as the server would first send them (fake props, no browser).

const noop = () => {};
const pick = (photo: number, over: Partial<Pick> = {}): Pick => ({ id: `${photo}-f0`, photo, photoKey: "", box: { x: 10, y: 10, w: 200, h: 200 }, status: "passed", cropId: null, ...over });
const card = (over: Partial<Card> = {}): Card => ({
  key: "c1",
  kind: "person",
  picks: [pick(0)],
  name: "Leo",
  who: "boy",
  age: 5,
  relationship: "",
  pronouns: null,
  babyLook: {},
  babyFaces: [],
  ...over,
});
const props = (over: Partial<PersonCardProps> = {}): PersonCardProps => ({
  cardKey: over.card?.key ?? "c1",
  card: card(),
  open: false,
  target: 3,
  thumb: (p) => `blob:thumb-${p.id}`,
  onThumbError: noop,
  check: null,
  changing: false,
  joining: null,
  canJoin: false,
  act: noop,
  chooseWho: noop,
  change: noop,
  openMenu: noop,
  startJoin: noop,
  joinHere: noop,
  cancelJoin: noop,
  retry: noop,
  readBaby: noop,
  ...over,
});
const cardHtml = (over: Partial<PersonCardProps> = {}) => renderToStaticMarkup(createElement(PersonCard, props(over)));
const menuProps = (over: Partial<FaceMenuProps> = {}): FaceMenuProps => ({
  face: { id: "1-f0", label: "Photo 2 of Leo", thumb: "blob:face" },
  first: false,
  targets: [
    { key: "c2", label: "Move to Mia", thumb: "blob:mia" },
    { key: "c3", label: "Move to someone not named yet" },
  ],
  onMove: noop,
  onNew: noop,
  onUseFirst: noop,
  onLeaveOut: noop,
  onClose: noop,
  ...over,
});
const menuHtml = (over: Partial<FaceMenuProps> = {}) => renderToStaticMarkup(createElement(FaceMenu, menuProps(over)));
const text = (html: string) => html.replace(/<[^>]+>/g, "");

/** House rules: no dashes, and headings start with a capital and have no comma. */
function expectHouseRules(html: string) {
  expect(html).not.toMatch(/[\u2014\u2013]/);
  for (const [, heading] of html.matchAll(/<h[1-3][^>]*>([^<]*)<\/h[1-3]>/g)) {
    expect(heading).toMatch(/^[A-Z]/);
    expect(heading).not.toContain(",");
  }
}

describe("the sorter's person card", () => {
  it("shows the check pill for each state, with its own class", () => {
    for (const kind of ["working", "ready", "attention"] as PillKind[]) {
      const html = cardHtml({ check: { pill: kind, note: null, canRetry: false } });
      expect(html).toContain(`<span class="ss-pill ss-pill--${kind}" data-testid="card-pill">${PILL_TEXT[kind]}</span>`);
    }
    expect(PILL_TEXT).toEqual({ working: "Checking photos", ready: "Photos ready", attention: "Pick another photo" });
    expect(cardHtml({ check: { pill: null, note: null, canRetry: false } })).not.toContain("card-pill");
    expect(cardHtml({ check: null })).not.toContain("card-pill");
  });

  it("offers Check again only when a second try can work", () => {
    const retry: CardCheck = { pill: "attention", note: "We couldn’t check this photo just now.", canRetry: true };
    const html = cardHtml({ check: retry });
    const note = /<p class="body-s text-ink-muted" data-testid="card-check-note">([\s\S]*?)<\/p>/.exec(html)?.[1] ?? "";
    expect(text(note)).toBe("We couldn’t check this photo just now. Check again");
    expect(note).toContain('data-testid="check-again"');

    const gone: CardCheck = { pill: "attention", note: "This photo sort has ended. Please reload the page to start again.", canRetry: false };
    const end = cardHtml({ check: gone });
    expect(end).toContain('data-testid="card-check-note">This photo sort has ended. Please reload the page to start again.</p>');
    expect(end).not.toContain("check-again");
    expect(end).not.toContain("Check again");
    // A home screen app has no reload button of its own: the note that asks for one gets a small secondary Refresh.
    expect(end).toMatch(/<button type="button" class="ss-btn ss-btn--secondary ss-btn--sm" data-testid="card-check-refresh">Refresh<\/button>/);
    expect(html).not.toContain("card-check-refresh");

    const refused: CardCheck = { pill: "attention", note: "1 photo didn’t pass: We found 2 faces.", canRetry: false };
    expect(cardHtml({ check: refused })).toContain("1 photo didn’t pass: We found 2 faces.");
    expect(cardHtml({ check: refused })).not.toContain("card-check-refresh");
  });

  it("says photo checks are paused on our side without blaming the photo or asking for more", () => {
    // What the check queue reports for a pick once photo checks are paused (CheckFailReason "unavailable").
    const paused = pick(0, { status: "error", note: PHOTO_CHECKS_PAUSED, retry: false, paused: true });
    const leo = card({ picks: [paused] });
    const check = cardCheck(leo, []);
    expect(check).toEqual({ pill: null, note: PHOTO_CHECKS_PAUSED, canRetry: false, paused: true });
    for (const open of [true, false]) {
      const html = cardHtml({ card: leo, open, target: 3, check });
      expect(text(html).replace(/&#x27;/g, "'")).toContain(PHOTO_CHECKS_PAUSED);
      expect(html).not.toContain("card-pill");
      expect(html).not.toContain(PILL_TEXT.attention);
      expect(html).not.toContain("Tap up to");
      expect(html).not.toContain("Add a photo");
      expect(html).not.toContain("check-again");
      expectHouseRules(html);
    }
    // A photo that passed, or one refused here, still shows as it did.
    expect(cardCheck(card({ picks: [pick(1), paused] }), []).pill).toBe("ready");
    expect(cardCheck(leo, [{ ...paused, id: "2-f0", cardKey: "c1", message: "We found 2 faces." }])).toMatchObject({ pill: "attention" });
    expect(cardCheck(leo, [{ ...paused, id: "2-f0", cardKey: "c1", message: "We found 2 faces." }]).paused).toBeUndefined();
    // Any other stop still asks for another photo.
    expect(cardCheck(card({ picks: [pick(0, { status: "error", note: "This photo sort has ended.", retry: false })] }), [])).toEqual({ pill: "attention", note: "This photo sort has ended.", canRetry: false });
  });

  it("keeps the paused mark on the pick only while it is in error", () => {
    let s = pickerReducer(emptyPicker(), { type: "tap", kind: "person", pick: { id: "0-f0", photo: 0, photoKey: "", box: { x: 10, y: 10, w: 200, h: 200 } } });
    s = pickerReducer(s, { type: "checked", id: "0-f0", result: { status: "error", note: PHOTO_CHECKS_PAUSED, retry: false, paused: true } });
    expect(s.cards[0].picks[0]).toMatchObject({ status: "error", note: PHOTO_CHECKS_PAUSED, retry: false, paused: true });
    s = pickerReducer(s, { type: "checked", id: "0-f0", result: { status: "passed", cropId: "crop_1" } });
    expect(s.cards[0].picks[0].paused).toBeUndefined();
    expect(s.cards[0].picks[0]).toMatchObject({ status: "passed", cropId: "crop_1" });
  });

  it("counts the open card's photos against the target, not always 3", () => {
    const one = card({ picks: [pick(0)] });
    expect(cardHtml({ card: one, open: true, target: 2 })).toContain("Tap up to 1 more photo of Leo below.");
    expect(cardHtml({ card: one, open: true, target: 3 })).toContain("Tap up to 2 more photos of Leo below.");
    const full = cardHtml({ card: one, open: true, target: 1 });
    expect(full).toContain("Leo has 1 photo. Tap one to move it or leave it out.");
    expect(full).not.toContain("Add a photo");
    expect(cardHtml({ card: card({ picks: [] }), open: true, target: 3 })).toContain("Tap a photo of Leo below.");
    expect(cardHtml({ card: card({ picks: [pick(0), pick(1), pick(2)] }), open: true })).toContain("Leo has 3 photos. Tap one to move it or leave it out.");
    // A closed card offers another photo only while it is under the target.
    expect(cardHtml({ card: one, open: false, target: 2 })).toContain(">Add a photo</button>");
    expect(cardHtml({ card: one, open: false, target: 1 })).not.toContain("Add a photo");
  });

  it("makes each photo a button that opens the face menu, with no Remove button", () => {
    const html = cardHtml({ card: card({ picks: [pick(0), pick(1)] }) });
    const buttons = [...html.matchAll(/<button[^>]*data-testid="card-photo"[^>]*>([\s\S]*?)<\/button>/g)];
    expect(buttons).toHaveLength(2);
    expect(buttons[0][0]).toContain('class="block rounded-[var(--radius-sm)]"');
    expect(buttons[0][0]).toContain('aria-haspopup="dialog"');
    expect(buttons[0][1]).toContain('alt="Photo 1 of Leo"');
    expect(buttons[1][1]).toContain('alt="Photo 2 of Leo"');
    expect(buttons[1][1]).toContain('src="blob:thumb-1-f0"');
    expect(html).not.toContain(">Remove<");
  });

  it("adds Baby in a group of its own, and a baby card is words only: no photos, pill or age", () => {
    const person = cardHtml({ card: card({ who: null, age: null }) });
    expect(person).toContain('<p class="body-s text-ink-muted">A newborn</p>');
    expect(person).toMatch(/<button type="button" class="ss-chip" aria-pressed="false" data-testid="baby-chip">[\s\S]*?Baby<\/button>/);

    const baby = card({ key: "c2", name: "Bea", who: "baby", age: null, picks: [], babyFaces: [{ id: "1-f1", photo: 1, photoKey: "", box: { x: 0, y: 0, w: 90, h: 90 } }] });
    const html = cardHtml({ card: baby, check: { pill: "working", note: "x", canRetry: false } });
    expect(html).toContain('<span class="ss-pill">Baby</span>');
    expect(html).toContain('<p class="body-s text-ink-muted" data-testid="baby-note">Babies are drawn from the words you choose, so we won’t use this photo.</p>');
    expect(html).toContain('aria-label="Baby (chosen)"');
    expect(html).toContain(">Change</button>");
    // Girl or boy, as pronouns.
    expect(html).toContain('<span class="label" id="pron-c2">Girl or boy</span>');
    const group = /<div[^>]*role="group" aria-labelledby="pron-c2"[^>]*data-pronouns="true">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
    expect(text(group)).toBe("GirlBoy");
    // The look fields carry the card's key, inside the card's own form.
    expect(html).toContain('<form data-baby-form="c2" class="grid gap-4 sm:grid-cols-2">');
    for (const f of ["babyHair", "babyEyeColor", "babySkinTone", "babyDetails"]) expect(html).toContain(`name="${f}_c2"`);
    expect(html).toContain('aria-label="Bea: eye color"');
    // Nothing of the photo flow.
    expect(html).not.toContain("card-photo");
    expect(html).not.toContain("card-pill");
    expect(html).not.toContain("data-ages");
    expect(html).not.toContain("Add a photo");
    expect(html).not.toContain("Join with");

    // The look chosen before a reload comes back.
    const back = cardHtml({ card: { ...baby, babyLook: { hairAmount: "fuzz", eyeColor: "brown" } } });
    const fuzz = /<input type="radio"[^>]*value="fuzz"[^>]*>/.exec(back)?.[0] ?? "";
    expect(fuzz).toContain('name="babyHair_c2"');
    expect(fuzz).toContain('checked=""');
    expect(back).toMatch(/<option value="brown" selected="">Brown<\/option>/);
  });

  it("shows a quiet square with the photo's name when a photo has no picture to show yet", () => {
    const html = cardHtml({ card: card({ picks: [pick(0, { id: "b-c1-0", photo: -1, status: "error" })] }), thumb: () => undefined });
    expect(html).toContain('<span role="img" aria-label="Photo 1 of Leo"');
    expect(html).not.toContain("<img");
    expect(cardHtml()).toContain('alt="Photo 1 of Leo"');
  });

  it("offers Join with… and, while joining, Join here on the others and Cancel on the first", () => {
    expect(cardHtml({ canJoin: true })).toContain('data-testid="join-with">Join with…</button>');
    expect(cardHtml({ canJoin: false })).not.toContain("join-with");
    const from = cardHtml({ joining: { from: "c1", fromName: "Leo" } });
    expect(from).toContain('data-testid="join-cancel">Cancel</button>');
    expect(from).not.toContain("join-here");
    const into = cardHtml({ card: card({ key: "c2", name: "Mia" }), cardKey: "c2", joining: { from: "c1", fromName: "Leo" } });
    expect(into).toMatch(/<button type="button" class="ss-btn ss-btn--secondary ss-btn--sm"[^>]*data-testid="join-here">Join here<\/button>/);
    expect(into).not.toContain("join-cancel");
    expect(into).not.toContain("Leave out");
  });

  it("keeps the phantom next card out of sight with its name box ready", () => {
    const html = cardHtml({ card: null, cardKey: "c4" });
    expect(html).toContain('data-card="c4"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('id="name-c4"');
    expect(html).not.toContain("photo-card");
    expect(html).not.toContain("card-pill");
  });

  it("keeps the house rules", () => {
    for (const html of [
      cardHtml({ check: { pill: "attention", note: "1 photo didn’t pass: We found 2 faces.", canRetry: true }, open: true, canJoin: true }),
      cardHtml({ card: card({ who: "baby", picks: [], age: null }) }),
      cardHtml({ card: card({ kind: "dog", who: null, age: null, name: "" }) }),
    ]) {
      expectHouseRules(html);
      expect(html).not.toContain("ss-btn--primary");
    }
  });
});

describe("the face menu", () => {
  it("is a non-modal dialog with its rows in order and no primary", () => {
    const html = menuHtml();
    // (React puts image preload hints first when it renders on its own.)
    expect(html.replace(/^(<link [^>]*>)*/, "")).toMatch(/^<div role="dialog" aria-modal="false" aria-labelledby="face-menu-title" data-testid="face-menu" class="ss-pinned fixed inset-x-0 bottom-0 z-30 /);
    expect(html).toContain('<h2 id="face-menu-title" class="title">Fix this photo</h2>');
    expect(html).toContain('alt="Photo 2 of Leo"');
    const rows = [...html.matchAll(/<button[^>]*data-menu-row="true" data-testid="([a-z-]+)">([\s\S]*?)<\/button>/g)].map((m) => [m[1], text(m[2])]);
    expect(rows).toEqual([
      ["menu-move", "Move to Mia"],
      ["menu-move", "Move to someone not named yet"],
      ["menu-new", "Make new person"],
      ["menu-first", "Use first"],
      ["menu-leave-out", "Leave out"],
    ]);
    expect(html).toContain('data-testid="menu-close">Close</button>');
    expect(html).not.toContain("ss-btn--primary");
    expect(html).not.toContain('aria-modal="true"');
    expect(html).not.toContain("<dialog");
    expectHouseRules(html);
  });

  it("hides Make new person at the card limit and Use first for the main photo", () => {
    const html = menuHtml({ onNew: null, first: true, targets: [] });
    expect(html).not.toContain("menu-new");
    expect(html).not.toContain("menu-first");
    expect(html).not.toContain("menu-move");
    expect(html).toContain('data-testid="menu-leave-out"');
  });
});
