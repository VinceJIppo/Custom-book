"use client";

import { startTransition, useActionState } from "react";
import { savePetAction } from "@/app/pets/actions";
import type { SaveResult } from "@/lib/children/service";

export interface PetFormValues {
  id?: string;
  firstName: string;
  species: string;
  pronouns: string;
  look: string;
  about: string;
}

const input = "ss-input mt-1";

function FieldError({ text }: { text?: string }) {
  return text ? <span className="body-s mt-1 block text-persimmon">{text}</span> : null;
}

export function PetForm({ initial }: { initial: PetFormValues }) {
  const [state, action, pending] = useActionState<SaveResult | null, FormData>(savePetAction, null);
  const errors = state && !state.ok ? state.errors : {};

  return (
    <form
      // Submitted by hand so a refused save keeps what the parent typed (a form action resets the fields).
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        startTransition(() => action(fd));
      }}
      className="ss-card ss-card--piped space-y-5"
    >
      {initial.id && <input type="hidden" name="id" value={initial.id} />}
      {state && !state.ok && state.message && (
        <p className="ss-note ss-note--error" role="alert">
          {state.message}
        </p>
      )}
      <div className="grid gap-5 sm:grid-cols-2">
        <label className="block min-w-0">
          <span className="label">Name</span>
          <input name="firstName" required maxLength={40} defaultValue={initial.firstName} placeholder="Biscuit" autoComplete="off" className={input} />
          <FieldError text={errors.firstName} />
        </label>
        <label className="block min-w-0">
          <span className="label">What kind of animal?</span>
          <input name="species" required maxLength={40} defaultValue={initial.species} placeholder="Dog, cat, bunny..." autoComplete="off" className={input} />
          <FieldError text={errors.species} />
        </label>
      </div>
      <div className="min-w-0">
        <span className="label">Boy or girl</span> <span className="body-s text-ink-muted">optional</span>
        <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label="Boy or girl">
          {[
            ["he", "Boy"],
            ["she", "Girl"],
            ["they", "Not sure"],
          ].map(([v, l]) => (
            <label key={v} className="ss-option min-h-11 items-center">
              <input type="radio" name="pronouns" value={v} defaultChecked={initial.pronouns === v} className="ss-check" />
              {l}
            </label>
          ))}
        </div>
        <FieldError text={errors.pronouns} />
      </div>
      <label className="block">
        <span className="label">How they look</span> <span className="body-s text-ink-muted">optional; only needed if you don&apos;t add photos</span>
        <input name="look" maxLength={240} defaultValue={initial.look} placeholder="Fluffy golden coat, one floppy ear" className={input} />
        <FieldError text={errors.look} />
      </label>
      <label className="block">
        <span className="label">About them</span> <span className="body-s text-ink-muted">optional: what they love and what they&apos;re like</span>
        <textarea name="about" maxLength={300} rows={3} defaultValue={initial.about} placeholder="Chases leaves, steals socks and naps in the sunny spot by the door." className={input} />
        <FieldError text={errors.about} />
      </label>
      <button disabled={pending} className="ss-btn ss-btn--primary" data-testid="save-pet">
        {pending ? "Saving..." : initial.id ? "Save changes" : "Next: add photos"}
      </button>
    </form>
  );
}
