"use client";

import { startTransition, useActionState, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { StoryFormState } from "@/app/storyActions";
import { Star } from "@/components/brand/Star";

/** Characters left when a box starts counting them. */
const NEARLY_FULL = 100;

/** A box for the admin's own words, with a live count once it is nearly full. */
export function WordsBox({
  name,
  label,
  hint,
  max,
  rows = 4,
  placeholder,
  defaultValue = "",
  required = false,
  testId,
}: {
  name: string;
  label: string;
  hint?: string;
  max: number;
  rows?: number;
  placeholder?: string;
  defaultValue?: string;
  required?: boolean;
  testId?: string;
}) {
  const id = useId();
  const [left, setLeft] = useState(max - defaultValue.length);
  return (
    <div>
      <label htmlFor={id} className="block">
        <span className="font-semibold">{label}</span>
        {hint && <span className="block text-sm text-ink-muted">{hint}</span>}
      </label>
      <textarea
        id={id}
        name={name}
        rows={rows}
        maxLength={max}
        required={required}
        placeholder={placeholder}
        defaultValue={defaultValue}
        onChange={(e) => setLeft(max - e.currentTarget.value.length)}
        className="ss-input mt-1"
        aria-describedby={`${id}-left`}
        data-testid={testId}
      />
      <p id={`${id}-left`} className="mt-1 text-sm text-ink-muted empty:hidden" aria-live="polite">
        {left <= NEARLY_FULL ? `${left} ${left === 1 ? "character" : "characters"} left` : ""}
      </p>
    </div>
  );
}

const LOOKS = {
  primary: "ss-btn ss-btn--primary",
  secondary: "ss-btn ss-btn--secondary",
  danger: "ss-btn ss-btn--danger ss-btn--sm",
} as const;

/**
 * One of the story maker's forms: its boxes, its one button, and what the action refused just above that
 * button. The form is sent by hand, because React empties a form it sends itself, and nothing the admin
 * typed may be lost. Before the page's code has started, the browser sends it the ordinary way.
 */
export function StoryForm({
  action,
  hidden = {},
  button,
  busy,
  look = "secondary",
  star = false,
  after,
  className = "space-y-4",
  testId,
  children,
}: {
  action: (prev: StoryFormState | null, fd: FormData) => Promise<StoryFormState>;
  /** What the action needs to know besides what is typed. */
  hidden?: Record<string, string | number>;
  button: string;
  /** What the button says while the answer is on its way. */
  busy: string;
  look?: keyof typeof LOOKS;
  star?: boolean;
  /** A line under the button. */
  after?: ReactNode;
  className?: string;
  testId?: string;
  children?: ReactNode;
}) {
  const [state, send, pending] = useActionState(action, null);
  return (
    <form
      action={send}
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        startTransition(() => send(fd));
      }}
      className={className}
      data-testid={testId}
    >
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {children}
      {state?.message && (
        <p className="ss-note ss-note--error" role="alert">
          {state.message}
        </p>
      )}
      <div className="flex flex-col items-start gap-2">
        <button disabled={pending} className={`${LOOKS[look]} max-sm:w-full`}>
          {star && !pending && <Star />}
          {pending ? busy : button}
        </button>
        {after && <p className="body-s text-ink-muted">{after}</p>}
      </div>
    </form>
  );
}

/** Shows an element that is out of the window, and leaves the page alone when it isn't. */
export function bringIntoView(el: Pick<HTMLElement, "getBoundingClientRect" | "focus" | "scrollIntoView">, windowHeight: number) {
  const { top, bottom } = el.getBoundingClientRect();
  if (bottom > 0 && top < windowHeight) return;
  // The button that was pressed is gone, so a keyboard or a screen reader carries on from here.
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "center" });
}

/**
 * The panel that says what is under way. On a phone "Make this change" is far below it, and the page stays
 * where it is when the step starts, so the panel comes to the admin instead.
 */
export function WorkingPanel({ children }: { children: ReactNode }) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (panel.current) bringIntoView(panel.current, window.innerHeight);
  }, []);
  return (
    <section ref={panel} tabIndex={-1} role="status" className="ss-card ss-card--piped flex items-start gap-4" data-testid="story-working">
      {children}
    </section>
  );
}
