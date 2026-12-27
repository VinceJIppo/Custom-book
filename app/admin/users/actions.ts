"use server";

import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { isAdminEmail } from "@/lib/admin";
import { db } from "@/lib/db";
import { resetDailyLimit } from "@/lib/cost/usage";
import { log } from "@/lib/log";

/**
 * Resets one account's daily limits: from now on today's AI spend and books started count from zero
 * again. Nothing is deleted: the spend log and the site-wide free budget stay as they are.
 */
export async function resetDailyLimitAction(fd: FormData) {
  const me = await getCurrentUser();
  if (!isAdminEmail(me.email)) redirect("/");
  const userId = String(fd.get("userId") ?? "");
  const user = await db.user.findFirst({ where: { id: userId, deletedAt: null }, select: { email: true } });
  if (!user || !(await resetDailyLimit(userId))) redirect("/admin/users?error=user");
  log.info("An admin reset an account's daily limits", { adminId: me.id, userId });
  redirect(`/admin/users?reset=${encodeURIComponent(user.email)}`);
}
