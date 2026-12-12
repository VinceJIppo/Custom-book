import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { getChild } from "@/lib/children/service";
import { hasHouseCharacter } from "@/lib/characters/service";
import { parseDogLook } from "@/lib/schemas/child";
import { PetForm } from "@/components/PetForm";

export const dynamic = "force-dynamic";

export default async function EditPet({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ describe?: string; from?: string }> }) {
  const user = await requireOnboardedUser();
  const p = await getChild(user.id, (await params).id);
  if (!p || p.kind !== "pet") notFound();
  const sp = await searchParams;
  const dogLook = parseDogLook(p.petLook);
  // "Describe" from the character page opens with the description ticked.
  const describe = !!dogLook || sp.describe === "1";
  // Ticking Describe and saving starts drawing a dog that has no description and no character yet.
  const drawsWhenDescribed = !dogLook && !(await hasHouseCharacter(p.id));
  return (
    <div className="space-y-6">
      <h1 className="heading min-w-0 break-words">{sp.describe === "1" && !dogLook ? `Describe ${p.nickname || p.firstName}` : `Edit ${p.nickname || p.firstName}`}</h1>
      <PetForm
        initial={{
          id: p.id,
          firstName: p.firstName,
          species: p.species ?? "",
          pronouns: p.pronouns,
          // A described dog's one-line look is written from the description: the box starts empty if it's unticked.
          look: dogLook ? "" : (p.look ?? ""),
          about: p.about ?? "",
          describe,
          petLook: dogLook ?? undefined,
          from: sp.from === "character" ? "character" : undefined,
          drawsWhenDescribed,
        }}
      />
    </div>
  );
}
