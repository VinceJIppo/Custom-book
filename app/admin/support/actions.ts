"use server";

import { notFound, redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireOnboardedUser } from "@/lib/session";
import { isAdminEmail } from "@/lib/admin";
import { db } from "@/lib/db";
import { sendSupportInboxEmail, updateSupportRequest } from "@/lib/support/service";

async function requireAdmin() {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
}

/** Changes a request's status and the private note. */
export async function updateSupportAction(fd: FormData) {
  await requireAdmin();
  const id = String(fd.get("id") ?? "");
  await updateSupportRequest(id, { status: String(fd.get("status") ?? "") || undefined, adminNote: fd.has("adminNote") ? String(fd.get("adminNote") ?? "") : undefined });
  revalidatePath("/admin/support");
  redirect(`/admin/support/${id}?saved=1`);
}

/** Sends the support inbox email again (for a request whose email didn't go out). The parent's copy is never sent twice. */
export async function resendSupportEmailAction(fd: FormData) {
  await requireAdmin();
  const id = String(fd.get("id") ?? "");
  const r = await db.supportRequest.findUnique({ where: { id } });
  if (r) await sendSupportInboxEmail(r);
  redirect(`/admin/support/${id}`);
}
