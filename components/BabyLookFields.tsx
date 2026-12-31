"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { BABY_EYE_COLORS, BABY_HAIR, BABY_HAIR_COLORS, BABY_HAIR_TEXTURES, BABY_SKIN_TONES } from "@/lib/schemas/child";

/** The baby fields' form names, before any row suffix. */
export type BabyField = "babyHair" | "babyHairColor" | "babyHairTexture" | "babyEyeColor" | "babySkinTone" | "babyDetails";

export interface BabyLookDefaults {
  babyHair?: string;
  babyHairColor?: string;
  babyHairTexture?: string;
  babyEyeColor?: string;
  babySkinTone?: string;
  babyDetails?: string;
}

const input = "ss-input mt-1";

function options(map: Record<string, { label: string }>) {
  return Object.entries(map).map(([v, o]) => (
    <option key={v} value={v}>
      {o.label}
    </option>
  ));
}

function Err({ text }: { text?: string }) {
  return text ? <span className="body-s mt-1 block text-persimmon">{text}</span> : null;
}

/**
 * How a newborn looks, for a baby drawn from words instead of photos: hair (none, a little, a lot),
 * hair color and texture (hidden with no hair), eye color, skin tone (picked from color samples, with
 * the chosen one's name beside the label) and, optionally, anything else.
 * Shared by the child form and the family screen; `name` turns a field into its form name there
 * (the family screen adds the row's key) and `label` names the group for screen readers.
 * errors are keyed like the server's checks ("babyLook.hairAmount").
 */
export function BabyLookFields({
  name = (f) => f,
  label = "",
  defaults = {},
  errors = {},
  details = true,
}: {
  name?: (field: BabyField) => string;
  label?: string;
  defaults?: BabyLookDefaults;
  errors?: Record<string, string | undefined>;
  details?: boolean;
}) {
  const [hair, setHair] = useState(defaults.babyHair ?? "");
  const [tone, setTone] = useState(defaults.babySkinTone ?? "");
  const tones = useRef<HTMLDivElement>(null);
  // A tap before the page's code ran ticked a sample without telling it: the name says what is ticked.
  useEffect(() => {
    const ticked = tones.current?.querySelector<HTMLInputElement>("input:checked");
    if (ticked) setTone(ticked.value);
  }, []);
  const group = (what: string) => (label ? `${label}: ${what.toLowerCase()}` : what);
  return (
    <>
      <div className="min-w-0 sm:col-span-2">
        <span className="label">Hair</span>
        <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label={group("Hair")}>
          {Object.entries(BABY_HAIR).map(([v, h]) => (
            <label key={v} className="ss-option min-h-11 items-center">
              <input type="radio" name={name("babyHair")} value={v} defaultChecked={defaults.babyHair === v} onChange={() => setHair(v)} required className="ss-check" />
              {h.label}
            </label>
          ))}
        </div>
        <Err text={errors["babyLook.hairAmount"]} />
      </div>
      {hair !== "none" && (
        <>
          <label className="block min-w-0">
            <span className="label">Hair color</span>
            <select name={name("babyHairColor")} required defaultValue={defaults.babyHairColor ?? ""} aria-label={label ? group("Hair color") : undefined} className={input}>
              <option value="">Choose a color</option>
              {options(BABY_HAIR_COLORS)}
            </select>
            <Err text={errors["babyLook.hairColor"]} />
          </label>
          <label className="block min-w-0">
            <span className="label">Hair texture</span>
            <span className="body-s ml-2 text-ink-muted">optional</span>
            <select name={name("babyHairTexture")} defaultValue={defaults.babyHairTexture ?? ""} aria-label={label ? group("Hair texture") : undefined} className={input}>
              <option value="">Not sure</option>
              {options(BABY_HAIR_TEXTURES)}
            </select>
            <Err text={errors["babyLook.hairTexture"]} />
          </label>
        </>
      )}
      <label className="block min-w-0">
        <span className="label">Eye color</span>
        <select name={name("babyEyeColor")} required defaultValue={defaults.babyEyeColor ?? ""} aria-label={label ? group("Eye color") : undefined} className={input}>
          <option value="">Choose a color</option>
          {options(BABY_EYE_COLORS)}
        </select>
        <Err text={errors["babyLook.eyeColor"]} />
      </label>
      <div className="min-w-0">
        <span className="label">Skin tone</span>
        {/* Each sample says its own name to a screen reader. */}
        <span className="body-s ml-2 text-ink-muted" aria-hidden="true" data-testid="skin-tone-name">
          {tone in BABY_SKIN_TONES ? BABY_SKIN_TONES[tone as keyof typeof BABY_SKIN_TONES].label : "Pick the closest"}
        </span>
        <div className="-ml-1 mt-1 grid max-w-[19rem] grid-cols-[repeat(auto-fill,minmax(44px,1fr))] gap-1" ref={tones} role="radiogroup" aria-label={group("Skin tone")}>
          {Object.entries(BABY_SKIN_TONES).map(([v, s]) => (
            <input
              key={v}
              type="radio"
              name={name("babySkinTone")}
              value={v}
              defaultChecked={defaults.babySkinTone === v}
              onChange={() => setTone(v)}
              required
              aria-label={s.label}
              title={s.label}
              className="ss-sample"
              style={{ "--sample": s.sample } as CSSProperties}
            />
          ))}
        </div>
        <Err text={errors["babyLook.skinTone"]} />
      </div>
      {details ? (
        <label className="block min-w-0 sm:col-span-2">
          <span className="label">Anything else</span>
          <span className="body-s ml-2 text-ink-muted">optional</span>
          <input name={name("babyDetails")} maxLength={160} defaultValue={defaults.babyDetails ?? ""} placeholder="Chubby cheeks, a dimple, a little birthmark" aria-label={label ? group("Anything else") : undefined} className={input} autoComplete="off" />
          <Err text={errors["babyLook.details"] ?? errors.babyLook} />
        </label>
      ) : (
        errors.babyLook && <Err text={errors.babyLook} />
      )}
    </>
  );
}
