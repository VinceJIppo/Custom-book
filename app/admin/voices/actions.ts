"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isAdminEmail } from "@/lib/admin";
import { getCurrentUser } from "@/lib/auth";
import { saveReadingSpeed } from "@/lib/books/readingSpeed";

/** How fast every book is read aloud from now on, for admins only. Whether it was saved. */
export async function saveReadingSpeedAction(speed: number): Promise<boolean> {
  const me = await getCurrentUser();
  if (!isAdminEmail(me.email)) redirect("/");
  const saved = await saveReadingSpeed(Number(speed));
  if (saved) revalidatePath("/admin/voices");
  return saved;
}
