"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isAdminEmail } from "@/lib/admin";
import { getCurrentUser } from "@/lib/auth";
import { tellFixed } from "@/lib/feedback/notify";
import { addFeedback, deleteFeedback, getFeedback, giveBook, sortFeedback, type FeedbackField } from "@/lib/feedback/service";
import { addTester, stopTesting } from "@/lib/feedback/testers";
import { sentPhotoBytes } from "@/lib/images/sentPhoto";
import { log } from "@/lib/log";

const LIST = "/admin/feedback";
const text = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" ? v : "";
};

async function admin() {
  const me = await getCurrentUser();
  if (!isAdminEmail(me.email)) redirect("/");
  return me;
}

export interface AddState {
  message: string;
  field?: FeedbackField;
}

/** Adds what someone said in person or by text. */
export async function addFeedbackAction(_prev: AddState | null, fd: FormData): Promise<AddState> {
  const me = await admin();
  const photos: Buffer[] = [];
  for (const f of fd.getAll("photos")) if (f instanceof File && f.size > 0) photos.push(await sentPhotoBytes(f));
  const res = await addFeedback(me, { who: text(fd, "who"), kind: text(fd, "kind"), about: text(fd, "about"), message: text(fd, "message"), photos });
  if (!res.ok) return { message: res.message, field: res.field };
  revalidatePath(LIST);
  redirect(`${LIST}/${res.id}?added=${res.lost ? "lost" : "1"}`);
}

/** Saves what is done with it, and tells the people who raised it when it is fixed and "Email them" is ticked. */
export async function sortFeedbackAction(fd: FormData) {
  await admin();
  const id = text(fd, "id");
  const sorted = await sortFeedback(id, {
    kind: text(fd, "kind"),
    about: text(fd, "about"),
    status: text(fd, "status"),
    adminNote: text(fd, "adminNote"),
    sameAsId: fd.has("sameAsId") ? text(fd, "sameAsId") : undefined,
  });
  const given = fd.has("bookId") ? await giveBook(id, text(fd, "bookId")) : sorted;
  const res = sorted.ok ? given : sorted;
  const f = fd.has("tellThem") ? await getFeedback(id) : null;
  const { told, missed } = f ? await tellFixed(f, text(fd, "fixedNote")) : { told: 0, missed: 0 };
  revalidatePath(LIST);
  // Put with another one in the same go, it has that one's status, and the people are told from there.
  const elsewhere = !!f?.sameAsId;
  const went = [res.ok ? "saved=1" : `error=${encodeURIComponent(res.message)}`, told && `told=${told}`, missed && `missed=${missed}`, elsewhere && "elsewhere=1"].filter(Boolean).join("&");
  redirect(`${LIST}/${encodeURIComponent(id)}?${went}`);
}

export async function deleteFeedbackAction(fd: FormData) {
  const me = await admin();
  const id = text(fd, "id");
  if (await deleteFeedback(id)) log.info("An admin deleted some feedback", { adminId: me.id, feedbackId: id });
  revalidatePath(LIST);
  redirect(`${LIST}?deleted=1`);
}

/** An admin can be a tester too: the button is in the layout, which their browser otherwise keeps as it was. */
const redrawLayout = () => revalidatePath("/", "layout");

/** Makes an account a tester, from the Feedback page or the Users page. */
export async function addTesterAction(fd: FormData) {
  await admin();
  const res = await addTester(text(fd, "email"));
  if (res.ok) redrawLayout();
  redirect(`${LIST}?${res.ok ? "tester=added" : `testerError=${encodeURIComponent(res.message)}`}#testers`);
}

export async function stopTestingAction(fd: FormData) {
  await admin();
  await stopTesting(text(fd, "userId"));
  redrawLayout();
  redirect(`${LIST}?tester=stopped#testers`);
}
