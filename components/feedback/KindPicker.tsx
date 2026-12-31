import { ABOUT_LABELS, FEEDBACK_ABOUT, FEEDBACK_KINDS, KIND_LABELS, type FeedbackAbout, type FeedbackKind } from "@/lib/feedback/rules";

/** One of a few, as big as a thumb. */
function Choice<T extends string>({ id, name, legend, options, labels, chosen, problem }: { id: string; name: string; legend: string; options: readonly T[]; labels: Record<T, string>; chosen?: T | null; problem?: string }) {
  return (
    <fieldset className="min-w-0" aria-describedby={problem ? `${id}-problem` : undefined}>
      <legend className="label">{legend}</legend>
      <div className={`mt-2 grid grid-cols-2 gap-2 ${options.some((o) => labels[o].length > 12) ? "" : "sm:grid-cols-4"}`}>
        {options.map((o) => (
          <label key={o} className="ss-option min-h-11 items-center gap-2 !px-3">
            <input type="radio" name={name} value={o} required defaultChecked={o === chosen} className="ss-check shrink-0" />
            <span className="min-w-0">{labels[o]}</span>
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

/** What the feedback is: one of four. */
export const KindPicker = ({ id, chosen, problem }: { id: string; chosen?: FeedbackKind | null; problem?: string }) => <Choice id={id} name="kind" legend="What is it?" options={FEEDBACK_KINDS} labels={KIND_LABELS} chosen={chosen} problem={problem} />;

/** Which part of StoryStar it is about. */
export const AboutPicker = ({ id, chosen, problem }: { id: string; chosen?: FeedbackAbout | null; problem?: string }) => (
  <Choice id={id} name="about" legend="What is it about?" options={FEEDBACK_ABOUT} labels={ABOUT_LABELS} chosen={chosen} problem={problem} />
);
