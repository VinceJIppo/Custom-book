"use client";

import { startTransition, useActionState, useState } from "react";
import { saveChildAction } from "@/app/actions";
import { BABY_EYE_COLORS, BABY_HAIR, BABY_HAIR_COLORS, BABY_HAIR_TEXTURES, BABY_SKIN_TONES, LESSONS } from "@/lib/schemas/child";
import { FAMILY_EXTRAS_LIVE } from "@/lib/features";

export interface ChildFormValues {
  id?: string;
  firstName: string;
  nickname: string;
  age: number | "";
  pronouns: string;
  colors: string;
  animals: string;
  foods: string;
  activities: string;
  petName: string;
  petType: string;
  friends: string;
  lesson: string;
  /** A newborn baby: no age and no photo; drawn from the baby fields below (preset keys, "" when not chosen). */
  newborn: boolean;
  babyHair: string;
  babyHairColor: string;
  babyHairTexture: string;
  babyEyeColor: string;
  babySkinTone: string;
  babyDetails: string;
}

/** Fields at the top of the form: their errors never open "More about them". */
const TOP_FIELDS = ["firstName", "nickname", "age", "pronouns", "newborn"];

const input = "ss-input mt-1";

function Field({ label, hint, error, className = "", children }: { label: string; hint?: string; error?: string; className?: string; children: React.ReactNode }) {
  return (
    <label className={`block min-w-0 ${className}`}>
      <span className="label">{label}</span>
      {hint && <span className="body-s ml-2 text-ink-muted">{hint}</span>}
      {children}
      {error && <span className="body-s mt-1 block text-persimmon">{error}</span>}
    </label>
  );
}

export function ChildForm({ initial }: { initial: ChildFormValues }) {
  const [state, action, pending] = useActionState(saveChildAction, null);
  const errors = state && !state.ok ? state.errors : {};
  const isPresetLesson = !initial.lesson || (LESSONS as readonly string[]).includes(initial.lesson);
  const [newborn, setNewborn] = useState(initial.newborn);
  const [babyHair, setBabyHair] = useState(initial.babyHair);
  const presetOptions = (map: Record<string, { label: string }>) =>
    Object.entries(map).map(([v, o]) => (
      <option key={v} value={v}>
        {o.label}
      </option>
    ));

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        startTransition(() => action(fd));
      }}
      className="space-y-6">
      {initial.id && <input type="hidden" name="id" value={initial.id} />}
      {state && !state.ok && state.message && (
        <div className="ss-note ss-note--error" role="alert">
          {state.message}
        </div>
      )}

      <div className="ss-card ss-card--piped">
        <fieldset className="grid gap-4 sm:grid-cols-2">
          <legend className="title mb-4">About your child</legend>
          {(FAMILY_EXTRAS_LIVE || initial.newborn) && (
            <label className="ss-option min-h-11 items-center justify-self-start sm:col-span-2">
              <input type="checkbox" name="newborn" checked={newborn} onChange={(e) => setNewborn(e.target.checked)} className="ss-check" />
              <span>
                This is a newborn baby <span className="body-s text-ink-muted">no photo needed</span>
              </span>
            </label>
          )}
          <Field label="First name" error={errors.firstName}>
            <input name="firstName" required defaultValue={initial.firstName} className={input} autoComplete="off" />
          </Field>
          <Field label="Nickname" hint="optional, used in the story" error={errors.nickname}>
            <input name="nickname" defaultValue={initial.nickname} className={input} autoComplete="off" />
          </Field>
          {/* A newborn has no age to give (the field is left out, so its rules can't block the save). */}
          {!newborn && (
            <Field label="Age" error={errors.age}>
              <input name="age" type="number" min={1} max={12} required defaultValue={initial.age} className={input} />
            </Field>
          )}
          <div className="min-w-0">
            <span className="label">Male or female</span>
            <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label="Male or female">
              {[
                ["he", "Male"],
                ["she", "Female"],
              ].map(([v, l]) => (
                <label key={v} className="ss-option min-h-11 items-center">
                  <input type="radio" name="pronouns" value={v} defaultChecked={initial.pronouns === v} required className="ss-check" />
                  {l}
                </label>
              ))}
            </div>
            {errors.pronouns && <span className="body-s mt-1 block text-persimmon">{errors.pronouns}</span>}
          </div>
        </fieldset>
      </div>

      {newborn && (
        <div className="ss-card ss-card--piped">
          <fieldset className="grid gap-4 sm:grid-cols-2">
            <legend className="title mb-2">How your baby looks</legend>
            <p className="body-s text-ink-muted sm:col-span-2">We draw your baby from these, so there&apos;s no photo to add.</p>
            <div className="min-w-0 sm:col-span-2">
              <span className="label">Hair</span>
              <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label="Hair">
                {Object.entries(BABY_HAIR).map(([v, h]) => (
                  <label key={v} className="ss-option min-h-11 items-center">
                    <input type="radio" name="babyHair" value={v} defaultChecked={initial.babyHair === v} onChange={() => setBabyHair(v)} required className="ss-check" />
                    {h.label}
                  </label>
                ))}
              </div>
              {errors["babyLook.hairAmount"] && <span className="body-s mt-1 block text-persimmon">{errors["babyLook.hairAmount"]}</span>}
            </div>
            {babyHair !== "none" && (
              <>
                <Field label="Hair color" error={errors["babyLook.hairColor"]}>
                  <select name="babyHairColor" required defaultValue={initial.babyHairColor} className={input}>
                    <option value="">Choose a color</option>
                    {presetOptions(BABY_HAIR_COLORS)}
                  </select>
                </Field>
                <Field label="Hair texture" hint="optional" error={errors["babyLook.hairTexture"]}>
                  <select name="babyHairTexture" defaultValue={initial.babyHairTexture} className={input}>
                    <option value="">Not sure</option>
                    {presetOptions(BABY_HAIR_TEXTURES)}
                  </select>
                </Field>
              </>
            )}
            <Field label="Eye color" error={errors["babyLook.eyeColor"]}>
              <select name="babyEyeColor" required defaultValue={initial.babyEyeColor} className={input}>
                <option value="">Choose a color</option>
                {presetOptions(BABY_EYE_COLORS)}
              </select>
            </Field>
            <Field label="Skin tone" error={errors["babyLook.skinTone"]}>
              <select name="babySkinTone" required defaultValue={initial.babySkinTone} className={input}>
                <option value="">Choose a skin tone</option>
                {presetOptions(BABY_SKIN_TONES)}
              </select>
            </Field>
            <Field label="Anything else" hint="optional" error={errors["babyLook.details"] ?? errors.babyLook} className="sm:col-span-2">
              <input name="babyDetails" maxLength={160} defaultValue={initial.babyDetails} placeholder="Chubby cheeks, a dimple, a little birthmark" className={input} autoComplete="off" />
            </Field>
          </fieldset>
        </div>
      )}

      <details
        open={!!initial.id || Object.keys(errors).some((k) => !TOP_FIELDS.includes(k) && !k.startsWith("babyLook"))}
        className="ss-card group space-y-4"
      >
        <summary className="ss-summary title">
          More about them <span className="body-s text-ink-muted">optional</span>
        </summary>
      <fieldset className="mt-4 grid gap-4 sm:grid-cols-2">
        <legend className="title mb-2">Favorite things</legend>
        <p className="body-s text-ink-muted sm:col-span-2">Separate with commas. These get woven into the story.</p>
        <Field label="Colors" error={errors["favorites.colors"]}>
          <input name="colors" defaultValue={initial.colors} placeholder="purple, gold" className={input} />
        </Field>
        <Field label="Animals" error={errors["favorites.animals"]}>
          <input name="animals" defaultValue={initial.animals} placeholder="otters, owls" className={input} />
        </Field>
        <Field label="Foods" error={errors["favorites.foods"]}>
          <input name="foods" defaultValue={initial.foods} placeholder="pancakes, strawberries" className={input} />
        </Field>
        <Field label="Activities" error={errors["favorites.activities"]}>
          <input name="activities" defaultValue={initial.activities} placeholder="dancing, building forts" className={input} />
        </Field>
      </fieldset>

      <fieldset className="mt-8 grid gap-4 sm:grid-cols-2">
        <legend className="title mb-4">Pets and friends</legend>
        <Field label="Pet's name" hint="optional" error={errors.petName}>
          <input name="petName" defaultValue={initial.petName} className={input} />
        </Field>
        <Field label="Pet type" hint="dog, cat, bunny..." error={errors.petType}>
          <input name="petType" defaultValue={initial.petType} className={input} />
        </Field>
        {FAMILY_EXTRAS_LIVE && <p className="body-s text-ink-muted sm:col-span-2">To draw your pet from photos, add them in Family &amp; friends.</p>}
        <Field label="Best friends" hint="first names, commas" error={errors.friends}>
          <input name="friends" defaultValue={initial.friends} className={input} />
        </Field>
        <Field label="A lesson to weave in" hint="optional" error={errors.lesson}>
          <select name="lesson" defaultValue={isPresetLesson ? initial.lesson : "__other"} className={input}>
            <option value="">None</option>
            {LESSONS.map((l) => (
              <option key={l} value={l}>
                {l.charAt(0).toUpperCase() + l.slice(1)}
              </option>
            ))}
            <option value="__other">Something else...</option>
          </select>
          <input name="lessonOther" defaultValue={isPresetLesson ? "" : initial.lesson} placeholder="If something else, describe it" aria-label="Another lesson" className={`${input} mt-2`} />
        </Field>
      </fieldset>
      </details>

      <button disabled={pending} className="ss-btn ss-btn--primary">
        {pending ? "Saving..." : initial.id ? "Save changes" : newborn ? "Next: draw your baby" : "Next: add photos"}
      </button>
    </form>
  );
}
