"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { unstable_isUnrecognizedActionError, unstable_rethrow, useRouter } from "next/navigation";
import { familyDrawingsAction, familyPhotoAction, saveFamilyAction } from "@/app/people/actions";
import { FAMILY_MAX_ROWS, photoPermissionText, RELATIONSHIP_SUGGESTIONS, WHO, whoGroups, type FamilyKind, type FamilySaved, type FamilyState, type Who } from "@/lib/family";
import { photoAsText } from "@/lib/images/photoText";
import { choosePhoto, MAX_UPLOAD_BYTES, megabytes, photoToSend, thumbOf, type ChosenPhoto } from "./CharacterForms";
import { PhotoCropper, type Box } from "./PhotoCropper";
import { PhotoDropZone, usePhotoDrop } from "./PhotoDrop";
import { BabyLookFields } from "./BabyLookFields";
import { DogLookFields } from "./DogLookFields";
import { isDogSpecies } from "@/lib/schemas/child";
import { useReady } from "./useReady";
import { Star } from "./brand/Star";

/** How long opening a photo may take before the row uses the file as it is (no preview), so it never sticks on "Reading photo...". */
const READ_LIMIT_MS = 15_000;
/** Photos per person, as on their own page (lib/characters/service.ts MAX_PHOTOS). */
const ROW_PHOTOS = 3;

/** One chosen photo in a row: id (for its buttons), the photo, and the part of it to keep. */
type RowPhoto = { id: number; photo: ChosenPhoto; box: Box | null };

type Kind = FamilyKind;
/** newborn: a child row ticked as a newborn baby (described, never photographed). describe: a dog described instead of photographed. */
/**
 * photos: up to ROW_PHOTOS chosen photos, each with the part of it to keep (box, null for the whole
 * photo), as on the photo upload. reading: how many chosen photos are still being opened (Save waits
 * for them, so a photo is never left out).
 */
/** who: the "Who is this?" button tapped (it sets the kind, and for most the pronouns and relationship or animal). changing: its buttons are open again. */
type Row = {
  key: string;
  kind: Kind;
  who: Who | null;
  changing?: boolean;
  /** A child's age, from its buttons. */
  age: number | null;
  photos: RowPhoto[];
  newborn: boolean;
  reading?: number;
  species?: string;
  describe?: boolean;
};

/** Said when Save is tapped before every row says who it is. */
const TAP_WHO = "Tap who each person is first: Girl, Boy, Mom, Dad and so on.";
/** Said when Save is tapped before every child's age is tapped. */
const TAP_AGE = "Tap each child's age first.";

/** The children's ages, one button each (a number pad on a phone is slower and hides the page). */
const AGES = Array.from({ length: 12 }, (_, i) => i + 1);

/** Said when the save got no answer: it may or may not have gone through, and the entries are still here. */
export const SAVE_UNSURE =
  "We couldn\u2019t hear back from StoryStar, so we can\u2019t tell whether this saved. Everything you entered is still here. Check the home page before you save again, so no one is added twice.";

/** Said for a person whose photo got no answer: it may or may not have been kept. */
export const PHOTO_UNSURE = "We couldn\u2019t hear back about this photo. If it isn\u2019t on their page, add it there.";
/** Said for a person whose drawing got no answer: it may or may not have started. */
export const DRAW_UNSURE = "We couldn\u2019t hear back about the drawing. If it hasn\u2019t started on their page, start it there.";

/** The photo being checked now, for the Save button ("Checking Papa's photo, 1 of 3..."). */
export type FamilyStep = { name: string; n: number; of: number } | null;

type FamilySteps = {
  save: (fd: FormData) => Promise<FamilyState>;
  photo: (fd: FormData) => Promise<Pick<FamilySaved, "photo" | "note">>;
  drawings: (people: Array<{ id: string; kept: "added" | "fix" | "none"; note?: string }>) => Promise<Array<Pick<FamilySaved, "id" | "photo" | "note">>>;
};

/**
 * Saves the family in steps, each its own request, so none waits for more than one photo check (the
 * site's front door gives up on a request after about 100 seconds): first everyone, with each photo
 * marked as coming next; then each photo, in turn; then the drawings, once every photo is checked
 * (so one person's drawing never uses up what the next photo check needs). A photo or the drawings
 * getting no answer is said on that person's line; the save itself getting none throws, as before.
 */
export async function saveFamilyInSteps(fd: FormData, steps: FamilySteps, onStep?: (step: FamilyStep) => void): Promise<FamilyState> {
  // Each person's photos (up to ROW_PHOTOS), sent after the save, one request each.
  const photos = new Map<string, File[]>();
  const first = new FormData();
  for (const [k, v] of fd.entries()) {
    if (k.startsWith("photo_") && v instanceof File && v.size > 0) {
      photos.set(k.slice(6), [...(photos.get(k.slice(6)) ?? []), v].slice(0, ROW_PHOTOS));
      first.set(`photoComing_${k.slice(6)}`, "on");
    } else first.append(k, v);
  }
  const res = await steps.save(first);
  if (!res.ok) return res;
  const waiting = res.saved.filter((s) => s.photo === "pending");
  if (!waiting.length) return res;
  const kept = new Map<string, { kept: "added" | "fix" | "none"; note?: string }>();
  const total = waiting.reduce((n, s) => n + (photos.get(s.key)?.length ?? 0), 0);
  let n = 0;
  for (const s of waiting) {
    const files = photos.get(s.key) ?? [];
    if (!files.length) {
      kept.set(s.id, { kept: "none" });
      continue;
    }
    // A person is "added" once any of their photos is kept; with none kept, the first reason is said.
    let added = false;
    let note: string | undefined;
    for (const file of files) {
      onStep?.({ name: s.name, n: ++n, of: total });
      const one = new FormData();
      one.set("childId", s.id);
      if (fd.get("consent") === "on") one.set("consent", "on");
      one.set("photo", await photoAsText(file));
      try {
        const r = await steps.photo(one);
        if (r.photo === "added") added = true;
        else note ??= r.note;
      } catch (e) {
        unstable_rethrow(e);
        if (unstable_isUnrecognizedActionError(e)) throw e;
        note ??= PHOTO_UNSURE;
      }
    }
    kept.set(s.id, added ? { kept: "added" } : { kept: "fix", ...(note ? { note } : {}) });
  }
  onStep?.(null);
  const people = waiting.map((s) => ({ id: s.id, ...kept.get(s.id)! }));
  let drawn: Array<Pick<FamilySaved, "id" | "photo" | "note">>;
  try {
    drawn = await steps.drawings(people);
  } catch (e) {
    unstable_rethrow(e);
    if (unstable_isUnrecognizedActionError(e)) throw e;
    drawn = people.map((p) => ({ id: p.id, photo: p.kept, note: p.kept === "added" ? DRAW_UNSURE : p.note }));
  }
  return {
    ok: true,
    saved: res.saved.map((s) => {
      if (s.photo !== "pending") return s;
      const d = drawn.find((x) => x.id === s.id);
      const k = kept.get(s.id);
      const out: FamilySaved = d ? { ...s, ...d } : { ...s, photo: k?.kept ?? "none", ...(k?.note ? { note: k.note } : {}) };
      if (!out.note) delete out.note;
      return out;
    }),
  };
}

/**
 * The save, with a failed request kept on this screen (the rows stay) instead of the error page.
 * A page opened before StoryStar was updated can never save; it goes to the error page, which says
 * so and offers to reload.
 */
async function save(prev: FamilyState | null, fd: FormData, onStep?: (step: FamilyStep) => void): Promise<FamilyState | null> {
  try {
    return await saveFamilyInSteps(fd, { save: (f) => saveFamilyAction(prev, f), photo: familyPhotoAction, drawings: familyDrawingsAction }, onStep);
  } catch (e) {
    unstable_rethrow(e);
    if (unstable_isUnrecognizedActionError(e)) throw e;
    return { ok: false, message: SAVE_UNSURE, rows: {} };
  } finally {
    onStep?.(null);
  }
}

/**
 * Return (or a phone's Go key) in a text box moves on to the next field instead of saving: on a
 * phone it would otherwise save the first person before the others were added. On a choice it does
 * nothing. Only Save saves.
 */
function nextFieldOnEnter(e: React.KeyboardEvent<HTMLFormElement>) {
  const t = e.target as HTMLElement;
  if (e.key !== "Enter" || !(t instanceof HTMLInputElement) || ["button", "submit", "file"].includes(t.type)) return;
  e.preventDefault();
  if (["checkbox", "radio"].includes(t.type)) return;
  const fields = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("input:not([type=hidden]):not([type=file]):not([disabled]), select, textarea"));
  const next = fields[fields.indexOf(t) + 1];
  if (next) next.focus();
  else t.blur();
}

const input = "ss-input mt-1";
const TICK_FIRST = "Please tick the permission box first.";
const quiet = "min-h-11 px-1 font-semibold text-ink-muted underline underline-offset-4";

function FieldError({ text }: { text?: string }) {
  return text ? <span className="body-s mt-1 block text-persimmon">{text}</span> : null;
}

/**
 * One line of the summary: what happened to this person when they were saved. It is a record of the
 * save, said in the past, so it never contradicts their card below it as their character moves on.
 */
export function SavedLine({ s }: { s: FamilySaved }) {
  const page = `/children/${s.id}/character`;
  const link = `Open ${s.name}’s page`;
  const text =
    s.photo === "drawing"
      ? `Started drawing ${s.name}.${s.note ? ` ${s.note}` : ""}`
      : s.photo === "notStarted"
        ? `${s.name}: saved, but the drawing didn’t start. ${s.note ?? ""}`
        : s.photo === "fix"
          ? `${s.name}: the photo wasn’t used: ${s.note ?? "please try another photo."}`
          : s.photo === "added"
            ? `${s.name}: photo added. ${s.note ?? ""}`
            : `${s.name}: saved with no photo.`;
  return (
    <li className="break-words" data-testid={`saved-${s.photo}`}>
      {text}{" "}
      <Link href={page} className="ss-link">
        {link}
      </Link>
    </li>
  );
}

/**
 * Children, grown-ups and pets on one screen: a row each, with an optional photo per row (a
 * newborn is described instead). Photos are shrunk in the browser (as the photo upload does).
 * After saving, the same screen says what happened to each person, and the main button becomes
 * Continue. Without `pets` (until pets and newborns are live, lib/features.ts) there is no Pet
 * choice and no newborn box.
 */
type FamilyFormProps = { firstKind: Kind; returnTo: string; pets: boolean; saved?: boolean };

/**
 * The form, started afresh when the page is opened again without a save (the menu's "Add family
 * members" after a save keeps this component mounted, since only the address changes). The move to
 * the saved view after a save keeps it, with its summary.
 */
export function FamilyForm(props: FamilyFormProps) {
  const saved = props.saved ?? false;
  const [round, setRound] = useState(0);
  const [wasSaved, setWasSaved] = useState(saved);
  if (wasSaved !== saved) {
    setWasSaved(saved);
    if (wasSaved && !saved) setRound((n) => n + 1);
  }
  return <FamilyFormRound key={round} {...props} />;
}

function FamilyFormRound({ firstKind, returnTo, pets, saved = false }: FamilyFormProps) {
  const [step, setStep] = useState<FamilyStep>(null);
  const [state, action, pending] = useActionState<FamilyState | null, FormData>((prev, fd) => save(prev, fd, setStep), null);
  const [rows, setRows] = useState<Row[]>([{ key: "1", kind: firstKind, who: null, age: null, photos: [], newborn: false }]);
  const router = useRouter();
  usePhotoDrop(() => {}, false);
  // Saved: the page takes everyone the rest of the way to their characters (components/FamilyCharacters.tsx),
  // below this form's summary (the form stays on the page, so the summary does too).
  useEffect(() => {
    if (!state?.ok || saved) return;
    const q = new URLSearchParams({ people: state.saved.map((s) => s.id).join(",") });
    if (returnTo !== "/") q.set("returnTo", returnTo);
    router.replace(`/people/new?${q.toString()}`, { scroll: false });
  }, [state, saved, returnTo, router]);
  // Rows Save found without a "Who is this?" answer.
  const [noWho, setNoWho] = useState<Set<string>>(new Set());
  // Children Save found without an age.
  const [noAge, setNoAge] = useState<Set<string>>(new Set());
  // After a who button opens or closes the list, focus goes to the list or the chosen button (never lost to the page).
  // Set just before the rows change; the effect after that render moves the focus.
  const focusTo = useRef<{ key: string; on: "list" | "chosen" } | null>(null);
  const setFocusTo = (f: { key: string; on: "list" | "chosen" }) => {
    focusTo.current = f;
  };
  useEffect(() => {
    const f = focusTo.current;
    if (!f) return;
    focusTo.current = null;
    const el =
      f.on === "list"
        ? (formRef.current?.querySelector<HTMLElement>(`[data-who-list="${f.key}"] button[aria-pressed="true"]`) ?? formRef.current?.querySelector<HTMLElement>(`[data-who-list="${f.key}"] button`))
        : formRef.current?.querySelector<HTMLElement>(`[data-who-chosen="${f.key}"]`);
    el?.focus();
  });
  // The photo being cropped (the cropper shows in its row, so nothing typed is lost).
  const [cropping, setCropping] = useState<{ key: string; id: number } | null>(null);
  const nextKey = useRef(2);
  const nextPhoto = useRef(1);
  // The permission box's words change with the photos on the page (lib/family.ts photoPermissionText):
  // a tick counts only for the words that were on screen when it was given.
  const [consentFor, setConsentFor] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const reading = rows.some((r) => (r.reading ?? 0) > 0);
  const busy = pending || preparing;
  const ready = useReady();
  const formRef = useRef<HTMLFormElement>(null);

  const update = (key: string, change: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...change } : r)));
  const updatePhoto = (key: string, id: number, change: Partial<RowPhoto>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, photos: r.photos.map((p) => (p.id === id ? { ...p, ...change } : p)) } : r)));
  // Chosen or dropped photos (as many as the row has room for): each opened for its preview and crop
  // (a HEIC photo this browser can't show is read by openPhoto). If one still can't be opened, or
  // takes too long, the file goes as it is, for the server to convert.
  const pickPhotos = (key: string, files: File[]) => {
    const row = rows.find((r) => r.key === key);
    const take = files.slice(0, Math.max(0, ROW_PHOTOS - (row?.photos.length ?? 0) - (row?.reading ?? 0)));
    if (!take.length) return;
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, reading: (r.reading ?? 0) + take.length } : r)));
    for (const file of take) {
      const asIs: ChosenPhoto = { file, bitmap: null, thumb: null };
      const late = new Promise<ChosenPhoto>((done) => setTimeout(() => done(asIs), READ_LIMIT_MS));
      void Promise.race([choosePhoto(file), late])
        .catch(() => asIs)
        .then((photo) => {
          const id = nextPhoto.current++;
          setRows((rs) => rs.map((r) => (r.key === key ? { ...r, reading: Math.max(0, (r.reading ?? 1) - 1), photos: [...r.photos, { id, photo, box: null }].slice(0, ROW_PHOTOS) } : r)));
        });
    }
  };

  // "Add a photo" opens the photo picker even before this screen's code runs. A photo chosen in
  // that moment waits in its file box: pick it up now instead of losing it.
  useEffect(() => {
    formRef.current?.querySelectorAll<HTMLInputElement>("input[type=file][data-row]").forEach((el) => {
      const files = Array.from(el.files ?? []);
      if (!files.length) return;
      el.value = "";
      pickPhotos(el.dataset.row!, files);
    });
    // Once, when the code starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (state?.ok) {
    // What happened to each person; their photos, drawings and characters come in below (the page's FamilyCharacters).
    return (
      <section className="ss-card ss-card--piped space-y-3" role="status" data-testid="family-summary">
        <h2 className="title">Family members saved</h2>
        <ul className="list-disc space-y-2 pl-5">
          {state.saved.map((s) => (
            <SavedLine key={s.id} s={s} />
          ))}
        </ul>
      </section>
    );
  }
  // The page was opened again after a save (a reload): just the characters, below.
  if (saved) return null;

  const problems = state && !state.ok ? state.rows : {};
  const add = () => {
    setRows((rs) => (rs.length >= FAMILY_MAX_ROWS ? rs : [...rs, { key: String(nextKey.current++), kind: "child", who: null, age: null, photos: [], newborn: false }]));
  };
  // One tap says who the row is; the name box comes next, so it opens for typing when it's empty.
  const chooseWho = (key: string, w: Who) => {
    const row = rows.find((x) => x.key === key);
    // The same button again just closes the list, keeping everything typed.
    if (row?.who === w) {
      update(key, { changing: false });
      setFocusTo({ key, on: "chosen" });
      return;
    }
    const set = WHO[w];
    // Dog and Cat name the animal; "Another pet" starts empty unless it already was one.
    const species = set.kind === "pet" ? (set.species ?? (row?.who === "pet" ? row.species : undefined)) : row?.species;
    update(key, { who: w, changing: false, kind: set.kind, newborn: !!set.newborn, species });
    const others = rows.filter((x) => x.key !== key);
    setNoWho((s) => {
      const n = new Set(s);
      n.delete(key);
      return n;
    });
    // Every row says who it is now: the reminder is done with.
    if (others.every((x) => x.who)) setNote((n) => (n === TAP_WHO ? null : n));
    const name = formRef.current?.querySelector<HTMLInputElement>(`input[name="firstName_${key}"]`);
    if (name && !name.value) name.focus();
    else setFocusTo({ key, on: "chosen" });
  };
  const openWho = (key: string) => {
    update(key, { changing: true });
    setFocusTo({ key, on: "list" });
  };
  // Photos of children (not newborns, who have none) and grown-ups need the permission box.
  const isNewborn = (r: Row) => r.kind === "child" && r.newborn;
  // A dog described instead of photographed (only offered once the species names a dog).
  const isDescribedDog = (r: Row) => pets && r.kind === "pet" && !!r.describe && isDogSpecies(r.species);
  // Only rows that say who they are count: an unanswered row's kind is just a guess.
  const childPhotos = rows.filter((r) => r.who && r.kind === "child" && !r.newborn && r.photos.length > 0).length;
  const grownUpPhotos = rows.filter((r) => r.who && r.kind === "grownup" && r.photos.length > 0).length;
  const grownUpPhoto = childPhotos + grownUpPhotos > 0;
  const permissionText = photoPermissionText(childPhotos, grownUpPhotos);
  const consent = grownUpPhoto && consentFor === permissionText;
  // The page was opened to add a pet or a child: that group comes first in the first row.
  const groupsFor = (i: number) => {
    const all = whoGroups(pets);
    const first = i === 0 ? all.findIndex((g) => g.kind === firstKind) : -1;
    return first > 0 ? [all[first], ...all.filter((_, j) => j !== first)] : all;
  };

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (reading) return;
    const fd = new FormData(e.currentTarget);
    const unsaid = rows.filter((r) => !r.who).map((r) => r.key);
    if (unsaid.length) {
      setNoWho(new Set(unsaid));
      setNote(TAP_WHO);
      return;
    }
    const ageless = rows.filter((r) => r.kind === "child" && !r.newborn && r.age === null).map((r) => r.key);
    if (ageless.length) {
      setNoAge(new Set(ageless));
      setNote(TAP_AGE);
      return;
    }
    if (grownUpPhoto && !consent) {
      setNote(TICK_FIRST);
      return;
    }
    setNote(null);
    setPreparing(true);
    try {
      // Each photo goes up in its own request after the save (saveFamilyInSteps), so only one photo at a time must fit.
      let biggest = 0;
      for (const r of rows) {
        if (isNewborn(r)) continue;
        for (const p of r.photos) {
          // Shrunk to a JPEG in the browser when it can read the photo (HEIC too); one it couldn't read goes as is.
          const f = await photoToSend({ ...p.photo, box: p.box }, `${r.key}-${p.id}-${p.photo.file.name}`);
          biggest = Math.max(biggest, f.size);
          fd.append(`photo_${r.key}`, f, f.name);
        }
      }
      if (biggest > MAX_UPLOAD_BYTES) {
        setNote(`One of these photos is ${megabytes(biggest)}, more than we can take (${megabytes(MAX_UPLOAD_BYTES)}). Remove it here, then add a smaller one on that person’s page once you’ve saved.`);
        return;
      }
    } catch {
      setNote("We couldn't read one of these photos. Remove it, or choose another photo.");
      return;
    } finally {
      setPreparing(false);
    }
    startTransition(() => action(fd));
  };

  return (
    <form ref={formRef} onSubmit={(e) => void submit(e)} onKeyDown={nextFieldOnEnter} className="space-y-5">
      <datalist id="family-relationships">
        {RELATIONSHIP_SUGGESTIONS.map((v) => (
          <option key={v} value={v} />
        ))}
      </datalist>

      {/* While saving, nothing here changes: the save sends the rows and photos as they were. */}
      <fieldset disabled={busy} className="min-w-0 space-y-5">
      {rows.map((r, i) => {
        const w = r.who ? WHO[r.who] : null;
        const pet = r.kind === "pet";
        const child = r.kind === "child";
        const newborn = isNewborn(r);
        const describedDog = isDescribedDog(r);
        // A newborn is drawn from words alone: no photo to add. A described dog can still have one.
        const noPhoto = newborn;
        const who = `Family member ${i + 1}`;
        const p = problems[r.key];
        const errors = p?.errors ?? {};
        return (
          <fieldset key={r.key} className="ss-card min-w-0 space-y-4" data-testid="family-row">
            <legend className="sr-only">Family member {i + 1}</legend>
            <input type="hidden" name="row" value={r.key} />
            {/* What the buttons say goes to the server as the row's fields. */}
            <input type="hidden" name={`kind_${r.key}`} value={r.kind} />
            {w?.pronouns && <input type="hidden" name={`pronouns_${r.key}`} value={w.pronouns} />}
            {w?.relationship && <input type="hidden" name={`relationship_${r.key}`} value={w.relationship} />}
            {w?.species && <input type="hidden" name={`species_${r.key}`} value={w.species} />}
            {newborn && <input type="hidden" name={`newborn_${r.key}`} value="on" />}
            {child && !newborn && r.age !== null && <input type="hidden" name={`age_${r.key}`} value={r.age} />}

            <div className="flex flex-wrap items-start justify-between gap-2">
              <span className="label" id={`who-${r.key}`}>
                Who is this?
              </span>
              {rows.length > 1 && (
                <button type="button" className={quiet} aria-label={`Remove family member ${i + 1}`} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>
                  Remove
                </button>
              )}
            </div>
            {w && !r.changing ? (
              // Chosen: only that button shows (the page stays short with several people), and it can be changed.
              <div className="flex flex-wrap items-center gap-3" role="group" aria-labelledby={`who-${r.key}`}>
                <button
                  type="button"
                  className="ss-chip"
                  aria-pressed="true"
                  aria-label={`${w.label} (chosen)`}
                  onClick={() => openWho(r.key)}
                  data-testid={`who-chosen-${i}`}
                  data-who-chosen={r.key}
                >
                  <Star />
                  {w.label}
                </button>
                <button type="button" className={quiet} onClick={() => openWho(r.key)} aria-label={`Change who family member ${i + 1} is`}>
                  Change
                </button>
              </div>
            ) : (
              <div className="space-y-3" role="group" aria-labelledby={`who-${r.key}`} data-testid={`who-${i}`} data-who-list={r.key}>
                {groupsFor(i).map((g) => (
                  <div key={g.label} className="space-y-2">
                    <p className="body-s text-ink-muted">{g.label}</p>
                    <div className="flex flex-wrap gap-2">
                      {g.who.map((id) => (
                        <button key={id} type="button" disabled={!ready} className="ss-chip" aria-pressed={r.who === id} onClick={() => chooseWho(r.key, id)}>
                          <Star />
                          {WHO[id].label}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
                {noWho.has(r.key) && <FieldError text="Tap who this is." />}
              </div>
            )}
            {p?.message && (
              <p className="ss-note ss-note--error" role="alert">
                {p.message}
              </p>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block min-w-0">
                <span className="label">Name</span>
                <input name={`firstName_${r.key}`} required maxLength={40} autoComplete="off" autoCapitalize="words" enterKeyHint="next" className={input} />
                <FieldError text={errors.firstName} />
              </label>
              {w?.kind === "pet" ? (
                <>
                  {/* "Another pet": what kind is typed. Dog and Cat say it with their button. */}
                  {!w.species && (
                    <label className="block min-w-0">
                      <span className="label">What kind of animal?</span>
                      <input
                        name={`species_${r.key}`}
                        required
                        minLength={2}
                        maxLength={40}
                        placeholder="Bunny, guinea pig, horse..."
                        autoComplete="off"
                        value={r.species ?? ""}
                        onChange={(e) => update(r.key, { species: e.currentTarget.value })}
                        className={input}
                      />
                      <FieldError text={errors.species} />
                    </label>
                  )}
                  {pets && isDogSpecies(r.species) && (
                    <label className="ss-option min-h-11 items-center justify-self-start sm:col-span-2">
                      <input type="checkbox" name={`describe_${r.key}`} checked={!!r.describe} onChange={(e) => update(r.key, { describe: e.currentTarget.checked })} className="ss-check" data-testid={`describe-dog-${i}`} />
                      <span>
                        Describe this dog in detail <span className="body-s text-ink-muted">no photo needed</span>
                      </span>
                    </label>
                  )}
                  {/* Once ticked, the fields stay on the page (hidden while the animal isn't a dog), so nothing typed is lost. */}
                  {pets && r.describe && (
                    <fieldset disabled={!describedDog} className={describedDog ? "grid gap-4 sm:col-span-2 sm:grid-cols-2" : "hidden"}>
                      <legend className="sr-only">{who}: how the dog looks</legend>
                      <p className="body-s text-ink-muted sm:col-span-2">We draw the dog from these. The more you tell us, the more it looks like your dog. Add a photo too if you have one: it doesn&apos;t need to be perfect.</p>
                      <DogLookFields name={(f) => `${f}_${r.key}`} label={who} errors={errors} />
                    </fieldset>
                  )}
                </>
              ) : child && w ? (
                newborn ? (
                  <>
                    <div className="min-w-0 sm:col-span-2">
                      <span className="label">Girl or boy</span>
                      <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label={`${who}: girl or boy`}>
                        {[
                          ["she", "Girl"],
                          ["he", "Boy"],
                        ].map(([v, l]) => (
                          <label key={v} className="ss-option min-h-11 items-center">
                            <input type="radio" name={`pronouns_${r.key}`} value={v} required className="ss-check" />
                            {l}
                          </label>
                        ))}
                      </div>
                      <FieldError text={errors.pronouns} />
                    </div>
                    <p className="body-s text-ink-muted sm:col-span-2">We draw the baby from these, so there&apos;s no photo to add.</p>
                    <BabyLookFields name={(f) => `${f}_${r.key}`} label={who} errors={errors} />
                  </>
                ) : (
                  <div className="min-w-0 sm:col-span-2">
                    <span className="label" id={`age-${r.key}`}>
                      Age
                    </span>
                    <div className="mt-2 grid max-w-sm grid-cols-6 gap-2" role="group" aria-labelledby={`age-${r.key}`}>
                      {AGES.map((a) => (
                        <button
                          key={a}
                          type="button"
                          disabled={!ready}
                          className="ss-chip justify-center px-0"
                          aria-pressed={r.age === a}
                          aria-label={`${a} year${a === 1 ? "" : "s"} old`}
                          onClick={() => {
                            update(r.key, { age: a });
                            setNoAge((s) => {
                              const n = new Set(s);
                              n.delete(r.key);
                              return n;
                            });
                            if (rows.every((x) => x.key === r.key || x.kind !== "child" || x.newborn || x.age !== null)) setNote((n) => (n === TAP_AGE ? null : n));
                          }}
                        >
                          {a}
                        </button>
                      ))}
                    </div>
                    <FieldError text={errors.age ?? (noAge.has(r.key) ? "Tap their age." : undefined)} />
                  </div>
                )
              ) : r.who === "grownup" ? (
                <>
                  {/* "Someone else": who they are and male or female, typed and picked. The other grown-up buttons say both. */}
                  <label key="relationship" className="block min-w-0">
                    <span className="label">Who are they to the children?</span>
                    <input name={`relationship_${r.key}`} list="family-relationships" required minLength={2} maxLength={40} placeholder="Big brother, Nana, Godmother..." autoComplete="off" className={input} />
                    <FieldError text={errors.relationship} />
                  </label>
                  <div className="min-w-0 sm:col-span-2">
                    <span className="label">Male or female</span>
                    <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label={`Family member ${i + 1}: male or female`}>
                      {[
                        ["he", "Male"],
                        ["she", "Female"],
                      ].map(([v, l]) => (
                        <label key={v} className="ss-option min-h-11 items-center">
                          <input type="radio" name={`pronouns_${r.key}`} value={v} required className="ss-check" />
                          {l}
                        </label>
                      ))}
                    </div>
                    <FieldError text={errors.pronouns} />
                  </div>
                </>
              ) : (
                // A button that sets everything else: any error about those fields shows here.
                <FieldError text={errors.relationship ?? errors.pronouns ?? errors.age} />
              )}
            </div>
            {(() => {
              if (noPhoto) return null;
              const croppingThis = cropping?.key === r.key ? r.photos.find((p) => p.id === cropping.id) : undefined;
              if (croppingThis?.photo.bitmap)
                return (
                  <PhotoCropper
                    bitmap={croppingThis.photo.bitmap}
                    initial={croppingThis.box}
                    title={`Crop to just this ${!w ? "one" : pet ? "pet" : child ? "child" : "person"}`}
                    hint={
                      !w
                        ? "Drag the box over just this one, or drag a corner to resize it. Leave everyone else out."
                        : pet
                          ? "Drag the box over your pet, or drag a corner to resize it. Leave people out."
                          : `Drag the box over ${child ? "the child" : "this person"}\u2019s face and shoulders, or drag a corner to resize it. Leave other people out.`
                    }
                    // The page's one persimmon button stays "Save family members".
                    primary={false}
                    onCancel={() => setCropping(null)}
                    onDone={(box) => {
                      const photo = croppingThis.photo;
                      updatePhoto(r.key, croppingThis.id, { box, photo: { ...photo, thumb: thumbOf(photo.bitmap!, box) } });
                      setCropping(null);
                    }}
                  />
                );
              const room = ROW_PHOTOS - r.photos.length - (r.reading ?? 0);
              return (
                <PhotoDropZone onPhotos={(files) => pickPhotos(r.key, files)} enabled={room > 0} className="space-y-3 p-2" testId={`photo-drop-${i}`}>
                  {r.photos.length > 0 && (
                    <ul className="flex flex-wrap gap-4">
                      {r.photos.map((p, j) => (
                        <li key={p.id} className="flex min-w-0 flex-col items-start gap-1">
                          {p.photo.thumb ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={p.photo.thumb} alt={`Photo ${j + 1} for family member ${i + 1}`} className="h-20 w-20 rounded-[var(--radius-sm)] object-cover ring-1 ring-line" />
                          ) : (
                            <span className="flex h-20 w-20 items-center justify-center break-all rounded-[var(--radius-sm)] bg-paper-sunk p-2 text-xs ring-1 ring-line">{p.photo.file.name}</span>
                          )}
                          <div className="flex flex-wrap items-center gap-x-3">
                            {p.photo.bitmap ? (
                              <button
                                type="button"
                                className={quiet}
                                onClick={() => setCropping({ key: r.key, id: p.id })}
                                aria-label={`${p.box ? "Re-crop" : "Crop"} photo ${j + 1} of family member ${i + 1}`}
                                data-testid={j === 0 ? `crop-${i}` : `crop-${i}-${j}`}
                              >
                                {p.box ? "Re-crop" : "Crop"}
                              </button>
                            ) : (
                              <span className="body-s text-ink-muted" title="This browser can't show this photo type, so it can't be cropped here.">
                                No preview
                              </span>
                            )}
                            <button
                              type="button"
                              className={quiet}
                              aria-label={r.photos.length > 1 ? `Remove photo ${j + 1}` : "Remove photo"}
                              onClick={() => {
                                // A full-size photo holds a lot of a phone's memory: let it go at once.
                                p.photo.bitmap?.close();
                                setRows((rs) => rs.map((x) => (x.key === r.key ? { ...x, photos: x.photos.filter((y) => y.id !== p.id) } : x)));
                              }}
                            >
                              Remove
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                  {room > 0 || (r.reading ?? 0) > 0 ? (
                    <div className="flex flex-wrap items-center gap-3">
                      {room > 0 && (
                        // The real file input is hidden; the label is the button that opens it.
                        <label className="ss-btn ss-btn--secondary ss-btn--sm cursor-pointer focus-within:shadow-[0_0_0_3px_var(--paper),0_0_0_5px_var(--focus-ring)]">
                          {r.photos.length ? "Add another photo" : "Add photos"}
                          <input
                            type="file"
                            multiple
                            accept="image/jpeg,image/png,image/heic,image/heif,.heic,.heif"
                            className="sr-only"
                            aria-label={`Add photos of family member ${i + 1}`}
                            data-testid={`photo-${i}`}
                            data-row={r.key}
                            onChange={(e) => {
                              const files = Array.from(e.currentTarget.files ?? []);
                              e.currentTarget.value = "";
                              if (files.length) pickPhotos(r.key, files);
                            }}
                          />
                        </label>
                      )}
                      <span className="body-s min-w-0 text-ink-muted" role={(r.reading ?? 0) > 0 ? "status" : undefined}>
                        {(r.reading ?? 0) > 0
                          ? "Reading photo..."
                          : r.photos.length
                            ? `Up to ${ROW_PHOTOS} photos. More angles help the drawing look like them.`
                            : !r.who
                              ? `Optional, up to ${ROW_PHOTOS}. Just this one ${pets ? "person or pet" : "person"}, facing the camera. JPG, PNG or HEIC`
                              : describedDog
                                ? `Optional, up to ${ROW_PHOTOS}. Any photo of your dog helps, even a blurry one. No people. JPG, PNG or HEIC`
                                : pet
                                  ? `Optional, up to ${ROW_PHOTOS}. Just your pet, with no people. JPG, PNG or HEIC`
                                  : child
                                    ? `Optional, up to ${ROW_PHOTOS}. Just this child, facing the camera. JPG, PNG or HEIC`
                                    : `Optional, up to ${ROW_PHOTOS}. Just this person, facing the camera. JPG, PNG or HEIC`}
                        {(r.reading ?? 0) === 0 && <span className="hidden pointer-fine:inline">. Or drag them here.</span>}
                      </span>
                    </div>
                  ) : (
                    <p className="body-s text-ink-muted">That&apos;s {ROW_PHOTOS} photos, the most we use.</p>
                  )}
                </PhotoDropZone>
              );
            })()}
          </fieldset>
        );
      })}

      {rows.length < FAMILY_MAX_ROWS ? (
        <button type="button" disabled={!ready} className="ss-btn ss-btn--secondary ss-btn--sm" onClick={add} data-testid="add-someone">
          + Add someone else
        </button>
      ) : (
        <p className="body-s text-ink-muted">That&apos;s {FAMILY_MAX_ROWS}, the most at once. Save these, then add more.</p>
      )}

      {grownUpPhoto && (
        <div>
          <label className="ss-option body-s">
            <input
              type="checkbox"
              name="consent"
              checked={consent}
              onChange={(e) => {
                setConsentFor(e.currentTarget.checked ? permissionText : null);
                // The "tick the box first" note is done with once the box is ticked.
                if (e.currentTarget.checked) setNote((n) => (n === TICK_FIRST ? null : n));
              }}
              className="ss-check mt-0.5 shrink-0"
            />
            <span>{permissionText}</span>
          </label>
          {state && !state.ok && <FieldError text={state.consent} />}
        </div>
      )}
      </fieldset>

      {/* Next to the button, so a phone shows what went wrong without scrolling back up. */}
      {state && !state.ok && (
        <p className="ss-note ss-note--error" role="alert">
          {state.message}
        </p>
      )}
      {note && (
        <p className="ss-note ss-note--warn" role="alert">
          {note}
        </p>
      )}

      {/* Until the code runs, Save waits: sent without it, the names would go into the web address. */}
      <button disabled={!ready || busy || reading} className="ss-btn ss-btn--primary" data-testid="save-family">
        {busy ? (step ? `Checking ${step.name}\u2019s photo, ${step.n} of ${step.of}...` : "Saving and checking photos...") : reading ? "Reading photos..." : "Save family members"}
      </button>
    </form>
  );
}
