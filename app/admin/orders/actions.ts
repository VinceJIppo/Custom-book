"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { isAdmin } from "@/lib/orders/service";
import { deleteTestOrder } from "@/lib/orders/testOrders";

/**
 * Admin: deletes a test order (paid with a test card) from the admin orders list or its order
 * page. A refusal goes back where the button was; a deleted order's page is gone, so success
 * always lands on the admin orders list.
 */
export async function deleteTestOrderAction(fd: FormData) {
  const user = await getCurrentUser();
  if (!isAdmin(user)) redirect("/orders");
  const orderId = String(fd.get("orderId") ?? "");
  const back = String(fd.get("back") ?? "");
  // Only back to the admin list or this order's page, never somewhere a form could name.
  const onError = back.startsWith("/admin/orders") || back === `/orders/${orderId}` ? back : "/admin/orders";
  const res = await deleteTestOrder(orderId);
  if (!res.ok) redirect(`${onError}${onError.includes("?") ? "&" : "?"}error=${encodeURIComponent(res.message)}`);
  revalidatePath("/admin/orders");
  redirect(`/admin/orders?deleted=${encodeURIComponent(orderId.slice(-8).toUpperCase())}`);
}
