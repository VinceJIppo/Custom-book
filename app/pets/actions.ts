"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { createPet, updatePet, type SaveResult } from "@/lib/children/service";
import { FAMILY_EXTRAS_LIVE } from "@/lib/features";
import { PETS_NOT_YET } from "@/lib/family";

export async function savePetAction(_prev: SaveResult | null, fd: FormData): Promise<SaveResult> {
  const user = await getCurrentUser();
  const v = (k: string) => {
    const s = String(fd.get(k) ?? "").trim();
    return s || undefined;
  };
  const raw = { firstName: v("firstName"), nickname: v("nickname"), species: v("species"), pronouns: v("pronouns"), look: v("look"), about: v("about") };
  const id = v("id");
  // Pets already added keep working; new ones wait until pets are live (lib/features.ts).
  if (!id && !FAMILY_EXTRAS_LIVE) return { ok: false, errors: {}, message: PETS_NOT_YET };
  const res = id ? await updatePet(user.id, id, raw) : await createPet(user.id, raw);
  if (!res.ok) return res;
  revalidatePath("/");
  // A new pet goes straight on to their photos and character.
  redirect(id ? `/children/${res.id}` : `/children/${res.id}/character?new=1`);
}
