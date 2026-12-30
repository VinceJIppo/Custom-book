"use server";

import { headers } from "next/headers";
import { getOptionalUser } from "@/lib/auth";
import { answerQuestion, sendFeedback, type FeedbackField } from "@/lib/feedback/service";
import { isQuestion } from "@/lib/feedback/rules";

/** What a form shows after a send. `sent` counts up, so a second send says thank you again. */
export interface FeedbackState {
  sent?: number;
  skipped?: boolean;
  /** Its screenshots couldn't be kept, though the words were. */
  lost?: boolean;
  message?: string;
  field?: FeedbackField;
}

const text = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" ? v : "";
};
const files = async (fd: FormData, k: string) => Promise.all(fd.getAll(k).flatMap((f) => (f instanceof File && f.size > 0 ? [f.arrayBuffer().then((b) => Buffer.from(b))] : [])));

const SIGNED_OUT: FeedbackState = { message: "You're signed out, so this wasn't sent. Sign in, then send it again." };

/** From the Send feedback button (components/feedback/FeedbackForm.tsx). */
export async function sendFeedbackAction(prev: FeedbackState | null, fd: FormData): Promise<FeedbackState> {
  const user = await getOptionalUser();
  if (!user) return { ...SIGNED_OUT, sent: prev?.sent };
  const res = await sendFeedback({ user, kind: text(fd, "kind"), message: text(fd, "message"), path: text(fd, "path"), userAgent: (await headers()).get("user-agent"), photos: await files(fd, "photos") });
  return res.ok ? { sent: (prev?.sent ?? 0) + 1, lost: !!res.lost } : { sent: prev?.sent, message: res.message, field: res.field };
}

/** An answer to one of the three short questions, or Skip (components/feedback/ShortQuestion.tsx). */
export async function answerQuestionAction(_prev: FeedbackState | null, fd: FormData): Promise<FeedbackState> {
  const user = await getOptionalUser();
  if (!user) return SIGNED_OUT;
  const question = text(fd, "question");
  if (!isQuestion(question)) return { message: "Please reload the page and try again." };
  const skip = text(fd, "skip") === "1";
  const res = await answerQuestion({ user, question, id: text(fd, "id"), skip, message: text(fd, "message"), userAgent: (await headers()).get("user-agent") });
  return res.ok ? { sent: 1, skipped: skip } : { message: res.message, field: res.field };
}
