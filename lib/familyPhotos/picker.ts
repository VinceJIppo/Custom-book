/**
 * The family photo sorter's "who is who" (components/familyPhotos/FamilyPhotos.tsx): the people and
 * dogs the parent builds by tapping the faces and dogs the finder found. Pure: a reducer, the rules
 * for a tap, the face menu's moves and joins with their Undo, the check status of every picked face
 * (components/familyPhotos/checkQueue.ts runs the checks), and what a card still needs. The types are
 * in lib/familyPhotos/contract.ts; the people are made from the checked crops
 * (lib/familyPhotos/checks.ts makePeople, lib/familyPhotos/service.ts makeFamilyFromPhotos).
 *
 * Nothing here compares faces: two faces are the same person only because the parent tapped them
 * onto the same card. The one rule the screen adds is that two faces in one photo are never the
 * same person (or two dogs the same dog).
 */
import { FAMILY_MAX_ROWS, READY_MAX_PEOPLE, WHO, whoGroups, type FamilyKind } from "../family";
import { BabyLookSchema } from "../schemas/child";
import {
  CARD_PHOTOS,
  type BabyLookDraft,
  type Card,
  type CardFields,
  type CardKind,
  type Face,
  type Missing,
  type PersonWho,
  type Pick,
  type PickerAction,
  type PickerState,
  type RefusedFace,
  type TapOutcome,
  type UndoEntry,
} from "./contract";
import { boxArea, iou } from "./crops";

export type { Card, CardKind, Pick, Face, PickerState, PickerAction, TapOutcome, Missing } from "./contract";
export { CARD_PHOTOS } from "./contract";

/** The most people and dogs one visit makes (all of them then show on "Your new characters"). */
export const MAX_SORT_CARDS = READY_MAX_PEOPLE;

/** The children's ages, one chip each. */
export const AGES = Array.from({ length: 12 }, (_, i) => i + 1);

/** The "Who is this?" chips for a person: children and grown-ups (the sorter adds Baby in a group of its own). */
export const PERSON_WHO_GROUPS = whoGroups(false);

/** A restored box binds to a face found again when they overlap at least this much. */
export const BIND_IOU = 0.5;

export const emptyPicker = (): PickerState => ({ cards: [], open: null, next: 1, refused: [], undo: null, undoSeq: 0, moves: 0, rounds: [] });

/** The key the next new card gets (the screen renders that card's name box ahead of time, to focus it in the tap). */
export const nextKey = (s: PickerState) => `c${s.next}`;

// ---------------------------------------------------------------- lookups

/** Two faces from one photo: by photo key when both have one, else by the photo's index in this visit. */
export function samePhoto(a: Face, b: Face): boolean {
  return a.photoKey && b.photoKey ? a.photoKey === b.photoKey : a.photo >= 0 && a.photo === b.photo;
}

/** The chip's label on the sorter: "Baby" for a newborn (the family screen says "Newborn baby"). */
export const whoLabel = (w: PersonWho) => (w === "baby" ? "Baby" : WHO[w].label);

/** The card a face is on, as a pick (checked, sent, drawn from) or as a baby face (never sent). */
export function faceOwner(s: PickerState, id: string): { card: Card; as: "pick" | "baby" } | null {
  for (const card of s.cards) {
    if (card.picks.some((p) => p.id === id)) return { card, as: "pick" };
    if (card.babyFaces.some((f) => f.id === id)) return { card, as: "baby" };
  }
  return null;
}

/** True only for a pick on a card: a passed check for anything else (left out, joined away, a baby face) has its crop dropped. */
export const holdsPick = (s: PickerState, id: string) => faceOwner(s, id)?.as === "pick";

/** The check said no to this face in this visit: it is greyed out, so it is never paid for twice. */
export const isRefused = (s: PickerState, id: string) => s.refused.some((r) => r.id === id);

/** The card a face is on (picks and baby faces, for name tags). */
export const cardOf = (s: PickerState, id: string): Card | undefined => faceOwner(s, id)?.card;
export const openCard = (s: PickerState) => (s.open ? s.cards.find((c) => c.key === s.open) : undefined);

/** MAX_SORT_CARDS people and dogs are on cards (saved ones too): a tap can't start another. */
export const atCardLimit = (s: PickerState) => s.cards.length >= MAX_SORT_CARDS;

/** The card has all its photos (`target`, 3 unless checks are short): a tap on a free face starts someone new. */
export const isFull = (c: Card, target = CARD_PHOTOS) => c.picks.length >= target;

const isBaby = (c: Card) => c.who === "baby";

/** Where the face menu can move a pick: other unsaved cards of its kind, not babies, with room and no photo of the same picture. */
export function moveTargets(s: PickerState, id: string): Card[] {
  const owner = faceOwner(s, id);
  if (!owner || owner.as !== "pick" || owner.card.savedId) return [];
  const pick = owner.card.picks.find((p) => p.id === id)!;
  return s.cards.filter(
    (c) =>
      !c.savedId &&
      c.kind === owner.card.kind &&
      !isBaby(c) &&
      c.key !== owner.card.key &&
      c.picks.length < CARD_PHOTOS &&
      !c.picks.some((p) => samePhoto(p, pick)),
  );
}

const joinable = (c: Card | undefined): c is Card => !!c && !c.savedId && !isBaby(c) && c.picks.length > 0;

/** The cards a card can join ("Join here"): unsaved, not babies, with a photo, of the same kind. */
export function joinTargets(s: PickerState, key: string): Card[] {
  const from = s.cards.find((c) => c.key === key);
  if (!joinable(from)) return [];
  return s.cards.filter((c) => c.key !== key && c.kind === from.kind && joinable(c));
}

/** "Join with…" shows on a card. */
export const canJoin = (s: PickerState, key: string) => joinTargets(s, key).length > 0;

// ---------------------------------------------------------------- taps

export function tapOutcome(s: PickerState, kind: CardKind, pick: Face, target = CARD_PHOTOS): TapOutcome {
  if (isRefused(s, pick.id)) return { does: "nothing" };
  const owner = faceOwner(s, pick.id);
  if (owner) {
    if (owner.as === "baby" || owner.card.savedId) return { does: "nothing" };
    return { does: "menu", key: owner.card.key, id: pick.id };
  }
  const open = openCard(s);
  if (open && !open.savedId && open.kind === kind && !isBaby(open) && open.picks.length < target) {
    // Two faces in one photo are never the same person (and two dogs never the same dog).
    if (open.picks.some((p) => samePhoto(p, pick))) return { does: "nothing" };
    return { does: "add", key: open.key };
  }
  return atCardLimit(s) ? { does: "nothing" } : { does: "new", key: nextKey(s) };
}

/** Greyed out on the grid: a tap would do nothing. */
export const isBlocked = (s: PickerState, kind: CardKind, pick: Face, target?: number) => tapOutcome(s, kind, pick, target).does === "nothing";

// ---------------------------------------------------------------- the reducer

/** Only the face's own fields (a FoundFace carries a thumbnail and scores the state doesn't keep). */
const faceOf = (f: Face): Face => ({ id: f.id, photo: f.photo, photoKey: f.photoKey, box: { ...f.box } });
const newPick = (f: Face): Pick => ({ ...faceOf(f), status: "unchecked", cropId: null });

/** A pick with a new status: the previous status's note, time, retry and paused go. */
function withStatus(p: Pick, status: Pick["status"], extra: Partial<Pick> = {}): Pick {
  const { note: _note, waitUntil: _waitUntil, retry: _retry, paused: _paused, ...rest } = p;
  return { ...rest, status, ...extra };
}

function newCard(key: string, kind: CardKind, picks: Pick[]): Card {
  return { key, kind, picks, name: "", who: null, age: null, relationship: "", pronouns: null, babyLook: {}, babyFaces: [] };
}

/** Changes one unsaved card; the same state when the card is saved, missing or unchanged. */
function edit(s: PickerState, key: string, change: (c: Card) => Card): PickerState {
  const at = s.cards.findIndex((c) => c.key === key);
  if (at < 0 || s.cards[at].savedId) return s;
  const next = change(s.cards[at]);
  if (next === s.cards[at]) return s;
  const cards = [...s.cards];
  cards[at] = next;
  return { ...s, cards };
}

/** Changes picks wherever they are (unsaved cards only); the same state when none changed. */
function editPicks(s: PickerState, change: (p: Pick, c: Card) => Pick): PickerState {
  let changed = false;
  const cards = s.cards.map((c) => {
    if (c.savedId) return c;
    let mine = false;
    const picks = c.picks.map((p) => {
      const q = change(p, c);
      if (q !== p) mine = true;
      return q;
    });
    if (!mine) return c;
    changed = true;
    return { ...c, picks };
  });
  return changed ? { ...s, cards } : s;
}

const clearUndo = (s: PickerState): PickerState => (s.undo ? { ...s, undo: null } : s);

/** Takes a pick off its card; a card left with no picks becomes the open card (it waits for one). */
function removePick(s: PickerState, key: string, id: string): PickerState {
  const next = edit(s, key, (c) => (c.picks.some((p) => p.id === id) ? { ...c, picks: c.picks.filter((p) => p.id !== id) } : c));
  if (next === s) return s;
  const card = next.cards.find((c) => c.key === key)!;
  return clearUndo(card.picks.length === 0 ? { ...next, open: key } : next);
}

const insertAt = <T>(list: T[], index: number, item: T): T[] => {
  const out = [...list];
  out.splice(Math.min(Math.max(index, 0), out.length), 0, item);
  return out;
};

const LOOK_KEYS = ["hairAmount", "hairColor", "hairTexture", "eyeColor", "skinTone", "details"] as const;
const sameLook = (a: BabyLookDraft, b: BabyLookDraft) => LOOK_KEYS.every((k) => (a[k] ?? "") === (b[k] ?? ""));

const named = (c: Card | undefined) => c?.name.trim() || "the other card";

/**
 * A pick moved to another card before its check was sent (queued, or waiting for the hourly limit):
 * the screen cancels that job, and the card it is on now decides when, and as what, it is checked.
 */
const moved = (p: Pick): Pick => (p.status === "queued" || p.status === "waiting" ? withStatus(p, "unchecked") : p);

/** A pick back from a join's Undo: its queued check was cancelled at the join, so it is checked again. */
const restored = (p: Pick): Pick => (p.status === "queued" || p.status === "checking" || p.status === "waiting" ? withStatus(p, "unchecked") : p);

function join(s: PickerState, fromKey: string, intoKey: string): PickerState {
  if (!joinTargets(s, fromKey).some((c) => c.key === intoKey)) return s;
  const fromIndex = s.cards.findIndex((c) => c.key === fromKey);
  const from = s.cards[fromIndex];
  const into = s.cards.find((c) => c.key === intoKey)!;
  const merged = [
    ...into.picks.map((pick, index) => ({ pick, card: into.key, index })),
    ...from.picks.map((pick, index) => ({ pick, card: from.key, index })),
  ];
  // Two faces in one photo are two people: the smaller face goes (the one on `from` when they are the same size).
  const samePhotoOut = new Set<string>();
  for (const a of into.picks) {
    for (const b of from.picks) if (samePhoto(a, b)) samePhotoOut.add(boxArea(a.box) < boxArea(b.box) ? a.id : b.id);
  }
  const kept = merged.filter((m) => !samePhotoOut.has(m.pick.id));
  const leftOut = [...merged.filter((m) => samePhotoOut.has(m.pick.id)), ...kept.slice(CARD_PHOTOS)];
  const picks = kept.slice(0, CARD_PHOTOS).map((m) => m.pick);

  const filled: CardFields = {};
  const joined: Card = { ...into, picks };
  if (!into.name.trim() && from.name.trim()) joined.name = filled.name = from.name;
  if (into.who === null && from.who !== null) joined.who = filled.who = from.who;
  if (into.age === null && from.age !== null) joined.age = filled.age = from.age;
  if (!into.relationship.trim() && from.relationship.trim()) joined.relationship = filled.relationship = from.relationship;
  if (into.pronouns === null && from.pronouns !== null) joined.pronouns = filled.pronouns = from.pronouns;

  let text = `Moved to ${named(joined)}.`;
  if (samePhotoOut.size) text += " We left out the smaller face where both were in one photo.";
  if (kept.length > CARD_PHOTOS) text += ` We kept the first ${CARD_PHOTOS} photos.`;

  const token = s.undoSeq + 1;
  const undo: UndoEntry = { token, kind: "join", text, from, fromIndex, into: into.key, filled, leftOut };
  return {
    ...s,
    cards: s.cards.filter((c) => c.key !== fromKey).map((c) => (c.key === intoKey ? joined : c)),
    open: s.open === fromKey ? null : s.open,
    moves: s.moves + 1,
    undoSeq: token,
    undo,
  };
}

function undoMove(s: PickerState, u: Extract<UndoEntry, { kind: "move" }>): PickerState {
  let cards = s.cards;
  let open = s.open;
  const where = faceOwner(s, u.pickId);
  const from = cards.find((c) => c.key === u.from);
  if (where && where.as === "pick" && !where.card.savedId && from && from.key !== where.card.key) {
    const pick = where.card.picks.find((p) => p.id === u.pickId)!;
    const fits = !from.savedId && !isBaby(from) && from.picks.length < CARD_PHOTOS && !from.picks.some((p) => samePhoto(p, pick));
    if (fits) {
      cards = cards.map((c) => {
        if (c.key === where.card.key) return { ...c, picks: c.picks.filter((p) => p.id !== u.pickId) };
        if (c.key === from.key) return { ...c, picks: insertAt(c.picks, u.fromIndex, pick) };
        return c;
      });
    }
  }
  if (u.newCard) {
    const made = cards.find((c) => c.key === u.to);
    if (made && !made.savedId && made.picks.length === 0 && made.babyFaces.length === 0) {
      cards = cards.filter((c) => c.key !== u.to);
      if (open === u.to) open = null;
    }
  }
  return { ...s, cards, open, undo: null };
}

function undoJoin(s: PickerState, u: Extract<UndoEntry, { kind: "join" }>): PickerState {
  const into = s.cards.find((c) => c.key === u.into);
  if (!into || into.savedId || s.cards.some((c) => c.key === u.from.key)) return { ...s, undo: null };
  const fromIds = new Set(u.from.picks.map((p) => p.id));
  const back = new Map(into.picks.filter((p) => fromIds.has(p.id)).map((p) => [p.id, p]));
  const out = u.leftOut.filter((l) => !isRefused(s, l.pick.id));

  // `from` as it was, with its picks as they are now (a pick refused since the join stays out).
  const fromOut = new Map(out.filter((l) => l.card === u.from.key).map((l) => [l.pick.id, restored(l.pick)]));
  const fromPicks = u.from.picks.flatMap((p) => {
    const now = back.get(p.id) ?? fromOut.get(p.id);
    return now ? [now] : [];
  });
  const restoredFrom: Card = { ...u.from, picks: fromPicks };

  let intoPicks = into.picks.filter((p) => !fromIds.has(p.id));
  for (const l of out.filter((x) => x.card === u.into).sort((a, b) => a.index - b.index)) {
    const pick = restored(l.pick);
    if (intoPicks.length >= CARD_PHOTOS || intoPicks.some((p) => p.id === pick.id || samePhoto(p, pick))) continue;
    intoPicks = insertAt(intoPicks, l.index, pick);
  }
  const unfilled: Card = { ...into, picks: intoPicks };
  const f = u.filled;
  if (f.name !== undefined && into.name === f.name) unfilled.name = "";
  if (f.who !== undefined && into.who === f.who) unfilled.who = null;
  if (f.age !== undefined && into.age === f.age) unfilled.age = null;
  if (f.relationship !== undefined && into.relationship === f.relationship) unfilled.relationship = "";
  if (f.pronouns !== undefined && into.pronouns === f.pronouns) unfilled.pronouns = null;

  const cards = insertAt(
    s.cards.map((c) => (c.key === u.into ? unfilled : c)),
    u.fromIndex,
    restoredFrom,
  );
  return { ...s, cards, undo: null };
}

/** bind: a restored id becomes the grid id of the face found again, in the undo entry too. */
function renameInUndo(u: UndoEntry | null, ids: Map<string, Face>): UndoEntry | null {
  if (!u || !ids.size) return u;
  const rename = <T extends Face>(p: T): T => {
    const f = ids.get(p.id);
    return f ? { ...p, id: f.id, photo: f.photo } : p;
  };
  if (u.kind === "move") return ids.has(u.pickId) ? { ...u, pickId: ids.get(u.pickId)!.id } : u;
  return {
    ...u,
    from: { ...u.from, picks: u.from.picks.map(rename), babyFaces: u.from.babyFaces.map(rename) },
    leftOut: u.leftOut.map((l) => ({ ...l, pick: rename(l.pick) })),
  };
}

/** A dog card binds only to a dog found again, a person card only to a face (the grid ids say which: contract.ts Face.id). */
const kindMatches = (kind: CardKind, id: string) => (kind === "dog" ? /-d\d+$/ : /-f\d+$/).test(id);

function bind(s: PickerState, faces: Face[]): PickerState {
  // Every restored pick and baby face not on the grid yet, by where it is (at: null for a pick a join
  // left out, which Undo can bring back: it binds too, through the undo entry).
  const waiting: Array<{ at: { card: number; list: "picks" | "babyFaces"; index: number } | null; kind: CardKind; face: Face }> = [];
  s.cards.forEach((c, card) => {
    c.picks.forEach((p, index) => {
      if (p.photo === -1 && p.photoKey) waiting.push({ at: { card, list: "picks", index }, kind: c.kind, face: p });
    });
    c.babyFaces.forEach((f, index) => {
      if (f.photo === -1 && f.photoKey) waiting.push({ at: { card, list: "babyFaces", index }, kind: c.kind, face: f });
    });
  });
  if (s.undo?.kind === "join") {
    for (const l of s.undo.leftOut) if (l.pick.photo === -1 && l.pick.photoKey) waiting.push({ at: null, kind: s.undo.from.kind, face: l.pick });
  }
  if (!waiting.length) return s;
  const taken = new Set<number>();
  const renamed = new Map<string, Face>();
  const cards = s.cards.map((c) => ({ ...c, picks: [...c.picks], babyFaces: [...c.babyFaces] }));
  for (const face of faces) {
    if (!face.photoKey || face.photo < 0) continue;
    // The best overlap at or over BIND_IOU (the first in card order on a tie).
    let best = -1;
    let bestIou = 0;
    waiting.forEach((w, i) => {
      if (taken.has(i) || w.face.photoKey !== face.photoKey || !kindMatches(w.kind, face.id)) return;
      const v = iou(w.face.box, face.box);
      if (v >= BIND_IOU && (best < 0 || v > bestIou)) {
        best = i;
        bestIou = v;
      }
    });
    if (best < 0) continue;
    taken.add(best);
    const w = waiting[best];
    if (w.at) {
      const list = cards[w.at.card][w.at.list] as Face[];
      list[w.at.index] = { ...list[w.at.index], id: face.id, photo: face.photo };
      // A pick that couldn't be checked while its photo wasn't here (a restored baby face turned Girl
      // or Boy) is checked now that it is.
      if (w.at.list === "picks") {
        const p = cards[w.at.card].picks[w.at.index];
        if (p.status !== "passed") cards[w.at.card].picks[w.at.index] = withStatus(p, "unchecked");
      }
    }
    renamed.set(w.face.id, face);
  }
  if (!taken.size) return s;
  return { ...s, cards, undo: renameInUndo(s.undo, renamed) };
}

export function pickerReducer(s: PickerState, a: PickerAction): PickerState {
  switch (a.type) {
    case "tap": {
      const target = a.target ?? CARD_PHOTOS;
      const out = tapOutcome(s, a.kind, a.pick, target);
      if (out.does === "nothing" || out.does === "menu") return s;
      const pick = newPick(a.pick);
      if (out.does === "add") {
        const next = edit(s, out.key, (c) => ({ ...c, picks: [...c.picks, pick] }));
        // A full card closes by itself: the next tap starts someone new.
        const full = next.cards.find((c) => c.key === out.key)!.picks.length >= target;
        return { ...next, open: full ? null : out.key, undo: null };
      }
      const card = newCard(out.key, a.kind, [pick]);
      return { ...s, cards: [...s.cards, card], open: target > 1 ? card.key : null, next: s.next + 1, undo: null };
    }
    case "close":
      return s.open ? { ...s, open: null } : s;
    case "open": {
      const c = s.cards.find((x) => x.key === a.key);
      return c && !c.savedId && !isBaby(c) && c.picks.length < CARD_PHOTOS && s.open !== a.key ? { ...s, open: a.key } : s;
    }
    case "name": {
      const name = a.name.slice(0, 40);
      return edit(s, a.key, (c) => (c.name === name ? c : { ...c, name }));
    }
    case "who": {
      const c = s.cards.find((x) => x.key === a.key);
      if (!c || c.savedId || c.kind !== "person" || c.who === a.who) return s;
      if (a.who === "baby") {
        // A baby is drawn from words: the faces stay on the card as baby faces, never cut, checked or sent.
        const next = edit(s, a.key, (x) => ({ ...x, who: "baby", age: null, picks: [], babyFaces: [...x.babyFaces, ...x.picks.map(faceOf)] }));
        return { ...next, open: next.open === a.key ? null : next.open, undo: null };
      }
      if (c.who === "baby") {
        // Back from Baby: the faces come back to be checked, except one already refused (never paid for twice).
        const back = c.babyFaces.filter((f) => !isRefused(s, f.id)).slice(0, CARD_PHOTOS).map(newPick);
        return edit(s, a.key, (x) => ({ ...x, who: a.who, picks: back, babyFaces: [] }));
      }
      return edit(s, a.key, (x) => ({ ...x, who: a.who }));
    }
    case "age":
      if (!(Number.isInteger(a.age) && a.age >= 1 && a.age <= 12)) return s;
      return edit(s, a.key, (c) => (isBaby(c) || c.age === a.age ? c : { ...c, age: a.age }));
    case "relationship": {
      const relationship = a.relationship.slice(0, 40);
      return edit(s, a.key, (c) => (c.relationship === relationship ? c : { ...c, relationship }));
    }
    case "pronouns":
      return edit(s, a.key, (c) => (c.pronouns === a.pronouns ? c : { ...c, pronouns: a.pronouns }));
    case "babyLook":
      return edit(s, a.key, (c) => (c.kind !== "person" || sameLook(c.babyLook, a.look) ? c : { ...c, babyLook: { ...a.look } }));
    case "removePhoto":
      return removePick(s, a.key, a.id);
    case "leaveOutFace": {
      const owner = faceOwner(s, a.id);
      return owner && owner.as === "pick" ? removePick(s, owner.card.key, a.id) : s;
    }
    case "leaveOut": {
      const c = s.cards.find((x) => x.key === a.key);
      if (!c || c.savedId) return s;
      return { ...s, cards: s.cards.filter((x) => x.key !== a.key), open: s.open === a.key ? null : s.open, undo: null };
    }
    case "saved": {
      if (!s.cards.some((c) => a.ids[c.key] && c.savedId !== a.ids[c.key])) return s;
      return {
        ...s,
        cards: s.cards.map((c) => (a.ids[c.key] ? { ...c, savedId: a.ids[c.key] } : c)),
        open: s.open && a.ids[s.open] ? null : s.open,
      };
    }
    case "move": {
      const owner = faceOwner(s, a.id);
      if (!owner || owner.as !== "pick" || !moveTargets(s, a.id).some((c) => c.key === a.to)) return s;
      const fromIndex = owner.card.picks.findIndex((p) => p.id === a.id);
      const pick = moved(owner.card.picks[fromIndex]);
      const to = s.cards.find((c) => c.key === a.to);
      const token = s.undoSeq + 1;
      return {
        ...s,
        cards: s.cards.map((c) => {
          if (c.key === owner.card.key) return { ...c, picks: c.picks.filter((p) => p.id !== a.id) };
          if (c.key === a.to) return { ...c, picks: [...c.picks, pick] };
          return c;
        }),
        moves: s.moves + 1,
        undoSeq: token,
        undo: { token, kind: "move", text: `Moved to ${named(to)}.`, pickId: a.id, from: owner.card.key, fromIndex, to: a.to, newCard: false },
      };
    }
    case "newPerson": {
      if (atCardLimit(s)) return s;
      const owner = faceOwner(s, a.id);
      if (!owner || owner.as !== "pick" || owner.card.savedId) return s;
      const fromIndex = owner.card.picks.findIndex((p) => p.id === a.id);
      const pick = moved(owner.card.picks[fromIndex]);
      const key = nextKey(s);
      const token = s.undoSeq + 1;
      return {
        ...s,
        cards: [...s.cards.map((c) => (c.key === owner.card.key ? { ...c, picks: c.picks.filter((p) => p.id !== a.id) } : c)), newCard(key, owner.card.kind, [pick])],
        open: key,
        next: s.next + 1,
        moves: s.moves + 1,
        undoSeq: token,
        undo: { token, kind: "move", text: "Moved to a new person.", pickId: a.id, from: owner.card.key, fromIndex, to: key, newCard: true },
      };
    }
    case "useFirst": {
      const owner = faceOwner(s, a.id);
      if (!owner || owner.as !== "pick") return s;
      return edit(s, owner.card.key, (c) => {
        const at = c.picks.findIndex((p) => p.id === a.id);
        return at <= 0 ? c : { ...c, picks: [c.picks[at], ...c.picks.slice(0, at), ...c.picks.slice(at + 1)] };
      });
    }
    case "join":
      return join(s, a.from, a.into);
    case "undo":
      if (!s.undo || s.undo.token !== a.token) return s;
      return s.undo.kind === "move" ? undoMove(s, s.undo) : undoJoin(s, s.undo);
    case "undoExpired":
      return s.undo && s.undo.token === a.token ? { ...s, undo: null } : s;
    case "queued": {
      const ids = new Set(a.ids);
      return editPicks(s, (p) => (ids.has(p.id) && (p.status === "unchecked" || p.status === "error") ? withStatus(p, "queued") : p));
    }
    case "checking":
      // A waiting pick is sent again when the hourly pause ends: it is being checked now.
      return editPicks(s, (p) => (p.id === a.id && (p.status === "queued" || p.status === "waiting") ? withStatus(p, "checking") : p));
    case "checked":
      return checked(s, a.id, a.result, a.face);
    case "retry":
      return edit(s, a.key, (c) =>
        c.picks.some((p) => p.status === "error") ? { ...c, picks: c.picks.map((p) => (p.status === "error" ? withStatus(p, "unchecked") : p)) } : c,
      );
    case "restore":
      return a.state;
    case "bind":
      return bind(s, a.faces);
    case "round": {
      const entry = { roundKey: a.roundKey, slots: [...a.slots] };
      const at = s.rounds.findIndex((r) => r.roundKey === a.roundKey);
      const rounds = at >= 0 ? s.rounds.map((r, i) => (i === at ? entry : r)) : [...s.rounds, entry].slice(-8);
      return { ...s, rounds };
    }
  }
}

function checked(s: PickerState, id: string, result: Extract<PickerAction, { type: "checked" }>["result"], face?: Face): PickerState {
  const owner = faceOwner(s, id);
  if (!owner || owner.as !== "pick") {
    // Left out, joined away or turned into a baby face while its check was in flight: a refusal is
    // still remembered, so the tile is greyed and a second tap can't pay for the same crop again.
    if (result.status === "refused" && face && !isRefused(s, id)) {
      return { ...s, refused: [...s.refused, { ...faceOf(face), cardKey: "", message: result.message }] };
    }
    return s;
  }
  const card = owner.card;
  if (card.savedId) return s;
  if (result.status === "refused") {
    const pick = card.picks.find((p) => p.id === id)!;
    const gone: RefusedFace = { ...faceOf(pick), cardKey: card.key, message: result.message };
    const next = edit(s, card.key, (c) => ({ ...c, picks: c.picks.filter((p) => p.id !== id) }));
    return {
      ...next,
      refused: isRefused(s, id) ? s.refused : [...s.refused, gone],
      open: s.open === null ? card.key : s.open,
    };
  }
  return edit(s, card.key, (c) => ({
    ...c,
    picks: c.picks.map((p) => {
      if (p.id !== id) return p;
      switch (result.status) {
        case "passed":
          return withStatus(p, "passed", { cropId: result.cropId });
        case "waiting":
          return withStatus(p, "waiting", { waitUntil: result.until });
        case "error":
          return withStatus(p, "error", { note: result.note, retry: result.retry, ...(result.paused ? { paused: result.paused } : {}) });
      }
    }),
  }));
}

// ---------------------------------------------------------------- what a card needs

/** The kind the server takes: a dog is a pet; a person's kind comes from their chip (none yet: null). */
export function familyKind(c: Card): FamilyKind | null {
  if (c.kind === "dog") return "pet";
  return c.who ? WHO[c.who].kind : null;
}

/** He or she: from the chip, or picked for "Someone else" and Baby. */
export const pronounsOf = (c: Card) => (c.who ? (WHO[c.who].pronouns ?? c.pronouns) : null);

/** Who a grown-up is to the children: from the chip, or typed for "Someone else". */
export const relationshipOf = (c: Card) => (c.who ? (WHO[c.who].relationship ?? (c.relationship.trim() || null)) : null);

export function missing(c: Card): Missing | null {
  if (!c.name.trim()) return "name";
  if (c.kind === "person") {
    if (!c.who) return "who";
    if (c.who === "baby") {
      if (!c.pronouns) return "pronouns";
      const b = c.babyLook;
      const look = { hairAmount: b.hairAmount, hairColor: b.hairColor, hairTexture: b.hairTexture, eyeColor: b.eyeColor, skinTone: b.skinTone, details: b.details };
      if (!BabyLookSchema.safeParse(look).success) return "look";
      // A baby is drawn from the words: no photo and no age.
      return null;
    }
    if (WHO[c.who].kind === "child" && c.age === null) return "age";
    if (c.who === "grownup") {
      if (c.relationship.trim().length < 2) return "relationship";
      if (!c.pronouns) return "pronouns";
    }
  }
  if (!c.picks.length) return "photo";
  return null;
}

export const isComplete = (c: Card) => missing(c) === null;

/** What to say on a card that is missing something when Make is tapped. */
export function missingText(c: Card): string {
  const name = c.name.trim();
  switch (missing(c)) {
    case "name":
      return c.kind === "dog" ? "Add the dog’s name." : "Add their name.";
    case "who":
      return `Tap who ${name} is.`;
    case "age":
      return `Pick an age for ${name}.`;
    case "relationship":
      return `Who is ${name} to the children? For example Big brother or Nana.`;
    case "pronouns":
      return isBaby(c) ? `Tap Girl or Boy for ${name}.` : `Tap He or She for ${name}.`;
    case "look":
      return `Describe how ${name} looks.`;
    case "photo":
      return `Tap a photo of ${name} to add it.`;
    default:
      return "";
  }
}

/** The cards still to be made (not saved yet). */
export const unsaved = (s: PickerState) => s.cards.filter((c) => !c.savedId);

/** The cards ready to be made: complete and not saved yet. */
export const readyToMake = (s: PickerState) => unsaved(s).filter(isComplete);

/** "Make 3 characters". */
export const makeLabel = (n: number) => `Make ${n} character${n === 1 ? "" : "s"}`;

/** "2 people and a dog". */
export function summaryLine(cards: Card[]): string {
  const people = cards.filter((c) => c.kind === "person").length;
  const dogs = cards.filter((c) => c.kind === "dog").length;
  const p = people ? `${people} ${people === 1 ? "person" : "people"}` : "";
  const d = dogs ? (dogs === 1 ? "a dog" : `${dogs} dogs`) : "";
  return [p, d].filter(Boolean).join(" and ");
}

/** The save takes FAMILY_MAX_ROWS people at a time: more means several rounds, in order. */
export function rounds<T>(cards: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < cards.length; i += FAMILY_MAX_ROWS) out.push(cards.slice(i, i + FAMILY_MAX_ROWS));
  return out;
}
