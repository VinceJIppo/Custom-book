import { requireOnboardedUser } from "@/lib/session";
import { FamilyForm } from "@/components/FamilyForm";
import { safeReturnTo } from "@/lib/family";

export const dynamic = "force-dynamic";

/** Add grown-ups and pets on one screen (?add=pet starts with a pet; ?returnTo= is where Continue goes). */
export default async function AddFamilyMembers({ searchParams }: { searchParams: Promise<{ add?: string | string[]; returnTo?: string | string[] }> }) {
  await requireOnboardedUser();
  const { add, returnTo } = await searchParams;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="heading">Add family members</h1>
        <p className="mt-2 text-ink-muted">
          Grown-ups and pets who can star in your children&apos;s books, like Mom being secretly a superhero or the dog who steals socks. Add a photo of each and we start drawing them straight away, or add photos later.
        </p>
      </div>
      <FamilyForm firstKind={add === "pet" ? "pet" : "grownup"} returnTo={safeReturnTo(returnTo)} />
    </div>
  );
}
