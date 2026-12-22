/**
 * The "Add family members" page: children, grown-ups and pets added on one screen. Plain values and
 * types only, so the page's form (a client component) can share them with the server.
 */

/** Who a row on the page is. */
export type FamilyKind = "child" | "grownup" | "pet";

/** The most people the page adds at once. */
export const FAMILY_MAX_ROWS = 6;
/**
 * The most people "Your new characters" shows from one visit (its people= list), and so the most
 * the photo sorter makes in one go (it saves FAMILY_MAX_ROWS at a time, then opens that page).
 */
export const READY_MAX_PEOPLE = 24;

/** Said when a new pet is sent while pets are switched off (lib/features.ts): the pages offer none then. */
export const PETS_NOT_YET = "Pets can't be added just yet. Please add children and grown-ups only.";

/**
 * The permission box's words for the photos on the page: for children, the parent's or legal
 * guardian's own word or their permission (several children may have different parents); for
 * grown-ups, their own photo or their permission; both when both are there. Pets and newborns need none.
 */
export function photoPermissionText(children: number, grownUps: number): string {
  const kids =
    children > 1
      ? "I am these children\u2019s parent or legal guardian, or I have permission from their parents or legal guardians to upload their photos."
      : "I am this child\u2019s parent or legal guardian, or I have permission from their parent or legal guardian to upload their photos.";
  const adults = "These are photos of me, or this person has given me permission to upload them.";
  if (children && grownUps) return `${kids} The grown-ups in these photos are me or have given me permission to upload them.`;
  return children ? kids : adults;
}

/** Suggestions for "Who are they to the children?" (anything else can be typed). */
export const RELATIONSHIP_SUGGESTIONS = ["Mom", "Dad", "Grandma", "Grandpa", "Aunt", "Uncle"] as const;

/** The kinds of pet with a button of their own on the page; any other is typed. */
export const PET_CHIPS = ["Dog", "Cat"] as const;

/**
 * True for a fixed word from one of the page's buttons (a relationship like "Mom", or "Dog"): our own
 * words, so they need no paid word check. Anything typed is checked as before.
 */
export const isChipWord = (word: string | undefined, words: readonly string[]) => !!word && words.includes(word);

/** The page's "Who is this?" buttons: one tap says what kind of family member, and for most, more. */
export type Who = "girl" | "boy" | "baby" | "mom" | "dad" | "grandma" | "grandpa" | "aunt" | "uncle" | "grownup" | "dog" | "cat" | "pet";

/**
 * What each button sets: the kind, and where the button says it, the pronouns, the relationship or
 * the animal. "Someone else" and "Another pet" leave those to be typed; Baby asks girl or boy.
 */
export const WHO: Record<Who, { label: string; kind: FamilyKind; pronouns?: "he" | "she"; relationship?: (typeof RELATIONSHIP_SUGGESTIONS)[number]; species?: (typeof PET_CHIPS)[number]; newborn?: true }> = {
  girl: { label: "Girl", kind: "child", pronouns: "she" },
  boy: { label: "Boy", kind: "child", pronouns: "he" },
  baby: { label: "Newborn baby", kind: "child", newborn: true },
  mom: { label: "Mom", kind: "grownup", pronouns: "she", relationship: "Mom" },
  dad: { label: "Dad", kind: "grownup", pronouns: "he", relationship: "Dad" },
  grandma: { label: "Grandma", kind: "grownup", pronouns: "she", relationship: "Grandma" },
  grandpa: { label: "Grandpa", kind: "grownup", pronouns: "he", relationship: "Grandpa" },
  aunt: { label: "Aunt", kind: "grownup", pronouns: "she", relationship: "Aunt" },
  uncle: { label: "Uncle", kind: "grownup", pronouns: "he", relationship: "Uncle" },
  grownup: { label: "Someone else", kind: "grownup" },
  dog: { label: "Dog", kind: "pet", species: "Dog" },
  cat: { label: "Cat", kind: "pet", species: "Cat" },
  pet: { label: "Another pet", kind: "pet" },
};

/** The buttons in their groups. Newborns and pets only while they are live (lib/features.ts). */
export function whoGroups(extras: boolean): Array<{ label: string; kind: FamilyKind; who: Who[] }> {
  return [
    { label: "A child", kind: "child", who: extras ? ["girl", "boy", "baby"] : ["girl", "boy"] },
    { label: "A grown-up", kind: "grownup", who: ["mom", "dad", "grandma", "grandpa", "aunt", "uncle", "grownup"] },
    ...(extras ? [{ label: "A pet", kind: "pet" as const, who: ["dog", "cat", "pet"] as Who[] }] : []),
  ];
}

/**
 * Where "Continue" goes afterwards: a path on this site, or "/" for anything else. It must start
 * with exactly one "/" ("//host" and "/\host" lead to another site) and hold only the characters
 * of an ordinary path and query, so it can never point somewhere else. Dot segments are resolved
 * first: "/..//host" would otherwise become "//host".
 */
export function safeReturnTo(v: unknown): string {
  if (typeof v !== "string" || v.length > 500) return "/";
  if (!/^\/(?![/\\])[A-Za-z0-9\-._~/?#&=%+:@!$'()*,;]*$/.test(v)) return "/";
  const base = "http://storystar.invalid";
  const u = new URL(v, base);
  return u.origin === base && !u.pathname.startsWith("//") ? v : "/";
}

/** One person saved by the page, and what happened to their photo. */
export interface FamilySaved {
  /** The row on the form this person came from. */
  key: string;
  id: string;
  name: string;
  kind: FamilyKind;
  /** A newborn baby: drawn from how they look, with no photo. */
  newborn?: boolean;
  /**
   * none: no photo was added. drawing: the photo passed its check (or, for a newborn, the
   * description was enough) and the drawing started. added: the photo passed but the drawing
   * didn't start (note says why). notStarted: a newborn whose drawing didn't start (note says
   * why). fix: the photo wasn't kept (note says what to fix). pending: the photo comes next, in
   * its own request (lib/children/family.ts keepFamilyPhoto), and the drawing after it.
   */
  photo: "none" | "drawing" | "added" | "notStarted" | "fix" | "pending";
  note?: string;
}

/** What went wrong in one row: errors by field name, and a message that belongs to no one field. */
export interface FamilyRowProblem {
  errors: Record<string, string>;
  message?: string;
}

export type FamilyState =
  | { ok: true; saved: FamilySaved[] }
  /** Nothing was saved. rows: problems by row key; consent: the permission box wasn't ticked. */
  | { ok: false; message: string; rows: Record<string, FamilyRowProblem>; consent?: string };
