import { requireOnboardedUser } from "@/lib/session";
import { getConfig } from "@/lib/config";
import { FAMILY_EXTRAS_LIVE } from "@/lib/features";
import { openRunForPage } from "@/lib/familyPhotos/service";
import { FamilyPhotos } from "@/components/familyPhotos/FamilyPhotos";
import { BackLink } from "@/components/BackLink";

export const dynamic = "force-dynamic";
export const metadata = { title: "Add family from photos | StoryStar" };

/**
 * Add the family from photos: the browser finds the faces and dogs in up to FAMILY_PHOTOS_MAX_PHOTOS
 * photos, the parent taps who is who, each chosen face is checked as they go, and everyone is made
 * from the checked photos (lib/familyPhotos/service.ts, through app/family/photos/actions.ts; the
 * screen is components/familyPhotos/FamilyPhotos.tsx). The page offers a sort to pick up, or the
 * characters just made, once (openRunForPage).
 *
 * Open to every signed-in parent, as "Add family members" is (/people/new): requireOnboardedUser sends
 * a visitor who isn't signed in to sign in, an account waiting for approval to /pending and anyone who
 * hasn't confirmed they are 18 to /welcome. The money rules are the service's: admins are never
 * limited, and everyone else has the daily limit on sorts, the hourly photo check limit, the daily
 * cap, the site's free budget and free allowance.
 */
export default async function FamilyFromPhotos() {
  const user = await requireOnboardedUser();
  const offer = await openRunForPage(user.id);
  // A way back at the top (a home screen app has no back button): the sort is saved as it goes, so leaving loses nothing.
  return (
    <div className="space-y-1">
      <BackLink href="/">My books and characters</BackLink>
      <FamilyPhotos pets={FAMILY_EXTRAS_LIVE} maxPhotos={getConfig().FAMILY_PHOTOS_MAX_PHOTOS} offer={offer} />
    </div>
  );
}
