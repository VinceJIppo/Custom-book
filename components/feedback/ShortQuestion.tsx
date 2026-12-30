"use client";

import { startTransition, useActionState } from "react";
import { answerQuestionAction, type FeedbackState } from "@/app/feedback/actions";
import { MESSAGE_MAX, QUESTIONS, type Question } from "@/lib/feedback/rules";

/** One short question for a tester, with a way to skip it. `id`: the book or the order it is about. It is never asked twice (lib/feedback). */
export function ShortQuestion({ question, id }: { question: Question; id: string }) {
  const [state, action, pending] = useActionState<FeedbackState | null, FormData>(answerQuestionAction, null);
  const { ask, hint } = QUESTIONS[question];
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
        startTransition(() => action(fd));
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
      <textarea id={`question-${question}`} name="message" required maxLength={MESSAGE_MAX} rows={3} className="ss-input" aria-describedby={`question-${question}-hint`} />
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
