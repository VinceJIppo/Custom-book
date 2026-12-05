import { requireOnboardedUser } from "@/lib/session";
import { FamilyForm } from "@/components/FamilyForm";
import { safeReturnTo } from "@/lib/family";
import { FAMILY_EXTRAS_LIVE } from "@/lib/features";

export const dynamic = "force-dynamic";

/**
 * Add grown-ups and pets on one screen (?add=pet starts with a pet; ?returnTo= is where Continue goes).
 * Until pets are live (lib/features.ts) it adds grown-ups only, and ?add=pet is ignored.
 */
export default async function AddFamilyMembers({ searchParams }: { searchParams: Promise<{ add?: string | string[]; returnTo?: string | string[] }> }) {
  await requireOnboardedUser();
  const { add, returnTo } = await searchParams;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="heading">{FAMILY_EXTRAS_LIVE ? "Add family members" : "Add a grown-up"}</h1>
        <p className="mt-2 text-ink-muted">
          {FAMILY_EXTRAS_LIVE
            ? "Grown-ups and pets who can star in your children\u2019s books, like Mom being secretly a superhero or the dog who steals socks."
            : "Grown-ups who can star in your children\u2019s books, like Mom being secretly a superhero or what Grandpa does at work."}{" "}
          Add a photo of each and we start drawing them straight away, or add photos later.
        </p>
      </div>
      <FamilyForm firstKind={FAMILY_EXTRAS_LIVE && add === "pet" ? "pet" : "grownup"} pets={FAMILY_EXTRAS_LIVE} returnTo={safeReturnTo(returnTo)} />
    </div>
  );
}
