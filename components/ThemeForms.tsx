"use client";

import { startTransition, useActionState, useState } from "react";
import { draftThemeAction, saveThemeAction } from "@/app/actions";
import { ART_STYLES, ART_STYLE_LABELS, THEME_CAST_MAX, THEME_PALETTE_MAX, THEME_PALETTE_MIN, WHIMSY_LABELS, type FamilyParts, type ThemeConfig } from "@/lib/schemas/theme";
import { HOUSE_VOICES } from "@/lib/schemas/storyRules";
import { VOICES } from "@/lib/schemas/voices";
import { ALL_SECTIONS, FAMILY_PARTS, notesText, onlyStory, planText, SAMPLE_ROWS, SECTIONS_FIELD, storyPages, type Starter } from "@/lib/storyEdit";
import { Star } from "@/components/brand/Star";

const input = "ss-input mt-1";
const card = "ss-card grid gap-4 sm:grid-cols-2";

function keep(action: (fd: FormData) => void) {
  return (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => action(fd));
  };
}

function FieldError({ errors, k }: { errors: Record<string, string>; k: string }) {
  const msg = errors[k] ?? Object.entries(errors).find(([key]) => key.startsWith(`${k}.`))?.[1];
  return msg ? <span className="mt-1 block text-sm font-semibold text-persimmon">{msg}</span> : null;
}

export function DraftThemeForm() {
  const [state, action, pending] = useActionState(draftThemeAction, null);
  return (
    <form onSubmit={keep(action)} className="ss-card ss-card--piped space-y-4">
      <label className="block">
        <span className="font-semibold">What does the child love?</span>
        <textarea
          name="description"
          rows={4}
          maxLength={1000}
          required
          data-testid="theme-description"
          placeholder="She's obsessed with bees and gardens, loves the color yellow, and wants to be a scientist. She gets nervous about the dark."
          className={input}
        />
      </label>
      <label className="block max-w-40">
        <span className="font-semibold">Child&apos;s age</span> <span className="text-sm text-ink-muted">optional</span>
        <input name="age" type="number" min={1} max={12} className={input} />
      </label>
      {state?.message && (
        <p role="alert" className="ss-note ss-note--error">
          {state.message}
        </p>
      )}
      <button disabled={pending} className="ss-btn ss-btn--primary" data-testid="draft-theme">
        {!pending && <Star />}
        {pending ? "Dreaming up a world..." : "Draft my theme"}
      </button>
    </form>
  );
}

/**
 * The theme's own colors, each with its picker. A color picker always holds a color, so there is one
 * only for each color the theme really has: an empty spare one would be saved as white.
 */
function PaletteFields({ palette }: { palette: string[] }) {
  const [colors, setColors] = useState(() => palette.map((hex, i) => ({ key: i, hex })));
  return (
    <>
      <div className="mt-2 flex flex-wrap gap-3">
        {colors.map((c, i) => (
          <div key={c.key} className="flex flex-col items-center">
            <input
              type="color"
              name={`palette${i}`}
              aria-label={`Palette color ${i + 1}`}
              value={c.hex}
              onChange={(e) => setColors((all) => all.map((x) => (x.key === c.key ? { ...x, hex: e.target.value } : x)))}
              className="h-12 w-16 cursor-pointer rounded-[var(--radius-sm)] border-[1.5px] border-ink-muted bg-paper-raised p-1"
            />
            {colors.length > THEME_PALETTE_MIN && (
              <button type="button" onClick={() => setColors((all) => all.filter((x) => x.key !== c.key))} aria-label={`Remove palette color ${i + 1}`} className="ss-link min-h-11 px-1 text-sm">
                Remove
              </button>
            )}
          </div>
        ))}
      </div>
      {colors.length < THEME_PALETTE_MAX && (
        // Starts as a copy of the last color; left that way, it isn't saved twice (saveThemeAction).
        <button type="button" onClick={() => setColors((all) => [...all, { key: Math.max(...all.map((x) => x.key)) + 1, hex: all[all.length - 1].hex }])} className="ss-link min-h-11 text-sm" data-testid="add-color">
          Add a color
        </button>
      )}
    </>
  );
}

const PART_LABELS: Record<keyof FamilyParts, string> = {
  grownUp: "A grown-up",
  partner: "The other grandparent",
  youngerChild: "A younger child",
  olderChild: "An older child",
  withoutGrownUp: "A book with no grown-up",
};

/** The theme's one ready-made story: its card and idea, the family's parts, and the page plan its books follow. */
function StorySections({ config, starter, errors }: { config: ThemeConfig; starter: Starter; errors: Record<string, string> }) {
  const { plan } = starter;
  const pages = storyPages(starter);
  // The two voices of the parents' stories, and the story's own if it is told in another.
  const voices = [...new Set([...HOUSE_VOICES, ...(starter.voice ? [starter.voice] : [])])];
  const parts = FAMILY_PARTS.filter((k) => k !== "partner" || config.forGrandparents || config.familyParts?.partner);
  return (
    <>
      {/* Which boxes this form has: a form without this line leaves the story exactly as it is. */}
      <input type="hidden" name={SECTIONS_FIELD} value={ALL_SECTIONS} />
      <section className={card} data-testid="story-section">
        <div className="sm:col-span-2">
          <h2 className="title">Story</h2>
          <p className="mt-1 text-sm text-ink-muted">The title, summary, trait and make-believe are what parents see on a story&apos;s card.</p>
        </div>
        <label className="block">
          <span className="font-semibold">Title</span>
          <input name="storyTitle" defaultValue={starter.title} required maxLength={60} className={input} />
          <FieldError errors={errors} k="starters.0.title" />
        </label>
        <label className="block">
          <span className="font-semibold">Trait</span> <span className="text-sm text-ink-muted">the one thing the story builds</span>
          <input name="storyTrait" defaultValue={starter.trait ?? ""} maxLength={24} className={input} />
          <FieldError errors={errors} k="starters.0.trait" />
        </label>
        <label className="block sm:col-span-2">
          <span className="font-semibold">Summary</span> <span className="text-sm text-ink-muted">one or two sentences that give nothing away</span>
          <textarea name="storySummary" defaultValue={starter.summary ?? ""} rows={2} maxLength={200} className={input} />
          <FieldError errors={errors} k="starters.0.summary" />
        </label>
        <label className="block">
          <span className="font-semibold">Voice</span>
          <select name="storyVoice" defaultValue={starter.voice ?? ""} className={input}>
            {!starter.voice && <option value="">Not chosen yet</option>}
            {voices.map((v) => (
              <option key={v} value={v}>
                {VOICES[v].label}
              </option>
            ))}
          </select>
          <FieldError errors={errors} k="starters.0.voice" />
        </label>
        <label className="block">
          <span className="font-semibold">Make-believe</span>
          <select name="storyWhimsy" defaultValue={String(starter.whimsy ?? "")} className={input}>
            {!starter.whimsy && <option value="">Not chosen yet</option>}
            {Object.entries(WHIMSY_LABELS).map(([level, label]) => (
              <option key={level} value={level}>
                {level} of 5: {label}
              </option>
            ))}
          </select>
          <FieldError errors={errors} k="starters.0.whimsy" />
        </label>
        <label className="block sm:col-span-2">
          <span className="font-semibold">Idea</span> <span className="text-sm text-ink-muted">the whole story in a few sentences, ending included</span>
          <textarea name="storyIdea" defaultValue={starter.idea} rows={6} required maxLength={600} className={input} />
          <FieldError errors={errors} k="starters.0.idea" />
        </label>
        <label className="block sm:col-span-2">
          <span className="font-semibold">Pages before the adventure starts</span> <span className="text-sm text-ink-muted">2 to 8, or leave it empty for the usual</span>
          <input name="storyOpeningPages" type="number" min={2} max={8} defaultValue={starter.openingPages ?? ""} className={`${input} max-w-40`} />
          <FieldError errors={errors} k="starters.0.openingPages" />
        </label>
      </section>

      <section className={card} data-testid="family-parts-section">
        <div className="sm:col-span-2">
          <h2 className="title">Family parts</h2>
          <p className="mt-1 text-sm text-ink-muted">What each person does when they are added to a book. The story itself never needs them.</p>
        </div>
        {parts.map((k) => (
          <label key={k} className="block">
            <span className="font-semibold">{PART_LABELS[k]}</span>
            <textarea name={`part_${k}`} defaultValue={config.familyParts?.[k] ?? ""} rows={4} maxLength={220} className={input} />
            <FieldError errors={errors} k={`familyParts.${k}`} />
          </label>
        ))}
      </section>

      <section className="ss-card space-y-4" data-testid="page-plan-section">
        <div>
          <h2 className="title">Page plan</h2>
          <p className="mt-1 text-sm text-ink-muted">
            Say &quot;the child&quot; and &quot;a grown-up&quot; here. In the samples write {"{child}"} and {"{grownup}"}.
          </p>
        </div>
        <label className="block">
          <span className="font-semibold">What happens on each page</span> <span className="text-sm text-ink-muted">{pages} lines, one for each page, or none for no plan. The numbers only help you count.</span>
          <textarea name="planPages" defaultValue={planText(plan)} rows={pages} className={input} />
          <FieldError errors={errors} k="starters.0.plan.pages" />
        </label>
        <fieldset className="min-w-0">
          <legend className="font-semibold">
            Sample pages <span className="text-sm font-normal text-ink-muted">optional, up to {SAMPLE_ROWS}, written the way the book should sound</span>
          </legend>
          <div className="mt-1 space-y-3">
            {Array.from({ length: SAMPLE_ROWS }, (_, i) => (
              <div key={i} className="grid gap-2 sm:grid-cols-[7rem_1fr] sm:items-start">
                <input name={`sample${i}page`} type="number" min={1} max={pages} defaultValue={plan?.samples[i]?.page ?? ""} placeholder="Page" aria-label={`Sample ${i + 1} page number`} className={`${input} max-w-28`} />
                <textarea name={`sample${i}text`} defaultValue={plan?.samples[i]?.text ?? ""} rows={3} maxLength={400} placeholder="The words on that page" aria-label={`Sample ${i + 1} words`} className={input} />
              </div>
            ))}
          </div>
          <FieldError errors={errors} k="starters.0.plan.samples" />
        </fieldset>
        <label className="block">
          <span className="font-semibold">Notes</span> <span className="text-sm text-ink-muted">optional, up to 4, one per line, like what must not be told early or a line to keep word for word</span>
          <textarea name="planNotes" defaultValue={notesText(plan)} rows={4} className={input} />
          <FieldError errors={errors} k="starters.0.plan.notes" />
        </label>
      </section>
    </>
  );
}

export function ThemeEditor({ themeId, config }: { themeId: string; config: ThemeConfig }) {
  const [state, action, pending] = useActionState(saveThemeAction, null);
  const err = state?.errors ?? {};
  // A box for every character a theme may have: one with no box would be lost on save.
  const cast = Array.from({ length: THEME_CAST_MAX }, (_, i) => config.supportingCast[i] ?? { name: "", role: "", look: "" });
  const starter = onlyStory(config);
  return (
    <form onSubmit={keep(action)} className="space-y-6" data-testid="theme-editor">
      <input type="hidden" name="themeId" value={themeId} />
      <section className={`${card} ss-card--piped`}>
        <label className="block">
          <span className="font-semibold">Name</span>
          <input name="name" defaultValue={config.name} required maxLength={60} className={input} />
          <FieldError errors={err} k="name" />
        </label>
        <label className="block">
          <span className="font-semibold">Genre</span>
          <input name="genre" defaultValue={config.genre ?? ""} maxLength={40} className={input} />
        </label>
        <label className="block sm:col-span-2">
          <span className="font-semibold">Pitch</span> <span className="text-sm text-ink-muted">one or two sentences; &quot;The child&quot; becomes the child&apos;s name</span>
          <textarea name="pitch" defaultValue={config.pitch} rows={2} maxLength={400} className={input} />
          <FieldError errors={err} k="pitch" />
        </label>
        <label className="block sm:col-span-2">
          <span className="font-semibold">Setting</span>
          <textarea name="setting" defaultValue={config.setting} rows={2} maxLength={400} className={input} />
          <FieldError errors={err} k="setting" />
        </label>
        <div className="flex gap-3">
          <label className="block min-w-0 flex-1">
            <span className="font-semibold">Ages from</span>
            <input name="ageMin" type="number" min={1} max={12} defaultValue={config.ageRange[0]} className={input} />
          </label>
          <label className="block min-w-0 flex-1">
            <span className="font-semibold">to</span>
            <input name="ageMax" type="number" min={1} max={12} defaultValue={config.ageRange[1]} className={input} />
          </label>
        </div>
        <FieldError errors={err} k="ageRange" />
      </section>

      {starter && <StorySections config={config} starter={starter} errors={err} />}

      <section className="ss-card">
        <h2 className="title">Supporting cast</h2>
        <p className="mt-1 text-sm text-ink-muted">Original characters only, up to {THEME_CAST_MAX}. &quot;Look&quot; is what the illustrator draws.</p>
        <div className="mt-3 space-y-3">
          {cast.map((c, i) => (
            <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1fr_2fr]">
              <input name={`cast${i}name`} defaultValue={c.name} placeholder="Name" aria-label={`Cast member ${i + 1} name`} maxLength={60} className={input} />
              <input name={`cast${i}role`} defaultValue={c.role} placeholder="Role" aria-label={`Cast member ${i + 1} role`} maxLength={80} className={input} />
              <input name={`cast${i}look`} defaultValue={c.look} placeholder="Looks like..." aria-label={`Cast member ${i + 1} look`} maxLength={240} className={input} />
            </div>
          ))}
        </div>
        <FieldError errors={err} k="supportingCast" />
      </section>

      <section className={card}>
        <label className="block">
          <span className="font-semibold">Story beats</span> <span className="text-sm text-ink-muted">one per line, in order</span>
          <textarea name="storyBeats" defaultValue={config.storyBeats.join("\n")} rows={8} className={input} />
          <FieldError errors={err} k="storyBeats" />
        </label>
        <label className="block">
          <span className="font-semibold">Story rules</span> <span className="text-sm text-ink-muted">one per line</span>
          <textarea name="contentRules" defaultValue={config.contentRules.join("\n")} rows={8} className={input} />
          <FieldError errors={err} k="contentRules" />
        </label>
        <label className="block sm:col-span-2">
          <span className="font-semibold">Special-talent idea</span> <span className="text-sm text-ink-muted">optional</span>
          <input name="powerIdeas" defaultValue={config.powerIdeas ?? ""} maxLength={300} className={input} />
        </label>
      </section>

      <section className={card}>
        <label className="block">
          <span className="font-semibold">Default art style</span>
          <select name="defaultStyle" defaultValue={config.artDirection.defaultStyle} className={input}>
            {ART_STYLES.map((s) => (
              <option key={s} value={s}>
                {ART_STYLE_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="font-semibold">Mood</span>
          <input name="mood" defaultValue={config.artDirection.mood} maxLength={200} className={input} />
        </label>
        <fieldset className="min-w-0 sm:col-span-2">
          <legend className="font-semibold">Palette</legend>
          <PaletteFields palette={config.artDirection.palette} />
          <FieldError errors={err} k="artDirection.palette" />
        </fieldset>
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <button disabled={pending} className="ss-btn ss-btn--primary" data-testid="save-theme">
          {pending ? "Saving..." : "Save theme"}
        </button>
        {state?.message && (
          <span role="status" className={`ss-note ${state.ok ? "ss-note--success" : "ss-note--error"}`}>
            {state.message}
          </span>
        )}
      </div>
    </form>
  );
}
