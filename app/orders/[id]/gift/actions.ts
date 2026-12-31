"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { pileFor, savePile, stopPile, type PileField } from "@/lib/books/pile";

export type PileFormState = { ok: true; message: string } | { ok: false; message: string; field?: PileField };

/** Makes a link to some of an order's presents and goes to its page, or saves what the presents of one there is say. */
export async function savePileAction(_prev: PileFormState | null, fd: FormData): Promise<PileFormState> {
  const user = await getCurrentUser();
  const v = (k: string) => String(fd.get(k) ?? "");
  const orderId = v("orderId");
  // A page opened when an order could have only one link says which with its key.
  const presents = fd.getAll("book").map((id) => ({ bookId: String(id), to: v(`to:${id}`) }));
  const res = await savePile(user.id, orderId, { linkId: v("link") || v("key") || undefined, once: v("once"), from: v("from"), message: v("message"), printed: fd.get("printed") === "on", presents });
  if (!res.ok) return res;
  const page = `/orders/${encodeURIComponent(orderId)}/gift/${res.id}`;
  revalidatePath(page);
  if (res.made) {
    // For the browser's Back button: the form then starts with the books that are left.
    revalidatePath(`/orders/${orderId}/gift`);
    redirect(`${page}?made=1`);
  }
  return { ok: true, message: "Saved. The link is the same as before." };
}

/** Turns one link off for good. */
export async function stopPileAction(fd: FormData) {
  const user = await getCurrentUser();
  const orderId = String(fd.get("orderId") ?? "");
  const page = `/orders/${encodeURIComponent(orderId)}/gift`;
  revalidatePath(page);
  let link = String(fd.get("link") ?? "");
  if (!link) {
    // From a page opened when an order could have only one, which doesn't say which. With several, the parent chooses.
    const links = (await pileFor(user.id, orderId))?.links ?? [];
    if (links.length > 1) redirect(page);
    link = links[0]?.id ?? "";
  }
  await stopPile(user.id, orderId, link);
  redirect(`${page}?off=1`);
}
