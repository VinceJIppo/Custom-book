"use server";

import { headers } from "next/headers";
import { getOptionalUser } from "@/lib/auth";
import { answerQuestion, sendFeedback, type FeedbackField } from "@/lib/feedback/service";
import { isAbout, isKind, isQuestion, type FeedbackAbout, type FeedbackKind } from "@/lib/feedback/rules";
import { sentPhotoBytes } from "@/lib/images/sentPhoto";

/** What a form shows after a send. `sent` counts up, so a second send says thank you again. */
export interface FeedbackState {
  sent?: number;
  skipped?: boolean;
  /** Its screenshots couldn't be kept, though the words were. */
  lost?: boolean;
  message?: string;
  field?: FeedbackField;
  /** What was filled in, when it wasn't sent: without the page's code the form comes back new. */
  typed?: { kind?: FeedbackKind; about?: FeedbackAbout; message: string; storyPage?: number | "all" };
}

const text = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" ? v : "";
};
const files = async (fd: FormData, k: string) => Promise.all(fd.getAll(k).flatMap((f) => (f instanceof File && f.size > 0 ? [sentPhotoBytes(f)] : [])));

function typedIn(fd: FormData): FeedbackState["typed"] {
  const [kind, about, page] = [text(fd, "kind"), text(fd, "about"), text(fd, "storyPage")];
  return { kind: isKind(kind) ? kind : undefined, about: isAbout(about) ? about : undefined, message: text(fd, "message"), storyPage: page === "all" ? page : /^\d{1,3}$/.test(page) ? Number(page) : undefined };
}

/** What the form's own code filled in (components/feedback/trail.ts). */
const sentWith = async (fd: FormData) => ({ userAgent: (await headers()).get("user-agent"), screen: text(fd, "screen"), trail: text(fd, "trail") });

const SIGNED_OUT: FeedbackState = { message: "You're signed out, so this wasn't sent. Sign in, then send it again." };

/** From the Send feedback button (components/feedback/FeedbackForm.tsx). */
export async function sendFeedbackAction(prev: FeedbackState | null, fd: FormData): Promise<FeedbackState> {
  const user = await getOptionalUser();
  if (!user) return { ...SIGNED_OUT, sent: prev?.sent, typed: typedIn(fd) };
  const res = await sendFeedback({
    user,
    kind: text(fd, "kind"),
    about: text(fd, "about"),
    message: text(fd, "message"),
    path: text(fd, "path"),
    reading: text(fd, "reading"),
    storyPage: text(fd, "storyPage"),
    photos: await files(fd, "photos"),
    ...(await sentWith(fd)),
  });
  return res.ok ? { sent: (prev?.sent ?? 0) + 1, lost: !!res.lost } : { sent: prev?.sent, message: res.message, field: res.field, typed: typedIn(fd) };
}

/** An answer to one of the short questions, or Skip (components/feedback/ShortQuestion.tsx). */
export async function answerQuestionAction(_prev: FeedbackState | null, fd: FormData): Promise<FeedbackState> {
  const user = await getOptionalUser();
  if (!user) return { ...SIGNED_OUT, typed: typedIn(fd) };
  const question = text(fd, "question");
  if (!isQuestion(question)) return { message: "Please reload the page and try again." };
  const skip = text(fd, "skip") === "1";
  const res = await answerQuestion({ user, question, id: text(fd, "id"), skip, message: text(fd, "message"), storyPage: text(fd, "storyPage"), ...(await sentWith(fd)) });
  return res.ok ? { sent: 1, skipped: skip } : { message: res.message, field: res.field, typed: typedIn(fd) };
}
