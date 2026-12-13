import { describe, expect, it } from "vitest";
import { familyFromForm } from "@/lib/children/family";
import { FAMILY_MAX_ROWS, type FamilySaved, type FamilyState } from "@/lib/family";
import { saveFamilyInSteps } from "@/components/FamilyForm";
import {
  CARD_PHOTOS,
  MAX_SORT_CARDS,
  PERSON_WHO_GROUPS,
  atCardLimit,
  emptyPicker,
  familyFormData,
  isBlocked,
  isComplete,
  isFull,
  makeLabel,
  missing,
  missingText,
  nextKey,
  pickerReducer,
  readyToMake,
  rounds,
  summaryLine,
  tapOutcome,
  type Card,
  type PickerAction,
  type PickerState,
} from "@/lib/familyPhotos/picker";

/** A face (or dog) on the grid: `${photo}-f${n}`, in photo `photo`. */
const face = (photo: number, n = 0) => ({ id: `${photo}-f${n}`, photo });
const dog = (photo: number, n = 0) => ({ id: `${photo}-d${n}`, photo });
const run = (actions: PickerAction[], from: PickerState = emptyPicker()) => actions.reduce(pickerReducer, from);
const tapFace = (photo: number, n = 0): PickerAction => ({ type: "tap", kind: "person", pick: face(photo, n) });
const tapDog = (photo: number, n = 0): PickerAction => ({ type: "tap", kind: "dog", pick: dog(photo, n) });
const card = (s: PickerState, key: string) => s.cards.find((c) => c.key === key)!;
const jpeg = (name: string) => new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], name, { type: "image/jpeg" });

describe("the photo sorter's taps", () => {
  it("a face on a full card opens it to look at, and the next free face still starts someone new", () => {
    let s = run([tapFace(0), tapFace(1), tapFace(2)]);
    expect(s.open).toBeNull();
    s = run([tapFace(1)], s);
    expect(s.open).toBe("c1");
    expect(isFull(card(s, "c1"))).toBe(true);
    expect(tapOutcome(s, "person", face(3))).toEqual({ does: "new", key: "c2" });
    // Removing one of its photos makes room: the next free face joins it.
    s = run([{ type: "removePhoto", key: "c1", id: face(2).id }], s);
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
    // A face already on a card still opens it, and leaving someone out makes room again.
    expect(tapOutcome(s, "person", face(0))).toEqual({ does: "open", key: "c1" });
    s = run([{ type: "leaveOut", key: "c1" }], s);
    expect(tapOutcome(s, "person", face(99))).toEqual({ does: "new", key: nextKey(s) });
  });

  it("a tap on a free face starts a new person and opens their card; more taps add to it, up to 3, then it closes", () => {
    let s = run([tapFace(0)]);
    expect(s.cards).toHaveLength(1);
    expect(s.cards[0]).toMatchObject({ key: "c1", kind: "person", picks: [face(0)], name: "", who: null, age: null });
    expect(s.open).toBe("c1");
    expect(nextKey(s)).toBe("c2");

    expect(tapOutcome(s, "person", face(1))).toEqual({ does: "add", key: "c1" });
    s = run([tapFace(1)], s);
    expect(card(s, "c1").picks).toEqual([face(0), face(1)]);
    expect(s.open).toBe("c1");
    s = run([tapFace(2)], s);
    expect(card(s, "c1").picks).toHaveLength(CARD_PHOTOS);
    // Full: it closes, so the next tap starts someone new.
    expect(s.open).toBeNull();
    s = run([tapFace(3)], s);
    expect(s.cards.map((c) => c.key)).toEqual(["c1", "c2"]);
    expect(card(s, "c2").picks).toEqual([face(3)]);
    expect(s.open).toBe("c2");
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

  it("a tap on a face already on a card opens that card, and taps go to it again", () => {
    let s = run([tapFace(0, 0), { type: "close" }, tapFace(0, 1)]);
    expect(s.open).toBe("c2");
    expect(tapOutcome(s, "person", face(0, 0))).toEqual({ does: "open", key: "c1" });
    s = run([tapFace(0, 0)], s);
    expect(s.open).toBe("c1");
    expect(s.cards).toHaveLength(2);
    s = run([tapFace(4)], s);
    expect(card(s, "c1").picks.map((p) => p.id)).toEqual(["0-f0", "4-f0"]);
    // "Add a photo" on a closed card opens it; a full card stays closed.
    s = run([{ type: "close" }, { type: "open", key: "c2" }], s);
    expect(s.open).toBe("c2");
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
    expect(card(s, "c2").picks).toEqual([dog(0), dog(5)]);
    // A face while the dog card is open starts a new person.
    s = run([tapFace(6)], s);
    expect(card(s, "c3")).toMatchObject({ kind: "person", picks: [face(6)] });
    // Who chips don't apply to a dog.
    s = run([{ type: "who", key: "c2", who: "mom" }], s);
    expect(card(s, "c2").who).toBeNull();
  });

  it("removing a face frees it; a card left with none waits for one; Leave out frees every face", () => {
    let s = run([tapFace(0), tapFace(1), { type: "close" }]);
    s = run([{ type: "removePhoto", key: "c1", id: "0-f0" }], s);
    expect(card(s, "c1").picks).toEqual([face(1)]);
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
});

describe("what a card needs", () => {
  it("offers children and grown-ups only: no newborn, cat or other pet from a face", () => {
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

  it("names the button and the summary by what is ready", () => {
    expect(makeLabel(1)).toBe("Make 1 character");
    expect(makeLabel(5)).toBe("Make 5 characters");
    const s = run([tapFace(0), { type: "close" }, tapFace(1), { type: "close" }, tapDog(2)]);
    expect(summaryLine(s.cards)).toBe("2 people and a dog");
    expect(summaryLine(s.cards.slice(0, 1))).toBe("1 person");
    expect(summaryLine(run([tapDog(0), { type: "close" }, tapDog(1)]).cards)).toBe("2 dogs");
    for (const text of [makeLabel(2), summaryLine(s.cards), ...s.cards.map(missingText)]) expect(text).not.toMatch(/[\u2014\u2013]/);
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
    expect(run([{ type: "name", key: "c1", name: "Changed" }, { type: "leaveOut", key: "c1" }], s)).toEqual(s);
  });
});

/** Everyone from a sorter session: a girl, a mom, someone else, a dog (and a card still without a who). */
function family(): { state: PickerState; cards: Card[] } {
  const state = run([
    tapFace(0, 0),
    tapFace(1, 0),
    { type: "name", key: "c1", name: " Mia " },
    { type: "who", key: "c1", who: "girl" },
    { type: "age", key: "c1", age: 6 },
    { type: "close" },
    tapFace(0, 1),
    { type: "name", key: "c2", name: "Bina" },
    { type: "who", key: "c2", who: "mom" },
    { type: "close" },
    tapFace(2, 0),
    { type: "name", key: "c3", name: "Sam" },
    { type: "who", key: "c3", who: "grownup" },
    { type: "relationship", key: "c3", relationship: "Big brother" },
    { type: "pronouns", key: "c3", pronouns: "he" },
    tapDog(3),
    { type: "name", key: "c4", name: "Biscuit" },
  ]);
  return { state, cards: readyToMake(state) };
}

describe("the form the sorter sends", () => {
  it("is the Add family members form: familyFromForm reads every row as the family screen sends it", () => {
    const { cards } = family();
    expect(cards.map((c) => c.key)).toEqual(["c1", "c2", "c3", "c4"]);
    const photos = new Map([
      ["c1", [jpeg("c1-1.jpg"), jpeg("c1-2.jpg")]],
      ["c2", [jpeg("c2-1.jpg")]],
      ["c3", [jpeg("c3-1.jpg")]],
      ["c4", [jpeg("c4-1.jpg")]],
    ]);
    const fd = familyFormData(cards, photos, true);
    expect(fd.getAll("row")).toEqual(["c1", "c2", "c3", "c4"]);
    // Every photo goes under its card's key, once each (saveFamilyInSteps sends each on its own).
    expect(fd.getAll("photo_c1").map((f) => (f as File).name)).toEqual(["c1-1.jpg", "c1-2.jpg"]);
    expect(fd.getAll("photo_c4")).toHaveLength(1);
    // Nothing the family screen wouldn't send: no newborn, described dog or photo-coming fields.
    expect([...fd.keys()].filter((k) => !/^(row|consent|(kind|firstName|pronouns|relationship|species|age|photo)_c\d)$/.test(k))).toEqual([]);

    const input = familyFromForm(fd);
    expect(input.consent).toBe(true);
    expect(input.rows.map(({ photo, ...r }) => ({ ...r, photo: photo?.name ?? null }))).toEqual([
      { key: "c1", kind: "child", firstName: "Mia", age: "6", pronouns: "she", newborn: false, relationship: undefined, species: undefined, photo: "c1-1.jpg" },
      { key: "c2", kind: "grownup", firstName: "Bina", relationship: "Mom", pronouns: "she", species: undefined, photo: "c2-1.jpg" },
      { key: "c3", kind: "grownup", firstName: "Sam", relationship: "Big brother", pronouns: "he", species: undefined, photo: "c3-1.jpg" },
      { key: "c4", kind: "pet", firstName: "Biscuit", species: "Dog", relationship: undefined, pronouns: undefined, photo: "c4-1.jpg" },
    ]);
  });

  it("leaves out a card that doesn't say who it is, sends at most 3 photos a card, and sends consent only when ticked", () => {
    const s = run([tapFace(0), { type: "name", key: "c1", name: "Mia" }]);
    expect(familyFromForm(familyFormData(s.cards, new Map(), true)).rows).toEqual([]);
    const { cards } = family();
    const four = new Map([["c1", [1, 2, 3, 4].map((n) => jpeg(`c1-${n}.jpg`))]]);
    const fd = familyFormData(cards.slice(0, 1), four, false);
    expect(fd.getAll("photo_c1")).toHaveLength(CARD_PHOTOS);
    expect(fd.has("consent")).toBe(false);
    expect(familyFromForm(fd).consent).toBe(false);
  });

  it("goes through saveFamilyInSteps as the family screen's does: the save, then each photo on its own, then the drawings", async () => {
    const { cards } = family();
    const photos = new Map([
      ["c1", [jpeg("c1-1.jpg"), jpeg("c1-2.jpg")]],
      ["c2", [jpeg("c2-1.jpg")]],
      ["c3", [jpeg("c3-1.jpg")]],
      ["c4", [jpeg("c4-1.jpg")]],
    ]);
    const sent: { save?: ReturnType<typeof familyFromForm>; photos: Array<{ childId: string; consent: string | null; name: string }> } = { photos: [] };
    const ids: Record<string, string> = { c1: "id1", c2: "id2", c3: "id3", c4: "id4" };
    const steps: string[] = [];
    const res = await saveFamilyInSteps(
      familyFormData(cards, photos, true),
      {
        save: async (fd): Promise<FamilyState> => {
          const input = familyFromForm(fd);
          sent.save = input;
          return { ok: true, saved: input.rows.map((r): FamilySaved => ({ key: r.key, id: ids[r.key], name: r.firstName!, kind: r.kind, photo: "pending" })) };
        },
        photo: async (fd) => {
          sent.photos.push({ childId: String(fd.get("childId")), consent: fd.get("consent") as string | null, name: (fd.get("photo") as File).name });
          return { photo: "added" };
        },
        drawings: async (people) => people.map((p) => ({ id: p.id, photo: "drawing" as const })),
      },
      (step) => steps.push(step ? `${step.name} ${step.n}/${step.of}` : "done"),
    );
    // The save itself carries no photos: each is marked as coming next.
    expect(sent.save!.rows.map((r) => [r.key, r.photo, r.photoComing])).toEqual([
      ["c1", null, true],
      ["c2", null, true],
      ["c3", null, true],
      ["c4", null, true],
    ]);
    expect(sent.save!.consent).toBe(true);
    expect(sent.photos).toEqual([
      { childId: "id1", consent: "on", name: "c1-1.jpg" },
      { childId: "id1", consent: "on", name: "c1-2.jpg" },
      { childId: "id2", consent: "on", name: "c2-1.jpg" },
      { childId: "id3", consent: "on", name: "c3-1.jpg" },
      { childId: "id4", consent: "on", name: "c4-1.jpg" },
    ]);
    expect(steps).toEqual(["Mia 1/5", "Mia 2/5", "Bina 3/5", "Sam 4/5", "Biscuit 5/5", "done"]);
    expect(res.ok && res.saved.map((s) => [s.key, s.id, s.photo])).toEqual([
      ["c1", "id1", "drawing"],
      ["c2", "id2", "drawing"],
      ["c3", "id3", "drawing"],
      ["c4", "id4", "drawing"],
    ]);
  });
});
