import { notFound } from "next/navigation";
import { BackLink } from "@/components/BackLink";
import { ChildForm } from "@/components/ChildForm";
import { requireOnboardedUser } from "@/lib/session";
import { getChild } from "@/lib/children/service";
import { FavoritesSchema, parseBabyLook } from "@/lib/schemas/child";

export const dynamic = "force-dynamic";

export default async function EditChild({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireOnboardedUser();
  const child = await getChild(user.id, (await params).id);
  // Grown-ups and pets have their own edit pages.
  if (!child || child.kind !== "child") notFound();
  const fav = FavoritesSchema.parse(child.favorites);
  const baby = child.newborn ? parseBabyLook(child.babyLook) : null;
  return (
    <div className="space-y-6">
      <div>
        <BackLink href={`/children/${child.id}/character`}>{`Back to ${child.nickname || child.firstName}'s page`}</BackLink>
        <h1 className="heading mt-1">Edit {child.firstName}</h1>
      </div>
      <ChildForm
        initial={{
          id: child.id,
          firstName: child.firstName,
          nickname: child.nickname ?? "",
          // A newborn's stored age is 0: unticking newborn starts with an empty Age field.
          age: child.newborn ? "" : child.age,
          pronouns: child.pronouns,
          colors: fav.colors.join(", "),
          animals: fav.animals.join(", "),
          foods: fav.foods.join(", "),
          activities: fav.activities.join(", "),
          petName: child.petName ?? "",
          petType: child.petType ?? "",
          friends: (child.friends as string[]).join(", "),
          lesson: child.lesson ?? "",
          newborn: child.newborn,
          babyHair: baby?.hairAmount ?? "",
          babyHairColor: baby?.hairColor ?? "",
          babyHairTexture: baby?.hairTexture ?? "",
          babyEyeColor: baby?.eyeColor ?? "",
          babySkinTone: baby?.skinTone ?? "",
          babyDetails: baby?.details ?? "",
        }}
      />
    </div>
  );
}
