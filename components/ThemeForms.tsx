"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { draftThemeAction, saveThemeAction, type ThemeFormState } from "@/app/actions";
import { ART_STYLES, ART_STYLE_LABELS, THEME_CAST_MAX, THEME_PALETTE_MAX, THEME_PALETTE_MIN, WHIMSY_LABELS, type ThemeConfig } from "@/lib/schemas/theme";
import { HOUSE_VOICES } from "@/lib/schemas/storyRules";
import { VOICES } from "@/lib/schemas/voices";
import { ALL_SECTIONS, FAMILY_PART_LABELS, FAMILY_PARTS, FILLED_FROM_FIELD, notesText, onlyStory, planText, SAMPLE_ROWS, SECTIONS_FIELD, storyPages, type Starter } from "@/lib/storyEdit";
import { Star } from "@/components/brand/Star";
import { useAskBeforeLeaving } from "@/components/useAskBeforeLeaving";

/** The outline of a box with something wrong. It stays beside the ring of a box being typed in. */
const WRONG = "aria-invalid:border-persimmon aria-invalid:outline-2 aria-invalid:outline-persimmon";
const input = `ss-input mt-1 ${WRONG}`;
/** A box with its name above it, and room over the name when the page brings it into view. */
const field = "block scroll-mt-4";
const card = "ss-card grid gap-4 sm:grid-cols-2";

function keep(action: (fd: FormData) => void) {
  return (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => action(fd));
  };
}

type Errors = Record<string, string>;

/** Everything wrong at a place in the theme, or in any part of it, each thing once. */
const wrongAt = (errors: Errors, k: string) => [...new Set(Object.entries(errors).filter(([at]) => at === k || at.startsWith(`${k}.`)).map(([, text]) => text))];

/** What a box with something wrong is given: the outline, and the place the page goes to (showFirstProblem). */
const mark = (errors: Errors, k: string) => (wrongAt(errors, k).length ? { "aria-invalid": true } : {});
/** The same for a box with no name on the page, which says what is wrong when it is reached. */
const markBy = (errors: Errors, k: string, id: string) => (wrongAt(errors, k).length ? { "aria-invalid": true, "aria-describedby": id } : {});

/**
 * What is wrong with a box. It stands between the box and its name, not under the box: a page plan is taller
 * than a phone's window, and this has to be seen with the top of it.
 */
function FieldError({ errors, k, id }: { errors: Errors; k: string; id?: string }) {
  const wrong = wrongAt(errors, k);
  if (!wrong.length) return null;
  return (
    <span id={id} className="mt-1 block text-sm font-semibold text-persimmon">
      {wrong.map((text) => (
        <span key={text} className="block">
          {text}
        </span>
      ))}
    </span>
  );
}

/** Takes the admin to the first box with something wrong, however far up the form it is: into view with its name, and ready to type in. */
export function showFirstProblem(form: Pick<HTMLFormElement, "querySelector"> | null) {
  const box = form?.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (!box) return;
  box.focus({ preventScroll: true });
  (box.closest("label, fieldset, [data-row]") ?? box).scrollIntoView({ block: "start" });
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
function PaletteFields({ palette, errors, onEdit }: { palette: string[]; errors: Errors; onEdit: () => void }) {
  const [colors, setColors] = useState(() => palette.map((hex, i) => ({ key: i, hex })));
  // The two buttons change the theme as much as a box does, and the form doesn't hear of a button.
  const add = () => {
    setColors((all) => [...all, { key: Math.max(...all.map((x) => x.key)) + 1, hex: all[all.length - 1].hex }]);
    onEdit();
  };
  const remove = (key: number) => {
    setColors((all) => all.filter((x) => x.key !== key));
    onEdit();
  };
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
              className={`h-12 w-16 cursor-pointer rounded-[var(--radius-sm)] border-[1.5px] border-ink-muted bg-paper-raised p-1 ${WRONG}`}
              {...markBy(errors, "artDirection.palette", "wrong-palette")}
            />
            {colors.length > THEME_PALETTE_MIN && (
              <button type="button" onClick={() => remove(c.key)} aria-label={`Remove palette color ${i + 1}`} className="ss-link min-h-11 px-1 text-sm">
                Remove
              </button>
            )}
          </div>
        ))}
      </div>
      {colors.length < THEME_PALETTE_MAX && (
        // Starts as a copy of the last color; left that way, it isn't saved twice (saveThemeAction).
        <button type="button" onClick={add} className="ss-link min-h-11 text-sm" data-testid="add-color">
          Add a color
        </button>
      )}
    </>
  );
}

/** The theme's one ready-made story: its card and idea, the family's parts, and the page plan its books follow. */
function StorySections({ config, starter, errors }: { config: ThemeConfig; starter: Starter; errors: Errors }) {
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
        <label className={field}>
          <span className="font-semibold">Title</span>
          <FieldError errors={errors} k="starters.0.title" />
          <input name="storyTitle" defaultValue={starter.title} required maxLength={60} className={input} {...mark(errors, "starters.0.title")} />
        </label>
        <label className={field}>
          <span className="font-semibold">Trait</span> <span className="text-sm text-ink-muted">the one thing the story builds</span>
          <FieldError errors={errors} k="starters.0.trait" />
          <input name="storyTrait" defaultValue={starter.trait ?? ""} maxLength={24} className={input} {...mark(errors, "starters.0.trait")} />
        </label>
        <label className={`${field} sm:col-span-2`}>
          <span className="font-semibold">Summary</span> <span className="text-sm text-ink-muted">one or two sentences that give nothing away</span>
          <FieldError errors={errors} k="starters.0.summary" />
          <textarea name="storySummary" defaultValue={starter.summary ?? ""} rows={2} maxLength={200} className={input} {...mark(errors, "starters.0.summary")} />
        </label>
        <label className={field}>
          <span className="font-semibold">Voice</span>
          <FieldError errors={errors} k="starters.0.voice" />
          <select name="storyVoice" defaultValue={starter.voice ?? ""} className={input} {...mark(errors, "starters.0.voice")}>
            {!starter.voice && <option value="">Not chosen yet</option>}
            {voices.map((v) => (
              <option key={v} value={v}>
                {VOICES[v].label}
              </option>
            ))}
          </select>
        </label>
        <label className={field}>
          <span className="font-semibold">Make-believe</span>
          <FieldError errors={errors} k="starters.0.whimsy" />
          <select name="storyWhimsy" defaultValue={String(starter.whimsy ?? "")} className={input} {...mark(errors, "starters.0.whimsy")}>
            {!starter.whimsy && <option value="">Not chosen yet</option>}
            {Object.entries(WHIMSY_LABELS).map(([level, label]) => (
              <option key={level} value={level}>
                {level} of 5: {label}
              </option>
            ))}
          </select>
        </label>
        <label className={`${field} sm:col-span-2`}>
          <span className="font-semibold">Idea</span> <span className="text-sm text-ink-muted">the whole story in a few sentences, ending included</span>
          <FieldError errors={errors} k="starters.0.idea" />
          <textarea name="storyIdea" defaultValue={starter.idea} rows={6} required maxLength={600} className={input} {...mark(errors, "starters.0.idea")} />
        </label>
        <label className={`${field} sm:col-span-2`}>
          <span className="font-semibold">Pages before the adventure starts</span> <span className="text-sm text-ink-muted">2 to 8, or leave it empty for the usual</span>
          <FieldError errors={errors} k="starters.0.openingPages" />
          <input name="storyOpeningPages" type="number" min={2} max={8} defaultValue={starter.openingPages ?? ""} className={`${input} max-w-40`} {...mark(errors, "starters.0.openingPages")} />
        </label>
      </section>

      <section className={card} data-testid="family-parts-section">
        <div className="sm:col-span-2">
          <h2 className="title">Family parts</h2>
          <p className="mt-1 text-sm text-ink-muted">What each person does when they are added to a book. The story itself never needs them.</p>
        </div>
        {parts.map((k) => (
          <label key={k} className={field}>
            <span className="font-semibold">{FAMILY_PART_LABELS[k]}</span>
            <FieldError errors={errors} k={`familyParts.${k}`} />
            <textarea name={`part_${k}`} defaultValue={config.familyParts?.[k] ?? ""} rows={4} maxLength={220} className={input} {...mark(errors, `familyParts.${k}`)} />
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
        <label className={field}>
          <span className="font-semibold">What happens on each page</span> <span className="text-sm text-ink-muted">{pages} lines, one for each page, or none for no plan. The numbers only help you count.</span>
          <FieldError errors={errors} k="starters.0.plan.pages" />
          <textarea name="planPages" defaultValue={planText(plan)} rows={pages} className={input} {...mark(errors, "starters.0.plan.pages")} />
        </label>
        <fieldset className="min-w-0">
          <legend className="font-semibold">
            Sample pages <span className="text-sm font-normal text-ink-muted">optional, up to {SAMPLE_ROWS}, written the way the book should sound</span>
          </legend>
          <div className="mt-1 space-y-3">
            {Array.from({ length: SAMPLE_ROWS }, (_, i) => (
              <div key={i} data-row className="scroll-mt-4">
                <FieldError errors={errors} k={`starters.0.plan.samples.${i}`} id={`wrong-sample${i}`} />
                <div className="grid gap-2 sm:grid-cols-[7rem_1fr] sm:items-start">
                  <input name={`sample${i}page`} type="number" min={1} max={pages} defaultValue={plan?.samples[i]?.page ?? ""} placeholder="Page" aria-label={`Sample ${i + 1} page number`} className={`${input} max-w-28`} {...markBy(errors, `starters.0.plan.samples.${i}.page`, `wrong-sample${i}`)} />
                  <textarea name={`sample${i}text`} defaultValue={plan?.samples[i]?.text ?? ""} rows={3} maxLength={400} placeholder="The words on that page" aria-label={`Sample ${i + 1} words`} className={input} {...markBy(errors, `starters.0.plan.samples.${i}.text`, `wrong-sample${i}`)} />
                </div>
              </div>
            ))}
          </div>
        </fieldset>
        <label className={field}>
          <span className="font-semibold">Notes</span> <span className="text-sm text-ink-muted">optional, up to 4, one per line, like what must not be told early or a line to keep word for word</span>
          <FieldError errors={errors} k="starters.0.plan.notes" />
          <textarea name="planNotes" defaultValue={notesText(plan)} rows={4} className={input} {...mark(errors, "starters.0.plan.notes")} />
        </label>
      </section>
    </>
  );
}

/** Every box of the editor, filled from the theme when it is first drawn: a new key fills them all again. */
function ThemeBoxes({ config, errors: err, onEdit }: { config: ThemeConfig; errors: Errors; onEdit: () => void }) {
  // A box for every character a theme may have: one with no box would be lost on save.
  const cast = Array.from({ length: THEME_CAST_MAX }, (_, i) => config.supportingCast[i] ?? { name: "", role: "", look: "" });
  const starter = onlyStory(config);
  return (
    <>
      <section className={`${card} ss-card--piped`}>
        <label className={field}>
          <span className="font-semibold">Name</span>
          <FieldError errors={err} k="name" />
          <input name="name" defaultValue={config.name} required maxLength={60} className={input} {...mark(err, "name")} />
        </label>
        <label className={field}>
          <span className="font-semibold">Genre</span>
          <FieldError errors={err} k="genre" />
          <input name="genre" defaultValue={config.genre ?? ""} maxLength={40} className={input} {...mark(err, "genre")} />
        </label>
        <label className={`${field} sm:col-span-2`}>
          <span className="font-semibold">Pitch</span> <span className="text-sm text-ink-muted">one or two sentences; &quot;The child&quot; becomes the child&apos;s name</span>
          <FieldError errors={err} k="pitch" />
          <textarea name="pitch" defaultValue={config.pitch} rows={2} maxLength={400} className={input} {...mark(err, "pitch")} />
        </label>
        <label className={`${field} sm:col-span-2`}>
          <span className="font-semibold">Setting</span>
          <FieldError errors={err} k="setting" />
          <textarea name="setting" defaultValue={config.setting} rows={2} maxLength={400} className={input} {...mark(err, "setting")} />
        </label>
        <div>
          <div className="flex gap-3">
            <label className={`${field} min-w-0 flex-1`}>
              <span className="font-semibold">Ages from</span>
              <input name="ageMin" type="number" min={1} max={12} defaultValue={config.ageRange[0]} className={input} {...markBy(err, err.ageRange ? "ageRange" : "ageRange.0", "wrong-ages")} />
            </label>
            <label className={`${field} min-w-0 flex-1`}>
              <span className="font-semibold">to</span>
              <input name="ageMax" type="number" min={1} max={12} defaultValue={config.ageRange[1]} className={input} {...markBy(err, err.ageRange ? "ageRange" : "ageRange.1", "wrong-ages")} />
            </label>
          </div>
          <FieldError errors={err} k="ageRange" id="wrong-ages" />
        </div>
      </section>

      {starter && <StorySections config={config} starter={starter} errors={err} />}

      <section className="ss-card">
        <h2 className="title">Supporting cast</h2>
        <p className="mt-1 text-sm text-ink-muted">Original characters only, up to {THEME_CAST_MAX}. &quot;Look&quot; is what the illustrator draws.</p>
        <div className="mt-3 space-y-3">
          {cast.map((c, i) => (
            <div key={i} data-row className="scroll-mt-4">
              <FieldError errors={err} k={`supportingCast.${i}`} id={`wrong-cast${i}`} />
              <div className="grid gap-2 sm:grid-cols-[1fr_1fr_2fr]">
                <input name={`cast${i}name`} defaultValue={c.name} placeholder="Name" aria-label={`Cast member ${i + 1} name`} maxLength={60} className={input} {...markBy(err, `supportingCast.${i}.name`, `wrong-cast${i}`)} />
                <input name={`cast${i}role`} defaultValue={c.role} placeholder="Role" aria-label={`Cast member ${i + 1} role`} maxLength={80} className={input} {...markBy(err, `supportingCast.${i}.role`, `wrong-cast${i}`)} />
                <input name={`cast${i}look`} defaultValue={c.look} placeholder="Looks like..." aria-label={`Cast member ${i + 1} look`} maxLength={240} className={input} {...markBy(err, `supportingCast.${i}.look`, `wrong-cast${i}`)} />
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className={card}>
        <label className={field}>
          <span className="font-semibold">Story beats</span> <span className="text-sm text-ink-muted">one per line, in order</span>
          <FieldError errors={err} k="storyBeats" />
          <textarea name="storyBeats" defaultValue={config.storyBeats.join("\n")} rows={8} className={input} {...mark(err, "storyBeats")} />
        </label>
        <label className={field}>
          <span className="font-semibold">Story rules</span> <span className="text-sm text-ink-muted">one per line</span>
          <FieldError errors={err} k="contentRules" />
          <textarea name="contentRules" defaultValue={config.contentRules.join("\n")} rows={8} className={input} {...mark(err, "contentRules")} />
        </label>
        <label className={`${field} sm:col-span-2`}>
          <span className="font-semibold">Special-talent idea</span> <span className="text-sm text-ink-muted">optional</span>
          <FieldError errors={err} k="powerIdeas" />
          <input name="powerIdeas" defaultValue={config.powerIdeas ?? ""} maxLength={300} className={input} {...mark(err, "powerIdeas")} />
        </label>
      </section>

      <section className={card}>
        <label className={field}>
          <span className="font-semibold">Default art style</span>
          <FieldError errors={err} k="artDirection.defaultStyle" />
          <select name="defaultStyle" defaultValue={config.artDirection.defaultStyle} className={input} {...mark(err, "artDirection.defaultStyle")}>
            {ART_STYLES.map((s) => (
              <option key={s} value={s}>
                {ART_STYLE_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
        <label className={field}>
          <span className="font-semibold">Mood</span>
          <FieldError errors={err} k="artDirection.mood" />
          <input name="mood" defaultValue={config.artDirection.mood} maxLength={200} className={input} {...mark(err, "artDirection.mood")} />
        </label>
        <fieldset className="min-w-0 scroll-mt-4 sm:col-span-2">
          <legend className="font-semibold">Palette</legend>
          <FieldError errors={err} k="artDirection.palette" id="wrong-palette" />
          <PaletteFields palette={config.artDirection.palette} errors={err} onEdit={onEdit} />
        </fieldset>
      </section>
    </>
  );
}

/**
 * The theme editor. `filledFrom` is the fingerprint of the theme it is given (getOwnTheme): every save says
 * which theme its boxes were filled from, so one left open never undoes what was changed somewhere else.
 */
export function ThemeEditor({ themeId, config, filledFrom }: { themeId: string; config: ThemeConfig; filledFrom: string }) {
  const form = useRef<HTMLFormElement>(null);
  /** How often anything was typed, to tell whether that went on while a save was on its way. */
  const edits = useRef(0);
  const [unsaved, setUnsaved] = useState(false);
  /** What the boxes hold: the theme they were filled from, or what our own last save stored. */
  const [holds, setHolds] = useState(filledFrom);
  /** The theme from the server these boxes have already had, or have gone past with a save of their own. */
  const [had, setHad] = useState(filledFrom);
  /** Counted up to fill every box afresh. */
  const [fill, setFill] = useState(0);
  const [state, action, pending] = useActionState(async (prev: ThemeFormState | null, fd: FormData) => {
    const typed = edits.current;
    const answer = await saveThemeAction(prev, fd);
    if (!answer.ok || !answer.filledFrom) return answer;
    setHolds(answer.filledFrom);
    setHad(filledFrom);
    if (edits.current === typed) {
      setUnsaved(false);
      // Nothing new was stored, so nothing new will come from the server: show the words as they are stored now.
      if (answer.filledFrom === filledFrom) setFill((n) => n + 1);
    }
    return answer;
  }, null);
  // The theme as it is stored came in (after a save, with its title tidied and Theo turned back into the child):
  // the boxes show it. Never over anything typed since: those words stay, with what they were typed over.
  if (!unsaved && filledFrom !== had) {
    setHad(filledFrom);
    setHolds(filledFrom);
    setFill(fill + 1);
  }
  const onEdit = () => {
    edits.current++;
    setUnsaved(true);
  };
  useAskBeforeLeaving(unsaved, form);
  useEffect(() => {
    if (state?.errors) showFirstProblem(form.current);
  }, [state]);
  return (
    // autoComplete: a page loaded again starts from the stored theme. Some browsers would put the old words back
    // into the boxes, beside a fingerprint that is new.
    <form ref={form} onSubmit={keep(action)} onChange={onEdit} autoComplete="off" className="space-y-6" data-testid="theme-editor">
      <input type="hidden" name="themeId" value={themeId} />
      <input type="hidden" name={FILLED_FROM_FIELD} value={holds} />
      <ThemeBoxes key={fill} config={config} errors={state?.errors ?? {}} onEdit={onEdit} />

      <div className="flex flex-wrap items-center gap-3">
        <button disabled={pending} className="ss-btn ss-btn--primary" data-testid="save-theme">
          {pending ? "Saving..." : "Save theme"}
        </button>
        {state?.message && (
          <span role="status" className={`ss-note ${state.ok ? "ss-note--success" : "ss-note--error"}`}>
            {state.message}
            {state.changed && (
              <a href={`/themes/${themeId}`} target="_blank" rel="noopener" className="ss-link flex min-h-11 items-center">
                Open the theme in a new tab
              </a>
            )}
          </span>
        )}
      </div>
    </form>
  );
}
