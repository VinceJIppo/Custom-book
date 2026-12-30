"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { cancelOrder, isAdmin } from "@/lib/orders/service";
import { deleteTestOrder } from "@/lib/orders/testOrders";

/** Only back to the admin list or this order's page, never somewhere a form could name. */
const safeBack = (back: string, orderId: string) => (back.startsWith("/admin/orders") || back === `/orders/${orderId}` ? back : "/admin/orders");
const withError = (path: string, message: string) => `${path}${path.includes("?") ? "&" : "?"}error=${encodeURIComponent(message)}`;

/** Admin: stops an order that isn't being printed yet, from the list or its own page. */
export async function cancelOrderAction(fd: FormData) {
  const user = await getCurrentUser();
  if (!isAdmin(user)) redirect("/orders");
  const orderId = String(fd.get("orderId") ?? "");
  const res = await cancelOrder(orderId);
  if (!res.ok) redirect(withError(safeBack(String(fd.get("back") ?? ""), orderId), res.message));
  revalidatePath("/admin/orders");
  redirect(`/admin/orders?cancelled=${encodeURIComponent(orderId.slice(-8).toUpperCase())}`);
}

/**
 * Admin: deletes a test order (placed with a test coupon or a test card) from the admin orders list or its order
 * page. A refusal goes back where the button was; a deleted order's page is gone, so success
 * always lands on the admin orders list.
 */
export async function deleteTestOrderAction(fd: FormData) {
  const user = await getCurrentUser();
  if (!isAdmin(user)) redirect("/orders");
  const orderId = String(fd.get("orderId") ?? "");
  const res = await deleteTestOrder(orderId);
  if (!res.ok) redirect(withError(safeBack(String(fd.get("back") ?? ""), orderId), res.message));
  revalidatePath("/admin/orders");
  redirect(`/admin/orders?deleted=${encodeURIComponent(orderId.slice(-8).toUpperCase())}`);
}
