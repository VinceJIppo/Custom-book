import { BackLink } from "@/components/BackLink";
import { ChildForm } from "@/components/ChildForm";
import { requireOnboardedUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function NewChild() {
  await requireOnboardedUser();
  return (
    <div className="space-y-6">
      <div>
        <BackLink href="/">My books and characters</BackLink>
        <h1 className="heading mt-1">Tell us about the child</h1>
      </div>
      <ChildForm
        initial={{
          firstName: "",
          nickname: "",
          age: "",
          pronouns: "",
          colors: "",
          animals: "",
          foods: "",
          activities: "",
          petName: "",
          petType: "",
          friends: "",
          lesson: "",
          newborn: false,
          babyHair: "",
          babyHairColor: "",
          babyHairTexture: "",
          babyEyeColor: "",
          babySkinTone: "",
          babyDetails: "",
        }}
      />
    </div>
  );
}
