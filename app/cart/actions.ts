"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { addToCart, removeFromCart, stepCartQuantity } from "@/lib/orders/cart";

/** Adds the book to the cart and shows the cart. */
export async function addToCartAction(fd: FormData) {
  const user = await getCurrentUser();
  const bookId = String(fd.get("bookId") ?? "");
  const res = await addToCart(user.id, bookId);
  revalidatePath("/", "layout");
  if (!res.ok) redirect(`/cart?error=${encodeURIComponent(res.message)}`);
  redirect(`/cart?${res.already ? "already" : "added"}=${encodeURIComponent(bookId)}`);
}

/** The cart's minus and plus buttons: one copy fewer (-1) or one more (1) each tap. */
export async function cartQuantityAction(fd: FormData) {
  const user = await getCurrentUser();
  const res = await stepCartQuantity(user.id, String(fd.get("bookId") ?? ""), Number(fd.get("step")));
  revalidatePath("/", "layout");
  if (!res.ok) redirect(`/cart?error=${encodeURIComponent(res.message)}`);
  redirect("/cart");
}

export async function removeFromCartAction(fd: FormData) {
  const user = await getCurrentUser();
  await removeFromCart(user.id, String(fd.get("bookId") ?? ""));
  revalidatePath("/", "layout");
  redirect("/cart");
}
