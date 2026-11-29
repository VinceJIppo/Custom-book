"use server";

import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { approveAccount, blockAccount, declineAccount, unblockAccount } from "@/lib/accounts/approval";

export async function decideAccountAction(fd: FormData) {
  const me = await getCurrentUser();
  const userId = String(fd.get("userId") ?? "");
  const decision = fd.get("decision");
  const res =
    decision === "approve"
      ? await approveAccount(me, userId)
      : decision === "block"
        ? await blockAccount(me, userId)
        : decision === "unblock"
          ? await unblockAccount(me, userId)
          : await declineAccount(me, userId);
  const back = String(fd.get("back") ?? "") === "users" ? "/admin/users" : "/admin/accounts";
  redirect(`${back}?${res.ok ? (decision === "block" ? "blocked=1" : "done=1") : `error=${encodeURIComponent(res.message)}`}`);
}
