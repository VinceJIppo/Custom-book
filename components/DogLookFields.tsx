import { DOG_COATS, DOG_EARS, DOG_EYES, DOG_SIZES, DOG_TAILS, type DogLook } from "@/lib/schemas/child";
import type { DogField } from "@/lib/children/dogLook";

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

function Optional() {
  return <span className="body-s ml-2 text-ink-muted">optional</span>;
}

/**
 * How a dog looks, in enough detail to draw it with no photo: breed or mix, size, coat colors and
 * type, markings, ears, tail, eyes, collar and anything else. Shared by the pet form and the family
 * screen; `name` turns a field into its form name there (the family screen adds the row's key) and
 * `label` names each group for screen readers. errors are keyed like the server's checks
 * ("petLook.size"). Sits inside a two-column grid.
 */
export function DogLookFields({
  name = (f) => f,
  label = "",
  defaults = {},
  errors = {},
}: {
  name?: (field: DogField) => string;
  label?: string;
  defaults?: Partial<DogLook>;
  errors?: Record<string, string | undefined>;
}) {
  const group = (what: string) => (label ? `${label}: ${what.toLowerCase()}` : what);
  const aria = (what: string) => (label ? group(what) : undefined);
  return (
    <>
      <label className="block min-w-0">
        <span className="label">Breed or mix</span>
        <Optional />
        <input name={name("dogBreed")} maxLength={60} defaultValue={defaults.breed ?? ""} placeholder="Terrier mix" aria-label={aria("Breed or mix")} className={input} autoComplete="off" />
        <Err text={errors["petLook.breed"]} />
      </label>
      <label className="block min-w-0">
        <span className="label">Coat colors</span>
        <input name={name("dogColors")} required minLength={3} maxLength={100} defaultValue={defaults.colors ?? ""} placeholder="Golden tan with a white chest" aria-label={aria("Coat colors")} className={input} autoComplete="off" />
        <Err text={errors["petLook.colors"]} />
      </label>
      <div className="min-w-0 sm:col-span-2">
        <span className="label">Size</span>
        <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label={group("Size")}>
          {Object.entries(DOG_SIZES).map(([v, o]) => (
            <label key={v} className="ss-option min-h-11 items-center">
              <input type="radio" name={name("dogSize")} value={v} defaultChecked={defaults.size === v} required className="ss-check" />
              <span>
                {o.label} <span className="body-s text-ink-muted">{o.hint}</span>
              </span>
            </label>
          ))}
        </div>
        <Err text={errors["petLook.size"]} />
      </div>
      <label className="block min-w-0">
        <span className="label">Coat</span>
        <select name={name("dogCoat")} required defaultValue={defaults.coat ?? ""} aria-label={aria("Coat")} className={input}>
          <option value="">Choose a coat</option>
          {options(DOG_COATS)}
        </select>
        <Err text={errors["petLook.coat"]} />
      </label>
      <label className="block min-w-0">
        <span className="label">Ears</span>
        <select name={name("dogEars")} required defaultValue={defaults.ears ?? ""} aria-label={aria("Ears")} className={input}>
          <option value="">Choose the ears</option>
          {options(DOG_EARS)}
        </select>
        <Err text={errors["petLook.ears"]} />
      </label>
      <label className="block min-w-0 sm:col-span-2">
        <span className="label">Markings</span>
        <Optional />
        <input name={name("dogMarkings")} maxLength={160} defaultValue={defaults.markings ?? ""} placeholder="White stripe down the nose, brown patch over the left eye" aria-label={aria("Markings")} className={input} autoComplete="off" />
        <Err text={errors["petLook.markings"]} />
      </label>
      <label className="block min-w-0">
        <span className="label">Tail</span>
        <Optional />
        <select name={name("dogTail")} defaultValue={defaults.tail ?? ""} aria-label={aria("Tail")} className={input}>
          <option value="">Not sure</option>
          {options(DOG_TAILS)}
        </select>
        <Err text={errors["petLook.tail"]} />
      </label>
      <label className="block min-w-0">
        <span className="label">Eyes</span>
        <Optional />
        <select name={name("dogEyes")} defaultValue={defaults.eyes ?? ""} aria-label={aria("Eyes")} className={input}>
          <option value="">Dark brown (most dogs)</option>
          {options(Object.fromEntries(Object.entries(DOG_EYES).filter(([k]) => k !== "dark-brown")))}
        </select>
        <Err text={errors["petLook.eyes"]} />
      </label>
      <label className="block min-w-0">
        <span className="label">Collar or bandana</span>
        <Optional />
        <input name={name("dogCollar")} maxLength={80} defaultValue={defaults.collar ?? ""} placeholder="Red collar with a bone-shaped tag" aria-label={aria("Collar or bandana")} className={input} autoComplete="off" />
        <Err text={errors["petLook.collar"]} />
      </label>
      <label className="block min-w-0">
        <span className="label">Anything else</span>
        <Optional />
        <input name={name("dogDetails")} maxLength={200} defaultValue={defaults.details ?? ""} placeholder="Grey muzzle, one ear flips inside out" aria-label={aria("Anything else")} className={input} autoComplete="off" />
        <Err text={errors["petLook.details"] ?? errors.petLook} />
      </label>
    </>
  );
}
