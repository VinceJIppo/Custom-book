import { db } from "../db";
import { log } from "../log";
import { HOUSE_STYLE } from "../schemas/theme";
import { addPhoto, startCharacterSheet } from "../characters/service";
import { FAMILY_MAX_ROWS, type FamilyRowProblem, type FamilySaved, type FamilyState } from "../family";
import { insertGrownUp, insertPet, validateGrownUpInput, validatePetInput } from "./service";
import type { GrownUpInput, PetInput } from "../schemas/child";

/** One row of the "Add family members" form. */
export interface FamilyRow {
  /** The form's own id for the row, so errors come back under the right row. */
  key: string;
  kind: "grownup" | "pet";
  firstName?: string;
  relationship?: string;
  pronouns?: string;
  species?: string;
  /** The row's one optional photo (shrunk in the browser). */
  photo?: File | null;
}

export interface FamilyInput {
  rows: FamilyRow[];
  /** The permission box for grown-ups' photos (pets need none). */
  consent: boolean;
}

/** Asked for when a grown-up's photo comes without the permission box ticked (the photo upload's own wording). */
export const FAMILY_CONSENT = "Please confirm these are photos of you, or that this person has given you permission.";

const text = (fd: FormData, k: string) => {
  const s = String(fd.get(k) ?? "").trim();
  return s || undefined;
};

/** The form's rows: "row" lists each row's key, and each field is named field_key (firstName_3, photo_3...). */
export function familyFromForm(fd: FormData): FamilyInput {
  const keys = [...new Set(fd.getAll("row").map(String))].filter((k) => /^[A-Za-z0-9]{1,12}$/.test(k));
  const rows = keys.map((key): FamilyRow => {
    const photo = fd.get(`photo_${key}`);
    return {
      key,
      kind: fd.get(`kind_${key}`) === "pet" ? "pet" : "grownup",
      firstName: text(fd, `firstName_${key}`),
      relationship: text(fd, `relationship_${key}`),
      pronouns: text(fd, `pronouns_${key}`),
      species: text(fd, `species_${key}`),
      photo: photo instanceof File && photo.size > 0 ? photo : null,
    };
  });
  return { rows, consent: fd.get("consent") === "on" };
}

type Checked = { row: FamilyRow; grownUp?: GrownUpInput; pet?: PetInput };

/** Plain words for a field left empty (the shared checks word these for forms that never send them empty). */
const EMPTY: Record<string, string> = {
  firstName: "Add their name.",
  relationship: "Who are they to your children? For example Mom, Dad or Grandma.",
  pronouns: "Choose male or female.",
  species: "What kind of animal? For example dog or cat.",
};

function rowProblem(row: FamilyRow, v: { errors: Record<string, string>; message?: string }): FamilyRowProblem {
  const errors = Object.fromEntries(Object.entries(v.errors).map(([k, m]) => [k, !row[k as keyof FamilyRow] && EMPTY[k] ? EMPTY[k] : m]));
  // A message about the whole row (a word check) shows when no one field is at fault.
  return { errors, message: Object.keys(errors).length ? undefined : v.message };
}

/**
 * Saves several grown-ups and pets at once. Every row is checked first with the same checks as
 * one person's form (names, the protected-name and word checks): if any row is wrong, nothing is
 * saved and each row gets its own errors. Then every profile is created. Last, each photo goes
 * through the same photo check as a photo upload, one at a time, and a photo that passes starts
 * that person's drawing (with every limit the character page has: allowance, credits, daily cap,
 * one money decision at a time). A photo that fails never undoes its profile.
 */
export async function saveFamily(userId: string, input: FamilyInput): Promise<FamilyState> {
  const { rows, consent } = input;
  if (rows.length === 0) return { ok: false, message: "Add at least one family member.", rows: {} };
  if (rows.length > FAMILY_MAX_ROWS) return { ok: false, message: `Add up to ${FAMILY_MAX_ROWS} family members at a time.`, rows: {} };

  const problems: Record<string, FamilyRowProblem> = {};
  const checked: Checked[] = [];
  for (const row of rows) {
    if (row.kind === "pet") {
      const v = await validatePetInput({ firstName: row.firstName, species: row.species }, userId);
      if (v.ok) checked.push({ row, pet: v.data });
      else problems[row.key] = rowProblem(row, v);
    } else {
      const v = await validateGrownUpInput({ firstName: row.firstName, relationship: row.relationship, pronouns: row.pronouns }, userId);
      if (v.ok) checked.push({ row, grownUp: v.data });
      else problems[row.key] = rowProblem(row, v);
    }
  }
  const consentProblem = !consent && rows.some((r) => r.kind === "grownup" && r.photo) ? FAMILY_CONSENT : undefined;
  if (Object.keys(problems).length || consentProblem) {
    return {
      ok: false,
      message: Object.keys(problems).length ? "Nothing was saved yet. Please fix the highlighted fields." : "Nothing was saved yet. Please tick the permission box for the photos.",
      rows: problems,
      consent: consentProblem,
    };
  }

  // Every profile, together: either all of them are saved or none.
  const created = await db.$transaction(checked.map((c) => (c.pet ? insertPet(userId, c.pet) : insertGrownUp(userId, c.grownUp!))));

  const saved: FamilySaved[] = [];
  for (const [i, c] of checked.entries()) {
    const id = created[i].id;
    const base = { key: c.row.key, id, name: created[i].firstName, kind: c.row.kind };
    if (!c.row.photo) {
      saved.push({ ...base, photo: "none" });
      continue;
    }
    saved.push({ ...base, ...(await photoAndDrawing(userId, id, c.row.photo, consent)) });
  }
  return { ok: true, saved };
}

/** One person's photo: the photo upload's check, then the drawing. Never throws. */
async function photoAndDrawing(userId: string, id: string, photo: File, consent: boolean): Promise<Pick<FamilySaved, "photo" | "note">> {
  try {
    const r = await addPhoto(userId, id, Buffer.from(await photo.arrayBuffer()), consent);
    if (!r.ok) return { photo: "fix", note: r.problems[0] ?? r.message };
  } catch (err) {
    log.error("Family photo upload failed", { childId: id, err: String(err) });
    return { photo: "fix", note: "We couldn't save this photo just now. Please try again in a few minutes." };
  }
  try {
    const started = await startCharacterSheet(userId, id, { style: HOUSE_STYLE });
    return started.ok ? { photo: "drawing" } : { photo: "added", note: started.message };
  } catch (err) {
    log.error("Starting a family member's drawing failed", { childId: id, err: String(err) });
    return { photo: "added", note: "We couldn't start the drawing just now. Please try again in a few minutes." };
  }
}
