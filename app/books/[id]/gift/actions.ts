"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { saveGift, stopGift, type GiftField } from "@/lib/books/gift";

export type GiftFormState = { ok: true; message: string } | { ok: false; message: string; field?: GiftField };

/** Makes a book's gift link (the page then shows it in place of the form), or saves the tag and note of the one there is. */
export async function saveGiftAction(_prev: GiftFormState | null, fd: FormData): Promise<GiftFormState> {
  const user = await getCurrentUser();
  const v = (k: string) => String(fd.get(k) ?? "");
  const bookId = v("bookId");
  const res = await saveGift(user, bookId, { to: v("to"), from: v("from"), message: v("message"), printed: fd.get("printed") === "on" });
  if (!res.ok) return res;
  revalidatePath(`/books/${bookId}/gift`);
  return { ok: true, message: "Saved. The link is the same as before." };
}

/** Turns a book's gift link off for good. */
export async function stopGiftAction(fd: FormData) {
  const user = await getCurrentUser();
  const bookId = String(fd.get("bookId") ?? "");
  await stopGift(user.id, bookId);
  revalidatePath(`/books/${bookId}/gift`);
  // The back link still goes where it went before.
  const kept = ["order", "from"].flatMap((k) => (fd.get(k) ? [`&${k}=${encodeURIComponent(String(fd.get(k)))}`] : [])).join("");
  redirect(`/books/${encodeURIComponent(bookId)}/gift?off=1${kept}`);
}
