/**
 * The photo checks on the sorter's cards (pure): when a card's faces are checked and as what, the
 * pill and note each card shows, how many photos a card takes while checks are short, why a card
 * can't be made yet, and what Make sends (lib/familyPhotos/service.ts makeFamilyFromPhotos).
 * components/familyPhotos/checkQueue.ts sends the checks; lib/familyPhotos/picker.ts keeps the result.
 */
import { FAMILY_MAX_ROWS, WHO } from "../family";
import {
  CARD_PHOTOS,
  type BabyLookDraft,
  type Card,
  type CardCheck,
  type CheckPlan,
  type CheckSubject,
  type MakePerson,
  type PickerState,
  type PillKind,
  type RefusedFace,
  type Unready,
} from "./contract";

/** A check (or the cut before it) couldn't be done for a moment: shown on the card with "Check again". */
export const CHECK_BUSY_NOTE = "We couldn’t check this photo just now.";
/** The browser couldn't cut the photo out (FaceEngine.cut threw, or the face's photo is gone). */
export const CUT_FAILED_NOTE = "We couldn’t cut out this photo. Try another face.";
/** A face picked before a reload (a baby's face turned Girl or Boy) whose photo isn't chosen again yet: it is checked once it is. */
export const CHOOSE_AGAIN_NOTE = "Choose the same photos again so we can check this one.";

/**
 * The server's RUN_TOO_OLD and CROPS_FULL, word for word (lib/familyPhotos/service.ts, which the
 * browser can't import): this sort checks no more photos, but Make still works for everyone else.
 */
const NO_MORE_CHECKS = new Set([
  "This photo sort is too old to check more photos. Make your characters now, or reload the page to start again.",
  "That's as many photos as one sort can check. Make your characters now, then start again for more.",
]);

/** The card has no photo that passed, and its photos can't be checked in this sort any more: only Leave out lets Make go on. */
export function noMoreChecks(c: Card): boolean {
  if (c.picks.some((p) => p.status === "passed" || (p.status === "error" && p.retry === true))) return false;
  return c.picks.some((p) => p.status === "error" && !!p.note && NO_MORE_CHECKS.has(p.note));
}

const isBaby = (c: Card) => c.who === "baby";

/** "child" (Girl or Boy with an age), "grownup" (any grown-up chip), "pet" (a dog with a name), else null: nothing is checked yet. Babies: null. */
export function checkSubject(c: Card): CheckSubject | null {
  if (c.kind === "dog") return c.name.trim() ? "pet" : null;
  if (!c.who || c.who === "baby") return null;
  if (WHO[c.who].kind === "child") return c.age !== null ? "child" : null;
  return "grownup";
}

/** Changes whenever the face list or what checkSubject reads changes: the 1.5 s timer restarts. */
export function checkSignature(c: Card): string {
  return JSON.stringify([c.kind, c.who, c.age, c.kind === "dog" ? c.name.trim() : "", c.picks.map((p) => p.id)]);
}

/** Ids of the card's "unchecked" picks, when checkSubject(c) is not null; else []. */
export function checkablePicks(c: Card): string[] {
  if (c.savedId || checkSubject(c) === null) return [];
  return c.picks.filter((p) => p.status === "unchecked").map((p) => p.id);
}

/** The pill and note for a card (contract.ts PILL_TEXT). Babies and saved cards: no pill. */
export function cardCheck(c: Card, refused: RefusedFace[]): CardCheck {
  if (isBaby(c) || c.savedId) return { pill: null, note: null, canRetry: false };
  const subject = checkSubject(c);
  const busy = c.picks.some(
    (p) => p.status === "queued" || p.status === "checking" || p.status === "waiting" || (p.status === "unchecked" && subject !== null),
  );
  const passed = c.picks.some((p) => p.status === "passed");
  const refusedHere = refused.filter((r) => r.cardKey === c.key);
  const firstError = c.picks.find((p) => p.status === "error");
  const pill: PillKind | null = busy ? "working" : passed ? "ready" : refusedHere.length || firstError ? "attention" : null;

  const lines: string[] = [];
  const n = refusedHere.length;
  if (n) lines.push(`${n} ${n === 1 ? "photo" : "photos"} didn’t pass: ${refusedHere[0].message}`);
  const waiting = c.picks.find((p) => p.status === "waiting" && p.waitUntil);
  const clock = waiting?.waitUntil ? formatClock(waiting.waitUntil) : "";
  if (clock) lines.push(`We can check more photos after ${clock}.`);
  if (firstError?.note) lines.push(firstError.note);
  return {
    pill,
    note: lines.length ? lines.join(" ") : null,
    canRetry: c.picks.some((p) => p.status === "error" && p.retry === true),
  };
}

/** Photos per card before it closes by itself: 3, or fewer while checks are short (design 5.3, for 3 photos). */
export function photoTarget(plan: CheckPlan, s: PickerState): number {
  if (plan.checksLeft === null) return CARD_PHOTOS;
  const open = s.cards.filter((c) => !c.savedId);
  const pending = open.reduce((n, c) => n + c.picks.filter((p) => p.status === "unchecked" || p.status === "queued" || p.status === "checking").length, 0);
  const left = Math.max(0, plan.checksLeft - pending);
  const people = Math.max(1, open.filter((c) => !isBaby(c)).length);
  if (left >= 3 * people + 2) return 3;
  if (left >= 2 * people + 2) return 2;
  return 1;
}

/** "3:42 pm": local time, rounded UP to the next whole minute, so it is never earlier than the real time. */
export function formatClock(iso: string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "";
  const at = new Date(Math.ceil(t / 60_000) * 60_000);
  const h = at.getHours();
  return `${h % 12 || 12}:${String(at.getMinutes()).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

/** The look as Make sends it: no empty values. */
function lookToSend(look: BabyLookDraft): BabyLookDraft {
  const out: BabyLookDraft = {};
  for (const [k, v] of Object.entries(look) as Array<[keyof BabyLookDraft, string | undefined]>) if (v) out[k] = v;
  return out;
}

/**
 * The Make input for these cards (order kept): kind from the chip, cropIds = passed picks in order.
 * A person card with no chip can't be made (missing() stops Make first) and is left out.
 */
export function makePeople(cards: Card[]): MakePerson[] {
  const out: MakePerson[] = [];
  for (const c of cards) {
    const firstName = c.name.trim();
    const cropIds = c.picks.filter((p) => p.status === "passed" && p.cropId).map((p) => p.cropId!);
    if (c.kind === "dog") {
      out.push({ slot: c.key, kind: "pet", firstName, species: "Dog", cropIds });
      continue;
    }
    if (!c.who) continue;
    if (c.who === "baby") {
      out.push({ slot: c.key, kind: "child", firstName, newborn: true, ...(c.pronouns ? { pronouns: c.pronouns } : {}), babyLook: lookToSend(c.babyLook), cropIds: [] });
      continue;
    }
    const who = WHO[c.who];
    if (who.kind === "child") {
      out.push({ slot: c.key, kind: "child", firstName, ...(c.age !== null ? { age: c.age } : {}), ...(who.pronouns ? { pronouns: who.pronouns } : {}), cropIds });
      continue;
    }
    const pronouns = who.pronouns ?? c.pronouns;
    const relationship = who.relationship ?? c.relationship.trim();
    out.push({ slot: c.key, kind: "grownup", firstName, ...(pronouns ? { pronouns } : {}), ...(relationship ? { relationship } : {}), cropIds });
  }
  return out;
}

/** After the queue is idle: null when the card can be made, else why (babies never). */
export function unready(c: Card): Unready | null {
  if (isBaby(c) || c.savedId) return null;
  if (c.picks.some((p) => p.status === "passed")) return null;
  if (c.picks.some((p) => p.status === "unchecked" || p.status === "queued" || p.status === "checking")) return "pending";
  if (c.picks.some((p) => p.status === "waiting")) return "waiting";
  if (c.picks.some((p) => p.status === "error")) return "error";
  return "refused";
}

export function unreadyText(c: Card, u: Unready): string {
  const name = c.name.trim() || (c.kind === "dog" ? "this dog" : "this person");
  switch (u) {
    case "refused":
      return `Pick another photo of ${name}.`;
    case "waiting": {
      const at = c.picks.find((p) => p.status === "waiting" && p.waitUntil)?.waitUntil;
      const clock = at ? formatClock(at) : "";
      const leave = `Tap Leave out on ${name} to make everyone else now.`;
      // The time is always the server's (the queue sets waiting only with one): never a guessed one.
      return clock ? `We can check more photos of ${name} after ${clock}. ${leave}` : leave;
    }
    case "error": {
      if (c.picks.some((p) => p.status === "error" && p.retry === true)) return `We couldn’t check ${name}’s photos. Tap Check again.`;
      // Never the server's "Make your characters now" as the reason Make stopped.
      if (noMoreChecks(c)) return `We can’t check more photos in this sort. Tap Leave out on ${name} to make everyone else now.`;
      return c.picks.find((p) => p.status === "error")?.note ?? CHECK_BUSY_NOTE;
    }
    case "pending":
      // Never shown: Make checks a pending card again, and one still pending after that is an error.
      return CHECK_BUSY_NOTE;
  }
}

const ROUND_CHARS = "0123456789abcdefghijklmnopqrstuvwxyz";

/** "r" + 16 characters of [0-9a-z]. */
export function newRoundKey(random: () => number = Math.random): string {
  let key = "r";
  for (let i = 0; i < 16; i++) key += ROUND_CHARS[Math.min(ROUND_CHARS.length - 1, Math.floor(random() * ROUND_CHARS.length))];
  return key;
}

/** Rounds of FAMILY_MAX_ROWS in order; a round whose slots equal a stored one reuses its key. */
export function roundsFor(s: PickerState, cards: Card[], random?: () => number): Array<{ roundKey: string; cards: Card[] }> {
  const out: Array<{ roundKey: string; cards: Card[] }> = [];
  for (let i = 0; i < cards.length; i += FAMILY_MAX_ROWS) {
    const group = cards.slice(i, i + FAMILY_MAX_ROWS);
    const slots = group.map((c) => c.key);
    const stored = s.rounds.find((r) => r.slots.length === slots.length && r.slots.every((k, j) => k === slots[j]));
    out.push({ roundKey: stored?.roundKey ?? newRoundKey(random), cards: group });
  }
  return out;
}

/** "Mia", "Mia and Leo", "Mia, Leo and Anna"; after 5 names "Mia, Leo, Anna, Ben, Pip and 3 more". */
export function nameList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length > 5) return `${names.slice(0, 5).join(", ")} and ${names.length - 5} more`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The Make bar's credits note (1.3), or null when no note is needed. */
export function coveredNote(drawingsCovered: number | null, people: number): string | null {
  if (drawingsCovered === null || drawingsCovered >= people) return null;
  if (drawingsCovered <= 0) return "Your credits don’t cover any drawings right now. Everyone will be saved, and they can be drawn later.";
  return `Your credits cover ${drawingsCovered} ${drawingsCovered === 1 ? "drawing" : "drawings"}. Everyone will be saved, and the rest can be drawn later.`;
}
