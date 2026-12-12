"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { createPet, getChild, updatePet, type SaveResult } from "@/lib/children/service";
import { hasHouseCharacter, startCharacterSheet } from "@/lib/characters/service";
import { FAMILY_EXTRAS_LIVE } from "@/lib/features";
import { PETS_NOT_YET } from "@/lib/family";
import { log } from "@/lib/log";
import { HOUSE_STYLE } from "@/lib/schemas/theme";
import { isDogSpecies, petDescription } from "@/lib/schemas/child";
import { dogLookFromForm } from "@/lib/children/dogLook";

export async function savePetAction(_prev: SaveResult | null, fd: FormData): Promise<SaveResult> {
  const user = await getCurrentUser();
  const v = (k: string) => {
    const s = String(fd.get(k) ?? "").trim();
    return s || undefined;
  };
  const describe = fd.get("describe") === "on";
  const raw = {
    firstName: v("firstName"),
    nickname: v("nickname"),
    species: v("species"),
    pronouns: v("pronouns"),
    look: describe ? undefined : v("look"),
    about: v("about"),
    describe,
    petLook: describe ? dogLookFromForm(fd) : undefined,
  };
  const id = v("id");
  // Pets already added keep working; new ones wait until pets are live (lib/features.ts).
  if (!id && !FAMILY_EXTRAS_LIVE) return { ok: false, errors: {}, message: PETS_NOT_YET };
  // Was this dog already described before this save? Only a new description starts a drawing.
  const before = id ? await getChild(user.id, id) : null;
  const wasDescribed = !!before && !!petDescription(before);
  const res = id ? await updatePet(user.id, id, raw) : await createPet(user.id, raw);
  if (!res.ok) return res;
  revalidatePath("/");
  // A dog described on this save (a new pet, or a description just added), with no character yet, is
  // drawn straight away from it, as the button says. Any other save (a new name, a changed description)
  // never starts a paid drawing: that is the Draw button's job. The profile is kept whatever happens; a
  // refusal (credits, daily cap) shows on the next page.
  let drawNote: string | undefined;
  let drawing = false;
  // (Only a dog keeps a description: for any other animal the box was ignored.)
  if (describe && !wasDescribed && isDogSpecies(raw.species) && !(await hasHouseCharacter(res.id))) {
    try {
      const started = await startCharacterSheet(user.id, res.id, { style: HOUSE_STYLE });
      drawing = started.ok;
      if (!started.ok) drawNote = started.message;
    } catch (err) {
      log.error("Starting a described dog's drawing failed", { childId: res.id, err: String(err) });
      drawNote = "We couldn't start the drawing just now. Please try again in a few minutes.";
    }
  }
  const note = drawNote ? `&drawNote=${encodeURIComponent(drawNote)}` : "";
  // A new pet goes straight on to their photos and character; so does a pet whose drawing just
  // started or couldn't, and a pet edited from its character page.
  if (!id) redirect(`/children/${res.id}/character?new=1${note}`);
  if (drawing || drawNote || fd.get("from") === "character") redirect(`/children/${res.id}/character${drawNote ? `?drawNote=${encodeURIComponent(drawNote)}` : ""}`);
  redirect(`/children/${res.id}`);
}
