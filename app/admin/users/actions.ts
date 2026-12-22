"use server";

import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { isAdminEmail } from "@/lib/admin";
import { db } from "@/lib/db";
import { grantCredits } from "@/lib/credits";
import { resetDailyLimit } from "@/lib/cost/usage";
import { log } from "@/lib/log";

/** Adds credits to a customer (gifts, apologies, testing). The form's one-time key stops a double click adding twice. */
export async function addCreditsAction(fd: FormData) {
  const me = await getCurrentUser();
  if (!isAdminEmail(me.email)) redirect("/");
  const userId = String(fd.get("userId") ?? "");
  const amount = Math.round(Number(fd.get("amount") ?? 0) * 100) / 100;
  const key = String(fd.get("key") ?? "");
  if (!(amount >= 0.01 && amount <= 500) || !/^[a-z0-9-]{8,64}$/i.test(key)) redirect("/admin/users?error=amount");
  const note = String(fd.get("note") ?? "").trim().slice(0, 120) || `Added by ${me.email}`;
  const user = await db.user.findFirst({ where: { id: userId, deletedAt: null }, select: { email: true } });
  if (!user) redirect("/admin/users?error=user");
  await grantCredits(userId, amount, "admin", { sourceKey: `admin:${key}`, note });
  redirect(`/admin/users?credited=${encodeURIComponent(`$${amount.toFixed(2)} to ${user.email}`)}`);
}

/**
 * Resets one account's daily limits: from now on today's AI spend and books started count from zero
 * again. Nothing is deleted: the spend log, the site-wide free budget and the credits stay as they are.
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
