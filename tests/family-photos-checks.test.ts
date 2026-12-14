import { describe, expect, it } from "vitest";
import { MakeInputSchema, PILL_TEXT, ROUND_KEY, type Card, type CheckPlan, type Pick, type PickerState, type RefusedFace } from "@/lib/familyPhotos/contract";
import {
  CHECK_BUSY_NOTE,
  CHOOSE_AGAIN_NOTE,
  CUT_FAILED_NOTE,
  cardCheck,
  checkablePicks,
  checkSignature,
  checkSubject,
  coveredNote,
  formatClock,
  heldLines,
  heldUntil,
  makePeople,
  makePlan,
  makeRounds,
  nameList,
  newRoundKey,
  noMoreChecks,
  photoTarget,
  roundsFor,
  unready,
  unreadyText,
} from "@/lib/familyPhotos/checks";
import { emptyPicker, pickerReducer, unsaved } from "@/lib/familyPhotos/picker";
import { CROPS_FULL, RUN_TOO_OLD } from "@/lib/familyPhotos/service";

const cropId = (n: number) => n.toString(16).padStart(32, "0");
let seq = 0;
function pick(status: Pick["status"], extra: Partial<Pick> = {}): Pick {
  const n = seq++;
  return { id: `${n}-f0`, photo: n, photoKey: "", box: { x: 0, y: 0, w: 50, h: 50 }, status, cropId: status === "passed" ? cropId(n + 1) : null, ...extra };
}
function person(key: string, fields: Partial<Card> = {}): Card {
  return { key, kind: "person", picks: [], name: "", who: null, age: null, relationship: "", pronouns: null, babyLook: {}, babyFaces: [], ...fields };
}
const dogCard = (key: string, fields: Partial<Card> = {}): Card => person(key, { kind: "dog", ...fields });
const state = (cards: Card[]): PickerState => ({ ...emptyPicker(), cards });
const plan = (checksLeft: number | null): CheckPlan => ({ checksLeft, nextCheckAt: null, drawingsCovered: null });
const refusal = (cardKey: string, message: string): RefusedFace => ({ id: `r${seq++}`, photo: 0, photoKey: "", box: { x: 0, y: 0, w: 5, h: 5 }, cardKey, message });
/** A time whose local clock reads 3:41:30 pm on 13 December 2026. */
const at341 = new Date(2026, 11, 13, 15, 41, 30).toISOString();

describe("what a card's photos are checked as", () => {
  it("checks a child once Girl or Boy has an age, a grown-up at once, and a dog once it has a name; never a baby", () => {
    const table: Array<[Card, string | null]> = [
      [person("c1"), null],
      [person("c1", { who: "girl" }), null],
      [person("c1", { who: "girl", age: 6 }), "child"],
      [person("c1", { who: "boy", age: 1 }), "child"],
      [person("c1", { who: "mom" }), "grownup"],
      [person("c1", { who: "grownup" }), "grownup"],
      [person("c1", { who: "baby" }), null],
      [dogCard("c1"), null],
      [dogCard("c1", { name: "  " }), null],
      [dogCard("c1", { name: "Biscuit" }), "pet"],
    ];
    for (const [card, subject] of table) expect(checkSubject(card)).toBe(subject);
  });

  it("changes its signature with the picks, the chip, the age and a dog's name, and not with a person's name", () => {
    const base = person("c1", { who: "girl", age: 6, picks: [pick("unchecked")] });
    const sig = checkSignature(base);
    expect(checkSignature({ ...base })).toBe(sig);
    expect(checkSignature({ ...base, picks: [...base.picks, pick("unchecked")] })).not.toBe(sig);
    expect(checkSignature({ ...base, who: "boy" })).not.toBe(sig);
    expect(checkSignature({ ...base, age: 7 })).not.toBe(sig);
    expect(checkSignature({ ...base, name: "Mia" })).toBe(sig);
    const d = dogCard("c2", { picks: [pick("unchecked")] });
    expect(checkSignature({ ...d, name: "Biscuit" })).not.toBe(checkSignature(d));
  });

  it("lists the unchecked picks only once the card says what they are checked as", () => {
    const picks = [pick("unchecked"), pick("passed"), pick("error"), pick("unchecked")];
    expect(checkablePicks(person("c1", { who: "girl", picks }))).toEqual([]);
    expect(checkablePicks(person("c1", { who: "girl", age: 5, picks }))).toEqual([picks[0].id, picks[3].id]);
    expect(checkablePicks(person("c1", { who: "dad", picks, savedId: "profile1x" }))).toEqual([]);
  });
});

describe("the pill and note on a card", () => {
  it("shows Checking photos while any check is on its way, Photos ready once one passed, and Pick another photo after refusals or errors", () => {
    const who = { who: "mom" as const };
    expect(cardCheck(person("c1", { ...who, picks: [pick("queued"), pick("passed")] }), [])).toEqual({ pill: "working", note: null, canRetry: false });
    expect(cardCheck(person("c1", { ...who, picks: [pick("checking")] }), []).pill).toBe("working");
    expect(cardCheck(person("c1", { ...who, picks: [pick("unchecked")] }), []).pill).toBe("working");
    // Unchecked while the card can't be checked yet: nothing is on its way.
    expect(cardCheck(person("c1", { who: "girl", picks: [pick("unchecked")] }), [])).toEqual({ pill: null, note: null, canRetry: false });
    expect(cardCheck(person("c1", { ...who, picks: [pick("passed")] }), []).pill).toBe("ready");
    expect(cardCheck(person("c1", { ...who, picks: [] }), [refusal("c1", "Two faces.")])).toEqual({ pill: "attention", note: "1 photo didn’t pass: Two faces.", canRetry: false });
    const two = cardCheck(person("c1", { ...who, picks: [pick("passed")] }), [refusal("c1", "Too dark."), refusal("c1", "Two faces."), refusal("c2", "Other card.")]);
    expect(two).toEqual({ pill: "ready", note: "2 photos didn’t pass: Too dark.", canRetry: false });
    expect(Object.values(PILL_TEXT)).toEqual(["Checking photos", "Photos ready", "Pick another photo"]);
  });

  it("says when more checks are allowed only with the server's time, and offers Check again only for a retryable error", () => {
    const waiting = cardCheck(person("c1", { who: "dad", picks: [pick("waiting", { waitUntil: at341 })] }), []);
    expect(waiting).toEqual({ pill: "working", note: "We can check more photos after 3:42 pm.", canRetry: false });
    expect(cardCheck(person("c1", { who: "dad", picks: [pick("waiting")] }), []).note).toBeNull();

    const busy = cardCheck(person("c1", { who: "dad", picks: [pick("error", { note: CHECK_BUSY_NOTE, retry: true })] }), []);
    expect(busy).toEqual({ pill: "attention", note: CHECK_BUSY_NOTE, canRetry: true });
    const gone = "This photo sort has ended. Please reload the page to start again.";
    const ended = cardCheck(person("c1", { who: "dad", picks: [pick("error", { note: gone, retry: false })] }), []);
    expect(ended).toEqual({ pill: "attention", note: gone, canRetry: false });

    const mixed = cardCheck(
      person("c1", { who: "dad", picks: [pick("waiting", { waitUntil: at341 }), pick("error", { note: CUT_FAILED_NOTE, retry: true })] }),
      [refusal("c1", "Too blurry.")],
    );
    expect(mixed.note).toBe(`1 photo didn’t pass: Too blurry. We can check more photos after 3:42 pm. ${CUT_FAILED_NOTE}`);
    expect(mixed.canRetry).toBe(true);
  });

  it("shows nothing for babies and saved cards", () => {
    expect(cardCheck(person("c1", { who: "baby" }), [refusal("c1", "x")])).toEqual({ pill: null, note: null, canRetry: false });
    expect(cardCheck(person("c1", { who: "mom", picks: [pick("passed")], savedId: "profile1x" }), [])).toEqual({ pill: null, note: null, canRetry: false });
  });
});

describe("photos per card while checks are short", () => {
  it("takes 3 with no limit, and fewer as the checks left run short", () => {
    const five = state(["c1", "c2", "c3", "c4", "c5"].map((k) => person(k, { who: "mom", picks: [pick("passed")] })));
    expect(photoTarget(plan(null), five)).toBe(3);
    expect(photoTarget(plan(20), five)).toBe(3);
    expect(photoTarget(plan(17), five)).toBe(3);
    expect(photoTarget(plan(16), five)).toBe(2);
    expect(photoTarget(plan(12), five)).toBe(2);
    expect(photoTarget(plan(11), five)).toBe(1);
    expect(photoTarget(plan(5), five)).toBe(1);
    expect(photoTarget(plan(0), state([]))).toBe(1);
    expect(photoTarget(plan(5), state([]))).toBe(3);
  });

  it("counts checks still to come against the ones left, and leaves out babies and saved cards", () => {
    const cards = [
      person("c1", { who: "mom", picks: [pick("unchecked"), pick("queued"), pick("checking"), pick("passed")] }),
      person("c2", { who: "baby" }),
      person("c3", { who: "dad", picks: [pick("unchecked")], savedId: "profile3x" }),
    ];
    // One person: 3 x 1 + 2 = 5 checks for 3 photos, 4 for 2. Three are on their way.
    expect(photoTarget(plan(8), state(cards))).toBe(3);
    expect(photoTarget(plan(7), state(cards))).toBe(2);
    expect(photoTarget(plan(6), state(cards))).toBe(1);
  });
});

describe("the clock", () => {
  it("rounds up to the next whole minute, in 12-hour time", () => {
    expect(formatClock(at341)).toBe("3:42 pm");
    expect(formatClock(new Date(2026, 11, 13, 12, 0, 0).toISOString())).toBe("12:00 pm");
    expect(formatClock(new Date(2026, 11, 13, 0, 5, 0).toISOString())).toBe("12:05 am");
    expect(formatClock(new Date(2026, 11, 13, 9, 59, 0, 1).toISOString())).toBe("10:00 am");
    expect(formatClock(new Date(2026, 11, 13, 23, 59, 30).toISOString())).toBe("12:00 am");
    expect(formatClock("not a time")).toBe("");
  });
});

describe("what Make sends", () => {
  it("builds each person from the chip, with the passed crops in order", () => {
    const passed = [pick("passed"), pick("error"), pick("passed")];
    const cards = [
      person("c1", { name: " Mia ", who: "girl", age: 6, picks: passed }),
      person("c2", { name: "Leo", who: "boy", age: 3, picks: [pick("passed")] }),
      person("c3", { name: "Bina", who: "mom", picks: [pick("passed")] }),
      person("c4", { name: "Raj", who: "dad", picks: [pick("passed")] }),
      person("c5", { name: "Nana", who: "grandma", picks: [pick("passed")] }),
      person("c6", { name: "Pop", who: "grandpa", picks: [pick("passed")] }),
      person("c7", { name: "Tia", who: "aunt", picks: [pick("passed")] }),
      person("c8", { name: "Tio", who: "uncle", picks: [pick("passed")] }),
      person("c9", { name: "Sam", who: "grownup", relationship: " Big brother ", pronouns: "he", picks: [pick("passed")] }),
      person("c10", { name: "Pip", who: "baby", pronouns: "she", babyLook: { hairAmount: "none", hairColor: "", eyeColor: "blue", skinTone: "fair", details: "" }, babyFaces: [] }),
      dogCard("c11", { name: " Biscuit ", picks: [pick("passed")] }),
    ];
    const people = makePeople(cards);
    expect(people[0]).toEqual({ slot: "c1", kind: "child", firstName: "Mia", age: 6, pronouns: "she", cropIds: [passed[0].cropId, passed[2].cropId] });
    expect(people[1]).toMatchObject({ slot: "c2", kind: "child", age: 3, pronouns: "he" });
    expect(people.slice(2, 8).map((p) => [p.kind, p.pronouns, p.relationship])).toEqual([
      ["grownup", "she", "Mom"],
      ["grownup", "he", "Dad"],
      ["grownup", "she", "Grandma"],
      ["grownup", "he", "Grandpa"],
      ["grownup", "she", "Aunt"],
      ["grownup", "he", "Uncle"],
    ]);
    expect(people[8]).toEqual({ slot: "c9", kind: "grownup", firstName: "Sam", pronouns: "he", relationship: "Big brother", cropIds: [cards[8].picks[0].cropId] });
    expect(people[9]).toEqual({ slot: "c10", kind: "child", firstName: "Pip", newborn: true, pronouns: "she", babyLook: { hairAmount: "none", eyeColor: "blue", skinTone: "fair" }, cropIds: [] });
    expect(people[10]).toEqual({ slot: "c11", kind: "pet", firstName: "Biscuit", species: "Dog", cropIds: [cards[10].picks[0].cropId] });
    // Within FAMILY_MAX_ROWS each round passes the server's schema.
    for (let i = 0; i < people.length; i += 6) {
      expect(MakeInputSchema.safeParse({ roundKey: newRoundKey(), final: false, people: people.slice(i, i + 6) }).success).toBe(true);
    }
  });

  it("makes new round keys and reuses a stored one for the same slots", () => {
    const key = newRoundKey();
    expect(key).toMatch(ROUND_KEY);
    expect(newRoundKey(() => 0)).toBe("r0000000000000000");
    expect(newRoundKey(() => 0.9999999)).toBe("rzzzzzzzzzzzzzzzz");
    const cards = Array.from({ length: 8 }, (_, i) => person(`c${i + 1}`));
    const s: PickerState = { ...emptyPicker(), rounds: [{ roundKey: "r00000000000000aa", slots: ["c1", "c2", "c3", "c4", "c5", "c6"] }] };
    const groups = roundsFor(s, cards, () => 0.5);
    expect(groups.map((g) => g.cards.map((c) => c.key))).toEqual([["c1", "c2", "c3", "c4", "c5", "c6"], ["c7", "c8"]]);
    expect(groups[0].roundKey).toBe("r00000000000000aa");
    expect(groups[1].roundKey).toMatch(ROUND_KEY);
    expect(groups[1].roundKey).not.toBe("r00000000000000aa");
    // Other slots: a new key.
    expect(roundsFor(s, cards.slice(1, 7))[0].roundKey).not.toBe("r00000000000000aa");
  });
});

describe("why a card can't be made yet", () => {
  it("is pending while a check is still to come, never refused", () => {
    for (const status of ["unchecked", "queued", "checking"] as const) {
      expect(unready(person("c1", { name: "Mia", who: "girl", age: 5, picks: [pick(status)] }))).toBe("pending");
    }
    expect(unready(person("c1", { picks: [pick("passed"), pick("error")] }))).toBeNull();
    expect(unready(person("c1", { who: "baby" }))).toBeNull();
    expect(unready(person("c1", { savedId: "profile1x" }))).toBeNull();
    expect(unready(person("c1", { picks: [pick("waiting", { waitUntil: at341 }), pick("error")] }))).toBe("waiting");
    expect(unready(person("c1", { picks: [pick("error")] }))).toBe("error");
    expect(unready(person("c1", { picks: [] }))).toBe("refused");
    expect(unready(dogCard("c1", { picks: [] }))).toBe("refused");
  });

  it("says why, with the card's name or this person or this dog", () => {
    const mia = person("c1", { name: " Mia ", picks: [] });
    expect(unreadyText(mia, "refused")).toBe("Pick another photo of Mia.");
    expect(unreadyText(person("c1"), "refused")).toBe("Pick another photo of this person.");
    expect(unreadyText(dogCard("c1"), "refused")).toBe("Pick another photo of this dog.");
    const waiting = person("c1", { name: "Mia", picks: [pick("waiting", { waitUntil: at341 })] });
    expect(unreadyText(waiting, "waiting")).toBe("We can check more photos of Mia after 3:42 pm. Tap Leave out on Mia to make everyone else now.");
    const retry = person("c1", { name: "Mia", picks: [pick("error", { note: CHECK_BUSY_NOTE, retry: true })] });
    expect(unreadyText(retry, "error")).toBe("We couldn’t check Mia’s photos. Tap Check again.");
    const gone = "This photo sort has ended. Please reload the page to start again.";
    expect(unreadyText(person("c1", { name: "Mia", picks: [pick("error", { note: gone, retry: false })] }), "error")).toBe(gone);
    expect(unreadyText(person("c1", { picks: [pick("error", { retry: true })] }), "error")).toBe("We couldn’t check this person’s photos. Tap Check again.");
  });

  it("when the sort can't check any more photos, says to leave the card out, never the server's Make now", () => {
    // The server's words, as the queue gives them to every pick it couldn't check.
    for (const note of [RUN_TOO_OLD, CROPS_FULL]) {
      const leo = person("c1", { name: "Leo", who: "boy", age: 4, picks: [pick("error", { note, retry: false })] });
      expect(unready(leo)).toBe("error");
      expect(noMoreChecks(leo)).toBe(true);
      expect(unreadyText(leo, "error")).toBe("We can’t check more photos in this sort. Tap Leave out on Leo to make everyone else now.");
      // The only one left to make: there is nobody else for Leave out to make.
      expect(unreadyText(leo, "error", false)).toBe("We can’t check more photos in this sort. Tap Leave out on Leo.");
    }
    // A photo that can still be checked again, or one that passed, comes first.
    expect(noMoreChecks(person("c1", { picks: [pick("error", { note: RUN_TOO_OLD, retry: false }), pick("error", { retry: true })] }))).toBe(false);
    expect(noMoreChecks(person("c1", { picks: [pick("error", { note: RUN_TOO_OLD, retry: false }), pick("passed")] }))).toBe(false);
    // A photo whose picture isn't chosen again yet says so, with no Check again.
    const bea = person("c1", { name: "Bea", who: "girl", age: 1, picks: [pick("error", { note: CHOOSE_AGAIN_NOTE, retry: false })] });
    expect(noMoreChecks(bea)).toBe(false);
    expect(unreadyText(bea, "error")).toBe(CHOOSE_AGAIN_NOTE);
    expect(cardCheck(bea, [])).toEqual({ pill: "attention", note: CHOOSE_AGAIN_NOTE, canRetry: false });
  });
});

describe("who Make makes now, and who waits for the hourly check limit", () => {
  const at350 = new Date(2026, 11, 13, 15, 50, 0).toISOString();
  const mia = () => person("c1", { name: "Mia", who: "girl", age: 6, picks: [pick("passed")] });
  const leo = (fields: Partial<Card> = {}) => person("c2", { name: "Leo", who: "boy", age: 4, picks: [pick("waiting", { waitUntil: at341 })], ...fields });
  const ada = () => person("c3", { name: "Ada", who: "mom", picks: [pick("passed")] });
  const keys = (cards: Card[]) => cards.map((c) => c.key);

  it("leaves out a card whose photos wait for the hourly limit with the server's time, and makes everyone else", () => {
    const plan = makePlan([mia(), leo(), ada()]);
    expect(keys(plan.now)).toEqual(["c1", "c3"]);
    expect(plan.held.map((h) => [h.card.key, h.until])).toEqual([["c2", at341]]);
    expect(plan.blocker).toBeNull();
  });

  it("makes a card now from the photos that passed, even with others still waiting", () => {
    const both = leo({ picks: [pick("passed"), pick("waiting", { waitUntil: at341 })] });
    expect(heldUntil(both)).toBeNull();
    expect(keys(makePlan([both]).now)).toEqual(["c2"]);
  });

  it("holds a card back whatever else it is missing: that is asked for when it is made", () => {
    const plan = makePlan([mia(), leo({ name: " " }), person("c4", { name: "Sam", who: "grownup", picks: [pick("waiting", { waitUntil: at341 })] })]);
    expect(keys(plan.held.map((h) => h.card))).toEqual(["c2", "c4"]);
    expect(plan.blocker).toBeNull();
  });

  it("holds a card back when its other photos are in error: the queue checks the waiting one again by itself", () => {
    const held = leo({ picks: [pick("waiting", { waitUntil: at341 }), pick("error", { note: CUT_FAILED_NOTE, retry: true })] });
    expect(heldUntil(held)).toBe(at341);
  });

  it("takes the earliest time when two differ, and never holds back a photo without a usable time from the server", () => {
    expect(heldUntil(leo({ picks: [pick("waiting", { waitUntil: at350 }), pick("waiting", { waitUntil: at341 })] }))).toBe(at341);
    for (const waitUntil of [undefined, "", "not a time"]) {
      const odd = leo({ picks: [pick("waiting", { waitUntil })] });
      expect(heldUntil(odd)).toBeNull();
      // It stops Make instead, saying only to leave it out (no time is ever guessed).
      expect(makePlan([mia(), odd]).blocker).toEqual({ card: odd, unready: "waiting" });
      expect(unreadyText(odd, "waiting")).toBe("Tap Leave out on Leo to make everyone else now.");
      expect(unreadyText(odd, "waiting", false)).toBe("We can’t check more photos of Leo just now. Tap Leave out on Leo.");
    }
  });

  it("still stops at a reason the parent can fix now: a missing field first, then a refused photo or a retryable error", () => {
    const refused = person("c4", { name: "Bo", who: "boy", age: 5, picks: [] });
    const daily = "You've reached today's generation budget of $5.00. Please try again tomorrow.";
    const capped = person("c5", { name: "Ivy", who: "girl", age: 7, picks: [pick("error", { note: daily, retry: true })] });
    const credits = person("c6", { name: "Max", who: "dad", picks: [pick("error", { note: "You're out of credits.", retry: true })] });
    const unnamed = person("c7", { who: "dad", picks: [pick("passed")] });

    let plan = makePlan([mia(), leo(), refused]);
    expect(plan.blocker).toEqual({ card: refused, unready: "refused" });
    expect(unreadyText(refused, "refused")).toBe("Pick another photo of Bo.");
    expect(keys(plan.held.map((h) => h.card))).toEqual(["c2"]);

    // The daily cap and credits give no time and the queue doesn't send again by itself: never held back.
    for (const c of [capped, credits]) {
      expect(heldUntil(c)).toBeNull();
      plan = makePlan([leo(), c]);
      expect(plan.blocker).toEqual({ card: c, unready: "error" });
      expect(unreadyText(c, "error")).toBe(`We couldn’t check ${c.name}’s photos. Tap Check again.`);
    }

    // A missing field comes first, even on a later card.
    plan = makePlan([leo(), capped, unnamed]);
    expect(plan.blocker).toEqual({ card: unnamed, missing: "name" });
  });

  it("a sort that can't check more photos keeps its Leave out message", () => {
    for (const note of [RUN_TOO_OLD, CROPS_FULL]) {
      const bo = person("c4", { name: "Bo", who: "boy", age: 5, picks: [pick("error", { note, retry: false })] });
      const plan = makePlan([mia(), leo(), bo]);
      expect(plan.blocker).toEqual({ card: bo, unready: "error" });
      expect(unreadyText(bo, "error")).toBe("We can’t check more photos in this sort. Tap Leave out on Bo to make everyone else now.");
    }
  });

  it("with everyone left held back, there is nobody to make and nothing stops", () => {
    const plan = makePlan([leo(), dogCard("c5", { name: "Biscuit", picks: [pick("waiting", { waitUntil: at350 })] })]);
    expect(plan).toEqual({ now: [], held: [expect.objectContaining({ until: at341 }), expect.objectContaining({ until: at350 })], blocker: null });
    expect(makeRounds(state([]), plan)).toEqual([]);
  });

  it("never holds back a baby: one with its words is made now, one without them stops Make", () => {
    const look = { hairAmount: "fuzz", hairColor: "dark-brown", eyeColor: "brown", skinTone: "light-olive" };
    const pip = person("c6", { name: "Pip", who: "baby", pronouns: "she", babyLook: look, babyFaces: [{ id: "9-f0", photo: 9, photoKey: "", box: { x: 0, y: 0, w: 9, h: 9 } }] });
    expect(heldUntil(pip)).toBeNull();
    let plan = makePlan([leo(), pip]);
    expect(keys(plan.now)).toEqual(["c6"]);
    expect(plan.blocker).toBeNull();
    plan = makePlan([leo(), { ...pip, babyLook: {} }]);
    expect(plan.blocker).toMatchObject({ missing: "look" });
    plan = makePlan([leo(), { ...pip, pronouns: null }]);
    expect(plan.blocker).toMatchObject({ missing: "pronouns" });
  });

  it("holds back a dog like a person, and stops at a dog whose photos all were refused", () => {
    const biscuit = dogCard("c5", { name: "Biscuit", picks: [pick("waiting", { waitUntil: at341 })] });
    const rex = dogCard("c6", { name: "Rex", picks: [] });
    const plan = makePlan([mia(), biscuit, rex]);
    expect(keys(plan.held.map((h) => h.card))).toEqual(["c5"]);
    expect(plan.blocker).toEqual({ card: rex, unready: "refused" });
    expect(unreadyText(rex, "refused")).toBe("Pick another photo of Rex.");
    expect(keys(makePlan([mia(), biscuit, dogCard("c6", { name: "Rex", picks: [pick("passed")] })]).now)).toEqual(["c1", "c6"]);
  });

  it("skips saved cards, and gives nothing to a card made before (it is never sent again)", () => {
    const plan = makePlan([{ ...mia(), savedId: "profile1x" }, leo({ savedId: "profile2x" }), ada()]);
    expect(keys(plan.now)).toEqual(["c3"]);
    expect(plan.held).toEqual([]);
  });
});

describe("which round of Make is final", () => {
  const at341b = at341;
  const named = (key: string, name: string, picks: Pick[]) => person(key, { name, who: "mom", picks });

  it("only the last round, and only when nobody is held back", () => {
    const cards = Array.from({ length: 8 }, (_, i) => named(`c${i + 1}`, `P${i + 1}`, [pick("passed")]));
    const all = makeRounds(state(cards), makePlan(cards));
    expect(all.map((r) => [r.cards.length, r.final])).toEqual([
      [6, false],
      [2, true],
    ]);
    const withHeld = [...cards, named("c9", "Leo", [pick("waiting", { waitUntil: at341b })])];
    const some = makeRounds(state(withHeld), makePlan(withHeld));
    expect(some.map((r) => [r.cards.map((c) => c.key).length, r.final])).toEqual([
      [6, false],
      [2, false],
    ]);
    expect(some.flatMap((r) => r.cards).some((c) => c.key === "c9")).toBe(false);
  });

  it("a later Make after the hold sends only the cards held back, with a new key, as the final round", () => {
    let s = state([named("c1", "Ada", [pick("passed")]), named("c2", "Leo", [pick("waiting", { waitUntil: at341b })]), named("c3", "Bea", [pick("passed")])]);
    const first = makeRounds(s, makePlan(unsaved(s)), () => 0.1);
    expect(first.map((r) => [r.cards.map((c) => c.key), r.final])).toEqual([[["c1", "c3"], false]]);
    // A retry of that Make (no answer) sends the same key once it is stored.
    for (const r of first) s = pickerReducer(s, { type: "round", roundKey: r.roundKey, slots: r.cards.map((c) => c.key) });
    expect(makeRounds(s, makePlan(unsaved(s)))[0].roundKey).toBe(first[0].roundKey);

    // The round went through: those two are saved. Leo's photo passes once the hour allows.
    s = pickerReducer(s, { type: "saved", ids: { c1: "profile1x", c3: "profile3x" } });
    const leoPick = s.cards[1].picks[0].id;
    expect(makePlan(unsaved(s)).now).toEqual([]);
    s = pickerReducer(s, { type: "checking", id: leoPick });
    s = pickerReducer(s, { type: "checked", id: leoPick, result: { status: "passed", cropId: cropId(99) } });

    const later = makeRounds(s, makePlan(unsaved(s)), () => 0.7);
    expect(later.map((r) => [r.cards.map((c) => c.key), r.final])).toEqual([[["c2"], true]]);
    expect(later[0].roundKey).toMatch(ROUND_KEY);
    expect(later[0].roundKey).not.toBe(first[0].roundKey);
    const people = makePeople(later[0].cards);
    expect(people).toEqual([expect.objectContaining({ slot: "c2", cropIds: [cropId(99)] })]);
    expect(MakeInputSchema.safeParse({ roundKey: later[0].roundKey, final: later[0].final, people }).success).toBe(true);
  });
});

describe("the note by the Make button while someone is held back", () => {
  const held = (card: Card, until = at341) => ({ card, until });

  it("says how many were just made, then when each one held back can be made, with the server's time", () => {
    expect(heldLines(2, [held(person("c2", { name: " Leo " }))])).toEqual(["We made 2 characters.", "Leo will be ready to make once their photos are checked after 3:42 pm."]);
    expect(heldLines(1, [held(person("c2", { name: "Leo" })), held(dogCard("c5", { name: "Biscuit" }), new Date(2026, 11, 13, 16, 2, 10).toISOString())])).toEqual([
      "We made 1 character.",
      "Leo will be ready to make once their photos are checked after 3:42 pm.",
      "Biscuit will be ready to make once their photos are checked after 4:03 pm.",
    ]);
    expect(heldLines(0, [held(person("c2")), held(dogCard("c5"))])).toEqual([
      "This person will be ready to make once their photos are checked after 3:42 pm.",
      "This dog will be ready to make once their photos are checked after 3:42 pm.",
    ]);
  });

  it("says nothing when nobody is held back, and never shows a time it can't read", () => {
    expect(heldLines(3, [])).toEqual([]);
    expect(heldLines(3, [held(person("c2", { name: "Leo" }), "not a time")])).toEqual([]);
  });
});

describe("names and credits", () => {
  it("lists names", () => {
    expect(nameList([])).toBe("");
    expect(nameList(["Mia"])).toBe("Mia");
    expect(nameList(["Mia", "Leo"])).toBe("Mia and Leo");
    expect(nameList(["Mia", "Leo", "Anna"])).toBe("Mia, Leo and Anna");
    expect(nameList(["Mia", "Leo", "Anna", "Ben", "Pip", "Sam", "Tia", "Bo"])).toBe("Mia, Leo, Anna, Ben, Pip and 3 more");
  });

  it("notes how many drawings the credits cover only when they don't cover everyone", () => {
    expect(coveredNote(null, 4)).toBeNull();
    expect(coveredNote(4, 4)).toBeNull();
    expect(coveredNote(9, 4)).toBeNull();
    expect(coveredNote(1, 4)).toBe("Your credits cover 1 drawing. Everyone will be saved, and the rest can be drawn later.");
    expect(coveredNote(3, 4)).toBe("Your credits cover 3 drawings. Everyone will be saved, and the rest can be drawn later.");
    expect(coveredNote(0, 2)).toBe("Your credits don’t cover any drawings right now. Everyone will be saved, and they can be drawn later.");
  });

  it("writes no dash in any text", () => {
    const texts = [
      CHECK_BUSY_NOTE,
      CHOOSE_AGAIN_NOTE,
      CUT_FAILED_NOTE,
      ...Object.values(PILL_TEXT),
      coveredNote(0, 2)!,
      coveredNote(1, 2)!,
      unreadyText(person("c1"), "refused"),
      unreadyText(person("c1", { picks: [pick("waiting", { waitUntil: at341 })] }), "waiting"),
      unreadyText(person("c1", { picks: [pick("error", { retry: true })] }), "error"),
      cardCheck(person("c1", { who: "mom", picks: [pick("waiting", { waitUntil: at341 })] }), [refusal("c1", "x"), refusal("c1", "y")]).note!,
      ...heldLines(2, [{ card: person("c2", { name: "Leo" }), until: at341 }, { card: dogCard("c3"), until: at341 }]),
    ];
    for (const t of texts) expect(t).not.toMatch(/[\u2014\u2013]/);
  });
});
