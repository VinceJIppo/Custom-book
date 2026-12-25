"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { savePile, stopPile, type PileField } from "@/lib/books/pile";

export type PileFormState = { ok: true; message: string } | { ok: false; message: string; field?: PileField };

/** Makes the one link to an order's presents (the page then shows it in place of the form), or saves what the presents of the one there is say. */
export async function savePileAction(_prev: PileFormState | null, fd: FormData): Promise<PileFormState> {
  const user = await getCurrentUser();
  const v = (k: string) => String(fd.get(k) ?? "");
  const orderId = v("orderId");
  const presents = fd.getAll("book").map((id) => ({ bookId: String(id), to: v(`to:${id}`) }));
  const res = await savePile(user.id, orderId, { key: v("key") || undefined, from: v("from"), message: v("message"), printed: fd.get("printed") === "on", presents });
  if (!res.ok) return res;
  revalidatePath(`/orders/${orderId}/gift`);
  return { ok: true, message: "Saved. The link is the same as before." };
}

/** Turns the one link off for good. */
export async function stopPileAction(fd: FormData) {
  const user = await getCurrentUser();
  const orderId = String(fd.get("orderId") ?? "");
  await stopPile(user.id, orderId);
  revalidatePath(`/orders/${orderId}/gift`);
  redirect(`/orders/${encodeURIComponent(orderId)}/gift?off=1`);
}
