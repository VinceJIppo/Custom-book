import Link from "next/link";
import { requireOnboardedUser } from "@/lib/session";
import { FamilyForm } from "@/components/FamilyForm";
import { FamilyCharacters } from "@/components/FamilyCharacters";
import { safeReturnTo } from "@/lib/family";
import { FAMILY_EXTRAS_LIVE } from "@/lib/features";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

const ids = (v: string | string[] | undefined) =>
  String(Array.isArray(v) ? v[0] : (v ?? ""))
    .split(",")
    .filter((id) => /^[a-z0-9]{8,40}$/i.test(id))
    .slice(0, 12);

/**
 * Add children, grown-ups and pets on one screen (?add=child or ?add=pet starts with one; ?returnTo=
 * is where Continue goes). Until pets are live (lib/features.ts) it adds children and grown-ups,
 * and ?add=pet is ignored. After a save (?people= the people it saved) the same page takes them all
 * the way to their characters: photos, drawings, and using or redrawing each one (components/FamilyCharacters.tsx).
 */
export default async function AddFamilyMembers({
  searchParams,
}: {
  searchParams: Promise<{ add?: string | string[]; returnTo?: string | string[]; people?: string | string[]; approved?: string | string[] }>;
}) {
  const user = await requireOnboardedUser();
  const { add, returnTo, people, approved } = await searchParams;
  const first = add === "child" ? "child" : FAMILY_EXTRAS_LIVE && add === "pet" ? "pet" : "grownup";
  const asked = ids(people);
  const theirs = asked.length ? new Set((await db.childProfile.findMany({ where: { userId: user.id, id: { in: asked } }, select: { id: true } })).map((p) => p.id)) : new Set<string>();
  const saved = asked.filter((id) => theirs.has(id));
  const back = safeReturnTo(returnTo);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="heading">Add family members</h1>
        <p className="mt-2 text-ink-muted">
          {saved.length
            ? "Everyone you added, from photos to their characters. Finish each one here."
            : FAMILY_EXTRAS_LIVE
              ? "Brothers and sisters, grown-ups and pets who can join the children in their stories, like Mom being secretly a superhero or the dog who steals socks."
              : "Brothers and sisters and grown-ups who can join the children in their stories, like Mom being secretly a superhero or what Grandpa does at work."}{" "}
          {saved.length ? "" : "Add up to 3 photos of each and we start drawing them straight away, then use their drawings right here."}
        </p>
        {/* The photo sorter, for everyone: a quiet link, so Save family members stays the one persimmon. */}
        <p className="body-s mt-2 text-ink-muted" data-testid="add-from-photos-line">
          <Link href="/family/photos" className="ss-link inline-flex min-h-11 items-center" data-testid="add-from-photos">
            Add from photos of multiple family members at once
          </Link>
        </p>
      </div>
      {/* The same form stays on the page after a save (it shows what happened), and the characters come in below it. */}
      <FamilyForm firstKind={first} pets={FAMILY_EXTRAS_LIVE} returnTo={back} saved={saved.length > 0} />
      {saved.length > 0 && <FamilyCharacters userId={user.id} people={saved} approved={ids(approved)} returnTo={back} />}
    </div>
  );
}
