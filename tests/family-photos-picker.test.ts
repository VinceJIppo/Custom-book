import { describe, expect, it } from "vitest";
import { FAMILY_MAX_ROWS } from "@/lib/family";
import type { Box } from "@/lib/familyPhotos/types";
import {
  CARD_PHOTOS,
  MAX_SORT_CARDS,
  PERSON_WHO_GROUPS,
  atCardLimit,
  canJoin,
  cardOf,
  emptyPicker,
  faceOwner,
  holdsPick,
  isBlocked,
  isComplete,
  isFull,
  isRefused,
  joinTargets,
  makeLabel,
  missing,
  missingText,
  moveTargets,
  nextKey,
  pickerReducer,
  readyToMake,
  rounds,
  samePhoto,
  summaryLine,
  tapOutcome,
  whoLabel,
  type Card,
  type Face,
  type PickerAction,
  type PickerState,
} from "@/lib/familyPhotos/picker";
import type { PersonWho } from "@/lib/familyPhotos/contract";

const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });
/** A face (or dog) on the grid: `${photo}-f${n}`, in photo `photo`. */
const face = (photo: number, n = 0): Face => ({ id: `${photo}-f${n}`, photo, photoKey: "", box: { x: 100 * n, y: 0, w: 50, h: 50 } });
const dog = (photo: number, n = 0): Face => ({ id: `${photo}-d${n}`, photo, photoKey: "", box: { x: 100 * n, y: 0, w: 50, h: 50 } });
const run = (actions: PickerAction[], from: PickerState = emptyPicker()) => actions.reduce(pickerReducer, from);
const tapFace = (photo: number, n = 0, target?: number): PickerAction => ({ type: "tap", kind: "person", pick: face(photo, n), ...(target ? { target } : {}) });
const tapDog = (photo: number, n = 0): PickerAction => ({ type: "tap", kind: "dog", pick: dog(photo, n) });
const tap = (f: Face): PickerAction => ({ type: "tap", kind: "person", pick: f });
const card = (s: PickerState, key: string) => s.cards.find((c) => c.key === key)!;
const ids = (c: Card) => c.picks.map((p) => p.id);
const pickOf = (s: PickerState, id: string) => s.cards.flatMap((c) => c.picks).find((p) => p.id === id)!;
const CROP_A = "a".repeat(32);
const CROP_B = "b".repeat(32);
const refused = (message = "We can’t see a face in this photo.") => ({ status: "refused" as const, message });

describe("the photo sorter's taps", () => {
  it("a face on a full card opens the face menu, and the next free face still starts someone new", () => {
    let s = run([tapFace(0), tapFace(1), tapFace(2)]);
    expect(s.open).toBeNull();
    expect(tapOutcome(s, "person", face(1))).toEqual({ does: "menu", key: "c1", id: "1-f0" });
    // The menu opens on the screen: the state doesn't change.
    expect(run([tapFace(1)], s)).toBe(s);
    expect(isFull(card(s, "c1"))).toBe(true);
    expect(tapOutcome(s, "person", face(3))).toEqual({ does: "new", key: "c2" });
    // Removing one of its photos makes room, and "Add a photo" opens it: the next free face joins it.
    s = run([{ type: "removePhoto", key: "c1", id: face(2).id }], s);
    expect(s.open).toBeNull();
    s = run([{ type: "open", key: "c1" }], s);
    expect(tapOutcome(s, "person", face(3))).toEqual({ does: "add", key: "c1" });
  });

  it(`stops at ${MAX_SORT_CARDS} people and dogs in one go (all of them fit on "Your new characters")`, () => {
    const taps: PickerAction[] = [];
    for (let i = 0; i < MAX_SORT_CARDS; i++) taps.push(i % 2 ? tapDog(i) : tapFace(i), { type: "close" });
    let s = run(taps);
    expect(s.cards).toHaveLength(MAX_SORT_CARDS);
    expect(atCardLimit(s)).toBe(true);
    expect(tapOutcome(s, "person", face(99))).toEqual({ does: "nothing" });
    expect(isBlocked(s, "dog", dog(99))).toBe(true);
    // A face already on a card still opens its face menu, and leaving someone out makes room again.
    expect(tapOutcome(s, "person", face(0))).toEqual({ does: "menu", key: "c1", id: "0-f0" });
    // "Make new person" does nothing at the limit (the same state).
    expect(run([{ type: "newPerson", id: "0-f0" }], s)).toBe(s);
    s = run([{ type: "leaveOut", key: "c1" }], s);
    expect(tapOutcome(s, "person", face(99))).toEqual({ does: "new", key: nextKey(s) });
  });

  it("a tap on a free face starts a new person and opens their card; more taps add to it, up to 3, then it closes", () => {
    let s = run([tapFace(0)]);
    expect(s.cards).toHaveLength(1);
    expect(s.cards[0]).toMatchObject({ key: "c1", kind: "person", picks: [face(0)], name: "", who: null, age: null, babyLook: {}, babyFaces: [] });
    expect(s.cards[0].picks[0]).toEqual({ ...face(0), status: "unchecked", cropId: null });
    expect(s.open).toBe("c1");
    expect(nextKey(s)).toBe("c2");

    expect(tapOutcome(s, "person", face(1))).toEqual({ does: "add", key: "c1" });
    s = run([tapFace(1)], s);
    expect(ids(card(s, "c1"))).toEqual(["0-f0", "1-f0"]);
    expect(s.open).toBe("c1");
    s = run([tapFace(2)], s);
    expect(card(s, "c1").picks).toHaveLength(CARD_PHOTOS);
    // Full: it closes, so the next tap starts someone new.
    expect(s.open).toBeNull();
    s = run([tapFace(3)], s);
    expect(s.cards.map((c) => c.key)).toEqual(["c1", "c2"]);
    expect(ids(card(s, "c2"))).toEqual(["3-f0"]);
    expect(s.open).toBe("c2");
  });

  it("keeps only the face's own fields on a pick (no thumbnail or scores)", () => {
    const found = { ...face(0), score: 0.9, thumb: "blob:x", crop: box(0, 0, 600, 600) };
    const s = run([{ type: "tap", kind: "person", pick: found }]);
    expect(s.cards[0].picks[0]).toEqual({ ...face(0), status: "unchecked", cropId: null });
  });

  it("closes a card by itself at the photo target: 1, 2 or 3", () => {
    for (const target of [1, 2, 3]) {
      let s = run([tapFace(0, 0, target)]);
      expect(s.open).toBe(target > 1 ? "c1" : null);
      for (let i = 1; i < target; i++) s = run([tapFace(i, 0, target)], s);
      expect(card(s, "c1").picks).toHaveLength(target);
      expect(s.open).toBeNull();
      expect(isFull(card(s, "c1"), target)).toBe(true);
      expect(tapOutcome(s, "person", face(9), target)).toEqual({ does: "new", key: "c2" });
    }
    // With a target of 2, an open card with 2 photos takes no more.
    const s = run([tapFace(0), tapFace(1)]);
    expect(tapOutcome(s, "person", face(2), 2)).toEqual({ does: "new", key: "c2" });
    expect(tapOutcome(s, "person", face(2))).toEqual({ does: "add", key: "c1" });
  });

  it("a face that shares a photo with a face on the open card can't be added (two faces in one photo are two people)", () => {
    let s = run([tapFace(0, 0)]);
    expect(isBlocked(s, "person", face(0, 1))).toBe(true);
    expect(tapOutcome(s, "person", face(0, 1))).toEqual({ does: "nothing" });
    expect(run([tapFace(0, 1)], s)).toBe(s);
    // Once "Add someone else" closes the card, the same face starts a new person.
    s = run([{ type: "close" }], s);
    expect(isBlocked(s, "person", face(0, 1))).toBe(false);
    s = run([tapFace(0, 1)], s);
    expect(s.cards.map((c) => c.picks.map((p) => p.id))).toEqual([["0-f0"], ["0-f1"]]);
    // A face from another photo isn't blocked by the open card.
    expect(isBlocked(s, "person", face(1, 0))).toBe(false);
  });

  it("knows one photo by its key, even chosen again under another index, and by its index when there is no key", () => {
    const k1 = "1".repeat(64);
    const k2 = "2".repeat(64);
    const a = { ...face(0), photoKey: k1 };
    expect(samePhoto(a, { ...face(5, 1), photoKey: k1 })).toBe(true);
    expect(samePhoto(a, { ...face(0, 1), photoKey: k2 })).toBe(false);
    expect(samePhoto(face(0), face(0, 1))).toBe(true);
    expect(samePhoto(face(0), face(1))).toBe(false);
    // One key missing: the index decides; a restored face (photo -1) matches nothing by index.
    expect(samePhoto(a, face(0, 1))).toBe(true);
    expect(samePhoto({ ...face(0), photo: -1 }, { ...face(0, 1), photo: -1 })).toBe(false);

    const s = run([tap(a)]);
    expect(isBlocked(s, "person", { ...face(5, 1), photoKey: k1 })).toBe(true);
    expect(isBlocked(s, "person", { ...face(5, 1), photoKey: k2 })).toBe(false);
    // Without keys, the photo index blocks.
    const t = run([tapFace(3)]);
    expect(isBlocked(t, "person", face(3, 1))).toBe(true);
  });

  it("a tap on a face already on an unsaved card opens the face menu; Add a photo still opens a card", () => {
    let s = run([tapFace(0, 0), { type: "close" }, tapFace(0, 1)]);
    expect(s.open).toBe("c2");
    expect(tapOutcome(s, "person", face(0, 0))).toEqual({ does: "menu", key: "c1", id: "0-f0" });
    expect(run([tapFace(0, 0)], s)).toBe(s);
    // "Add a photo" on a closed card opens it; a full card stays closed.
    s = run([{ type: "open", key: "c1" }], s);
    expect(s.open).toBe("c1");
    s = run([tapFace(4)], s);
    expect(ids(card(s, "c1"))).toEqual(["0-f0", "4-f0"]);
    const full = run([tapFace(1), tapFace(2), tapFace(3), { type: "open", key: "c1" }]);
    expect(full.open).toBeNull();
  });

  it("dogs build dog cards the same way, apart from people", () => {
    let s = run([tapFace(0)]);
    // A dog never joins a person's card: it starts a dog card, which opens.
    expect(tapOutcome(s, "dog", dog(0))).toEqual({ does: "new", key: "c2" });
    s = run([tapDog(0)], s);
    expect(card(s, "c2")).toMatchObject({ kind: "dog", picks: [dog(0)] });
    expect(s.open).toBe("c2");
    // Another dog from another photo joins it; a second dog in the same photo can't.
    expect(isBlocked(s, "dog", dog(0, 1))).toBe(true);
    s = run([tapDog(5)], s);
    expect(ids(card(s, "c2"))).toEqual(["0-d0", "5-d0"]);
    // A face while the dog card is open starts a new person.
    s = run([tapFace(6)], s);
    expect(card(s, "c3")).toMatchObject({ kind: "person", picks: [face(6)] });
    // Who chips don't apply to a dog.
    expect(run([{ type: "who", key: "c2", who: "mom" }], s)).toBe(s);
    expect(card(s, "c2").who).toBeNull();
  });

  it("removing a face frees it; a card left with none waits for one; Leave out frees every face", () => {
    let s = run([tapFace(0), tapFace(1), { type: "close" }]);
    s = run([{ type: "removePhoto", key: "c1", id: "0-f0" }], s);
    expect(ids(card(s, "c1"))).toEqual(["1-f0"]);
    expect(tapOutcome(s, "person", face(0))).toEqual({ does: "new", key: "c2" });
    s = run([{ type: "removePhoto", key: "c1", id: "1-f0" }], s);
    expect(card(s, "c1").picks).toEqual([]);
    expect(s.open).toBe("c1");
    expect(missing(card(s, "c1"))).toBe("name");
    s = run([{ type: "name", key: "c1", name: "Mia" }, { type: "who", key: "c1", who: "girl" }, { type: "age", key: "c1", age: 6 }], s);
    expect(missing(card(s, "c1"))).toBe("photo");
    expect(missingText(card(s, "c1"))).toBe("Tap a photo of Mia to add it.");
    s = run([tapFace(2)], s);
    expect(isComplete(card(s, "c1"))).toBe(true);

    s = run([{ type: "leaveOut", key: "c1" }], s);
    expect(s.cards).toEqual([]);
    expect(s.open).toBeNull();
    expect(tapOutcome(s, "person", face(2))).toEqual({ does: "new", key: "c2" });
  });

  it("returns the same state when nothing changes", () => {
    const s = run([tapFace(0), { type: "name", key: "c1", name: "Mia" }, { type: "who", key: "c1", who: "girl" }, { type: "age", key: "c1", age: 6 }]);
    for (const a of [
      { type: "name", key: "c1", name: "Mia" },
      { type: "who", key: "c1", who: "girl" },
      { type: "age", key: "c1", age: 6 },
      { type: "age", key: "c1", age: 13 },
      { type: "open", key: "c1" },
      { type: "relationship", key: "c1", relationship: "" },
      { type: "removePhoto", key: "c1", id: "9-f9" },
      { type: "leaveOutFace", id: "9-f9" },
      { type: "move", id: "0-f0", to: "c9" },
      { type: "useFirst", id: "0-f0" },
      { type: "undo", token: 1 },
      { type: "undoExpired", token: 1 },
      { type: "queued", ids: ["9-f9"] },
      { type: "checking", id: "0-f0" },
      { type: "retry", key: "c1" },
      { type: "bind", faces: [face(0)] },
      { type: "saved", ids: {} },
    ] satisfies PickerAction[]) {
      expect(run([a], s)).toBe(s);
    }
  });
});

describe("the face menu", () => {
  /** c1: 0-f0 and 1-f0; c2 (Leo): 2-f0; c3: a dog. */
  const start = () =>
    run([tapFace(0), tapFace(1), { type: "close" }, tapFace(2), { type: "name", key: "c2", name: " Leo " }, { type: "close" }, tapDog(5), { type: "close" }]);

  it("moves a pick to another card in one action, and Undo puts it back where it was", () => {
    const s = start();
    expect(moveTargets(s, "1-f0").map((c) => c.key)).toEqual(["c2"]);
    const moved = run([{ type: "move", id: "1-f0", to: "c2" }], s);
    expect(ids(card(moved, "c1"))).toEqual(["0-f0"]);
    expect(ids(card(moved, "c2"))).toEqual(["2-f0", "1-f0"]);
    expect(moved.moves).toBe(1);
    expect(moved.undo).toEqual({ token: 1, kind: "move", text: "Moved to Leo.", pickId: "1-f0", from: "c1", fromIndex: 1, to: "c2", newCard: false });
    // Only to a card from moveTargets.
    expect(run([{ type: "move", id: "1-f0", to: "c3" }], s)).toBe(s);
    expect(run([{ type: "move", id: "1-f0", to: "c1" }], s)).toBe(s);

    const back = run([{ type: "undo", token: 1 }], moved);
    expect(ids(card(back, "c1"))).toEqual(["0-f0", "1-f0"]);
    expect(ids(card(back, "c2"))).toEqual(["2-f0"]);
    expect(back.undo).toBeNull();
    // Moves are not taken back.
    expect(back.moves).toBe(1);

    // To a card with no name: "the other card".
    const unnamed = run([{ type: "name", key: "c2", name: "  " }, { type: "move", id: "0-f0", to: "c2" }], s);
    expect(unnamed.undo?.text).toBe("Moved to the other card.");
  });

  it("keeps a move off cards that can't take the photo", () => {
    let s = start();
    // c4 holds a face from photo 1, c5 is full, c6 is a baby, c7 is saved.
    s = run([tapFace(1, 1), { type: "close" }, tapFace(6), tapFace(7), tapFace(8), tapFace(9), { type: "who", key: "c6", who: "baby" }, { type: "close" }], s);
    s = run([tapFace(10), { type: "close" }, { type: "saved", ids: { c7: "profile7x" } }], s);
    expect(s.cards.map((c) => c.key)).toEqual(["c1", "c2", "c3", "c4", "c5", "c6", "c7"]);
    expect(moveTargets(s, "1-f0").map((c) => c.key)).toEqual(["c2"]);
    expect(moveTargets(s, "0-f0").map((c) => c.key)).toEqual(["c2", "c4"]);
    // A dog moves only to dog cards; a saved card's face or a baby face can't be moved.
    expect(moveTargets(s, "5-d0")).toEqual([]);
    expect(moveTargets(s, "10-f0")).toEqual([]);
    expect(moveTargets(s, "9-f0")).toEqual([]);
  });

  it("makes a new person from a pick in one action, and Undo removes the new card again", () => {
    const s = start();
    const np = run([{ type: "newPerson", id: "1-f0" }], s);
    expect(np.cards.map((c) => [c.key, c.kind, ids(c)])).toEqual([
      ["c1", "person", ["0-f0"]],
      ["c2", "person", ["2-f0"]],
      ["c3", "dog", ["5-d0"]],
      ["c4", "person", ["1-f0"]],
    ]);
    expect(np.open).toBe("c4");
    expect(np.next).toBe(5);
    expect(np.moves).toBe(1);
    expect(np.undo).toEqual({ token: 1, kind: "move", text: "Moved to a new person.", pickId: "1-f0", from: "c1", fromIndex: 1, to: "c4", newCard: true });
    // The pick keeps its status and crop.
    const passed = run([{ type: "checked", id: "1-f0", result: { status: "passed", cropId: CROP_A } }, { type: "newPerson", id: "1-f0" }], s);
    expect(pickOf(passed, "1-f0")).toMatchObject({ status: "passed", cropId: CROP_A });

    const back = run([{ type: "undo", token: 1 }], np);
    expect(back.cards.map((c) => [c.key, ids(c)])).toEqual([
      ["c1", ["0-f0", "1-f0"]],
      ["c2", ["2-f0"]],
      ["c3", ["5-d0"]],
    ]);
    expect(back.open).toBeNull();
    expect(back.next).toBe(5);
  });

  it("a pick moved before its check was sent waits to be checked as what the card it moved to is", () => {
    const s = start();
    const queued = run([{ type: "queued", ids: ["1-f0"] }, { type: "move", id: "1-f0", to: "c2" }], s);
    expect(pickOf(queued, "1-f0").status).toBe("unchecked");
    const until = "2026-12-13T15:20:00.000Z";
    const waiting = run([{ type: "queued", ids: ["1-f0"] }, { type: "checked", id: "1-f0", result: { status: "waiting", until } }, { type: "newPerson", id: "1-f0" }], s);
    expect(pickOf(waiting, "1-f0")).toEqual({ ...face(1), status: "unchecked", cropId: null });
    // A check already sent still reports: that pick keeps its status.
    const checking = run([{ type: "queued", ids: ["1-f0"] }, { type: "checking", id: "1-f0" }, { type: "move", id: "1-f0", to: "c2" }], s);
    expect(pickOf(checking, "1-f0").status).toBe("checking");
  });

  it("leaves a face out and puts a pick first, each in one action", () => {
    const s = start();
    const out = run([{ type: "leaveOutFace", id: "1-f0" }], s);
    expect(ids(card(out, "c1"))).toEqual(["0-f0"]);
    expect(tapOutcome(out, "person", face(1))).toEqual({ does: "new", key: "c4" });
    // The last one: the card waits for a photo.
    const empty = run([{ type: "leaveOutFace", id: "0-f0" }], out);
    expect(card(empty, "c1").picks).toEqual([]);
    expect(empty.open).toBe("c1");

    const first = run([{ type: "move", id: "0-f0", to: "c2" }, { type: "useFirst", id: "0-f0" }], s);
    expect(ids(card(first, "c2"))).toEqual(["0-f0", "2-f0"]);
    // No count and no Undo of its own: the move's Undo is still there.
    expect(first.moves).toBe(1);
    expect(first.undo?.kind).toBe("move");
    expect(run([{ type: "useFirst", id: "0-f0" }], first)).toBe(first);
  });

  it("joins two cards in one action, leaving out the smaller face of a shared photo and photos past 3", () => {
    const big: Face = { id: "1-f1", photo: 1, photoKey: "", box: box(300, 0, 80, 80) };
    let s = run([tapFace(0), tapFace(1), { type: "close" }, tap(big), tapFace(2), tapFace(3)]);
    s = run([{ type: "name", key: "c1", name: "Mia" }, { type: "who", key: "c1", who: "girl" }, { type: "age", key: "c1", age: 6 }], s);
    s = run([{ type: "queued", ids: ["0-f0"] }, { type: "checked", id: "1-f0", result: { status: "passed", cropId: CROP_A } }], s);
    expect(canJoin(s, "c1")).toBe(true);
    expect(joinTargets(s, "c1").map((c) => c.key)).toEqual(["c2"]);

    const joined = run([{ type: "join", from: "c1", into: "c2" }], s);
    expect(joined.cards.map((c) => c.key)).toEqual(["c2"]);
    const c2 = card(joined, "c2");
    expect(ids(c2)).toEqual(["1-f1", "2-f0", "3-f0"]);
    expect(c2).toMatchObject({ name: "Mia", who: "girl", age: 6 });
    expect(joined.moves).toBe(1);
    expect(joined.undo).toMatchObject({
      token: 1,
      kind: "join",
      text: "Moved to Mia. We left out the smaller face where both were in one photo. We kept the first 3 photos.",
      fromIndex: 0,
      into: "c2",
      filled: { name: "Mia", who: "girl", age: 6 },
    });
    if (joined.undo?.kind !== "join") throw new Error("a join");
    expect(joined.undo.from).toEqual(card(s, "c1"));
    expect(joined.undo.leftOut.map((l) => [l.pick.id, l.card, l.index])).toEqual([
      ["1-f0", "c1", 1],
      ["0-f0", "c1", 0],
    ]);

    // Undo: c1 is back first, its passed pick as it was and its queued one unchecked; c2 loses what it took.
    const back = run([{ type: "undo", token: 1 }], joined);
    expect(back.cards.map((c) => [c.key, ids(c)])).toEqual([
      ["c1", ["0-f0", "1-f0"]],
      ["c2", ["1-f1", "2-f0", "3-f0"]],
    ]);
    expect(card(back, "c1")).toMatchObject({ name: "Mia", who: "girl", age: 6 });
    expect(pickOf(back, "1-f0")).toMatchObject({ status: "passed", cropId: CROP_A });
    expect(pickOf(back, "0-f0")).toEqual({ ...face(0), status: "unchecked", cropId: null });
    expect(card(back, "c2")).toMatchObject({ name: "", who: null, age: null });
    expect(back.undo).toBeNull();
    expect(back.moves).toBe(1);
  });

  it("a join's Undo brings back queued, checking and waiting picks unchecked, and keeps a refused one out", () => {
    let s = run([tapFace(1), tapFace(2), tapFace(3), tapFace(4), tapFace(5), tapFace(6), tapFace(7)]);
    // c1: 1, 2, 3; c2: 4, 5, 6; c3: 7.
    s = run([{ type: "queued", ids: ["4-f0", "5-f0", "6-f0"] }, { type: "checking", id: "5-f0" }], s);
    s = run([{ type: "checked", id: "6-f0", result: { status: "waiting", until: "2026-12-13T15:42:00.000Z" } }], s);
    expect(pickOf(s, "6-f0")).toMatchObject({ status: "waiting", waitUntil: "2026-12-13T15:42:00.000Z" });

    const joined = run([{ type: "join", from: "c2", into: "c1" }], s);
    expect(ids(card(joined, "c1"))).toEqual(["1-f0", "2-f0", "3-f0"]);
    expect(joined.undo?.text).toBe("Moved to the other card. We kept the first 3 photos.");
    const back = run([{ type: "undo", token: joined.undo!.token }], joined);
    expect(back.cards.map((c) => c.key)).toEqual(["c1", "c2", "c3"]);
    for (const id of ["4-f0", "5-f0", "6-f0"]) {
      const p = pickOf(back, id);
      expect(p.status).toBe("unchecked");
      expect(p).not.toHaveProperty("waitUntil");
      expect(p).not.toHaveProperty("note");
      expect(p).not.toHaveProperty("retry");
    }

    // A left-out pick whose check (in flight at the join) came back refused stays out after Undo.
    const refusedOne = run([{ type: "checked", id: "5-f0", result: refused(), face: face(5) }], joined);
    expect(isRefused(refusedOne, "5-f0")).toBe(true);
    expect(refusedOne.undo?.kind).toBe("join");
    const back2 = run([{ type: "undo", token: joined.undo!.token }], refusedOne);
    expect(ids(card(back2, "c2"))).toEqual(["4-f0", "6-f0"]);
  });

  it("puts back a face of the card joined into, when it was the smaller one", () => {
    const small: Face = { id: "1-f1", photo: 1, photoKey: "", box: box(300, 0, 20, 20) };
    let s = run([tap(small), tapFace(2), { type: "close" }, tapFace(1)]);
    // c1: 1-f1 (small), 2-f0; c2: 1-f0 (bigger, same photo).
    s = run([{ type: "name", key: "c1", name: "Ava" }, { type: "name", key: "c2", name: "Bo" }], s);
    const joined = run([{ type: "join", from: "c2", into: "c1" }], s);
    expect(ids(card(joined, "c1"))).toEqual(["2-f0", "1-f0"]);
    expect(card(joined, "c1").name).toBe("Ava");
    if (joined.undo?.kind !== "join") throw new Error("a join");
    expect(joined.undo.filled).toEqual({});
    const back = run([{ type: "undo", token: joined.undo.token }], joined);
    expect(back.cards.map((c) => [c.key, c.name, ids(c)])).toEqual([
      ["c1", "Ava", ["1-f1", "2-f0"]],
      ["c2", "Bo", ["1-f0"]],
    ]);
  });

  it("joins only unsaved cards of one kind that have a photo, and never a baby", () => {
    let s = run([tapFace(0), { type: "close" }, tapDog(1), { type: "close" }]);
    expect(canJoin(s, "c1")).toBe(false);
    expect(run([{ type: "join", from: "c1", into: "c2" }], s)).toBe(s);
    s = run([tapFace(2), { type: "close" }, tapFace(3), { type: "who", key: "c4", who: "baby" }], s);
    expect(joinTargets(s, "c1").map((c) => c.key)).toEqual(["c3"]);
    expect(canJoin(s, "c4")).toBe(false);
    s = run([{ type: "saved", ids: { c3: "profile3x" } }], s);
    expect(canJoin(s, "c1")).toBe(false);
  });

  it("forgets the Undo when it times out, and ignores a stale token", () => {
    const s = start();
    const moved = run([{ type: "move", id: "1-f0", to: "c2" }], s);
    expect(run([{ type: "undoExpired", token: 9 }], moved)).toBe(moved);
    expect(run([{ type: "undo", token: 9 }], moved)).toBe(moved);
    const expired = run([{ type: "undoExpired", token: 1 }], moved);
    expect(expired.undo).toBeNull();
    expect(run([{ type: "undo", token: 1 }], expired)).toBe(expired);
    // A second move replaces the first entry with a new token.
    const twice = run([{ type: "move", id: "0-f0", to: "c2" }], moved);
    expect(twice.undo?.token).toBe(2);
    expect(run([{ type: "undo", token: 1 }], twice)).toBe(twice);
    // A tap clears it.
    expect(run([tapFace(9)], moved).undo).toBeNull();
  });
});

describe("babies", () => {
  it("turns picks into baby faces and clears the age; Baby back to Girl brings them back unchecked, except a refused one", () => {
    let s = run([tapFace(0), tapFace(1), { type: "name", key: "c1", name: "Pip" }, { type: "who", key: "c1", who: "girl" }, { type: "age", key: "c1", age: 1 }]);
    s = run([{ type: "checked", id: "0-f0", result: { status: "passed", cropId: CROP_A } }], s);
    expect(s.open).toBe("c1");
    s = run([{ type: "who", key: "c1", who: "baby" }], s);
    const c1 = card(s, "c1");
    expect(c1.picks).toEqual([]);
    expect(c1.babyFaces).toEqual([face(0), face(1)]);
    expect(c1.age).toBeNull();
    expect(s.open).toBeNull();
    expect(faceOwner(s, "0-f0")).toEqual({ card: c1, as: "baby" });
    expect(cardOf(s, "1-f0")?.key).toBe("c1");
    expect(holdsPick(s, "0-f0")).toBe(false);
    // A baby face can't be tapped, and the baby card takes no age or photos.
    expect(tapOutcome(s, "person", face(0))).toEqual({ does: "nothing" });
    expect(run([{ type: "age", key: "c1", age: 2 }], s)).toBe(s);
    expect(run([{ type: "open", key: "c1" }], s)).toBe(s);

    // A check in flight for one of them comes back refused: it is remembered, and stays a baby face.
    s = run([{ type: "checked", id: "1-f0", result: refused("Too blurry."), face: face(1) }], s);
    expect(card(s, "c1").babyFaces.map((f) => f.id)).toEqual(["0-f0", "1-f0"]);
    expect(s.refused).toEqual([{ ...face(1), cardKey: "", message: "Too blurry." }]);

    s = run([{ type: "who", key: "c1", who: "girl" }], s);
    expect(card(s, "c1").picks).toEqual([{ ...face(0), status: "unchecked", cropId: null }]);
    expect(card(s, "c1").babyFaces).toEqual([]);
  });

  it("a pick being checked that turns into a baby face is no longer held, and its pass changes nothing", () => {
    let s = run([tapFace(0), { type: "queued", ids: ["0-f0"] }, { type: "checking", id: "0-f0" }]);
    expect(holdsPick(s, "0-f0")).toBe(true);
    s = run([{ type: "who", key: "c1", who: "baby" }], s);
    expect(holdsPick(s, "0-f0")).toBe(false);
    expect(run([{ type: "checked", id: "0-f0", result: { status: "passed", cropId: CROP_A }, face: face(0) }], s)).toBe(s);
  });

  it("a baby needs a name, Girl or Boy and how they look: no photo and no age", () => {
    let s = run([tapFace(0), { type: "name", key: "c1", name: "Pip" }, { type: "who", key: "c1", who: "baby" }]);
    const c = () => card(s, "c1");
    expect(missing(c())).toBe("pronouns");
    expect(missingText(c())).toBe("Tap Girl or Boy for Pip.");
    s = run([{ type: "pronouns", key: "c1", pronouns: "she" }], s);
    expect(missing(c())).toBe("look");
    expect(missingText(c())).toBe("Describe how Pip looks.");
    s = run([{ type: "babyLook", key: "c1", look: { hairAmount: "some", eyeColor: "blue", skinTone: "fair" } }], s);
    // Some hair needs a color.
    expect(missing(c())).toBe("look");
    s = run([{ type: "babyLook", key: "c1", look: { hairAmount: "none", eyeColor: "blue", skinTone: "fair", hairColor: "" } }], s);
    expect(missing(c())).toBeNull();
    expect(isComplete(c())).toBe(true);
    expect(c().babyLook).toEqual({ hairAmount: "none", eyeColor: "blue", skinTone: "fair", hairColor: "" });
    expect(run([{ type: "babyLook", key: "c1", look: { hairAmount: "none", eyeColor: "blue", skinTone: "fair" } }], s)).toBe(s);
    expect(whoLabel("baby")).toBe("Baby");
    expect(whoLabel("grownup")).toBe("Someone else");
  });
});

describe("checks on the picks", () => {
  it("moves a pick through queued, checking and its result; error keeps retry; Check again sets errors back to unchecked", () => {
    let s = run([tapFace(0), tapFace(1)]);
    s = run([{ type: "queued", ids: ["0-f0"] }], s);
    expect(pickOf(s, "0-f0").status).toBe("queued");
    expect(pickOf(s, "1-f0").status).toBe("unchecked");
    s = run([{ type: "checking", id: "0-f0" }], s);
    expect(pickOf(s, "0-f0").status).toBe("checking");
    expect(run([{ type: "queued", ids: ["0-f0"] }], s)).toBe(s);
    s = run([{ type: "checked", id: "0-f0", result: { status: "error", note: "We couldn’t check this photo just now.", retry: true } }], s);
    expect(pickOf(s, "0-f0")).toMatchObject({ status: "error", note: "We couldn’t check this photo just now.", retry: true });
    s = run([{ type: "checked", id: "1-f0", result: { status: "error", note: "This photo sort has ended.", retry: false } }], s);
    expect(pickOf(s, "1-f0")).toMatchObject({ status: "error", retry: false });

    const again = run([{ type: "retry", key: "c1" }], s);
    expect(card(again, "c1").picks.map((p) => p.status)).toEqual(["unchecked", "unchecked"]);
    expect(pickOf(again, "0-f0")).toEqual({ ...face(0), status: "unchecked", cropId: null });

    // An error can be queued again (note and retry go).
    s = run([{ type: "queued", ids: ["0-f0"] }], s);
    expect(pickOf(s, "0-f0")).toEqual({ ...face(0), status: "queued", cropId: null });
    s = run([{ type: "checked", id: "0-f0", result: { status: "waiting", until: "2026-12-13T15:42:00.000Z" } }], s);
    expect(pickOf(s, "0-f0")).toMatchObject({ status: "waiting", waitUntil: "2026-12-13T15:42:00.000Z" });
    // Sent again when the hourly pause ends.
    s = run([{ type: "checking", id: "0-f0" }], s);
    expect(pickOf(s, "0-f0")).toEqual({ ...face(0), status: "checking", cropId: null });
    s = run([{ type: "checked", id: "0-f0", result: { status: "passed", cropId: CROP_A } }], s);
    expect(pickOf(s, "0-f0")).toEqual({ ...face(0), status: "passed", cropId: CROP_A });
  });

  it("a refused pick leaves its card and is remembered; its card opens only when no card is open", () => {
    let s = run([tapFace(0), tapFace(1), { type: "close" }]);
    s = run([{ type: "move", id: "1-f0", to: "c1" }], s);
    s = run([{ type: "queued", ids: ["0-f0", "1-f0"] }, { type: "checking", id: "0-f0" }], s);
    s = run([{ type: "checked", id: "0-f0", result: refused(), face: face(0) }], s);
    expect(ids(card(s, "c1"))).toEqual(["1-f0"]);
    expect(s.refused).toEqual([{ ...face(0), cardKey: "c1", message: "We can’t see a face in this photo." }]);
    expect(s.open).toBe("c1");
    expect(isRefused(s, "0-f0")).toBe(true);
    expect(tapOutcome(s, "person", face(0))).toEqual({ does: "nothing" });
    expect(isBlocked(s, "person", face(0))).toBe(true);

    // Another card open: it stays open.
    let t = run([tapFace(0), { type: "close" }, tapFace(1)]);
    t = run([{ type: "move", id: "1-f0", to: "c1" }], t);
    expect(t.open).toBe("c2");
    const undo = t.undo;
    t = run([{ type: "checked", id: "0-f0", result: refused() }], t);
    expect(t.open).toBe("c2");
    expect(ids(card(t, "c1"))).toEqual(["1-f0"]);
    // The Undo entry is kept.
    expect(t.undo).toBe(undo);
  });

  it("remembers a refusal for a face left out while it was checked, only when the face is given", () => {
    const s = run([tapFace(0), tapFace(1), { type: "leaveOutFace", id: "1-f0" }]);
    expect(run([{ type: "checked", id: "1-f0", result: refused() }], s)).toBe(s);
    expect(run([{ type: "checked", id: "1-f0", result: { status: "passed", cropId: CROP_B }, face: face(1) }], s)).toBe(s);
    const r = run([{ type: "checked", id: "1-f0", result: refused("Two faces."), face: face(1) }], s);
    expect(r.refused).toEqual([{ ...face(1), cardKey: "", message: "Two faces." }]);
    expect(tapOutcome(r, "person", face(1))).toEqual({ does: "nothing" });
    // Once only.
    expect(run([{ type: "checked", id: "1-f0", result: refused("Again."), face: face(1) }], r)).toBe(r);
  });

  it("binds restored picks and baby faces to the faces found again, by photo key and overlap", () => {
    const key = "c".repeat(64);
    const restored: PickerState = {
      ...emptyPicker(),
      next: 3,
      cards: [
        {
          key: "c1",
          kind: "person",
          name: "Mia",
          who: "girl",
          age: 6,
          relationship: "",
          pronouns: null,
          babyLook: {},
          babyFaces: [],
          picks: [{ id: `s-${CROP_A}`, photo: -1, photoKey: key, box: box(0, 0, 100, 100), status: "passed", cropId: CROP_A }],
        },
        {
          key: "c2",
          kind: "person",
          name: "Pip",
          who: "baby",
          age: null,
          relationship: "",
          pronouns: "he",
          babyLook: {},
          babyFaces: [{ id: "b-c2-0", photo: -1, photoKey: key, box: box(500, 0, 100, 100) }],
          picks: [],
        },
      ],
    };
    // An overlap of 0.4 is another face.
    const near: Face = { id: "3-f0", photo: 3, photoKey: key, box: box(0, 0, 100, 40) };
    expect(run([{ type: "bind", faces: [near] }], restored)).toBe(restored);
    // Another photo key is another photo.
    expect(run([{ type: "bind", faces: [{ id: "3-f0", photo: 3, photoKey: "d".repeat(64), box: box(0, 0, 100, 100) }] }], restored)).toBe(restored);
    // A dog found in the same place doesn't bind to a person.
    expect(run([{ type: "bind", faces: [{ id: "3-d0", photo: 3, photoKey: key, box: box(0, 0, 100, 100) }] }], restored)).toBe(restored);

    const found: Face[] = [
      { id: "3-f0", photo: 3, photoKey: key, box: box(0, 0, 100, 50) },
      { id: "3-f1", photo: 3, photoKey: key, box: box(500, 0, 100, 50) },
    ];
    const s = run([{ type: "bind", faces: found }], restored);
    expect(card(s, "c1").picks[0]).toMatchObject({ id: "3-f0", photo: 3, status: "passed", cropId: CROP_A, box: box(0, 0, 100, 100) });
    expect(card(s, "c2").babyFaces[0]).toMatchObject({ id: "3-f1", photo: 3 });
    expect(faceOwner(s, "3-f1")?.as).toBe("baby");
    expect(tapOutcome(s, "person", found[0])).toEqual({ does: "menu", key: "c1", id: "3-f0" });
    // Bound once: the same faces again change nothing.
    expect(run([{ type: "bind", faces: found }], s)).toBe(s);
  });

  it("binds a face at most once", () => {
    const key = "e".repeat(64);
    const pick = (cropId: string) => ({ id: `s-${cropId}`, photo: -1, photoKey: key, box: box(0, 0, 100, 100), status: "passed" as const, cropId });
    const base = { kind: "person" as const, name: "", who: null, age: null, relationship: "", pronouns: null, babyLook: {}, babyFaces: [] };
    const restored: PickerState = { ...emptyPicker(), next: 3, cards: [{ ...base, key: "c1", picks: [pick(CROP_A)] }, { ...base, key: "c2", picks: [pick(CROP_B)] }] };
    const s = run([{ type: "bind", faces: [{ id: "4-f0", photo: 4, photoKey: key, box: box(0, 0, 100, 100) }] }], restored);
    expect(s.cards.map((c) => c.picks[0].id)).toEqual(["4-f0", `s-${CROP_B}`]);
  });

  it("binds a restored pick that a join left out, so Undo brings it back bound and its face can't start a second card", () => {
    const [k1, k2, k3] = ["1", "2", "3"].map((d) => d.repeat(64));
    const crop = (d: string) => d.repeat(32);
    const restoredPick = (d: string, photoKey: string, b: Box) => ({ id: `s-${crop(d)}`, photo: -1, photoKey, box: b, status: "passed" as const, cropId: crop(d) });
    const base = { kind: "person" as const, name: "Mia", who: "girl" as const, age: 6, relationship: "", pronouns: null, babyLook: {}, babyFaces: [] };
    const restored: PickerState = {
      ...emptyPicker(),
      next: 3,
      cards: [
        { ...base, key: "c1", picks: [restoredPick("a", k1, box(0, 0, 50, 50)), restoredPick("b", k2, box(0, 0, 100, 100))] },
        { ...base, key: "c2", picks: [restoredPick("c", k1, box(300, 0, 100, 100)), restoredPick("d", k3, box(0, 0, 100, 100))] },
      ],
    };
    // Joined while photo 1 is still being looked at: c1's smaller face in it is left out.
    const joined = run([{ type: "join", from: "c1", into: "c2" }], restored);
    expect(joined.undo?.kind === "join" && joined.undo.leftOut.map((l) => l.pick.id)).toEqual([`s-${crop("a")}`]);
    const found: Face[] = [
      { id: "0-f0", photo: 0, photoKey: k1, box: box(0, 0, 50, 40) },
      { id: "0-f1", photo: 0, photoKey: k1, box: box(300, 0, 100, 80) },
    ];
    const bound = run([{ type: "bind", faces: found }], joined);
    expect(ids(card(bound, "c2"))).toEqual(["0-f1", `s-${crop("d")}`, `s-${crop("b")}`]);
    expect(bound.undo?.kind === "join" && bound.undo.leftOut[0].pick).toMatchObject({ id: "0-f0", photo: 0, cropId: crop("a") });

    const back = run([{ type: "undo", token: bound.undo!.token }], bound);
    expect(card(back, "c1").picks.map((p) => [p.id, p.photo])).toEqual([
      ["0-f0", 0],
      [`s-${crop("b")}`, -1],
    ]);
    expect(tapOutcome(back, "person", found[0])).toEqual({ does: "menu", key: "c1", id: "0-f0" });
  });

  it("a face picked before a reload that couldn't be checked yet is checked once its photo is chosen again", () => {
    const key = "9".repeat(64);
    const restored: PickerState = {
      ...emptyPicker(),
      next: 2,
      cards: [
        { key: "c1", kind: "person", name: "Bea", who: "baby", age: null, relationship: "", pronouns: "she", babyLook: {}, picks: [], babyFaces: [{ id: "b-c1-0", photo: -1, photoKey: key, box: box(0, 0, 100, 100) }] },
      ],
    };
    // Turned into a girl before the photos are chosen again: the face can't be cut yet.
    const girl = run([{ type: "who", key: "c1", who: "girl" }, { type: "age", key: "c1", age: 1 }], restored);
    expect(card(girl, "c1").picks[0]).toMatchObject({ id: "b-c1-0", photo: -1, status: "unchecked" });
    const waits = run([{ type: "checked", id: "b-c1-0", result: { status: "error", note: "Choose the same photos again so we can check this one.", retry: false } }], girl);
    expect(pickOf(waits, "b-c1-0")).toMatchObject({ status: "error", retry: false });
    const bound = run([{ type: "bind", faces: [{ id: "4-f0", photo: 4, photoKey: key, box: box(0, 0, 100, 90) }] }], waits);
    expect(card(bound, "c1").picks[0]).toEqual({ id: "4-f0", photo: 4, photoKey: key, box: box(0, 0, 100, 100), status: "unchecked", cropId: null });
  });

  it("keeps the Make rounds, at most 8, replacing one with the same key", () => {
    let s = emptyPicker();
    for (let i = 0; i < 10; i++) s = run([{ type: "round", roundKey: `r${String(i).padStart(16, "0")}`, slots: [`c${i + 1}`] }], s);
    expect(s.rounds).toHaveLength(8);
    expect(s.rounds[0].slots).toEqual(["c3"]);
    s = run([{ type: "round", roundKey: s.rounds[7].roundKey, slots: ["c10", "c11"] }], s);
    expect(s.rounds).toHaveLength(8);
    expect(s.rounds[7].slots).toEqual(["c10", "c11"]);
  });
});

describe("what a card needs", () => {
  it("offers children and grown-ups only in the chip groups: the sorter adds Baby in its own group", () => {
    expect(PERSON_WHO_GROUPS.map((g) => [g.label, g.who])).toEqual([
      ["A child", ["girl", "boy"]],
      ["A grown-up", ["mom", "dad", "grandma", "grandpa", "aunt", "uncle", "grownup"]],
    ]);
  });

  it("a name, who they are, a child's age, and for Someone else what they are to the children and He or She", () => {
    let s = run([tapFace(0)]);
    const c = () => card(s, "c1");
    expect(missing(c())).toBe("name");
    expect(missingText(c())).toBe("Add their name.");
    s = run([{ type: "name", key: "c1", name: "  Leo " }], s);
    expect(missing(c())).toBe("who");
    expect(missingText(c())).toBe("Tap who Leo is.");
    s = run([{ type: "who", key: "c1", who: "boy" }], s);
    expect(missing(c())).toBe("age");
    expect(missingText(c())).toBe("Pick an age for Leo.");
    // Only 1 to 12.
    s = run([{ type: "age", key: "c1", age: 13 }], s);
    expect(c().age).toBeNull();
    s = run([{ type: "age", key: "c1", age: 4 }], s);
    expect(isComplete(c())).toBe(true);
    // A grown-up chip says everything else.
    s = run([{ type: "who", key: "c1", who: "grandpa" }], s);
    expect(isComplete(c())).toBe(true);
    // Someone else: typed relationship (2 letters or more), then He or She.
    s = run([{ type: "who", key: "c1", who: "grownup" }], s);
    expect(missing(c())).toBe("relationship");
    s = run([{ type: "relationship", key: "c1", relationship: "B" }], s);
    expect(missing(c())).toBe("relationship");
    s = run([{ type: "relationship", key: "c1", relationship: "Big brother" }], s);
    expect(missing(c())).toBe("pronouns");
    expect(missingText(c())).toBe("Tap He or She for Leo.");
    s = run([{ type: "pronouns", key: "c1", pronouns: "he" }], s);
    expect(isComplete(c())).toBe(true);

    // A dog needs only a name and a photo.
    const d = run([tapDog(0)]);
    expect(missing(d.cards[0])).toBe("name");
    expect(missingText(d.cards[0])).toBe("Add the dog’s name.");
    expect(isComplete(run([{ type: "name", key: "c1", name: "Biscuit" }], d).cards[0])).toBe(true);
  });

  it("names the button and the summary by what is ready, with no dash in any text", () => {
    expect(makeLabel(1)).toBe("Make 1 character");
    expect(makeLabel(5)).toBe("Make 5 characters");
    const s = run([tapFace(0), { type: "close" }, tapFace(1), { type: "close" }, tapDog(2)]);
    expect(summaryLine(s.cards)).toBe("2 people and a dog");
    expect(summaryLine(s.cards.slice(0, 1))).toBe("1 person");
    expect(summaryLine(run([tapDog(0), { type: "close" }, tapDog(1)]).cards)).toBe("2 dogs");
    const baby = run([tapFace(0), { type: "name", key: "c1", name: "Pip" }, { type: "who", key: "c1", who: "baby" }]);
    const lookless = run([{ type: "pronouns", key: "c1", pronouns: "he" }], baby);
    const moved = run([tapFace(0), tapFace(1), { type: "close" }, tapFace(2), { type: "move", id: "1-f0", to: "c2" }]);
    const joined = run([tapFace(0), tapFace(1), { type: "close" }, tapFace(1, 1), tapFace(2), tapFace(3), { type: "join", from: "c1", into: "c2" }]);
    const texts = [
      makeLabel(2),
      summaryLine(s.cards),
      ...s.cards.map(missingText),
      missingText(baby.cards[0]),
      missingText(lookless.cards[0]),
      moved.undo!.text,
      joined.undo!.text,
      ...PERSON_WHO_GROUPS.flatMap((g) => [g.label, ...(g.who as PersonWho[]).map(whoLabel)]),
      whoLabel("baby"),
    ];
    for (const text of texts) {
      expect(text).toBeTruthy();
      expect(text).not.toMatch(/[\u2014\u2013]/);
    }
  });

  it("splits the people into rounds of FAMILY_MAX_ROWS, in order", () => {
    expect(FAMILY_MAX_ROWS).toBe(6);
    const people = Array.from({ length: 13 }, (_, i) => i);
    expect(rounds(people)).toEqual([people.slice(0, 6), people.slice(6, 12), [12]]);
    expect(rounds([])).toEqual([]);
  });

  it("marks saved cards: they are never sent again and their faces do nothing", () => {
    let s = run([tapFace(0), { type: "name", key: "c1", name: "Mia" }, { type: "who", key: "c1", who: "mom" }, { type: "close" }, tapFace(1), { type: "name", key: "c2", name: "Leo" }, { type: "who", key: "c2", who: "dad" }]);
    expect(readyToMake(s).map((c) => c.key)).toEqual(["c1", "c2"]);
    s = run([{ type: "saved", ids: { c1: "profile1" } }], s);
    expect(card(s, "c1").savedId).toBe("profile1");
    expect(readyToMake(s).map((c) => c.key)).toEqual(["c2"]);
    expect(tapOutcome(s, "person", face(0))).toEqual({ does: "nothing" });
    for (const a of [
      { type: "name", key: "c1", name: "Changed" },
      { type: "leaveOut", key: "c1" },
      { type: "who", key: "c1", who: "baby" },
      { type: "leaveOutFace", id: "0-f0" },
      { type: "newPerson", id: "0-f0" },
      { type: "move", id: "0-f0", to: "c2" },
      { type: "checked", id: "0-f0", result: refused() },
      { type: "queued", ids: ["0-f0"] },
    ] satisfies PickerAction[]) {
      expect(run([a], s)).toBe(s);
    }
  });
});
