"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { createGrownUp, updateGrownUp, type SaveResult } from "@/lib/children/service";
import { familyFromForm, keepFamilyPhoto, saveFamily, startFamilyDrawings } from "@/lib/children/family";
import { PETS_NOT_YET, type FamilySaved, type FamilyState } from "@/lib/family";
import { FAMILY_EXTRAS_LIVE } from "@/lib/features";

export async function saveGrownUpAction(_prev: SaveResult | null, fd: FormData): Promise<SaveResult> {
  const user = await getCurrentUser();
  const v = (k: string) => {
    const s = String(fd.get(k) ?? "").trim();
    return s || undefined;
  };
  const raw = { firstName: v("firstName"), nickname: v("nickname"), relationship: v("relationship"), pronouns: v("pronouns"), about: v("about"), look: v("look"), hairLength: v("hairLength") };
  const id = v("id");
  const res = id ? await updateGrownUp(user.id, id, raw) : await createGrownUp(user.id, raw);
  if (!res.ok) return res;
  revalidatePath("/");
  // A new person goes straight on to their photos and character.
  redirect(fd.get("id") ? `/children/${res.id}/character` : `/children/${res.id}/character?new=1`);
}

/** "Add family members": several children, grown-ups and pets at once, each with an optional photo. Stays on the page to show what happened. */
export async function saveFamilyAction(_prev: FamilyState | null, fd: FormData): Promise<FamilyState> {
  const user = await getCurrentUser();
  const input = familyFromForm(fd);
  // Until pets are live (lib/features.ts) the page offers children and grown-ups only, and a pet sent anyway is refused.
  if (!FAMILY_EXTRAS_LIVE && input.rows.some((r) => r.kind === "pet")) return { ok: false, message: PETS_NOT_YET, rows: {} };
  const res = await saveFamily(user.id, input);
  if (res.ok) revalidatePath("/");
  return res;
}

/** One family member's photo, after the save, in a request of its own (so each waits for one photo check only). */
export async function familyPhotoAction(fd: FormData): Promise<Pick<FamilySaved, "photo" | "note">> {
  const user = await getCurrentUser();
  const photo = fd.get("photo");
  if (!(photo instanceof File) || !photo.size) return { photo: "none" };
  return keepFamilyPhoto(user.id, String(fd.get("childId") ?? ""), photo, fd.get("consent") === "on");
}

/** Starts the drawings once every family photo is checked (lib/children/family.ts startFamilyDrawings). */
export async function familyDrawingsAction(people: Array<{ id: string; kept: "added" | "fix" | "none"; note?: string }>): Promise<Array<Pick<FamilySaved, "id" | "photo" | "note">>> {
  const user = await getCurrentUser();
  const list = (Array.isArray(people) ? people : [])
    .slice(0, 20)
    .map((p) => ({ id: String(p?.id ?? ""), kept: p?.kept === "added" || p?.kept === "fix" ? p.kept : ("none" as const), note: typeof p?.note === "string" ? p.note.slice(0, 300) : undefined }));
  const out = await startFamilyDrawings(user.id, list);
  revalidatePath("/");
  return out;
}
