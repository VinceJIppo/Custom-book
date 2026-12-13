import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { isAdminEmail } from "@/lib/admin";
import { FAMILY_EXTRAS_LIVE } from "@/lib/features";
import { FamilyPhotos } from "@/components/familyPhotos/FamilyPhotos";

export const dynamic = "force-dynamic";
export const metadata = { title: "Add family from photos | StoryStar" };

/**
 * Add the family from photos (admin preview for now): the browser finds the faces and dogs in up to
 * 30 photos, the parent taps who is who, and everyone is saved through the "Add family members"
 * save (components/familyPhotos/FamilyPhotos.tsx). Anyone who isn't an admin gets "not found".
 */
export default async function FamilyFromPhotos() {
  const user = await requireOnboardedUser();
  if (!isAdminEmail(user.email)) notFound();
  return <FamilyPhotos pets={FAMILY_EXTRAS_LIVE} />;
}
