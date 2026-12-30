"use client";

import { useEffect, useState } from "react";
import { answerQuestionAction, type FeedbackState } from "@/app/feedback/actions";
import { PagePicker } from "@/components/feedback/PagePicker";
import { fillIn, whenSignedOut } from "@/components/feedback/trail";
import { useSend } from "@/components/feedback/useSend";
import { askedAbout, MESSAGE_MAX, QUESTIONS, type Question, type StoryPageChoice } from "@/lib/feedback/rules";

/** What was answered or skipped since this tab was loaded: the browser's Back shows the page as it was before that. */
const answered = new Set<string>();
/** What was half written: the page around the question may change under it, such as when the words are approved. */
const drafts = new Map<string, { message: string; page?: number | "all" }>();
whenSignedOut(() => {
  answered.clear();
  drafts.clear();
});

/**
 * One short question for a tester, with a way to skip it. `id`: the book or the order it is about, and `pages`
 * the book's story, to pick one from. It is never asked twice (lib/feedback).
 */
export function ShortQuestion({ question, id, pages }: { question: Question; id: string; pages?: StoryPageChoice[] }) {
  const { state, action, pending, send } = useSend<FeedbackState>(answerQuestionAction);
  const { ask, hint } = QUESTIONS[question];
  const about = askedAbout(question, id);
  const [before] = useState(() => answered.has(about));
  const [draft] = useState(() => drafts.get(about));
  const page = state?.typed?.storyPage ?? draft?.page;
  const done = !!state?.sent;
  useEffect(() => {
    if (!done) return;
    answered.add(about);
    drafts.delete(about);
  }, [done, about]);
  if (before) return null;
  if (state?.sent) {
    return (
      <p className="ss-note" role="status" data-testid="question-done">
        {state.skipped ? "Skipped. If something comes to mind, tap Send feedback on any page." : "Thank you. We have it."}
      </p>
    );
  }
  return (
    <form
      action={action}
      // Sent by hand, so an answer that needs fixing is still there. Skip sends no answer, so it needs none.
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const by = (e.nativeEvent as SubmitEvent).submitter;
        if (by instanceof HTMLButtonElement && by.name) fd.set(by.name, by.value);
        fillIn(fd);
        send(fd);
      }}
      onChange={(e) => {
        const fd = new FormData(e.currentTarget);
        const at = String(fd.get("storyPage") ?? "all");
        drafts.set(about, { message: String(fd.get("message") ?? ""), page: at === "all" ? at : Number(at) });
      }}
      className="ss-card space-y-3"
      data-testid={`question-${question}`}
    >
      <input type="hidden" name="question" value={question} />
      <input type="hidden" name="id" value={id} />
      <p className="eyebrow">A question for our testers</p>
      <label className="title block" htmlFor={`question-${question}`}>
        {ask}
      </label>
      <p id={`question-${question}-hint`} className="body-s text-ink-muted">
        {hint}
      </p>
      <textarea id={`question-${question}`} name="message" required maxLength={MESSAGE_MAX} rows={3} defaultValue={state?.typed?.message ?? draft?.message} className="ss-input" aria-describedby={`question-${question}-hint`} />
      {pages && pages.length > 0 && <PagePicker pages={pages} chosen={page} whole="No page in particular" />}
      {state?.message && !pending && (
        <p className="ss-note ss-note--error" role="alert">
          {state.message}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <button className="ss-btn ss-btn--secondary ss-btn--sm" disabled={pending} data-testid="question-send">
          {pending ? "Sending..." : "Send answer"}
        </button>
        <button name="skip" value="1" formNoValidate className="ss-btn ss-btn--secondary ss-btn--sm" disabled={pending} data-testid="question-skip">
          Skip
        </button>
      </div>
    </form>
  );
}
