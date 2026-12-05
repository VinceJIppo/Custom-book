import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { getChild } from "@/lib/children/service";
import { PetForm } from "@/components/PetForm";

export const dynamic = "force-dynamic";

export default async function EditPet({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireOnboardedUser();
  const p = await getChild(user.id, (await params).id);
  if (!p || p.kind !== "pet") notFound();
  return (
    <div className="space-y-6">
      <h1 className="heading min-w-0 break-words">Edit {p.nickname || p.firstName}</h1>
      <PetForm initial={{ id: p.id, firstName: p.firstName, species: p.species ?? "", pronouns: p.pronouns, look: p.look ?? "", about: p.about ?? "" }} />
    </div>
  );
}
