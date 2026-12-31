"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { unstable_isUnrecognizedActionError, unstable_rethrow, useRouter } from "next/navigation";
import { saveBibleAction, startSheetAction, uploadPhotosAction, type PhotoUploadState } from "@/app/actions";
import type { CharacterBible } from "@/lib/schemas/story";
import { bibleFieldsFor } from "@/lib/characters/bibleFields";
import { photoPermissionText } from "@/lib/family";
import { SHEET_NOTE_MAX } from "@/lib/characters/limits";
import { MAX_SEND_BYTES, photoAsText } from "@/lib/images/photoText";
import { PhotoDropZone } from "./PhotoDrop";
import { cropToJpeg, headAndShoulders, openPhoto, padBox, PhotoCropper, type Box } from "./PhotoCropper";

const input = "ss-input mt-1";

function submitKeeping(action: (fd: FormData) => void) {
  return (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => action(fd));
  };
}

/** A chosen photo, waiting to upload. box: the crop applied (null = whole photo). */
type Picked = ChosenPhoto & { id: number; box: Box | null };

/** A small JPEG preview of a photo (or of the part of it a crop keeps). */
export function thumbOf(bitmap: ImageBitmap, box: Box | null) {
  const b = box ?? { left: 0, top: 0, width: 1, height: 1 };
  const sw = b.width * bitmap.width;
  const sh = b.height * bitmap.height;
  const scale = 160 / Math.max(sw, sh);
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(sw * scale));
  c.height = Math.max(1, Math.round(sh * scale));
  c.getContext("2d")!.drawImage(bitmap, b.left * bitmap.width, b.top * bitmap.height, sw, sh, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.8);
}

/** A chosen photo: opened upright for a preview (bitmap is null when it can't be read here, even as a HEIC photo). */
export interface ChosenPhoto {
  file: File;
  bitmap: ImageBitmap | null;
  thumb: string | null;
}

/** Opens a chosen photo and makes its preview. */
export async function choosePhoto(file: File): Promise<ChosenPhoto> {
  const bitmap = await openPhoto(file);
  return { file, bitmap, thumb: bitmap ? thumbOf(bitmap, null) : null };
}

const WHOLE: Box = { left: 0, top: 0, width: 1, height: 1 };

/** The file to upload: cropped and shrunk to a JPEG in the browser when it can read the photo (HEIC too, components/PhotoCropper.tsx); otherwise the original, for the server to convert. */
export async function photoToSend(p: Pick<ChosenPhoto, "file" | "bitmap"> & { box?: Box | null }, name: string): Promise<File> {
  return p.bitmap ? cropToJpeg(p.bitmap, p.box ?? WHOLE, name) : p.file;
}

/** The most one upload may carry: a bigger one fails before the server can explain why. */
export const MAX_UPLOAD_BYTES = MAX_SEND_BYTES;

/** "12 MB" for the too-big notes. */
export const megabytes = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

/** A face box found in a cropped upload, moved back into the original photo's coordinates. */
function toOriginal(face: Box, applied: Box | null): Box {
  const a = applied ?? { left: 0, top: 0, width: 1, height: 1 };
  return { left: a.left + face.left * a.width, top: a.top + face.top * a.height, width: face.width * a.width, height: face.height * a.height };
}

/**
 * Choose photos, optionally crop each one, then upload. Photos are shrunk to
 * MAX_SIDE in the browser first. When the check finds several faces (or a tiny
 * one), the cropper opens around the main face so one click fixes it. A pet's
 * photos need no permission box, and the suggested crop is the whole animal.
 */
/** Said when an upload got no answer: the photos are back on the screen to send again. */
export const UPLOAD_DROPPED = "The upload didn't go through, maybe because the connection dropped. Your photos are still here: tap Upload to try again.";

/** Said when a later photo got no answer: the ones before it were saved, the rest are back on the screen. */
export const uploadDroppedPartway = (n: number) => `Photo ${n} didn't go through, maybe because the connection dropped. The photos before it were saved. The rest are still here: tap Upload to try again.`;

/** Said once photo checks are paused on our side partway through: the photos after it weren't sent and are back on the screen. */
export const UPLOAD_PAUSED_REST = "We didn't send your other photos. They're still here, so you can upload them later.";

/**
 * Sends photos one request each, in order, and puts the answers together. Each request waits only for
 * its own photo check (the site's front door gives up on a request after about 100 seconds, and two
 * or three checks in a row could take longer). The character is drawn once, after the last photo:
 * every request but the last says more are coming, and the last says whether an earlier one was saved.
 * failedAt is the photo (from 0) that got no answer, with the error, or null when all were answered.
 * Once photo checks are paused on our side (a result says unavailable), the photos after it aren't
 * sent (each would get the same answer until it's fixed): unsentFrom is the first of them (from 0),
 * so the form can put them back, else null.
 */
export async function uploadOneByOne(
  send: (fd: FormData) => Promise<PhotoUploadState>,
  form: { childId: string; consent: boolean; files: File[]; holdIfRefused?: boolean },
  onPhoto?: (index: number) => void,
): Promise<{ state: PhotoUploadState; failedAt: number | null; unsentFrom: number | null; error?: unknown }> {
  const state: PhotoUploadState = { results: [] };
  let saved = false;
  let refused = false;
  for (let i = 0; i < form.files.length; i++) {
    onPhoto?.(i);
    const fd = new FormData();
    fd.set("childId", form.childId);
    if (form.consent) fd.set("consent", "on");
    fd.append("photos", await photoAsText(form.files[i]));
    // The last request draws them, unless a photo was refused and the page asked to hold the drawing then.
    if (i < form.files.length - 1 || (form.holdIfRefused && refused)) fd.set("more", "on");
    if (form.holdIfRefused) fd.set("holdIfRefused", "on");
    if (saved) fd.set("savedBefore", "on");
    try {
      const r = await send(fd);
      state.results.push(...r.results);
      if (r.results.some((x) => x.unavailable)) {
        if (r.drawing) state.drawing = true;
        if (r.drawNote) state.drawNote = r.drawNote;
        return { state, failedAt: null, unsentFrom: i + 1 < form.files.length ? i + 1 : null };
      }
      saved ||= r.results.some((x) => x.ok);
      refused ||= r.results.some((x) => !x.ok);
      if (r.drawing) state.drawing = true;
      if (r.drawNote) state.drawNote = r.drawNote;
    } catch (error) {
      return { state, failedAt: i, unsentFrom: null, error };
    }
  }
  return { state, failedAt: null, unsentFrom: null };
}

export function PhotoUpload({
  childId,
  consentGiven,
  remaining,
  subject = "child",
  name,
  primary = true,
  onFamilyPage = false,
}: {
  childId: string;
  consentGiven: boolean;
  remaining: number;
  subject?: "child" | "grownup" | "pet";
  /** The pet's name, for the crop hints. */
  name?: string;
  /** False when the page already shows its main (persimmon) action. */
  primary?: boolean;
  /** On the family screen after a save: a drawing that starts shows up there (the page refreshes), not in a "step 2". */
  onFamilyPage?: boolean;
}) {
  const [picked, setPicked] = useState<Picked[]>([]);
  const router = useRouter();
  const [note, setNote] = useState<string | null>(null);
  // The photos on their way up, in order: any that get no answer come back here.
  const sending = useRef<Picked[]>([]);
  // Which photo is being checked now ("Checking photo 2 of 3...").
  const [checking, setChecking] = useState<{ n: number; of: number } | null>(null);
  const [state, action, pending] = useActionState(async (prev: PhotoUploadState | null, fd: FormData): Promise<PhotoUploadState | null> => {
    const files = fd.getAll("photos").filter((f): f is File => f instanceof File);
    const { state: done, failedAt, unsentFrom, error } = await uploadOneByOne(
      (one) => uploadPhotosAction(prev, one),
      // On the family page a refused photo holds the drawing: its card stays, with why and how to fix it.
      { childId: String(fd.get("childId") ?? ""), consent: fd.get("consent") === "on", files, holdIfRefused: onFamilyPage },
      (i) => setChecking({ n: i + 1, of: files.length }),
    );
    setChecking(null);
    const items = sending.current;
    sending.current = [];
    if (unsentFrom != null) {
      // Photo checks are paused on our side: the photos after the one that said so weren't sent. They go
      // back on the screen, with one note, instead of the same answer repeated for each.
      const back = items.slice(unsentFrom);
      setPicked((p) => [...back.filter((b) => !p.some((x) => x.id === b.id)), ...p]);
      setNote(UPLOAD_PAUSED_REST);
    }
    if (failedAt == null) return done;
    // Signed out (a redirect) and a page from before an update still go to Next.js and app/error.tsx.
    unstable_rethrow(error);
    if (unstable_isUnrecognizedActionError(error)) throw error;
    // A photo got no answer (a weak signal, or the server restarting): never the error page and never
    // lost photos. That one and the ones after it go back on the screen to send again.
    const back = items.slice(failedAt);
    setPicked((p) => [...back.filter((b) => !p.some((x) => x.id === b.id)), ...p]);
    setNote(failedAt === 0 ? UPLOAD_DROPPED : uploadDroppedPartway(failedAt + 1));
    return failedAt === 0 ? prev : done;
  }, null);
  // On the family screen the person's card becomes their drawing on its way: the page shows it now.
  useEffect(() => {
    if (onFamilyPage && state?.drawing) router.refresh();
  }, [onFamilyPage, state, router]);
  const [cropping, setCropping] = useState<{ id: number; initial: Box | null; reason?: string } | null>(null);
  const [consent, setConsent] = useState(consentGiven);
  // Uploaded photos by the name the server saw, so a "crop this" suggestion can reopen the original.
  const [sent, setSent] = useState<Record<string, Picked>>({});
  const nextId = useRef(1);
  const pet = subject === "pet";
  const who = pet ? (name ?? "your pet") : subject === "grownup" ? "this person" : (name ?? "the child");
  // Pets need no permission box (their check refuses any photo with a person in it).
  const needsConsent = !pet && !consentGiven;

  // Photos being opened: a HEIC one this browser can't show takes a few seconds to read.
  const [reading, setReading] = useState(0);
  const choose = async (files: FileList | File[] | null) => {
    setNote(null);
    const list = Array.from(files ?? []).slice(0, Math.max(0, remaining - picked.length));
    const out: Picked[] = [];
    setReading((n) => n + list.length);
    try {
      for (const file of list) out.push({ id: nextId.current++, ...(await choosePhoto(file)), box: null });
    } finally {
      setReading((n) => Math.max(0, n - list.length));
    }
    setPicked((p) => [...p, ...out]);
  };

  // "Choose photos" opens the photo picker even before this page's code runs (a slow phone
  // connection, or the first visit after an update). Photos chosen in that moment wait in the
  // file box: pick them up now instead of losing them.
  const fileRef = useRef<HTMLInputElement>(null);
  const consentRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // The permission box ticked in that moment stays ticked.
    if (consentRef.current?.checked) setConsent(true);
    const el = fileRef.current;
    if (!el?.files?.length) return;
    const files = Array.from(el.files);
    el.value = "";
    void choose(files);
    // Once, when the code starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const upload = async (items: Picked[]) => {
    if (!items.length) return;
    if (needsConsent && !consent) {
      setNote("Please tick the permission box first.");
      return;
    }
    const fd = new FormData();
    fd.set("childId", childId);
    if (consent) fd.set("consent", "on");
    const added: Record<string, Picked> = {};
    for (const it of items) {
      // Shrink (and crop) in the browser when we can; a photo it couldn't read at all goes as is.
      const f = await photoToSend(it, `${it.id}-${it.file.name}`);
      // Each goes in a request of its own (uploadOneByOne).
      if (f.size > MAX_UPLOAD_BYTES) {
        setNote(`${it.file.name} is ${megabytes(f.size)}, more than we can take (${megabytes(MAX_UPLOAD_BYTES)}). Please choose a smaller photo.`);
        return;
      }
      added[f.name] = it;
      fd.append("photos", f, f.name);
    }
    setNote(null);
    setSent((m) => ({ ...m, ...added }));
    sending.current = items;
    setPicked((p) => p.filter((x) => !items.includes(x)));
    startTransition(() => action(fd));
  };

  const full = <p className="body-s text-ink-muted">You have 3 photos, the most we use. Remove one to add another.</p>;
  // Full, with nothing from this visit to show: just say so. With results, they stay on screen below.
  if (remaining <= 0 && !state && !picked.length) return full;

  const current = cropping ? (picked.find((p) => p.id === cropping.id) ?? Object.values(sent).find((p) => p.id === cropping.id)) : null;
  if (current?.bitmap && cropping) {
    return (
      <PhotoCropper
        bitmap={current.bitmap}
        initial={cropping.initial}
        title={cropping.reason ?? `Crop to just ${who}`}
        hint={pet ? `Drag the box over ${who}, or drag a corner to resize it. Leave people out.` : `Drag the box over ${who}\u2019s face and shoulders, or drag a corner to resize it. Leave other people out.`}
        onCancel={() => setCropping(null)}
        primary={primary}
        onDone={(box) => {
          const updated = { ...current, box, thumb: thumbOf(current.bitmap!, box) };
          setCropping(null);
          // A suggested crop of an uploaded photo goes straight back up.
          if (!picked.some((p) => p.id === current.id)) void upload([updated]);
          else setPicked((p) => p.map((x) => (x.id === current.id ? updated : x)));
        }}
      />
    );
  }

  return (
    <div className="space-y-3" data-testid="photo-upload">
      {remaining <= 0 && full}
      {picked.length < remaining && (
        <PhotoDropZone onPhotos={(files) => void choose(files)} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3" testId="photo-drop">
          {/* The real file input is hidden; the label is the brand button that opens it. */}
          <label className={`ss-btn ${picked.length === 0 && primary ? "ss-btn--primary" : "ss-btn--secondary"} cursor-pointer focus-within:shadow-[0_0_0_3px_var(--paper),0_0_0_5px_var(--focus-ring)]`}>
            {picked.length ? "Add another photo" : "Choose photos"}
            <input
              ref={fileRef}
              type="file"
              name="photos"
              multiple
              accept="image/jpeg,image/png,image/heic,image/heif,.heic,.heif"
              className="sr-only"
              onChange={(e) => {
                void choose(e.currentTarget.files);
                e.currentTarget.value = "";
              }}
            />
          </label>
          <span className="body-s text-ink-muted">
            Up to {remaining} photo{remaining > 1 ? "s" : ""}, JPG, PNG or HEIC<span className="hidden pointer-fine:inline">. Or drag them here.</span>
          </span>
        </PhotoDropZone>
      )}
      {reading > 0 && (
        <p role="status" className="body-s text-ink-muted" data-testid="reading-photos">
          Opening {reading > 1 ? `${reading} photos` : "your photo"}...
        </p>
      )}
      {picked.length > 0 && (
        <ul className="flex flex-wrap gap-3">
          {picked.map((p) => (
            <li key={p.id} className="w-32 space-y-1 text-center text-sm">
              {p.thumb ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={p.thumb} alt="" className="mx-auto h-28 w-28 rounded-[var(--radius-sm)] object-cover ring-1 ring-line" />
              ) : (
                <div className="mx-auto flex h-28 w-28 items-center justify-center break-all rounded-[var(--radius-sm)] bg-paper-sunk p-2 text-xs ring-1 ring-line">{p.file.name}</div>
              )}
              <div className="flex justify-center gap-1">
                {p.bitmap ? (
                  <button type="button" className="ss-link min-h-11 px-1" onClick={() => setCropping({ id: p.id, initial: p.box })} data-testid="crop-photo">
                    {p.box ? "Re-crop" : "Crop"}
                  </button>
                ) : (
                  <span className="inline-flex min-h-11 items-center text-ink-muted" title="This browser can't show this photo type, so it can't be cropped here.">
                    No preview
                  </span>
                )}
                <button type="button" className="min-h-11 px-1 font-semibold text-ink-muted underline underline-offset-4" aria-label={`Remove ${p.file.name}`} onClick={() => setPicked((x) => x.filter((y) => y.id !== p.id))}>
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {needsConsent && (
        <label className="ss-option body-s">
          <input ref={consentRef} type="checkbox" name="consent" checked={consent} onChange={(e) => setConsent(e.currentTarget.checked)} className="ss-check mt-0.5 shrink-0" />
          <span>
            {/* The same words as the family screen's box for one person (lib/family.ts). */}
            {subject === "grownup" ? photoPermissionText(0, 1) : photoPermissionText(1, 0)}
          </span>
        </label>
      )}
      {(picked.length > 0 || pending) && (
        <button type="button" disabled={pending} className={primary ? "ss-btn ss-btn--primary" : "ss-btn ss-btn--secondary"} onClick={() => void upload(picked)}>
          {pending ? (checking && checking.of > 1 ? `Checking photo ${checking.n} of ${checking.of}...` : "Checking photos...") : `Upload ${picked.length} photo${picked.length > 1 ? "s" : ""}`}
        </button>
      )}
      {note && (
        <p role="alert" className="ss-note ss-note--warn">
          {note}
        </p>
      )}
      {state?.drawing && (
        <p role="status" className="ss-note ss-note--success" data-testid="drawing-started">
          Photos added. We&apos;re drawing the character now.
          {!onFamilyPage && (
            <>
              {" "}
              <a href="#draw" className="ss-link">
                Watch it in step 2
              </a>
              .
            </>
          )}
        </p>
      )}
      {state?.drawNote && (
        <p role="alert" className="ss-note ss-note--warn">
          {state.drawNote}
        </p>
      )}
      {state?.results.map((r, i) => {
        const original = sent[r.name];
        const canCrop = !r.ok && r.crop && original?.bitmap;
        return (
          <div key={i} role="status" className={`ss-note break-words ${r.ok ? "ss-note--success" : "ss-note--warn"}`}>
            <b>{original?.file.name ?? (r.name || "Photo")}:</b> {r.ok ? (r.message ?? "added.") : r.message}
            {r.problems && r.problems.length > 0 && (
              <ul className="mt-1 list-disc pl-5">
                {r.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
            {canCrop && (
              <button
                type="button"
                className="ss-btn ss-btn--secondary ss-btn--sm mt-2"
                data-testid="crop-suggested"
                onClick={() => {
                  const bmp = original.bitmap!;
                  // The check's box, moved back into the whole photo: a face (framed head and shoulders) or a whole pet (padded a little).
                  const found = toOriginal(r.crop!, original.box);
                  setCropping(
                    pet
                      ? { id: original.id, initial: padBox(found), reason: `We framed the animal. Adjust the box if it isn\u2019t ${who}, then upload.` }
                      : { id: original.id, initial: headAndShoulders(found, bmp.width / bmp.height), reason: `We framed the main face. Adjust the box if it isn\u2019t ${who}, then upload.` },
                  );
                }}
              >
                {pet ? `Crop to just ${who}` : "Crop to the main face"}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Draws a character (another try) in the house style. Every book uses this one style, so a character is made once. */
export function StartSheetForm({
  childId,
  style,
  options = 1,
  disabled,
  again,
  drawing = false,
  primary = !again && !disabled,
  outfitLabel = "Choose an outfit (optional)",
  outfitExample = "e.g. yellow raincoat and red boots",
  noteExample = "e.g. curlier hair, a rounder face, add freckles",
  blocked = "Add a photo first",
  fromDrawing,
}: {
  childId: string;
  style: string;
  /** Drawings per try (CHARACTER_SHEET_OPTIONS). */
  options?: number;
  disabled: boolean;
  again: boolean;
  /** A try is being drawn right now: the next one waits for it (the change box stays, to type ahead). */
  drawing?: boolean;
  /** The page's one persimmon button (by default only for a first drawing that can start). */
  primary?: boolean;
  /** The outfit box's title and example (a newborn's sleepsuit, a pet's collar). */
  outfitLabel?: string;
  outfitExample?: string;
  /** An example for the "What should change?" box. */
  noteExample?: string;
  /** What to do first while drawing can't start (no photo yet, or no description). */
  blocked?: string;
  /**
   * No photos are left, so the chosen character is drawn again from its own drawing: this explains it.
   * A change (or an outfit) is then needed, so the outfit box starts open.
   */
  fromDrawing?: string;
}) {
  const each = options > 1 ? `we draw ${options} options to choose from` : "we draw one character";
  const [state, action, pending] = useActionState(startSheetAction, null);
  // Once a try starts, its changes are done: the box empties so the next try doesn't repeat them.
  const noteRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (state && !state.message && noteRef.current) noteRef.current.value = "";
  }, [state]);
  return (
    <form onSubmit={submitKeeping(action)} className="space-y-3">
      <input type="hidden" name="childId" value={childId} />
      <input type="hidden" name="style" value={style} />
      {/* Drawing again: what should change. The latest drawing goes along, so only that changes. */}
      {again && !disabled && (
        <label className="block">
          <span className="label">What should change?</span>
          {!fromDrawing && <span className="body-s ml-2 text-ink-muted">optional</span>}
          <textarea
            ref={noteRef}
            name="note"
            maxLength={SHEET_NOTE_MAX}
            rows={2}
            placeholder={noteExample}
            className={input}
            data-testid="sheet-note"
          />
          <span className="body-s mt-1 block text-ink-muted" data-testid={fromDrawing ? "from-drawing" : undefined}>
            {fromDrawing ?? "We keep what's right in the latest drawing and change only this. Leave it empty for a fresh new try."}
          </span>
        </label>
      )}
      <details open={!!fromDrawing}>
        {/* Drawn from the chosen drawing, this box or the change box is needed, so neither is called optional. */}
        <summary className="ss-summary font-semibold">{fromDrawing ? outfitLabel.replace(/ \(optional\)$/, "") : outfitLabel}</summary>
        <input name="outfit" maxLength={160} placeholder={outfitExample} aria-label="Outfit" className={input} />
      </details>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="body-s text-ink-muted">
          {disabled ? `${blocked}, then ${each}.` : `${each.charAt(0).toUpperCase()}${each.slice(1)}.`}
        </p>
        <button
          disabled={pending || disabled || drawing}
          data-testid="start-sheet"
          className={primary && !disabled ? "ss-btn ss-btn--primary shrink-0" : "ss-btn ss-btn--secondary shrink-0"}
        >
          {pending ? "Starting..." : drawing ? "Drawing now..." : again ? "Draw again" : "Draw the character"}
        </button>
      </div>
      {state?.message && (
        <p role="alert" className="ss-note ss-note--error">
          {state.message}
        </p>
      )}
    </form>
  );
}

/** The button that uses a drawing. It is disabled while its form is sending, so one click sends one request. */
export function ApproveSheetButton({ label, testId, primary = false }: { label: string; testId: string; /** The page's one persimmon button (a single new drawing waiting to be used). */ primary?: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button disabled={pending} className={`ss-btn ${primary ? "ss-btn--primary" : "ss-btn--secondary"} ss-btn--sm ss-btn--block`} data-testid={testId}>
      {pending ? "Saving..." : label}
    </button>
  );
}

/** Rows a detail box opens with, so its whole text shows (browsers that size boxes to fit do it themselves). */
const rowsFor = (text: string) => Math.min(8, Math.max(2, Math.ceil(text.length / 42)));

/**
 * The character's details, each in a box that shows its whole text. Every box takes only as much as
 * is kept (lib/characters/bibleFields.ts), a counter shows near the limit, and a problem is named
 * under its box. After saving, the boxes show exactly what was saved.
 */
export function BibleForm({ childId, sheetId, bible, pet = false, newborn = false }: { childId: string; sheetId: string; bible: CharacterBible; pet?: boolean; newborn?: boolean }) {
  const [state, action, pending] = useActionState(saveBibleAction, null);
  const fields = bibleFieldsFor({ pet, newborn });
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.key, bible[f.key] ?? ""])));
  // A new answer from the server: show it (until the next change), and after a save show exactly what was kept.
  const [seen, setSeen] = useState(state);
  const [edited, setEdited] = useState(false);
  if (state !== seen) {
    setSeen(state);
    setEdited(false);
    const saved = state?.ok ? state.bible : undefined;
    if (saved) setValues((v) => Object.fromEntries(Object.keys(v).map((k) => [k, saved[k as keyof CharacterBible] ?? v[k]])));
  }
  const shown = edited ? null : state;
  return (
    <form onSubmit={submitKeeping(action)} className="grid gap-4 md:grid-cols-2" data-testid="bible-form">
      <input type="hidden" name="childId" value={childId} />
      <input type="hidden" name="sheetId" value={sheetId} />
      {(pet || newborn) && <input type="hidden" name="glasses" value="none" />}
      {fields.map((f) => {
        const value = values[f.key] ?? "";
        const problem = shown && !shown.ok && shown.field === f.key ? shown.message : null;
        const near = value.length >= f.max * 0.8;
        return (
          <label key={f.key} className={`block min-w-0 ${f.key === "otherDetails" ? "md:col-span-2" : ""}`}>
            <span className="label">{f.label}</span> {f.hint && <span className="body-s text-ink-muted">{f.hint}</span>}
            <textarea
              name={f.key}
              value={value}
              onChange={(e) => {
                const next = e.currentTarget.value;
                setValues((v) => ({ ...v, [f.key]: next }));
                setEdited(true);
              }}
              required={f.min > 0}
              minLength={f.min || undefined}
              maxLength={f.max}
              rows={rowsFor(value)}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? `bible-${f.key}-problem` : undefined}
              className={`${input} block w-full resize-y [field-sizing:content] min-h-[3.25rem]`}
              data-testid={`bible-${f.key}`}
            />
            {near && (
              <span className="body-s mt-1 block text-ink-muted" aria-live="polite">
                {value.length} of {f.max} characters
              </span>
            )}
            {problem && (
              <span id={`bible-${f.key}-problem`} role="alert" className="body-s mt-1 block text-persimmon">
                {problem}
              </span>
            )}
          </label>
        );
      })}
      <div className="flex flex-wrap items-center gap-3 md:col-span-2">
        <button disabled={pending} className="ss-btn ss-btn--secondary">
          {pending ? "Saving..." : "Save details"}
        </button>
        {shown?.message && !(shown.field && !shown.ok) && (
          <span role={shown.ok ? "status" : "alert"} className={`body-s ${shown.ok ? "text-ink" : "text-persimmon"}`}>
            {shown.message}
          </span>
        )}
      </div>
    </form>
  );
}
