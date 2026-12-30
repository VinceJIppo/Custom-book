import { EmailText } from "@/components/EmailText";
import { KIND_LABELS, pageName, type FeedbackKind } from "@/lib/feedback/rules";
import type { ShownFeedback } from "@/lib/feedback/service";

/** Who said it: their account, or the name an admin typed. */
export function Who({ f }: { f: Pick<ShownFeedback, "user" | "saidBy"> }) {
  return f.user ? <EmailText email={f.user.email} /> : <>{f.saidBy || "Someone"}</>;
}

/** Problems stand out; the rest are quiet. */
export function KindPill({ kind }: { kind: string }) {
  return <span className={`ss-pill ${kind === "problem" ? "ss-pill--attention" : kind === "loved" ? "ss-pill--ready" : kind === "confusing" ? "ss-pill--working" : ""}`}>{KIND_LABELS[kind as FeedbackKind] ?? kind}</span>;
}

export const shotsOf = (f: Pick<ShownFeedback, "photoKeys">) => ((f.photoKeys as string[]) ?? []).length;

/** Where they were, in a few words: the page, and the book or order it was about. */
export function whereOf(f: Pick<ShownFeedback, "path" | "book" | "order">): string {
  return [f.path && pageName(f.path), f.book?.title || f.order?.bookTitle].filter(Boolean).join(": ");
}
