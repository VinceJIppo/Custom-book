import { BIBLE_LIMITS, PET_BIBLE_LABELS, type BibleKey, type CharacterBible } from "../schemas/story";

/** One detail a parent can read and fix: its key, label, hint and how long it may be. */
export interface BibleField {
  key: BibleKey;
  label: string;
  hint: string;
  max: number;
  /** Fewest characters that count as filled in (otherDetails may be left empty). */
  min: number;
}

const field = (key: BibleKey, label: string, hint: string): BibleField => ({ key, label, hint, max: BIBLE_LIMITS[key], min: key === "otherDetails" ? 0 : 2 });

/** A child's or grown-up's details. */
const PERSON: BibleField[] = [
  field("hair", "Hair", "color, length and style"),
  field("eyes", "Eyes", "color"),
  field("skinTone", "Skin tone", ""),
  field("faceShape", "Face shape", ""),
  field("glasses", "Glasses", "or \"none\""),
  field("freckles", "Freckles", "or \"none\""),
  field("signatureOutfit", "Signature outfit", "what they usually wear"),
  field("otherDetails", "Other details", "optional"),
];

/** A pet's details: the same fields, each meaning the animal's trait. Glasses is always "none" (sent hidden). */
const PET: BibleField[] = (Object.entries(PET_BIBLE_LABELS) as Array<[Exclude<BibleKey, "glasses">, { label: string; hint: string }]>).map(([k, v]) =>
  field(k, v.label, k === "otherDetails" ? `optional: ${v.hint}` : v.hint),
);

/** A newborn's details: a person's fields without glasses (always "none", sent hidden). */
const NEWBORN = PERSON.filter((f) => f.key !== "glasses");

/** The details shown and edited for this character. */
export function bibleFieldsFor(kind: { pet?: boolean; newborn?: boolean }): BibleField[] {
  return kind.pet ? PET : kind.newborn ? NEWBORN : PERSON;
}

export type BibleCheck = { ok: true; bible: CharacterBible } | { ok: false; field: BibleKey; message: string };

/**
 * What a parent typed, checked field by field: trimmed, never cut. A field that is too short or too
 * long is named in the answer, so the form can say which one and why (the browser's limits match these).
 */
export function checkBibleInput(raw: Partial<Record<BibleKey, string>>, kind: { pet?: boolean; newborn?: boolean }): BibleCheck {
  const fields = bibleFieldsFor(kind);
  const out = {} as Record<BibleKey, string>;
  for (const key of Object.keys(BIBLE_LIMITS) as BibleKey[]) {
    const f = fields.find((x) => x.key === key);
    const value = String(raw[key] ?? "").replace(/\s+/g, " ").trim();
    // Glasses is hidden for pets and babies: always "none".
    if (!f) {
      out[key] = key === "glasses" ? "none" : value;
      continue;
    }
    if (value.length < f.min) return { ok: false, field: key, message: `${f.label}: please describe it in a few words${f.key === "glasses" || f.key === "freckles" || f.hint.includes("none") ? ', or write "none"' : ""}.` };
    if (value.length > f.max) return { ok: false, field: key, message: `${f.label}: please keep it to ${f.max} characters (it has ${value.length}).` };
    out[key] = value;
  }
  return { ok: true, bible: out as CharacterBible };
}
