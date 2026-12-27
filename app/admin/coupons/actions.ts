"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isAdminEmail } from "@/lib/admin";
import { getCurrentUser } from "@/lib/auth";
import { createCoupon, setCouponOff, type CouponErrors } from "@/lib/coupons/service";

const FIELDS = ["note", "kind", "amount", "percent", "uses", "days"] as const;
export type CouponFormState = { errors: CouponErrors };

async function admin() {
  const me = await getCurrentUser();
  if (!isAdminEmail(me.email)) redirect("/");
  return me;
}

export async function createCouponAction(_prev: CouponFormState | null, fd: FormData): Promise<CouponFormState> {
  const me = await admin();
  const res = await createCoupon(me, { ...Object.fromEntries(FIELDS.map((f) => [f, fd.get(f) ?? undefined])), shipping: fd.get("shipping") === "on" });
  if (!res.ok) return { errors: res.errors };
  redirect(`/admin/coupons?show=${res.coupon.id}&made=1`);
}

export async function setCouponOffAction(fd: FormData) {
  const me = await admin();
  await setCouponOff(me, String(fd.get("id") ?? ""), fd.get("off") === "1");
  revalidatePath("/admin/coupons");
}
