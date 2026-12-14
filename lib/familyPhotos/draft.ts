/**
 * The sorter's draft (pure): what is saved to the run while the parent sorts (saveDraftAction), and
 * the picker rebuilt from it after Pick up (resumeRunAction). Passed picks are kept with their crops
 * (already checked and staged on the server); a pick whose check hadn't answered yet (waiting for the
 * hourly check limit, say) keeps only where its face is, and is checked once its photo is chosen
 * again. Also baby faces, typed names and chips, the cards already made, the Make rounds sent and the
 * visit's counts. Never a file name, a thumbnail or anything about a face beyond its box in photo pixels.
 */
import type { FamilySaved } from "../family";
import { BABY_EYE_COLORS, BABY_HAIR, BABY_HAIR_COLORS, BABY_HAIR_TEXTURES, BABY_SKIN_TONES } from "../schemas/child";
import {
  CARD_PHOTOS,
  CROP_ID,
  FAMILY_DRAFT_MAX_BYTES,
  PHOTO_KEY,
  jsonBytes,
  type BabyLookDraft,
  type Card,
  type DraftCard,
  type DraftStats,
  type Face,
  type FamilyDraft,
  type Pick,
  type PickerState,
} from "./contract";
import type { Box } from "./types";

/** At most `n` UTF-16 units (the schemas' max), never splitting a character in two. */
function cut(s: string, n: number): string {
  if (s.length <= n) return s;
  const out = s.slice(0, n);
  const last = out.charCodeAt(out.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? out.slice(0, -1) : out;
}

const MAX_PX = 100_000;
const px = (v: number) => Math.min(MAX_PX, Math.max(0, Math.round(Number.isFinite(v) ? v : 0)));
/** Whole pixels, inside what the draft schema takes (w and h at least 1). */
const wholeBox = (b: Box): Box => ({ x: px(b.x), y: px(b.y), w: Math.max(1, px(b.w)), h: Math.max(1, px(b.h)) });
const keyOf = (k: string) => (PHOTO_KEY.test(k) ? k : "");
const count = (n: number) => Math.min(100_000, Math.max(0, Math.floor(Number.isFinite(n) ? n : 0)));

const hasKey = (map: object, v: string | undefined): v is string => typeof v === "string" && Object.prototype.hasOwnProperty.call(map, v);

/** Only the preset choices (keys of lib/schemas/child.ts BABY_HAIR and the others), plus the details. */
function presetLook(b: BabyLookDraft): BabyLookDraft {
  const out: BabyLookDraft = {};
  if (hasKey(BABY_HAIR, b.hairAmount)) out.hairAmount = b.hairAmount;
  if (hasKey(BABY_HAIR_COLORS, b.hairColor)) out.hairColor = b.hairColor;
  if (hasKey(BABY_HAIR_TEXTURES, b.hairTexture)) out.hairTexture = b.hairTexture;
  if (hasKey(BABY_EYE_COLORS, b.eyeColor)) out.eyeColor = b.eyeColor;
  if (hasKey(BABY_SKIN_TONES, b.skinTone)) out.skinTone = b.skinTone;
  if (typeof b.details === "string" && b.details) out.details = cut(b.details, 160);
  return out;
}

const faceRef = (f: Face) => ({ photoKey: keyOf(f.photoKey), box: wholeBox(f.box) });

/**
 * A pick whose check hadn't answered yet: not sent, being checked, waiting for the hourly check limit,
 * or restored and not chosen again yet (its only error then is "Choose the same photos again"). Never
 * a pick stopped by an error that Check again is for: a reload doesn't send that again by itself.
 */
const notAnswered = (p: Pick) =>
  p.status === "unchecked" || p.status === "queued" || p.status === "checking" || p.status === "waiting" || (p.status === "error" && p.photo === -1);

function draftCard(c: Card): DraftCard {
  const baby = c.kind === "person" && c.who === "baby";
  const picks = c.picks
    .filter((p): p is Pick & { cropId: string } => p.status === "passed" && typeof p.cropId === "string" && CROP_ID.test(p.cropId))
    .slice(0, CARD_PHOTOS)
    .map((p) => ({ ...faceRef(p), cropId: p.cropId }));
  // Only with a photo key: a face without one can never be found again (bind).
  const unchecked = c.savedId
    ? []
    : c.picks
        .filter((p) => notAnswered(p) && keyOf(p.photoKey))
        .slice(0, CARD_PHOTOS - picks.length)
        .map(faceRef);
  return {
    key: c.key,
    kind: c.kind,
    name: cut(c.name, 40),
    who: c.kind === "person" ? c.who : null,
    age: c.age !== null && Number.isInteger(c.age) && c.age >= 1 && c.age <= 12 ? c.age : null,
    relationship: cut(c.relationship, 40),
    pronouns: c.pronouns,
    babyLook: baby ? presetLook(c.babyLook) : {},
    picks,
    ...(unchecked.length ? { unchecked } : {}),
    babyFaces: c.babyFaces.slice(0, CARD_PHOTOS).map(faceRef),
    ...(c.savedId ? { savedId: c.savedId } : {}),
  };
}

function savedEntry(s: FamilySaved): FamilySaved {
  return {
    key: s.key,
    id: s.id,
    name: cut(s.name, 40),
    kind: s.kind,
    ...(s.newborn ? { newborn: true } : {}),
    photo: s.photo,
    ...(s.note ? { note: cut(s.note, 300) } : {}),
  };
}

/** The draft for saveDraftAction: every card (saved ones too), passed picks only, baby faces, saved outcomes, rounds, stats. */
export function encodeDraft(s: PickerState, saved: FamilySaved[], stats: DraftStats): FamilyDraft {
  const draft: FamilyDraft = {
    v: 1,
    next: Math.min(999, Math.max(1, Math.floor(s.next))),
    cards: s.cards.map(draftCard),
    saved: saved.map(savedEntry),
    rounds: s.rounds.slice(-8).map((r) => ({ roundKey: r.roundKey, slots: [...r.slots] })),
    stats: {
      photosLooked: count(stats.photosLooked),
      facesFound: count(stats.facesFound),
      facesTooSmall: count(stats.facesTooSmall),
      dogsFound: count(stats.dogsFound),
      faceMoves: count(stats.faceMoves),
    },
  };
  // Over the limit: shrink in a fixed order, losing nothing Make needs.
  const shrink: Array<(d: FamilyDraft) => void> = [
    // 1. The notes on the cards already made.
    (d) => {
      d.saved = d.saved.map(({ note: _note, ...rest }) => rest);
    },
    // 2. A saved card is never sent again: it keeps its name, with no thumbnails or look.
    (d) => {
      d.cards = d.cards.map((c) => (c.savedId ? { ...c, picks: [], babyFaces: [], babyLook: {} } : c));
    },
    // 3. A baby still to be made keeps one of its faces (they are only shown, never sent).
    (d) => {
      d.cards = d.cards.map((c) => (!c.savedId && c.who === "baby" ? { ...c, babyFaces: c.babyFaces.slice(0, 1) } : c));
    },
  ];
  for (const step of shrink) {
    if (jsonBytes(draft) <= FAMILY_DRAFT_MAX_BYTES) break;
    step(draft);
  }
  return draft;
}

/**
 * A card's picks after Pick up, none on the grid until its photo is chosen again (bind). A passed pick
 * keeps its staged crop; one whose check hadn't answered is unchecked, so it is checked once bind finds
 * its face (until then the check queue says to choose the same photos again).
 */
function restorePicks(c: DraftCard, seen: Set<string>): Pick[] {
  const passed = c.picks.flatMap((p): Pick[] => {
    if (seen.has(p.cropId)) return [];
    seen.add(p.cropId);
    return [{ id: `s-${p.cropId}`, photo: -1, photoKey: p.photoKey, box: { ...p.box }, status: "passed", cropId: p.cropId }];
  });
  const unchecked = (c.unchecked ?? [])
    .slice(0, CARD_PHOTOS - passed.length)
    .map((f, n): Pick => ({ id: `u-${c.key}-${n}`, photo: -1, photoKey: f.photoKey, box: { ...f.box }, status: "unchecked", cropId: null }));
  return [...passed, ...unchecked];
}

/** The picker after Pick up (see the rules below). */
export function decodeDraft(d: FamilyDraft): { picker: PickerState; saved: FamilySaved[]; stats: DraftStats } {
  const seen = new Set<string>();
  const cards: Card[] = d.cards.map((c) => ({
    key: c.key,
    kind: c.kind,
    name: c.name,
    who: c.kind === "person" ? c.who : null,
    age: c.age,
    relationship: c.relationship,
    pronouns: c.pronouns,
    babyLook: { ...c.babyLook },
    picks: restorePicks(c, seen),
    babyFaces: c.babyFaces.map((f, n) => ({ id: `b-${c.key}-${n}`, photo: -1, photoKey: f.photoKey, box: { ...f.box } })),
    ...(c.savedId ? { savedId: c.savedId } : {}),
  }));
  const highest = cards.reduce((n, c) => Math.max(n, Number(c.key.slice(1)) || 0), 0);
  const picker: PickerState = {
    cards,
    open: null,
    next: Math.max(d.next, highest + 1),
    refused: [],
    undo: null,
    undoSeq: 0,
    // Moves go on from the saved count, so the next save never writes a smaller faceMoves.
    moves: d.stats.faceMoves,
    rounds: d.rounds.map((r) => ({ roundKey: r.roundKey, slots: [...r.slots] })),
  };
  const saved: FamilySaved[] = d.saved.map((s) => ({ ...s }));
  return { picker, saved, stats: { ...d.stats } };
}
