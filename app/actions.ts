"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { isAdminEmail } from "@/lib/admin";
import { errorMessage, log } from "@/lib/log";
import { createChild, deleteChildEverything, getChild, updateChild, type SaveResult } from "@/lib/children/service";
import { createAndStartBook, retryBook, type CreateBookResult } from "@/lib/books/service";
import { deleteBook } from "@/lib/books/deleteBook";
import { approveStory } from "@/lib/books/pictures";
import { retryPreview, startPreview } from "@/lib/books/preview";
import { ADMIN_ONLY, redrawWholeBook } from "@/lib/books/redraw";
import { switchToCurrentDrawing } from "@/lib/books/currentDrawing";
import { updateTitleAndCover } from "@/lib/books/cover";
import { rewritePageRange, rewriteWholeStory, undoRewrite } from "@/lib/books/review";
import { acceptFlagged, changeLayout, movePage, requestNewArt, requestNewCover, restoreVersion, reviseTextWithAI, updatePageText } from "@/lib/books/pages";
import { deleteCustomTheme, draftCustomTheme, duplicateTheme, saveCustomTheme, type SaveThemeResult } from "@/lib/customThemes";
import { errorsByRow, FILLED_FROM_FIELD, storyEditFrom } from "@/lib/storyEdit";
import { startExport, startBooklet, startValidation } from "@/lib/books/export";
import { HOUSE_STYLE, THEME_CAST_MAX, THEME_PALETTE_MAX } from "@/lib/schemas/theme";
import type { BibleKey, CharacterBible } from "@/lib/schemas/story";
import { addPhoto, approveSheetOption, hasHouseCharacter, deleteCharacterSheet, deletePhoto, saveBible, setDeleteOriginals, startCharacterSheet, type PhotoResult } from "@/lib/characters/service";
import { themeAdmin } from "@/lib/themeAdmin";
import { bookEditor, drawNext } from "@/lib/samples/editor";
import { sentPhotoBytes } from "@/lib/images/sentPhoto";
import { ACTION_LIMIT_MS, answerWithin, TAKING_LONGER } from "@/lib/visitorWait";

// Paid actions that wait on AI (a page rewrite, a photo check, a theme draft or save) answer within
// ACTION_LIMIT_MS (lib/visitorWait.ts): after that the parent is told it is taking longer and the
// work finishes on its own, saved and charged once.
const LATE = { ok: false as const, message: TAKING_LONGER };

export async function confirmAdultAction(formData: FormData) {
  if (formData.get("adult") !== "on") redirect("/welcome?error=1");
  const user = await getCurrentUser();
  await db.user.update({ where: { id: user.id }, data: { ageConfirmedAt: new Date() } });
  redirect("/");
}

const list = (v: FormDataEntryValue | null) =>
  String(v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
const opt = (v: FormDataEntryValue | null) => {
  const s = String(v ?? "").trim();
  return s ? s : undefined;
};

function childFromForm(fd: FormData) {
  const lesson = fd.get("lesson") === "__other" ? opt(fd.get("lessonOther")) : opt(fd.get("lesson"));
  // A newborn has no age field on the form: they're described instead of photographed.
  const newborn = fd.get("newborn") === "on";
  return {
    firstName: String(fd.get("firstName") ?? ""),
    nickname: opt(fd.get("nickname")),
    age: newborn ? 0 : fd.get("age"),
    newborn,
    babyLook: newborn
      ? {
          hairAmount: opt(fd.get("babyHair")),
          hairColor: opt(fd.get("babyHairColor")),
          hairTexture: opt(fd.get("babyHairTexture")),
          eyeColor: opt(fd.get("babyEyeColor")),
          skinTone: opt(fd.get("babySkinTone")),
          details: opt(fd.get("babyDetails")),
        }
      : undefined,
    pronouns: fd.get("pronouns"),
    favorites: {
      colors: list(fd.get("colors")),
      animals: list(fd.get("animals")),
      foods: list(fd.get("foods")),
      activities: list(fd.get("activities")),
    },
    petName: opt(fd.get("petName")),
    petType: opt(fd.get("petType")),
    friends: list(fd.get("friends")),
    lesson,
  };
}

export async function saveChildAction(_prev: SaveResult | null, fd: FormData): Promise<SaveResult> {
  const user = await getCurrentUser();
  const id = opt(fd.get("id"));
  const raw = childFromForm(fd);
  const res = id ? await updateChild(user.id, id, raw) : await createChild(user.id, raw);
  if (!res.ok) return res;
  revalidatePath("/");
  if (id) redirect(`/children/${res.id}/character`);
  // A new newborn needs no photo, so their drawing starts straight away (as a photo upload does).
  // The profile is kept whatever happens; a refusal (free drawings used up, daily cap) is shown on the next page.
  let drawNote: string | undefined;
  if (raw.newborn) {
    try {
      const started = await startCharacterSheet(user.id, res.id, { style: HOUSE_STYLE });
      if (!started.ok) drawNote = started.message;
    } catch (err) {
      log.error("Starting a newborn's drawing failed", { childId: res.id, err: String(err) });
      drawNote = "We couldn't start the drawing just now. Please try again in a few minutes.";
    }
  }
  // A new child goes straight on to their photos and character.
  redirect(`/children/${res.id}/character?new=1${drawNote ? `&drawNote=${encodeURIComponent(drawNote)}` : ""}`);
}

export async function deleteChildAction(fd: FormData) {
  const user = await getCurrentUser();
  const id = String(fd.get("id") ?? "");
  const child = await getChild(user.id, id);
  if (!child) redirect("/");
  if (String(fd.get("confirmName") ?? "").trim().toLowerCase() !== child.firstName.toLowerCase()) {
    redirect(`/children/${id}/character?deleteError=1`);
  }
  const gone = await deleteChildEverything(user.id, id);
  if (!gone.ok) redirect("reason" in gone ? `/children/${id}/character?deleteError=${gone.reason}` : "/");
  revalidatePath("/");
  redirect("/?deleted=1");
}

export async function createBookAction(_prev: CreateBookResult | null, fd: FormData): Promise<CreateBookResult> {
  const user = await getCurrentUser();
  const options = {
    length: fd.get("length"),
    readingLevel: fd.get("readingLevel"),
    style: fd.get("style"),
    voice: opt(fd.get("voice")),
    trimSize: fd.get("trimSize"),
    includePet: fd.get("includePet") === "on",
    includeFriend: fd.get("includeFriend") === "on",
    lesson: opt(fd.get("lesson")),
    dedication: opt(fd.get("dedication")),
    instructions: opt(fd.get("instructions")),
    cast: fd.getAll("cast").map((v) => String(v)).filter(Boolean).map((id) => ({ profileId: id, part: opt(fd.get(`part_${id}`)) })),
    spotlightId: opt(fd.get("spotlightId")),
    storyAbout: opt(fd.get("storyAbout")),
    // The boxes left empty are simply not asked for.
    dreams: fd.has("dream") ? fd.getAll("dream").map((v) => String(v).trim()).filter(Boolean) : undefined,
    pictureSpeed: opt(fd.get("pictureSpeed")),
    starterId: opt(fd.get("starterId")),
  };
  const res = await createAndStartBook(user.id, { childId: String(fd.get("childId") ?? ""), themeId: String(fd.get("themeId") ?? ""), options });
  if (!res.ok) return res;
  // Its cover and first pages before it is bought, when the form offered them (lib/books/preview.ts). The book
  // is saved whatever becomes of them, and its page says when they couldn't start.
  if (res.unpaid && fd.get("firstPages") === "1") {
    const started = await startPreview(user.id, res.bookId).catch((err) => {
      log.error("Couldn't start a book's first pages", { bookId: res.bookId, err: errorMessage(err) });
      return { ok: false as const };
    });
    redirect(`/books/${res.bookId}${started.ok ? "" : "?pages=later"}`);
  }
  // Bought before it is written: address, shipping and payment come next.
  redirect(res.unpaid ? `/books/${res.bookId}/order` : `/books/${res.bookId}`);
}

export type PreviewButtonState = { ok: boolean; message?: string };

/** "See first pages" and "Try again" on a book that isn't bought yet (lib/books/preview.ts). */
export async function previewAction(_prev: PreviewButtonState | null, fd: FormData): Promise<PreviewButtonState> {
  const user = await getCurrentUser();
  const bookId = String(fd.get("bookId") ?? "");
  const res = await (fd.get("again") === "1" ? retryPreview : startPreview)(user.id, bookId);
  if (res.ok) revalidatePath(`/books/${bookId}`);
  return res;
}

export async function retryBookAction(fd: FormData) {
  const user = await getCurrentUser();
  const id = String(fd.get("bookId") ?? "");
  const res = await retryBook(user.id, id);
  redirect(res.ok ? `/books/${id}` : `/books/${id}?error=${encodeURIComponent(res.message)}`);
}

export type DeleteBookState = { error: string };

/** "Delete this book": gone for good, then back to the bookshelf. When it can't be deleted, says why beside the button. */
export async function deleteBookAction(_prev: DeleteBookState | null, fd: FormData): Promise<DeleteBookState> {
  const user = await getCurrentUser();
  const id = String(fd.get("bookId") ?? "");
  const res = await deleteBook(user.id, id).catch((err: unknown) => {
    log.error("Deleting a book failed", { bookId: id, err: errorMessage(err) });
    return { ok: false as const, reason: "failed" as const, message: "Something went wrong, so this book wasn't deleted. Please try again." };
  });
  if (!res.ok && res.reason !== "not_found") {
    // An order placed since the page was drawn: it names the order now.
    if (res.reason === "open_order" || res.reason === "payment_went_through") revalidatePath(`/books/${id}`);
    return { error: res.message };
  }
  revalidatePath("/", "layout");
  // Not found: deleted in another tab, or (after signing in as someone else there) not this account's book.
  redirect(res.ok ? "/?deleted=book" : "/?deleted=missing");
}

/** The account a book's forms change it as: the parent's own, or for an admin a sample book's (lib/samples/editor.ts). */
async function editorOf(fd: FormData) {
  return bookEditor(await getCurrentUser(), String(fd.get("bookId") ?? ""));
}

/** The parent approved the story: start the pictures. */
export async function approveStoryAction(fd: FormData) {
  const user = await editorOf(fd);
  const id = String(fd.get("bookId") ?? "");
  const res = await approveStory(user.id, id, String(fd.get("pictureSpeed") ?? ""));
  redirect(res.ok ? user.home : `/books/${id}?error=${encodeURIComponent(res.message)}`);
}

/** Save one page's words while reviewing the story (stays on the review screen). */
export async function reviewTextAction(_prev: EditState | null, fd: FormData): Promise<EditState> {
  const user = await editorOf(fd);
  const res = await updatePageText(user.id, String(fd.get("pageId") ?? ""), String(fd.get("text") ?? ""));
  if (!res.ok) return { message: res.message };
  revalidatePath(`/books/${String(fd.get("bookId") ?? "")}`);
  return { ok: true, message: "Saved." };
}

/** Redraw the book's cover, with an optional note. */
export async function redrawCoverAction(_prev: EditState | null, fd: FormData): Promise<EditState> {
  const user = await editorOf(fd);
  const bookId = String(fd.get("bookId") ?? "");
  const res = await requestNewCover(user.id, bookId, String(fd.get("note") ?? ""));
  if (!res.ok) return { message: res.message };
  if (user.sample) await drawNext(user.id, bookId);
  redirect(user.home);
}

/** Switch a book to someone's current drawing, redrawing the pictures they are in (lib/books/currentDrawing.ts). */
export async function currentDrawingAction(_prev: EditState | null, fd: FormData): Promise<EditState> {
  const user = await getCurrentUser();
  const bookId = String(fd.get("bookId") ?? "");
  const res = await switchToCurrentDrawing(user.id, bookId, String(fd.get("personId") ?? ""));
  if (!res.ok) return { message: res.message };
  revalidatePath(`/books/${bookId}`);
  // The book's page shows the new pictures' progress (or, while the story is read, the story again).
  redirect(`/books/${bookId}`);
}

/** Admins only: plan and draw every picture of a finished book again (lib/books/redraw.ts). */
export async function redrawWholeBookAction(fd: FormData) {
  const me = await getCurrentUser();
  const bookId = String(fd.get("bookId") ?? "");
  const back = (message: string) => redirect(`/books/${bookId}/edit?redrawError=${encodeURIComponent(message)}`);
  if (!isAdminEmail(me.email)) back(ADMIN_ONLY);
  const user = await bookEditor(me, bookId);
  const res = await redrawWholeBook(user.id, bookId, Number(fd.get("seen") ?? NaN));
  if (!res.ok) back(res.message);
  // The book's page shows the pictures' progress.
  redirect(user.home);
}

export interface StoryChangeState {
  ok?: boolean;
  message?: string;
  undoTag?: string;
}

/** Rewrite the whole story, or a range of pages, from the parent's notes. */
export async function changeStoryAction(_prev: StoryChangeState | null, fd: FormData): Promise<StoryChangeState> {
  const user = await editorOf(fd);
  const bookId = String(fd.get("bookId") ?? "");
  const note = String(fd.get("instruction") ?? "");
  if (fd.get("scope") === "all") {
    const res = await rewriteWholeStory(user.id, bookId, note);
    if (!res.ok) return { message: res.message };
    redirect(user.home);
  }
  const res = await answerWithin("A pages rewrite", () => rewritePageRange(user.id, bookId, Number(fd.get("from")), Number(fd.get("to")), note), LATE);
  revalidatePath(`/books/${bookId}`);
  return res.ok ? { ok: true, message: res.message, undoTag: res.undoTag } : { message: res.message };
}

export async function undoStoryChangeAction(_prev: StoryChangeState | null, fd: FormData): Promise<StoryChangeState> {
  const user = await editorOf(fd);
  const bookId = String(fd.get("bookId") ?? "");
  const res = await undoRewrite(user.id, bookId, String(fd.get("undoTag") ?? ""));
  revalidatePath(`/books/${bookId}`);
  return { ok: res.ok, message: res.message };
}

/** Ask for a rewrite of one page while reviewing the story. */
export async function reviewReviseAction(_prev: EditState | null, fd: FormData): Promise<EditState> {
  const user = await editorOf(fd);
  const res = await answerWithin("A page rewrite", () => reviseTextWithAI(user.id, String(fd.get("pageId") ?? ""), String(fd.get("instruction") ?? "")), LATE);
  if (!res.ok) return { message: res.message };
  revalidatePath(`/books/${String(fd.get("bookId") ?? "")}`);
  return { ok: true, message: "Rewritten." };
}

// ---------------------------------------------------------------- Photos and characters


export interface PhotoUploadState {
  /** Set when the upload also started drawing the character. */
  drawing?: boolean;
  /** Why drawing didn't start on its own (for example, the free drawings are used up). */
  drawNote?: string;
  /** crop: suggested face box (fractions) when cropping would likely fix the photo. unavailable: photo checks are paused on our side (lib/ai/accountBlocked.ts): no point sending more now. */
  results: Array<{ name: string; ok: boolean; message?: string; problems?: string[]; crop?: { left: number; top: number; width: number; height: number }; unavailable?: true }>;
}

export async function uploadPhotosAction(_prev: PhotoUploadState | null, fd: FormData): Promise<PhotoUploadState> {
  const user = await getCurrentUser();
  const childId = String(fd.get("childId") ?? "");
  const consent = fd.get("consent") === "on";
  const files = fd.getAll("photos").filter((f): f is File => f instanceof File && f.size > 0);
  if (!files.length) return { results: [{ name: "", ok: false, message: "Choose at least one photo." }] };
  const results: PhotoUploadState["results"] = [];
  const admin = isAdminEmail(user.email);
  // The whole request answers within the limit; a check still running then finishes on its own.
  const deadline = Date.now() + ACTION_LIMIT_MS;
  for (const f of files.slice(0, 3)) {
    if (Date.now() >= deadline) {
      results.push({ name: f.name, ok: false, message: "There wasn't time to check this photo too. Please upload it again." });
      continue;
    }
    try {
      const bytes = await sentPhotoBytes(f);
      const r = await answerWithin("A photo check", () => addPhoto(user.id, childId, bytes, consent), { ...LATE, problems: [] } as PhotoResult, deadline - Date.now());
      const problems = [...(r.ok ? [] : r.problems), ...(!r.ok && admin && r.detail ? [`(Admin only) ${r.detail}`] : [])];
      results.push(r.ok ? { name: f.name, ok: true, ...(r.note ? { message: r.note } : {}) } : { name: f.name, ok: false, message: r.message, problems, crop: r.crop, ...(r.unavailable ? { unavailable: true as const } : {}) });
    } catch (err) {
      // Never send the parent to the error page over one photo: say what happened and keep the form.
      log.error("Photo upload failed", { childId, err: String(err) });
      results.push({ name: f.name, ok: false, message: "Something went wrong saving this photo. Please try again in a few minutes.", problems: admin ? [`(Admin only) ${String(err).slice(0, 300)}`] : [] });
    }
  }
  // The character is drawn as soon as there's a photo: no extra step. Photos sent one request each
  // (components/CharacterForms.tsx uploadOneByOne) wait for the last one, so the drawing sees them all.
  let drawing = false;
  let drawNote: string | undefined;
  const more = fd.get("more") === "on";
  const savedBefore = fd.get("savedBefore") === "on";
  // The family page holds the drawing when a photo is refused, so the parent can fix it first (or tap Draw).
  const hold = fd.get("holdIfRefused") === "on" && results.some((r) => !r.ok);
  if (!more && !hold && (results.some((r) => r.ok) || savedBefore) && !(await hasHouseCharacter(childId))) {
    const started = await startCharacterSheet(user.id, childId, { style: HOUSE_STYLE });
    drawing = started.ok;
    if (!started.ok) drawNote = started.message;
  }
  revalidatePath(`/children/${childId}/character`);
  // Photos added on the family screen after a save: it shows the drawing on its way.
  revalidatePath("/people/new");
  return { results, drawing, drawNote };
}

export async function deletePhotoAction(fd: FormData) {
  const user = await getCurrentUser();
  await deletePhoto(user.id, String(fd.get("photoId") ?? ""));
  revalidatePath(`/children/${String(fd.get("childId") ?? "")}/character`);
}

export async function setDeleteOriginalsAction(fd: FormData) {
  const user = await getCurrentUser();
  const childId = String(fd.get("childId") ?? "");
  await setDeleteOriginals(user.id, childId, fd.get("value") === "on");
  revalidatePath(`/children/${childId}/character`);
}

export async function startSheetAction(_prev: { message?: string } | null, fd: FormData): Promise<{ message?: string }> {
  const user = await getCurrentUser();
  const childId = String(fd.get("childId") ?? "");
  const res = await startCharacterSheet(user.id, childId, { style: String(fd.get("style") ?? ""), outfit: opt(fd.get("outfit")), note: opt(fd.get("note")) });
  if (!res.ok) return { message: res.message };
  revalidatePath(`/children/${childId}/character`);
  // Drawn again from the "Your new characters" page or the family screen: it shows the new try straight away.
  revalidatePath("/family/ready");
  revalidatePath("/people/new");
  return {};
}

export async function approveSheetAction(fd: FormData) {
  const user = await getCurrentUser();
  const childId = String(fd.get("childId") ?? "");
  const res = await approveSheetOption(user.id, String(fd.get("sheetId") ?? ""), Number(fd.get("index")));
  redirect(`/children/${childId}/character?${res.ok ? `approved=1&deleted=${res.deletedPhotos}` : `approveError=${encodeURIComponent(res.message)}`}`);
}

export interface SaveBibleState {
  ok?: boolean;
  message?: string;
  /** The detail the message is about, shown under that box. */
  field?: BibleKey;
  /** What was kept, so the boxes show exactly what's saved. */
  bible?: CharacterBible;
}

export async function saveBibleAction(_prev: SaveBibleState | null, fd: FormData): Promise<SaveBibleState> {
  const user = await getCurrentUser();
  const keys: BibleKey[] = ["hair", "eyes", "skinTone", "faceShape", "glasses", "freckles", "signatureOutfit", "otherDetails"];
  const res = await saveBible(user.id, String(fd.get("sheetId") ?? ""), Object.fromEntries(keys.map((k) => [k, String(fd.get(k) ?? "")])));
  if (!res.ok) return { message: res.message, field: res.field };
  revalidatePath(`/children/${String(fd.get("childId") ?? "")}/character`);
  return { ok: true, bible: res.bible, message: "Saved. Pictures drawn from now on use these details." };
}

// ---------------------------------------------------------------- Page editing


export interface EditState {
  ok?: boolean;
  message?: string;
}

function editPath(fd: FormData) {
  return `/books/${String(fd.get("bookId") ?? "")}/pages/${String(fd.get("pageId") ?? "")}`;
}

export async function updateTextAction(_prev: EditState | null, fd: FormData): Promise<EditState> {
  const user = await editorOf(fd);
  const res = await updatePageText(user.id, String(fd.get("pageId") ?? ""), String(fd.get("text") ?? ""));
  if (!res.ok) return { message: res.message };
  revalidatePath(editPath(fd));
  return { ok: true, message: "Text saved." };
}

export async function reviseTextAction(_prev: EditState | null, fd: FormData): Promise<EditState> {
  const user = await editorOf(fd);
  const res = await answerWithin("A page rewrite", () => reviseTextWithAI(user.id, String(fd.get("pageId") ?? ""), String(fd.get("instruction") ?? "")), LATE);
  if (!res.ok) return { message: res.message };
  revalidatePath(editPath(fd));
  return { ok: true, message: "Rewritten. Not quite right? Restore the previous version below." };
}

export async function artAction(_prev: EditState | null, fd: FormData): Promise<EditState> {
  const user = await editorOf(fd);
  const mode = fd.get("mode") === "edit" ? "edit" : "redraw";
  const res = await requestNewArt(user.id, String(fd.get("pageId") ?? ""), mode, opt(fd.get("note")));
  if (!res.ok) return { message: res.message };
  if (user.sample) await drawNext(user.id, String(fd.get("bookId") ?? ""));
  revalidatePath(editPath(fd));
  return { ok: true, message: mode === "edit" ? "Changing the picture..." : "Redrawing the picture..." };
}

export async function layoutAction(_prev: EditState | null, fd: FormData): Promise<EditState> {
  const user = await editorOf(fd);
  const res = await changeLayout(user.id, String(fd.get("pageId") ?? ""), String(fd.get("layout") ?? ""), String(fd.get("textZone") ?? "bottom"));
  if (!res.ok) return { message: res.message };
  revalidatePath(editPath(fd));
  return { ok: true, message: "Layout changed. If the picture is cropped awkwardly, redraw it for this layout." };
}

export interface CoverTextState {
  ok?: boolean;
  message?: string;
  field?: "title" | "coverLine" | "backBlurb";
  /** What was saved, as stored (a title gets its capital letter). */
  saved?: { title: string; coverLine: string; backBlurb: string };
}

/** The edit page's "Title and cover" form: the title, the line under it and the back cover words. */
export async function saveTitleAndCoverAction(_prev: CoverTextState | null, fd: FormData): Promise<CoverTextState> {
  const user = await editorOf(fd);
  const bookId = String(fd.get("bookId") ?? "");
  const res = await updateTitleAndCover(user.id, bookId, {
    title: String(fd.get("title") ?? ""),
    coverLine: String(fd.get("coverLine") ?? ""),
    backBlurb: String(fd.get("backBlurb") ?? ""),
  });
  if (!res.ok) return { ok: false, message: res.message, field: res.field };
  if (res.changed) {
    revalidatePath(`/books/${bookId}`);
    revalidatePath(`/books/${bookId}/edit`);
    revalidatePath("/");
  }
  return { ok: true, saved: res.saved, message: res.changed ? "Saved. The cover, the spine and the title page show the new words." : "Nothing changed." };
}

export async function movePageAction(fd: FormData) {
  const user = await editorOf(fd);
  await movePage(user.id, String(fd.get("pageId") ?? ""), fd.get("direction") === "up" ? "up" : "down");
  revalidatePath(`/books/${String(fd.get("bookId") ?? "")}/edit`);
}

export async function restoreVersionAction(fd: FormData) {
  const user = await editorOf(fd);
  await restoreVersion(user.id, String(fd.get("pageId") ?? ""), String(fd.get("versionId") ?? ""));
  revalidatePath(editPath(fd));
}

export async function acceptFlaggedAction(fd: FormData) {
  const user = await editorOf(fd);
  await acceptFlagged(user.id, String(fd.get("pageId") ?? ""));
  revalidatePath(editPath(fd));
}

// ---------------------------------------------------------------- Custom themes

export interface ThemeFormState {
  message?: string;
  errors?: Record<string, string>;
  ok?: boolean;
  /** The save worked: the theme as it is stored now, which the page's next save starts from. */
  filledFrom?: string;
  /** Refused because the theme isn't the one the form was filled from any more. */
  changed?: boolean;
}

export async function draftThemeAction(_prev: ThemeFormState | null, fd: FormData): Promise<ThemeFormState> {
  const user = await themeAdmin();
  const age = Number(fd.get("age"));
  const res = await answerWithin("A theme draft", () => draftCustomTheme(user.id, { description: String(fd.get("description") ?? ""), childAge: Number.isFinite(age) && age > 0 ? age : undefined }), LATE);
  if (!res.ok) return { message: res.message };
  redirect(`/themes/${res.themeId}?drafted=1`);
}

const lines = (v: FormDataEntryValue | null) =>
  String(v ?? "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

export async function saveThemeAction(_prev: ThemeFormState | null, fd: FormData): Promise<ThemeFormState> {
  const user = await themeAdmin();
  const themeId = String(fd.get("themeId") ?? "");
  const cast = Array.from({ length: THEME_CAST_MAX }, (_, i) => i)
    .map((i) => ({ name: String(fd.get(`cast${i}name`) ?? "").trim(), role: String(fd.get(`cast${i}role`) ?? "").trim(), look: String(fd.get(`cast${i}look`) ?? "").trim() }))
    .filter((c) => c.name || c.role || c.look);
  const fields = {
    name: String(fd.get("name") ?? "").trim(),
    genre: opt(fd.get("genre")),
    ageRange: [Number(fd.get("ageMin")), Number(fd.get("ageMax"))],
    pitch: String(fd.get("pitch") ?? "").trim(),
    setting: String(fd.get("setting") ?? "").trim(),
    supportingCast: cast,
    storyBeats: lines(fd.get("storyBeats")),
    powerIdeas: opt(fd.get("powerIdeas")),
    artDirection: {
      defaultStyle: String(fd.get("defaultStyle") ?? ""),
      // A color added but left as the copy it starts as (PaletteFields) is not a new color.
      palette: [...new Set(Array.from({ length: THEME_PALETTE_MAX }, (_, i) => String(fd.get(`palette${i}`) ?? "").toUpperCase()).filter(Boolean))],
      mood: String(fd.get("mood") ?? "").trim(),
    },
    contentRules: lines(fd.get("contentRules")),
  };
  // A form that doesn't say which theme it was filled from may be an old one, and is refused like one.
  const filledFrom = String(fd.get(FILLED_FROM_FIELD) ?? "");
  // A story's words take a few word checks, one after another.
  const res = await answerWithin<SaveThemeResult>("A theme save", () => saveCustomTheme(user.id, themeId, fields, storyEditFrom(fd), filledFrom), LATE);
  if (!res.ok) return { message: res.message, errors: res.errors && errorsByRow(res.errors, fd), changed: res.changed };
  revalidatePath("/themes");
  // The editor's own page too: its name and its "Things to know" follow what was saved.
  revalidatePath(`/themes/${res.themeId}`);
  return { ok: true, message: res.message, filledFrom: res.hash };
}

export async function duplicateThemeAction(fd: FormData) {
  const user = await themeAdmin();
  const res = await duplicateTheme(user.id, String(fd.get("themeId") ?? ""));
  redirect(res.ok ? `/themes/${res.themeId}` : "/themes?error=duplicate");
}

export async function deleteThemeAction(fd: FormData) {
  const user = await themeAdmin();
  const res = await deleteCustomTheme(user.id, String(fd.get("themeId") ?? ""));
  redirect(res.ok ? "/themes?deleted=1" : `/themes/${String(fd.get("themeId") ?? "")}?deleteError=1`);
}

// ---------------------------------------------------------------- Print files

export async function startExportAction(_prev: EditState | null, fd: FormData): Promise<EditState> {
  const user = await getCurrentUser();
  const bookId = String(fd.get("bookId") ?? "");
  const res = await startExport(user.id, bookId, String(fd.get("productId") ?? ""));
  if (!res.ok) return { message: res.message };
  revalidatePath(`/books/${bookId}/print`);
  return { ok: true, message: "Making print files..." };
}

export async function validateExportAction(fd: FormData) {
  const user = await getCurrentUser();
  const bookId = String(fd.get("bookId") ?? "");
  const res = await startValidation(user.id, String(fd.get("exportId") ?? ""));
  redirect(`/books/${bookId}/print${res.ok ? "" : `?error=${encodeURIComponent(res.message)}`}`);
}

/** Admins only (startBooklet checks): the print files as a stapled booklet for a print shop. */
export async function makeBookletAction(fd: FormData) {
  const user = await getCurrentUser();
  const bookId = String(fd.get("bookId") ?? "");
  const res = await startBooklet(user.id, String(fd.get("exportId") ?? ""));
  redirect(`/books/${bookId}/print${res.ok ? "" : `?error=${encodeURIComponent(res.message)}`}`);
}

export async function deleteCharacterAction(fd: FormData) {
  const user = await getCurrentUser();
  const childId = String(fd.get("childId") ?? "");
  const res = await deleteCharacterSheet(user.id, String(fd.get("sheetId") ?? ""));
  revalidatePath(`/children/${childId}/character`);
  redirect(`/children/${childId}/character?${res.ok ? "characterDeleted=1" : `characterError=${encodeURIComponent(res.message)}`}`);
}
