import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { isAdminEmail } from "@/lib/admin";
import { getConfig } from "@/lib/config";
import { FAMILY_EXTRAS_LIVE } from "@/lib/features";
import { openRunForPage } from "@/lib/familyPhotos/service";
import { FamilyPhotos } from "@/components/familyPhotos/FamilyPhotos";

export const dynamic = "force-dynamic";
export const metadata = { title: "Add family from photos | StoryStar" };

/**
 * Add the family from photos (admin preview for now): the browser finds the faces and dogs in up to
 * FAMILY_PHOTOS_MAX_PHOTOS photos, the parent taps who is who, each chosen face is checked as they go,
 * and everyone is made from the checked photos (lib/familyPhotos/service.ts, through
 * app/family/photos/actions.ts; the screen is components/familyPhotos/FamilyPhotos.tsx). The page
 * offers a sort to pick up, or the characters just made, once (openRunForPage). Anyone who isn't an
 * admin gets "not found".
 */
export default async function FamilyFromPhotos() {
  const user = await requireOnboardedUser();
  if (!isAdminEmail(user.email)) notFound();
  const offer = await openRunForPage(user.id);
  return <FamilyPhotos pets={FAMILY_EXTRAS_LIVE} maxPhotos={getConfig().FAMILY_PHOTOS_MAX_PHOTOS} offer={offer} />;
}
