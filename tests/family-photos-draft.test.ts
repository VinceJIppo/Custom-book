import { describe, expect, it } from "vitest";
import type { FamilySaved } from "@/lib/family";
import {
  FAMILY_DRAFT_MAX_BYTES,
  FamilyDraftSchema,
  draftNames,
  jsonBytes,
  type BabyLookDraft,
  type Card,
  type DraftStats,
  type FamilyDraft,
  type Pick,
  type PickerState,
} from "@/lib/familyPhotos/contract";
import { decodeDraft, encodeDraft } from "@/lib/familyPhotos/draft";
import { emptyPicker, pickerReducer } from "@/lib/familyPhotos/picker";

const KEY = (n: number) => n.toString(16).padStart(64, "0");
const CROP = (n: number) => n.toString(16).padStart(32, "0");
const stats: DraftStats = { photosLooked: 12, facesFound: 20, facesTooSmall: 3, dogsFound: 1, faceMoves: 4 };
const big = (n: number) => ({ x: 99_000.4 + n, y: 98_000.6, w: 1000.5, h: 999.49 });
let seq = 0;
function pick(status: Pick["status"], extra: Partial<Pick> = {}): Pick {
  const n = ++seq;
  return { id: `${n}-f0`, photo: n, photoKey: KEY(n), box: { x: 10.4, y: 20.6, w: 300.5, h: 299.4 }, status, cropId: status === "passed" ? CROP(n) : null, ...extra };
}
function card(key: string, fields: Partial<Card> = {}): Card {
  return { key, kind: "person", picks: [], name: "", who: null, age: null, relationship: "", pronouns: null, babyLook: {}, babyFaces: [], ...fields };
}
const state = (cards: Card[], extra: Partial<PickerState> = {}): PickerState => ({ ...emptyPicker(), cards, next: cards.length + 1, ...extra });
/** The longest key of each preset (lib/schemas/child.ts). */
const LONGEST_LOOK: BabyLookDraft = { hairAmount: "lots", hairColor: "strawberry-blonde", hairTexture: "straight", eyeColor: "dark-brown", skinTone: "medium-brown" };
const rounds8 = Array.from({ length: 8 }, (_, i) => ({ roundKey: `r${String(i).padStart(16, "z")}`, slots: ["c991", "c992", "c993", "c994", "c995", "c996"] }));

function expectFits(d: FamilyDraft) {
  expect(jsonBytes(d)).toBeLessThanOrEqual(FAMILY_DRAFT_MAX_BYTES);
  const parsed = FamilyDraftSchema.safeParse(d);
  expect(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues.slice(0, 3))).toBe(true);
}

describe("the sorter's draft", () => {
  it("round trips cards, saved cards, babies, rounds and stats", () => {
    let s = state([
      card("c1", { name: " Mia ", who: "girl", age: 6, picks: [pick("passed"), pick("passed")] }),
      card("c2", { name: "Pip", who: "baby", pronouns: "he", babyLook: { hairAmount: "fuzz", hairColor: "red", eyeColor: "blue-gray", skinTone: "light", details: "A dimple" }, babyFaces: [{ id: "3-f1", photo: 3, photoKey: KEY(99), box: { x: 1, y: 2, w: 3, h: 4 } }] }),
      card("c3", { name: "Biscuit", kind: "dog", picks: [pick("passed")] }),
      card("c5", { name: "Bina", who: "grownup", relationship: "Big sister", pronouns: "she", picks: [pick("passed")], savedId: "profile5xx" }),
    ]);
    s = { ...s, next: 6, moves: 4 };
    s = pickerReducer(s, { type: "round", roundKey: "r0000000000000abc", slots: ["c5"] });
    const saved: FamilySaved[] = [{ key: "c5", id: "profile5xx", name: "Bina", kind: "grownup", photo: "drawing", note: "Started." }];
    const d = encodeDraft(s, saved, stats);
    expectFits(d);
    expect(d).toMatchObject({ v: 1, next: 6, saved, rounds: [{ roundKey: "r0000000000000abc", slots: ["c5"] }], stats });
    expect(d.cards[0]).toEqual({
      key: "c1",
      kind: "person",
      name: " Mia ",
      who: "girl",
      age: 6,
      relationship: "",
      pronouns: null,
      babyLook: {},
      picks: s.cards[0].picks.map((p) => ({ photoKey: p.photoKey, box: { x: 10, y: 21, w: 301, h: 299 }, cropId: p.cropId })),
      babyFaces: [],
    });
    expect(d.cards[1].babyLook).toEqual({ hairAmount: "fuzz", hairColor: "red", eyeColor: "blue-gray", skinTone: "light", details: "A dimple" });
    expect(d.cards[3].savedId).toBe("profile5xx");

    // Through JSON, as the server stores it.
    const back = decodeDraft(FamilyDraftSchema.parse(JSON.parse(JSON.stringify(d))));
    expect(back.saved).toEqual(saved);
    expect(back.stats).toEqual(stats);
    const p = back.picker;
    expect(p.cards.map((c) => [c.key, c.kind, c.name, c.who, c.age, c.relationship, c.pronouns, c.savedId ?? null])).toEqual([
      ["c1", "person", " Mia ", "girl", 6, "", null, null],
      ["c2", "person", "Pip", "baby", null, "", "he", null],
      ["c3", "dog", "Biscuit", null, null, "", null, null],
      ["c5", "person", "Bina", "grownup", null, "Big sister", "she", "profile5xx"],
    ]);
    expect(p.cards[1].babyLook).toEqual(d.cards[1].babyLook);
    expect(p.cards[0].picks.map((x) => x.cropId)).toEqual(s.cards[0].picks.map((x) => x.cropId));
    expect(p.rounds).toEqual([{ roundKey: "r0000000000000abc", slots: ["c5"] }]);
    // Encoding the restored picker again gives the same draft.
    expect(encodeDraft(p, back.saved, back.stats)).toEqual(d);
  });

  it("restores picks as s-<cropId> and baby faces as b-<cardKey>-<n>, all distinct, off the grid until bound", () => {
    const face = (n: number) => ({ id: `${n}-f0`, photo: n, photoKey: KEY(n), box: { x: n, y: 0, w: 10, h: 10 } });
    const s = state([
      card("c1", { who: "baby", babyFaces: [face(1), face(2)] }),
      card("c2", { who: "baby", babyFaces: [face(3), face(4), face(5)] }),
      card("c3", { who: "mom", picks: [pick("passed"), pick("passed")] }),
    ]);
    const { picker } = decodeDraft(encodeDraft(s, [], stats));
    const ids = picker.cards.flatMap((c) => [...c.picks.map((p) => p.id), ...c.babyFaces.map((f) => f.id)]);
    expect(ids).toEqual(["b-c1-0", "b-c1-1", "b-c2-0", "b-c2-1", "b-c2-2", `s-${s.cards[2].picks[0].cropId}`, `s-${s.cards[2].picks[1].cropId}`]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of picker.cards) {
      for (const p of c.picks) expect(p).toMatchObject({ photo: -1, status: "passed" });
      for (const f of c.babyFaces) expect(f.photo).toBe(-1);
    }
  });

  it("starts the picker fresh, with the moves from the saved count and the next key above every card", () => {
    const d = encodeDraft(state([card("c7", { who: "dad", picks: [pick("passed")] }), card("c2", { kind: "dog" })], { next: 2, moves: 9 }), [], { ...stats, faceMoves: 9 });
    expect(d.next).toBe(2);
    const { picker } = decodeDraft(d);
    expect(picker).toMatchObject({ open: null, refused: [], undo: null, undoSeq: 0, moves: 9, next: 8 });
    expect(decodeDraft({ ...d, next: 20 }).picker.next).toBe(20);
  });

  it("saves passed picks only: unchecked, queued, checking, waiting and error picks are left out", () => {
    const passed = pick("passed");
    const s = state([
      card("c1", {
        who: "girl",
        age: 4,
        picks: [pick("unchecked"), pick("queued"), passed, pick("checking"), pick("waiting", { waitUntil: "2026-12-13T15:00:00.000Z" }), pick("error", { note: "x", retry: true })],
      }),
    ]);
    const d = encodeDraft(s, [], stats);
    expect(d.cards[0].picks).toEqual([{ photoKey: passed.photoKey, box: { x: 10, y: 21, w: 301, h: 299 }, cropId: passed.cropId }]);
    expectFits(d);
  });

  it("keeps only preset look values, and a look only on a baby card", () => {
    const look = { hairAmount: "lots", hairColor: "purple", hairTexture: "", eyeColor: "constructor", skinTone: "fair", details: "Chubby cheeks" };
    const d = encodeDraft(state([card("c1", { who: "baby", babyLook: look }), card("c2", { who: "girl", babyLook: look })]), [], stats);
    expect(d.cards[0].babyLook).toEqual({ hairAmount: "lots", skinTone: "fair", details: "Chubby cheeks" });
    expect(d.cards[1].babyLook).toEqual({});
    expectFits(d);
  });

  it("cuts long text to the schema's limits, without splitting a character", () => {
    const emoji = "\u{1F600}";
    const s = state([card("c1", { name: "a".repeat(39) + emoji, relationship: "b".repeat(60), who: "baby", babyLook: { details: "字".repeat(200) } })]);
    const saved: FamilySaved[] = [{ key: "c1", id: "profile1xx", name: "N".repeat(50), kind: "child", newborn: true, photo: "notStarted", note: "n".repeat(400) }];
    const d = encodeDraft(s, saved, { ...stats, photosLooked: 2_000_000 });
    expect(d.cards[0].name).toBe("a".repeat(39));
    expect(d.cards[0].relationship).toHaveLength(40);
    expect(d.cards[0].babyLook.details).toHaveLength(160);
    expect(d.saved[0].name).toHaveLength(40);
    expect(d.saved[0].note).toHaveLength(300);
    expect(d.stats.photosLooked).toBe(100_000);
    expectFits(d);
  });

  describe("worst cases fit in FAMILY_DRAFT_MAX_BYTES", () => {
    const name = (c: string) => c.repeat(40);

    it("24 saved cards with 3 picks each and 24 saved entries with 300-character notes", () => {
      const cards = Array.from({ length: 24 }, (_, i) =>
        card(`c${976 + i}`, {
          name: name("M"),
          who: "grownup",
          relationship: name("R"),
          pronouns: "she",
          picks: [0, 1, 2].map((n) => ({ ...pick("passed"), box: big(n) })),
          savedId: `p${"x".repeat(39)}`,
        }),
      );
      const saved: FamilySaved[] = cards.map((c) => ({ key: c.key, id: c.savedId!, name: name("M"), kind: "grownup", photo: "added", note: "n".repeat(300) }));
      const d = encodeDraft(state(cards, { next: 999, rounds: rounds8 }), saved, stats);
      expectFits(d);
    });

    it("24 baby cards with 3-byte names, relationships and details, every look value and 3 baby faces, plus 8 rounds", () => {
      const cards = Array.from({ length: 24 }, (_, i) =>
        card(`c${976 + i}`, {
          name: name("字"),
          who: "baby",
          relationship: name("字"),
          pronouns: "he",
          babyLook: { ...LONGEST_LOOK, details: "字".repeat(160) },
          babyFaces: [0, 1, 2].map((n) => ({ id: `${i}-f${n}`, photo: i, photoKey: KEY(i * 3 + n), box: big(n) })),
        }),
      );
      const d = encodeDraft(state(cards, { next: 999, rounds: rounds8 }), [], stats);
      expectFits(d);
      // The details stay (they are what the baby is drawn from); extra baby faces go first.
      for (const c of d.cards) {
        expect(c.babyLook).toEqual({ ...LONGEST_LOOK, details: "字".repeat(160) });
        expect(c.name).toBe(name("字"));
      }
    });

    it("24 saved baby cards like that, with saved entries", () => {
      const cards = Array.from({ length: 24 }, (_, i) =>
        card(`c${976 + i}`, {
          name: name("字"),
          who: "baby",
          relationship: name("字"),
          pronouns: "she",
          babyLook: { ...LONGEST_LOOK, details: "字".repeat(160) },
          babyFaces: [0, 1, 2].map((n) => ({ id: `${i}-f${n}`, photo: i, photoKey: KEY(i * 3 + n), box: big(n) })),
          savedId: `p${"x".repeat(39)}`,
        }),
      );
      const saved: FamilySaved[] = cards.map((c) => ({ key: c.key, id: c.savedId!, name: name("字"), kind: "child", newborn: true, photo: "notStarted", note: "字".repeat(300) }));
      const d = encodeDraft(state(cards, { next: 999, rounds: rounds8 }), saved, stats);
      expectFits(d);
      // Saved cards keep their names; their looks and faces went (they are never sent again).
      expect(d.cards.every((c) => c.savedId && c.name === name("字") && c.babyFaces.length === 0 && Object.keys(c.babyLook).length === 0)).toBe(true);
      expect(d.saved.every((x) => x.note === undefined)).toBe(true);
    });
  });

  it("shrinks in order: a draft over the limit only because of the notes loses only the notes", () => {
    const cards = Array.from({ length: 24 }, (_, i) =>
      card(`c${i + 1}`, {
        name: "字".repeat(40),
        who: "dad",
        picks: [0, 1, 2].map((n) => ({ ...pick("passed"), box: big(n) })),
        savedId: `profile${String(i).padStart(4, "0")}`,
      }),
    );
    const s = state(cards);
    const withNotes: FamilySaved[] = cards.map((c) => ({ key: c.key, id: c.savedId!, name: c.name, kind: "grownup", photo: "added", note: "字".repeat(300) }));
    const without = withNotes.map(({ note: _note, ...rest }) => rest);
    const plain = encodeDraft(s, without, stats);
    // The notes are what takes it over the limit.
    expect(jsonBytes(plain)).toBeLessThanOrEqual(FAMILY_DRAFT_MAX_BYTES);
    expect(jsonBytes({ ...plain, saved: withNotes })).toBeGreaterThan(FAMILY_DRAFT_MAX_BYTES);
    const shrunk = encodeDraft(s, withNotes, stats);
    expect(shrunk).toEqual(plain);
    expect(shrunk.cards.every((c) => c.picks.length === 3)).toBe(true);
    // Under the limit, notes stay.
    const small = encodeDraft(state(cards.slice(0, 2)), withNotes.slice(0, 2), stats);
    expect(small.saved.map((x) => x.note)).toEqual([withNotes[0].note, withNotes[1].note]);
  });

  it("lists the typed names in card order without repeats", () => {
    const d = encodeDraft(state([card("c1", { name: " Mia " }), card("c2"), card("c3", { name: "Leo" }), card("c4", { name: "Mia" })]), [], stats);
    expect(draftNames(d)).toEqual(["Mia", "Leo"]);
  });
});
