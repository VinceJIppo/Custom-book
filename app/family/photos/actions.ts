"use server";

/**
 * The server actions of "Add your family from photos" (lib/familyPhotos/service.ts), open to every
 * signed-in parent. Each one reads the parent itself, as the "Add family members" actions do
 * (app/people/actions.ts): getCurrentUser sends a visitor who isn't signed in to sign in and an account
 * waiting for approval to /pending, so calling an action directly gets no further than the page would.
 * The limits are the service's (admins are never limited; everyone else is).
 * The paid ones (a crop's photo check, and Make with its word checks) answer within the time a
 * visitor can wait (lib/visitorWait.ts), as the other paid actions do.
 */
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { MAX_PHOTO_BYTES } from "@/lib/images/process";
import { sentPhotoBytes } from "@/lib/images/sentPhoto";
import type { FamilyState } from "@/lib/family";
import { answerWithin, TAKING_LONGER } from "@/lib/visitorWait";
import { RUN_ID, type CheckCropResult, type CheckPlan, type FamilyDraft, type MakeInput, type SaveDraftResult, type StartRunResult } from "@/lib/familyPhotos/contract";
import {
  BAD_INPUT,
  NOT_OPEN,
  RUN_GONE,
  checkFamilyCrop,
  closeFamilyRun,
  deleteFamilyRun,
  dropFamilyCrop,
  familyCropUrls,
  familyPhotoPlan,
  makeFamilyFromPhotos,
  resumeFamilyRun,
  saveFamilyDraft,
  startFamilyPhotoRun,
  type PickUpResult,
} from "@/lib/familyPhotos/service";

const UNREADABLE = "We couldn't read that file as a photo. Please try a JPG, PNG or HEIC.";

/** The signed-in parent (getCurrentUser redirects anyone else), or null when there is none. */
async function parent() {
  return (await getCurrentUser()) ?? null;
}

const runIdOk = (runId: unknown): runId is string => typeof runId === "string" && RUN_ID.test(runId);

/** Ticking the permission box: records it and opens a run. */
export async function startRunAction(version: string): Promise<StartRunResult> {
  const user = await parent();
  if (!user) return { ok: false, message: NOT_OPEN };
  return startFamilyPhotoRun(user.id, String(version));
}

/** Photo checks left this hour, and the free drawings left. */
export async function planAction(): Promise<CheckPlan> {
  const user = await parent();
  if (!user) return { checksLeft: 0, nextCheckAt: null, drawingsCovered: null };
  return familyPhotoPlan(user.id);
}

/** One tapped face's photo check (fields runId, subject and photo). */
export async function checkCropAction(fd: FormData): Promise<CheckCropResult> {
  const user = await parent();
  if (!user) return { ok: false, reason: "run", message: NOT_OPEN, problems: [], plan: null };
  const runId = fd.get("runId");
  const subject = fd.get("subject");
  const photo = fd.get("photo");
  if (subject !== "child" && subject !== "grownup" && subject !== "pet") return { ok: false, reason: "failed", message: BAD_INPUT, problems: [], plan: null };
  if (!(photo instanceof File) || photo.size <= 0) return { ok: false, reason: "unreadable", message: UNREADABLE, problems: [], plan: null };
  if (!runIdOk(runId)) return { ok: false, reason: "run", message: RUN_GONE, problems: [], plan: null };
  const bytes = await sentPhotoBytes(photo);
  if (bytes.length > MAX_PHOTO_BYTES) return { ok: false, reason: "unreadable", message: UNREADABLE, problems: [], plan: null };
  // "failed", not "busy": the page's check queue sends a busy one again by itself, which would start a second paid check.
  return answerWithin("A family photo crop check", () => checkFamilyCrop(user.id, runId, subject, bytes), { ok: false, reason: "failed", message: TAKING_LONGER, problems: [], plan: null });
}

/** A checked crop that left its card. */
export async function dropCropAction(runId: string, cropId: string): Promise<{ ok: true }> {
  const user = await parent();
  if (user && runIdOk(runId)) await dropFamilyCrop(user.id, runId, String(cropId));
  return { ok: true };
}

export async function saveDraftAction(runId: string, draft: FamilyDraft): Promise<SaveDraftResult> {
  const user = await parent();
  if (!user) return { ok: false, message: NOT_OPEN, gone: true };
  if (!runIdOk(runId)) return { ok: false, message: RUN_GONE, gone: true };
  return saveFamilyDraft(user.id, runId, draft);
}

/** Pick up (madeIds: the final round of Make closed the sort meanwhile). */
export async function resumeRunAction(runId: string): Promise<PickUpResult> {
  const user = await parent();
  if (!user) return { ok: false, message: NOT_OPEN };
  if (!runIdOk(runId)) return { ok: false, message: RUN_GONE };
  return resumeFamilyRun(user.id, runId);
}

/** Fresh links for checked photos. */
export async function cropUrlsAction(runId: string, cropIds: string[]): Promise<Record<string, string>> {
  const user = await parent();
  if (!user || !runIdOk(runId) || !Array.isArray(cropIds)) return {};
  return familyCropUrls(user.id, runId, cropIds);
}

/**
 * One round of Make. Only the final round revalidates: any revalidation makes Next re-render this page
 * in the same response, and the screen moves on to "Your new characters" itself.
 */
export async function makeAction(runId: string, input: MakeInput): Promise<FamilyState> {
  const user = await parent();
  if (!user) return { ok: false, message: NOT_OPEN, rows: {} };
  if (!runIdOk(runId)) return { ok: false, message: RUN_GONE, rows: {} };
  // A round sent again makes nobody twice (one profile per run and slot), so a parent told it is taking longer can safely press again.
  const res = await answerWithin("A family photos Make round", () => makeFamilyFromPhotos(user.id, runId, input), { ok: false, message: TAKING_LONGER, rows: {} } as FamilyState);
  if (res.ok && (input as { final?: unknown } | null)?.final === true) revalidatePath("/");
  return res;
}

/**
 * Nobody is left to make after a Make that kept the sort open (the last card still to make was left
 * out): the sort closes as the final round closes it, and revalidates as the final round does.
 */
export async function closeRunAction(runId: string): Promise<{ ok: true; madeIds?: string[] }> {
  const user = await parent();
  if (!user || !runIdOk(runId)) return { ok: true };
  const { madeIds } = await closeFamilyRun(user.id, runId);
  if (!madeIds.length) return { ok: true };
  revalidatePath("/");
  return { ok: true, madeIds };
}

/** Start over (madeIds: the final round of Make closed the sort first, so nothing was deleted). */
export async function deleteRunAction(runId: string): Promise<{ ok: true; madeIds?: string[] }> {
  const user = await parent();
  if (!user || !runIdOk(runId)) return { ok: true };
  const { madeIds } = await deleteFamilyRun(user.id, runId);
  return madeIds.length ? { ok: true, madeIds } : { ok: true };
}
