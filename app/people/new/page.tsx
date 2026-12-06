import { requireOnboardedUser } from "@/lib/session";
import { FamilyForm } from "@/components/FamilyForm";
import { safeReturnTo } from "@/lib/family";
import { FAMILY_EXTRAS_LIVE } from "@/lib/features";

export const dynamic = "force-dynamic";

/**
 * Add children, grown-ups and pets on one screen (?add=child or ?add=pet starts with one; ?returnTo=
 * is where Continue goes). Until pets are live (lib/features.ts) it adds children and grown-ups,
 * and ?add=pet is ignored.
 */
export default async function AddFamilyMembers({ searchParams }: { searchParams: Promise<{ add?: string | string[]; returnTo?: string | string[] }> }) {
  await requireOnboardedUser();
  const { add, returnTo } = await searchParams;
  const first = add === "child" ? "child" : FAMILY_EXTRAS_LIVE && add === "pet" ? "pet" : "grownup";
  return (
    <div className="space-y-6">
      <div>
        <h1 className="heading">Add family members</h1>
        <p className="mt-2 text-ink-muted">
          {FAMILY_EXTRAS_LIVE
            ? "Brothers and sisters, grown-ups and pets who can star in the books with the children, like Mom being secretly a superhero or the dog who steals socks."
            : "Brothers and sisters and grown-ups who can star in the books with the children, like Mom being secretly a superhero or what Grandpa does at work."}{" "}
          Add a photo of each and we start drawing them straight away, or add photos later.
        </p>
      </div>
      <FamilyForm firstKind={first} pets={FAMILY_EXTRAS_LIVE} returnTo={safeReturnTo(returnTo)} />
    </div>
  );
}
