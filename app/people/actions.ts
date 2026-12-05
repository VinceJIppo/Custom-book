"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { createGrownUp, updateGrownUp, type SaveResult } from "@/lib/children/service";
import { familyFromForm, saveFamily } from "@/lib/children/family";
import type { FamilyState } from "@/lib/family";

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
  redirect(fd.get("id") ? `/children/${res.id}` : `/children/${res.id}/character?new=1`);
}

/** "Add family members": several grown-ups and pets at once, each with an optional photo. Stays on the page to show what happened. */
export async function saveFamilyAction(_prev: FamilyState | null, fd: FormData): Promise<FamilyState> {
  const user = await getCurrentUser();
  const res = await saveFamily(user.id, familyFromForm(fd));
  if (res.ok) revalidatePath("/");
  return res;
}
