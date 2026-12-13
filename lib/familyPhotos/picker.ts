/**
 * The family photo sorter's "who is who" (components/familyPhotos/FamilyPhotos.tsx): the people and
 * dogs the parent builds by tapping the faces and dogs the finder found. Pure: a reducer, the rules
 * for a tap, what a card still needs, and the form the "Add family members" save path takes
 * (components/FamilyForm.tsx saveFamilyInSteps, lib/children/family.ts familyFromForm), so the
 * sorter saves people exactly as that page does.
 *
 * Nothing here compares faces: two faces are the same person only because the parent tapped them
 * onto the same card. The one rule the screen adds is that two faces in one photo are never the
 * same person (or two dogs the same dog).
 */
import { FAMILY_MAX_ROWS, READY_MAX_PEOPLE, WHO, whoGroups, type FamilyKind, type Who } from "../family";

/** Photos per person or dog, as on the family screen (components/FamilyForm.tsx ROW_PHOTOS). */
export const CARD_PHOTOS = 3;

/** The most people and dogs one visit makes (all of them then show on "Your new characters"). */
export const MAX_SORT_CARDS = READY_MAX_PEOPLE;

/** The children's ages, one chip each. */
export const AGES = Array.from({ length: 12 }, (_, i) => i + 1);

/** The "Who is this?" chips for a person: children and grown-ups (no newborns or pets from a face). */
export const PERSON_WHO_GROUPS = whoGroups(false);

/** A face or a dog on the grid, by its id and the photo it is in. */
export interface Pick {
  id: string;
  photo: number;
}

/** A person card (built from faces) or a dog card (built from dogs). */
export type CardKind = "person" | "dog";

/** One person or dog the parent is adding. */
export interface Card {
  /** The form's row key (letters and digits, as lib/children/family.ts familyFromForm takes). */
  key: string;
  kind: CardKind;
  /** The faces (or dogs) tapped onto this card, at most CARD_PHOTOS, each from a different photo. */
  picks: Pick[];
  name: string;
  /** A person's "Who is this?" chip. */
  who: Who | null;
  /** A child's age, 1 to 12. */
  age: number | null;
  /** Typed for "Someone else" (the other grown-up chips say it themselves). */
  relationship: string;
  /** Picked for "Someone else" (the other chips say it themselves). */
  pronouns: "he" | "she" | null;
  /** The profile made for this card, once it is saved (it stays on screen, done, and is never sent again). */
  savedId?: string;
}

export interface PickerState {
  cards: Card[];
  /** The card new taps go to (its border shows it), or none. */
  open: string | null;
  /** The number in the next card's key. */
  next: number;
}

export const emptyPicker = (): PickerState => ({ cards: [], open: null, next: 1 });

/** The key the next new card gets (the screen renders that card's name box ahead of time, to focus it in the tap). */
export const nextKey = (s: PickerState) => `c${s.next}`;

export type PickerAction =
  | { type: "tap"; kind: CardKind; pick: Pick }
  /** "Add someone else": no card is open, so the next tap starts a new one. */
  | { type: "close" }
  /** "Add a photo" on a card: taps go to it again. */
  | { type: "open"; key: string }
  | { type: "name"; key: string; name: string }
  | { type: "who"; key: string; who: Who }
  | { type: "age"; key: string; age: number }
  | { type: "relationship"; key: string; relationship: string }
  | { type: "pronouns"; key: string; pronouns: "he" | "she" }
  | { type: "removePhoto"; key: string; id: string }
  /** "Leave out": the card goes, and its faces are free again. */
  | { type: "leaveOut"; key: string }
  /** A round was saved: card key to the profile id it became. */
  | { type: "saved"; ids: Record<string, string> };

/** What a tap on a face or dog does. */
export type TapOutcome =
  /** It is already on a card: that card opens. */
  | { does: "open"; key: string }
  /** It joins the open card. */
  | { does: "add"; key: string }
  /** It starts a new card (the next key). */
  | { does: "new"; key: string }
  /** Nothing: it shares a photo with a face (or dog) already on the open card, its card is saved, or MAX_SORT_CARDS are made. */
  | { does: "nothing" };

/** MAX_SORT_CARDS people and dogs are on cards (saved ones too): a tap can't start another. */
export const atCardLimit = (s: PickerState) => s.cards.length >= MAX_SORT_CARDS;

/** The open card has all its photos: a tap on a free face starts someone new. */
export const isFull = (c: Card) => c.picks.length >= CARD_PHOTOS;

export const cardOf = (s: PickerState, id: string) => s.cards.find((c) => c.picks.some((p) => p.id === id));
export const openCard = (s: PickerState) => (s.open ? s.cards.find((c) => c.key === s.open) : undefined);

export function tapOutcome(s: PickerState, kind: CardKind, pick: Pick): TapOutcome {
  const owner = cardOf(s, pick.id);
  if (owner) return owner.savedId ? { does: "nothing" } : { does: "open", key: owner.key };
  const open = openCard(s);
  if (open && !open.savedId && open.kind === kind && open.picks.length < CARD_PHOTOS) {
    // Two faces in one photo are never the same person (and two dogs never the same dog).
    if (open.picks.some((p) => p.photo === pick.photo)) return { does: "nothing" };
    return { does: "add", key: open.key };
  }
  return atCardLimit(s) ? { does: "nothing" } : { does: "new", key: nextKey(s) };
}

/** Greyed out on the grid: a tap would do nothing. */
export const isBlocked = (s: PickerState, kind: CardKind, pick: Pick) => tapOutcome(s, kind, pick).does === "nothing";

const edit = (s: PickerState, key: string, change: (c: Card) => Card): PickerState => ({
  ...s,
  cards: s.cards.map((c) => (c.key === key && !c.savedId ? change(c) : c)),
});

export function pickerReducer(s: PickerState, a: PickerAction): PickerState {
  switch (a.type) {
    case "tap": {
      const out = tapOutcome(s, a.kind, a.pick);
      if (out.does === "nothing") return s;
      if (out.does === "open") return { ...s, open: out.key };
      if (out.does === "add") {
        const next = edit(s, out.key, (c) => ({ ...c, picks: [...c.picks, a.pick] }));
        // A full card closes by itself: the next tap starts someone new.
        const full = next.cards.find((c) => c.key === out.key)!.picks.length >= CARD_PHOTOS;
        return { ...next, open: full ? null : out.key };
      }
      const card: Card = { key: out.key, kind: a.kind, picks: [a.pick], name: "", who: null, age: null, relationship: "", pronouns: null };
      return { cards: [...s.cards, card], open: CARD_PHOTOS > 1 ? card.key : null, next: s.next + 1 };
    }
    case "close":
      return s.open ? { ...s, open: null } : s;
    case "open": {
      const c = s.cards.find((x) => x.key === a.key);
      return c && !c.savedId && c.picks.length < CARD_PHOTOS ? { ...s, open: a.key } : s;
    }
    case "name":
      return edit(s, a.key, (c) => ({ ...c, name: a.name.slice(0, 40) }));
    case "who":
      return edit(s, a.key, (c) => (c.kind === "person" ? { ...c, who: a.who } : c));
    case "age":
      return a.age >= 1 && a.age <= 12 ? edit(s, a.key, (c) => ({ ...c, age: a.age })) : s;
    case "relationship":
      return edit(s, a.key, (c) => ({ ...c, relationship: a.relationship.slice(0, 40) }));
    case "pronouns":
      return edit(s, a.key, (c) => ({ ...c, pronouns: a.pronouns }));
    case "removePhoto": {
      const next = edit(s, a.key, (c) => ({ ...c, picks: c.picks.filter((p) => p.id !== a.id) }));
      // With no photo left, the card waits for one: the next tap goes to it.
      const card = next.cards.find((c) => c.key === a.key);
      return card && !card.savedId && card.picks.length === 0 ? { ...next, open: a.key } : next;
    }
    case "leaveOut":
      if (s.cards.find((c) => c.key === a.key)?.savedId) return s;
      return { ...s, cards: s.cards.filter((c) => c.key !== a.key), open: s.open === a.key ? null : s.open };
    case "saved":
      return {
        ...s,
        cards: s.cards.map((c) => (a.ids[c.key] ? { ...c, savedId: a.ids[c.key] } : c)),
        open: s.open && a.ids[s.open] ? null : s.open,
      };
  }
}

/** The kind the form sends: a dog is a pet; a person's kind comes from their chip (none yet: null). */
export function familyKind(c: Card): FamilyKind | null {
  if (c.kind === "dog") return "pet";
  return c.who ? WHO[c.who].kind : null;
}

/** He or she: from the chip, or picked for "Someone else". */
export const pronounsOf = (c: Card) => (c.who ? (WHO[c.who].pronouns ?? c.pronouns) : null);

/** Who a grown-up is to the children: from the chip, or typed for "Someone else". */
export const relationshipOf = (c: Card) => (c.who ? (WHO[c.who].relationship ?? (c.relationship.trim() || null)) : null);

/** What a card still needs, in the order its fields show: null when it is complete. */
export type Missing = "name" | "who" | "age" | "relationship" | "pronouns" | "photo";

export function missing(c: Card): Missing | null {
  if (!c.name.trim()) return "name";
  if (c.kind === "person") {
    if (!c.who) return "who";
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
      return `Tap He or She for ${name}.`;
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

/**
 * One round as the "Add family members" form sends it (lib/children/family.ts familyFromForm):
 * "row" per card, then kind_, firstName_, pronouns_, relationship_, species_ and age_ under the
 * card's key, photo_ once per cut photo (saveFamilyInSteps sends each in a request of its own),
 * and consent=on for the permission box the parent ticked before choosing photos.
 */
export function familyFormData(cards: Card[], photos: Map<string, File[]>, consent: boolean): FormData {
  const fd = new FormData();
  for (const c of cards) {
    const k = c.key;
    const kind = familyKind(c);
    if (!kind) continue;
    fd.append("row", k);
    fd.set(`kind_${k}`, kind);
    fd.set(`firstName_${k}`, c.name.trim());
    if (kind === "pet") fd.set(`species_${k}`, WHO.dog.species!);
    else {
      const pronouns = pronounsOf(c);
      if (pronouns) fd.set(`pronouns_${k}`, pronouns);
      const relationship = kind === "grownup" ? relationshipOf(c) : null;
      if (relationship) fd.set(`relationship_${k}`, relationship);
      if (kind === "child" && c.age !== null) fd.set(`age_${k}`, String(c.age));
    }
    for (const f of (photos.get(k) ?? []).slice(0, CARD_PHOTOS)) fd.append(`photo_${k}`, f, f.name);
  }
  if (consent) fd.set("consent", "on");
  return fd;
}
