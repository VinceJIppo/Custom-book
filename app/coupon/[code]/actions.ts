"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { couponPath, readCode } from "@/lib/coupons/rules";
import { saveCoupon } from "@/lib/coupons/service";

/** "Save coupon": it waits on the account until they buy. A coupon that stopped working meanwhile says so on its own page. */
export async function saveCouponAction(fd: FormData) {
  const user = await getCurrentUser();
  const code = readCode(fd.get("code"));
  if (!code) redirect("/");
  const res = await saveCoupon(user.id, code);
  // A test coupon makes them a tester: the button for that is in the layout, which the browser otherwise keeps.
  if (res.ok) revalidatePath("/", "layout");
  redirect(`${couponPath(code)}${res.ok ? "?saved=1" : ""}`);
}
