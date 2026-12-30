import { FEEDBACK_KINDS, KIND_LABELS } from "@/lib/feedback/rules";

/** What the feedback is: one of four. */
export function KindPicker({ id, problem }: { id: string; problem?: string }) {
  return (
    <fieldset className="min-w-0" aria-describedby={problem ? `${id}-problem` : undefined}>
      <legend className="label">What is it?</legend>
      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {FEEDBACK_KINDS.map((k) => (
          <label key={k} className="ss-option min-h-11 items-center gap-2 !px-3">
            <input type="radio" name="kind" value={k} required className="ss-check shrink-0" />
            <span className="min-w-0">{KIND_LABELS[k]}</span>
          </label>
        ))}
      </div>
      {problem && (
        <span id={`${id}-problem`} className="body-s mt-1 block text-persimmon" role="alert">
          {problem}
        </span>
      )}
    </fieldset>
  );
}
