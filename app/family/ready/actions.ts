"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { approveMany } from "@/lib/characters/ready";
import { safeReturnTo } from "@/lib/family";

/** What happened to the drawings that weren't used, by drawing, and the people used so far on this visit. */
export type ApproveAllState = { failed: Record<string, string>; approved: string[]; message?: string } | null;

const ids = (v: FormDataEntryValue | null) =>
  String(v ?? "")
    .split(",")
    .filter((id) => /^[a-z0-9]{8,40}$/i.test(id));

/** The page's address: who was used on this visit (for "Your family is ready"), whose drawings it shows, and where to go after. */
function readyHref(approved: string[], people: string[], returnTo: string) {
  const q = new URLSearchParams();
  if (approved.length) q.set("approved", approved.join(","));
  if (people.length) q.set("people", people.join(","));
  if (returnTo !== "/") q.set("returnTo", returnTo);
  const s = q.toString();
  return `/family/ready${s ? `?${s}` : ""}`;
}

/**
 * "Use these": every ticked drawing becomes that person's character, one at a time, through the
 * character page's own approval. All used: the page shows the family. Some not: the others are
 * used and each one left says why.
 */
export async function approveAllAction(_prev: ApproveAllState, fd: FormData): Promise<ApproveAllState> {
  const user = await getCurrentUser();
  const returnTo = safeReturnTo(fd.get("returnTo"));
  const before = ids(fd.get("approvedBefore"));
  const people = ids(fd.get("people")).slice(0, 12);
  const picks = [...fd.getAll("use"), ...[...fd.keys()].filter((k) => k.startsWith("use_")).flatMap((k) => fd.getAll(k))].map(String);
  if (!picks.length) return { failed: {}, approved: before, message: "Tick the drawings you want to use first." };
  const res = await approveMany(user.id, picks.slice(0, 24));
  const approved = [...new Set([...before, ...res.approved])];
  if (!Object.keys(res.failed).length) redirect(readyHref(approved, people, returnTo));
  revalidatePath("/family/ready");
  return { failed: res.failed, approved, message: res.approved.length ? "We used the others. The ones still here say why they weren't used." : undefined };
}
