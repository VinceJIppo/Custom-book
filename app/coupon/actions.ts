"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { CODE_TEXT_MAX } from "@/lib/coupons/rules";
import { dropSavedCoupon, saveCoupon } from "@/lib/coupons/service";

/** Shows the page the coupon box is on again (a buy page or the cart), with new prices to come. */
function show(at: FormDataEntryValue | null) {
  const path = String(at ?? "");
  if (path === "/cart" || /^\/books\/[a-z0-9]+\/order$/i.test(path)) revalidatePath(path);
}

/** A code typed or pasted at checkout: saved on the account like one from its link, so it comes off this order. */
export async function enterCouponAction(_prev: { message: string; code: string } | null, fd: FormData): Promise<{ message: string; code: string } | null> {
  const user = await getCurrentUser();
  const code = String(fd.get("code") ?? "").slice(0, CODE_TEXT_MAX);
  const res = await saveCoupon(user.id, code);
  if (!res.ok) return { message: res.message, code };
  // A test coupon makes them a tester: the button for that is in the layout.
  revalidatePath("/", "layout");
  show(fd.get("at"));
  return null;
}

export async function removeCouponAction(fd: FormData) {
  const user = await getCurrentUser();
  await dropSavedCoupon(user.id);
  show(fd.get("at"));
}
