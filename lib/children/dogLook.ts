import type { DogLook } from "../schemas/child";

/** The dog description fields' form names, before any row suffix (components/DogLookFields.tsx). */
export type DogField = "dogBreed" | "dogSize" | "dogColors" | "dogCoat" | "dogMarkings" | "dogEars" | "dogTail" | "dogEyes" | "dogCollar" | "dogDetails";

/** Every dog field's form name and the DogLook key it fills (lib/schemas/child.ts DogLookSchema). */
export const DOG_FIELDS: Array<[DogField, keyof DogLook]> = [
  ["dogBreed", "breed"],
  ["dogSize", "size"],
  ["dogColors", "colors"],
  ["dogCoat", "coat"],
  ["dogMarkings", "markings"],
  ["dogEars", "ears"],
  ["dogTail", "tail"],
  ["dogEyes", "eyes"],
  ["dogCollar", "collar"],
  ["dogDetails", "details"],
];

/** A dog's description from a form, as typed (DogLookSchema checks it). `suffix` is the family screen's "_rowKey". */
export function dogLookFromForm(fd: FormData, suffix = ""): Record<string, string | undefined> {
  return Object.fromEntries(
    DOG_FIELDS.map(([field, key]) => {
      const v = String(fd.get(`${field}${suffix}`) ?? "").trim();
      return [key, v || undefined];
    }),
  );
}
