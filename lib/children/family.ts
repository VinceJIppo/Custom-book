import { db } from "../db";
import { log } from "../log";
import { HOUSE_STYLE } from "../schemas/theme";
import { addPhoto, startCharacterSheet } from "../characters/service";
import { FAMILY_MAX_ROWS, type FamilyKind, type FamilyRowProblem, type FamilySaved, type FamilyState } from "../family";
import { insertChild, insertGrownUp, insertPet, validateChildInput, validateGrownUpInput, validatePetInput } from "./service";
import { isDogSpecies, type ChildProfileInput, type GrownUpInput, type PetInput } from "../schemas/child";
import { dogLookFromForm } from "./dogLook";
import { sentPhotoBytes } from "../images/sentPhoto";
import { answerWithin } from "../visitorWait";

/** A family photo whose check outlasted the wait (lib/visitorWait.ts): said after "the photo wasn't used:". */
export const FAMILY_PHOTO_LATE = "checking it is taking longer than usual. It may still be added, so open their page in a minute before you add it again.";

/** One row of the "Add family members" form. */
export interface FamilyRow {
  /** The form's own id for the row, so errors come back under the right row. */
  key: string;
  kind: FamilyKind;
  firstName?: string;
  relationship?: string;
  pronouns?: string;
  species?: string;
  /** A child's age, as typed (1 to 12). */
  age?: string;
  /** A child who is a newborn baby: no age and no photo, drawn from babyLook. */
  newborn?: boolean;
  /** A newborn's look, as the form's preset keys (lib/schemas/child.ts BabyLookSchema). */
  babyLook?: { hairAmount?: string; hairColor?: string; hairTexture?: string; eyeColor?: string; skinTone?: string; details?: string };
  /** A dog described instead of photographed: drawn from petLook, with no photo. */
  describe?: boolean;
  /** A described dog's look, as typed (lib/schemas/child.ts DogLookSchema). */
  petLook?: Record<string, string | undefined>;
  /** The row's one optional photo (shrunk in the browser). */
  photo?: File | null;
  /**
   * The row's photo comes next, in a request of its own (components/FamilyForm.tsx): one request
   * holding everyone's photo checks could run past what the site's front door waits for.
   */
  photoComing?: boolean;
}

export interface FamilyInput {
  rows: FamilyRow[];
  /** The permission box for children's and grown-ups' photos (pets and newborns need none). */
  consent: boolean;
}

/** Asked for when a child's or grown-up's photo comes without the permission box ticked. */
export const FAMILY_CONSENT = "Please tick the box to confirm you may upload these photos.";

const text = (fd: FormData, k: string) => {
  const s = String(fd.get(k) ?? "").trim();
  return s || undefined;
};

/** The form's rows: "row" lists each row's key, and each field is named field_key (firstName_3, photo_3...). */
export function familyFromForm(fd: FormData): FamilyInput {
  const keys = [...new Set(fd.getAll("row").map(String))].filter((k) => /^[A-Za-z0-9]{1,12}$/.test(k));
  const rows = keys.map((key): FamilyRow => {
    const photo = fd.get(`photo_${key}`);
    const sent = fd.get(`kind_${key}`);
    const kind: FamilyKind = sent === "pet" ? "pet" : sent === "child" ? "child" : "grownup";
    const newborn = kind === "child" && fd.get(`newborn_${key}`) === "on";
    // Only a dog can be described instead of photographed.
    const describe = kind === "pet" && fd.get(`describe_${key}`) === "on" && isDogSpecies(text(fd, `species_${key}`));
    return {
      key,
      kind,
      firstName: text(fd, `firstName_${key}`),
      relationship: text(fd, `relationship_${key}`),
      pronouns: text(fd, `pronouns_${key}`),
      species: text(fd, `species_${key}`),
      ...(kind === "child" ? { age: text(fd, `age_${key}`), newborn } : {}),
      ...(newborn
        ? {
            babyLook: {
              hairAmount: text(fd, `babyHair_${key}`),
              hairColor: text(fd, `babyHairColor_${key}`),
              hairTexture: text(fd, `babyHairTexture_${key}`),
              eyeColor: text(fd, `babyEyeColor_${key}`),
              skinTone: text(fd, `babySkinTone_${key}`),
              details: text(fd, `babyDetails_${key}`),
            },
          }
        : {}),
      ...(describe ? { describe: true, petLook: dogLookFromForm(fd, `_${key}`) } : {}),
      // A newborn is drawn from how they look: a photo sent anyway is dropped. A described dog keeps its photo.
      photo: !newborn && photo instanceof File && photo.size > 0 ? photo : null,
      ...(!newborn && !(photo instanceof File && photo.size > 0) && fd.get(`photoComing_${key}`) === "on" ? { photoComing: true } : {}),
    };
  });
  return { rows, consent: fd.get("consent") === "on" };
}

type Checked = { row: FamilyRow; grownUp?: GrownUpInput; pet?: PetInput; child?: ChildProfileInput };

/** Plain words for a field left empty (the shared checks word these for forms that never send them empty). */
const EMPTY: Record<string, string> = {
  firstName: "Add their name.",
  relationship: "Who are they to the children? For example Mom, Dad or Grandma.",
  pronouns: "Choose male or female.",
  species: "What kind of animal? For example dog or cat.",
  age: "Add their age, 1 to 12.",
};

export function rowProblem(row: FamilyRow, v: { errors: Record<string, string>; message?: string }): FamilyRowProblem {
  const errors = Object.fromEntries(Object.entries(v.errors).map(([k, m]) => [k, !row[k as keyof FamilyRow] && EMPTY[k] ? EMPTY[k] : m]));
  // A message about the whole row (a word check) shows when no one field is at fault.
  return { errors, message: Object.keys(errors).length ? undefined : v.message };
}

/** A needs-photo row: a child or a grown-up with a photo (a newborn never has one). */
const needsPermission = (r: FamilyRow) => (!!r.photo || !!r.photoComing) && (r.kind === "grownup" || (r.kind === "child" && !r.newborn));

/**
 * Saves several children, grown-ups and pets at once. Every row is checked first with the same checks as
 * one person's form (names, the protected-name and word checks): if any row is wrong, nothing is
 * saved and each row gets its own errors. Then every profile is created. Last, each photo goes
 * through the same photo check as a photo upload, one at a time, and a photo that passes starts
 * that person's drawing (with every limit the character page has: free allowance, daily cap,
 * one money decision at a time). Every photo is checked before any drawing starts, so one
 * person's drawing never uses up what the next photo check needs. A photo that fails never undoes
 * its profile.
 */
export async function saveFamily(userId: string, input: FamilyInput): Promise<FamilyState> {
  const { rows, consent } = input;
  if (rows.length === 0) return { ok: false, message: "Add at least one family member.", rows: {} };
  if (rows.length > FAMILY_MAX_ROWS) return { ok: false, message: `Add up to ${FAMILY_MAX_ROWS} family members at a time.`, rows: {} };

  const problems: Record<string, FamilyRowProblem> = {};
  const checked: Checked[] = [];
  for (const row of rows) {
    if (row.kind === "child") {
      // The family screen asks only the basics; favorites and the rest are added on the child's page.
      const v = await validateChildInput(
        { firstName: row.firstName, age: row.newborn ? 0 : row.age, pronouns: row.pronouns, newborn: !!row.newborn, babyLook: row.newborn ? row.babyLook : undefined, favorites: {}, friends: [] },
        userId,
      );
      if (v.ok) checked.push({ row, child: v.data });
      else problems[row.key] = rowProblem(row, v);
    } else if (row.kind === "pet") {
      const v = await validatePetInput({ firstName: row.firstName, species: row.species, describe: !!row.describe, petLook: row.describe ? row.petLook : undefined }, userId);
      if (v.ok) checked.push({ row, pet: v.data });
      else problems[row.key] = rowProblem(row, v);
    } else {
      const v = await validateGrownUpInput({ firstName: row.firstName, relationship: row.relationship, pronouns: row.pronouns }, userId);
      if (v.ok) checked.push({ row, grownUp: v.data });
      else problems[row.key] = rowProblem(row, v);
    }
  }
  const consentProblem = !consent && rows.some(needsPermission) ? FAMILY_CONSENT : undefined;
  if (Object.keys(problems).length || consentProblem) {
    return {
      ok: false,
      message: Object.keys(problems).length ? "Nothing was saved yet. Please fix the highlighted fields." : "Nothing was saved yet. Please tick the permission box for the photos.",
      rows: problems,
      consent: consentProblem,
    };
  }

  // Every profile, together: either all of them are saved or none.
  const created = await db.$transaction(checked.map((c) => (c.child ? insertChild(userId, c.child) : c.pet ? insertPet(userId, c.pet) : insertGrownUp(userId, c.grownUp!))));

  // Every photo is checked and kept first, then the drawings start: a drawing sets money aside as
  // soon as it starts, and that must never leave too little for the next person's photo check.
  const people = checked.map((c, i) => ({ c, id: created[i].id, name: created[i].firstName }));
  const photos = new Map<string, Pick<FamilySaved, "photo" | "note">>();
  for (const { c, id } of people) if (c.row.photo && !c.child?.newborn) photos.set(id, await keepPhoto(userId, id, c.row.photo, consent));
  const saved: FamilySaved[] = [];
  for (const { c, id, name } of people) {
    const base = { key: c.row.key, id, name, kind: c.row.kind, ...(c.child?.newborn ? { newborn: true } : {}) };
    // A photo coming in its own request: it is checked next, and the drawing starts after every photo
    // is checked (a described dog's too, so its drawing can use the photo), as below.
    if (c.row.photoComing && !c.child?.newborn) {
      saved.push({ ...base, photo: "pending" });
      continue;
    }
    // A newborn or a described dog needs no photo, so the drawing starts straight away (as on their own forms).
    // A described dog's photo was checked above (the gentler check): kept, it goes along; refused, the
    // drawing still starts from the description and the note says what to fix.
    if (c.child?.newborn || c.pet?.petLook) {
      const kept = photos.get(id);
      const drawn = await describedDrawing(userId, id);
      const photoNote = kept?.photo === "fix" ? `The photo wasn't used: ${kept.note ?? "please try another photo."}` : undefined;
      saved.push({ ...base, ...drawn, ...(photoNote ? { note: [drawn.note, photoNote].filter(Boolean).join(" ") } : {}) });
    }
    else if (!c.row.photo) saved.push({ ...base, photo: "none" });
    else {
      const kept = photos.get(id)!;
      saved.push({ ...base, ...(kept.photo === "added" ? await drawing(userId, id) : kept) });
    }
  }
  return { ok: true, saved };
}

/** A newborn's or a described dog's drawing, from how they look. Never throws: the profile is kept whatever happens. */
async function describedDrawing(userId: string, id: string): Promise<Pick<FamilySaved, "photo" | "note">> {
  try {
    const started = await startCharacterSheet(userId, id, { style: HOUSE_STYLE });
    return started.ok ? { photo: "drawing" } : { photo: "notStarted", note: started.message };
  } catch (err) {
    log.error("Starting a drawing from a description failed", { childId: id, err: String(err) });
    return { photo: "notStarted", note: "We couldn't start the drawing just now. Please try again in a few minutes." };
  }
}

/** One family member's photo, sent after the save in its own request: kept ("added") or not ("fix", with why). Never throws. */
export async function keepFamilyPhoto(userId: string, id: string, photo: File, consent: boolean): Promise<Pick<FamilySaved, "photo" | "note">> {
  // A paid check the parent waits for: answered within the limit, and a late one finishes on its own.
  return answerWithin("A family photo check", () => keepPhoto(userId, id, photo, consent), { photo: "fix", note: FAMILY_PHOTO_LATE });
}

/**
 * The drawings of the family members whose photos came in their own requests, started once every
 * photo is checked (as saveFamily does for photos sent with the save). kept: what each photo's check
 * said ("none" when it never arrived). A described dog is drawn either way, from its description,
 * with its photo when that was kept. Only this account's own people.
 */
export async function startFamilyDrawings(userId: string, people: Array<{ id: string; kept: "added" | "fix" | "none"; note?: string }>): Promise<Array<Pick<FamilySaved, "id" | "photo" | "note">>> {
  const profiles = await db.childProfile.findMany({ where: { userId, id: { in: people.map((p) => p.id) } }, select: { id: true, kind: true, petLook: true } });
  const out: Array<Pick<FamilySaved, "id" | "photo" | "note">> = [];
  for (const p of people) {
    const profile = profiles.find((x) => x.id === p.id);
    if (!profile) continue;
    if (profile.kind === "pet" && profile.petLook) {
      const drawn = await describedDrawing(userId, p.id);
      const photoNote = p.kept === "fix" ? `The photo wasn't used: ${p.note ?? "please try another photo."}` : undefined;
      out.push({ id: p.id, ...drawn, ...(photoNote ? { note: [drawn.note, photoNote].filter(Boolean).join(" ") } : {}) });
    } else if (p.kept === "added") out.push({ id: p.id, ...(await drawing(userId, p.id)) });
    else out.push({ id: p.id, photo: p.kept, ...(p.note ? { note: p.note } : {}) });
  }
  return out;
}

/** One person's photo through the photo upload's check: "added" when it was kept, else "fix" with why. Never throws. */
async function keepPhoto(userId: string, id: string, photo: File, consent: boolean): Promise<Pick<FamilySaved, "photo" | "note">> {
  try {
    const r = await addPhoto(userId, id, await sentPhotoBytes(photo), consent);
    return r.ok ? { photo: "added" } : { photo: "fix", note: r.problems[0] ?? r.message };
  } catch (err) {
    log.error("Family photo upload failed", { childId: id, err: String(err) });
    return { photo: "fix", note: "We couldn't save this photo just now. Please try again in a few minutes." };
  }
}

/** One person's drawing, from a photo already kept. Never throws: the photo stays for drawing later. */
async function drawing(userId: string, id: string): Promise<Pick<FamilySaved, "photo" | "note">> {
  try {
    const started = await startCharacterSheet(userId, id, { style: HOUSE_STYLE });
    return started.ok ? { photo: "drawing" } : { photo: "added", note: started.message };
  } catch (err) {
    log.error("Starting a family member's drawing failed", { childId: id, err: String(err) });
    return { photo: "added", note: "We couldn't start the drawing just now. Please try again in a few minutes." };
  }
}
