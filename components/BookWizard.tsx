"use client";

import { startTransition, useActionState, useState } from "react";
import Link from "next/link";
import { createBookAction } from "@/app/actions";
import { ART_STYLES, ART_STYLE_LABELS, type ArtStyle } from "@/lib/schemas/theme";
import { DEFAULT_STORY_LENGTH, READING_LEVELS, READING_LEVEL_RULES, STORY_LENGTHS, type ReadingLevel } from "@/lib/schemas/book";
import { DEFAULT_VOICE, VOICES, VOICE_IDS, type VoiceId } from "@/lib/schemas/voices";
import type { CostEstimate } from "@/lib/cost/estimate";
import { Star } from "@/components/brand/Star";
import { DreamBoxes } from "./DreamBoxes";
import { CastNeeded, CastPicker, type CastOption } from "./CastPicker";
import type { Portrait } from "@/lib/books/thumbs";
import { SampleButton, useSampleReader } from "./SampleReader";
import { ThemeSamples } from "./ThemeSamples";
import { useReady } from "./useReady";

export interface WizardTheme {
  id: string;
  slug: string;
  name: string;
  pitch: string;
  palette: string[];
  defaultStyle: ArtStyle;
  ageRange: [number, number];
  cast: string[];
  /** Sample page pictures for the card. */
  samples?: string[];
  /** Ready-made story ideas for this theme, and where each one's whole sample book is read, when it has one (lib/samples). */
  starters?: Array<{ id: string; title: string; idea: string; voice?: VoiceId; length?: number; dreams?: { question: string; ideas: string[]; max: number } | null; wordsKept?: boolean; sampleHref?: string | null }>;
  /** The story needs a grown-up from the family, and how many people it has room for. */
  needsGrownUp?: boolean;
  maxCast?: number;
}

export interface WizardProps {
  child: { id: string; name: string; age: number; petName: string | null; petType: string | null; friend: string | null; lesson: string | null; picture?: Portrait | null };
  themes: WizardTheme[];
  defaultReadingLevel: ReadingLevel;
  estimates: Record<number, CostEstimate>;
  storyProvider: string;
  /** Art styles with an approved character for this child. */
  approvedStyles: string[];
  /** True when a real image provider is on, so a character is required. */
  needsCharacter: boolean;
  /** Other people who can be in the story. */
  people: CastOption[];
}

const input = "ss-input mt-1";

export function BookWizard({ child, themes, defaultReadingLevel, estimates, storyProvider, approvedStyles, needsCharacter, people }: WizardProps) {
  const ready = useReady();
  const [answered, setAnswered] = useState(false);
  const [state, action, pending] = useActionState(createBookAction, null);
  const [themeId, setThemeId] = useState<string | null>(null);
  const theme = themes.find((t) => t.id === themeId) ?? null;
  const [style, setStyle] = useState<ArtStyle | null>(null);
  // The ready-made story picked ("" for a brand-new one). It sets the book's voice and length, as in the
  // parents' form, until the admin picks others: a story written for one voice isn't tested in another.
  const [starterId, setStarterId] = useState("");
  const starter = theme?.starters?.find((s) => s.id === starterId);
  const [pickedVoice, setPickedVoice] = useState<VoiceId | null>(null);
  const [pickedLength, setPickedLength] = useState<number | null>(null);
  const voice = pickedVoice ?? starter?.voice ?? DEFAULT_VOICE;
  const length = pickedLength ?? starter?.length ?? DEFAULT_STORY_LENGTH;
  const pickStory = (from: WizardTheme | null, id: string) => {
    const story = from?.starters?.find((s) => s.id === id);
    setStarterId(id);
    if (story?.voice) setPickedVoice(null);
    // Every ready-made story has a length: its own, or the usual one.
    if (story) setPickedLength(null);
  };
  /** Picking a theme picks its first ready-made story too. */
  const pickTheme = (t: WizardTheme) => {
    if (t.id !== themeId) pickStory(t, t.starters?.[0]?.id ?? "");
    setThemeId(t.id);
  };
  const [dreams, setDreams] = useState<string[]>([]);
  const [level, setLevel] = useState<ReadingLevel>(defaultReadingLevel);
  const [speed, setSpeed] = useState<"now" | "overnight">("now");
  const est = estimates[length];
  const sample = useSampleReader({ heroName: child.name, busy: pending });
  const suggested = state && !state.ok ? themes.filter((t) => state.suggestedThemeIds?.includes(t.slug)) : [];

  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          startTransition(() => action(fd));
        }}
        className="space-y-8">
        <input type="hidden" name="childId" value={child.id} />
        <input type="hidden" name="themeId" value={themeId ?? ""} />

        <section>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="title">1. Pick a theme</h2>
            <Link href="/themes/new" className="ss-link text-sm">
              or create your own
            </Link>
          </div>
          <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3" role="radiogroup" aria-label="Theme">
            {themes.map((t) => {
              const selected = t.id === themeId;
              const ageOk = child.age >= t.ageRange[0] - 1 && child.age <= t.ageRange[1] + 1;
              return (
                <button
                  type="button"
                  key={t.id}
                  role="radio"
                  aria-checked={selected}
                  data-testid={`theme-${t.slug}`}
                  onClick={() => {
                    pickTheme(t);
                    setStyle((s) => s ?? ((approvedStyles[0] as ArtStyle | undefined) ?? t.defaultStyle));
                  }}
                  className={`min-w-0 overflow-hidden rounded-[var(--radius-md)] border-2 bg-paper-raised text-left transition ${selected ? "border-delft" : "border-line hover:border-delft"}`}
                >
                  <ThemeSamples samples={t.samples} palette={t.palette} name={t.name} />
                  <div className="p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="title">{t.name}</span>
                      {selected && <Star className="text-persimmon" />}
                    </div>
                    <p className="mt-1 text-sm text-ink-muted">{t.pitch.replace(/^The child/, child.name)}</p>
                    <p className="mt-2 text-xs text-ink-muted">
                      With {t.cast.join(", ")} · ages {t.ageRange[0]} to {t.ageRange[1]}
                      {!ageOk && " · may not fit this age"}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {theme?.starters?.length ? (
          <fieldset key={theme.id} data-testid="starters" className="min-w-0">
            <legend className="title">Pick a story</legend>
            <p className="mt-1 text-sm text-ink-muted">
              {starter?.wordsKept
              ? <>This story keeps its approved words, with your family&apos;s names in them.</>
              : <>A ready-made story is written faster and has been tried and tested. Either way it&apos;s written fresh around {child.name} and everyone you add.</>}
            </p>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              {theme.starters.map((st) => (
                <div key={st.id} className="flex min-w-0 flex-col gap-2">
                  <label className="ss-option min-w-0 flex-1">
                    <input type="radio" name="starterId" value={st.id} checked={starterId === st.id} onChange={() => pickStory(theme, st.id)} className="ss-check mt-0.5 shrink-0" data-testid={`starter-${st.id}`} />
                    <span className="min-w-0">
                      <span className="block font-semibold">{st.title}</span>
                      <span className="mt-1 block text-sm text-ink-muted">{st.idea.replace(/\bthe child\b/gi, child.name)}</span>
                    </span>
                  </label>
                  {st.sampleHref && <SampleButton story={st} href={st.sampleHref} open={sample.open} />}
                </div>
              ))}
              <label className="ss-option min-w-0">
                <input type="radio" name="starterId" value="" checked={starterId === ""} onChange={() => pickStory(theme, "")} className="ss-check mt-0.5 shrink-0" data-testid="starter-new" />
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-2 font-semibold">
                    A brand-new story <span className="ss-pill ss-pill--attention">Experimental</span>
                  </span>
                  <span className="mt-1 block text-sm text-ink-muted">We invent a new plot just for {child.name}. Takes a little longer, and results can vary more than a ready-made story.</span>
                </span>
              </label>
            </div>
          </fieldset>
        ) : null}

        <CastPicker heroId={child.id} heroName={child.name} heroPicture={child.picture} people={people} petName={child.petName} petType={child.petType} friend={child.friend} style={style ?? theme?.defaultStyle ?? null} needsCharacter={needsCharacter} needsGrownUp={theme?.needsGrownUp} max={theme?.maxCast} onAnswered={setAnswered} />

        {starter?.dreams && <DreamBoxes {...starter.dreams} dreams={dreams} onChange={setDreams} />}

        <fieldset disabled={!theme} className={`min-w-0 ${theme ? "" : "opacity-40"}`}>
          <legend className="title">2. Book options</legend>
          <div className="ss-card mt-3 grid min-w-0 gap-5 sm:grid-cols-2">
            <div className="min-w-0 sm:col-span-2" role="radiogroup" aria-label="Story voice">
              <span className="font-semibold">Story voice</span> <span className="text-sm text-ink-muted">how the book sounds read aloud</span>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                {VOICE_IDS.map((id) => {
                  const v = VOICES[id];
                  return (
                    <label
                      key={id}
                      data-testid={`voice-${id}`}
                      className="ss-option min-w-0"
                    >
                      <input type="radio" name="voice" value={id} checked={voice === id} onChange={() => setPickedVoice(id)} className="ss-check mt-0.5 shrink-0" />
                      <span className="min-w-0">
                        <span className="block font-semibold">
                          {v.label}
                          {id === DEFAULT_VOICE && <span className="ss-pill ml-2">default</span>}
                        </span>
                        <span className="block text-sm text-ink-muted">{v.description}</span>
                        <span className="mt-1 block whitespace-pre-line text-sm italic">{v.sample}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
            <label className="block">
              <span className="font-semibold">Story length</span>
              <select name="length" value={length} onChange={(e) => setPickedLength(Number(e.target.value))} className={input}>
                {(starter?.wordsKept ? [starter.length ?? DEFAULT_STORY_LENGTH] : STORY_LENGTHS).map((n) => (
                  <option key={n} value={n}>
                    {n} story pages
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="font-semibold">Reading level</span>
              <select name="readingLevel" value={level} onChange={(e) => setLevel(e.target.value as ReadingLevel)} className={input}>
                {READING_LEVELS.map((l) => (
                  <option key={l} value={l}>
                    {READING_LEVEL_RULES[l].label}
                  </option>
                ))}
              </select>
              <span className="mt-1 block text-xs text-ink-muted" data-testid="reading-rule">
                {VOICES[voice].readingLevels?.[level] ?? READING_LEVEL_RULES[level].rule}
              </span>
            </label>
            <label className="block">
              <span className="font-semibold">Art style</span>
              <select name="style" value={style ?? theme?.defaultStyle ?? "watercolor-storybook"} onChange={(e) => setStyle(e.target.value as ArtStyle)} className={input}>
                {ART_STYLES.map((s) => (
                  <option key={s} value={s}>
                    {ART_STYLE_LABELS[s]}
                    {theme?.defaultStyle === s ? " (theme default)" : ""}
                    {approvedStyles.includes(s) ? " ✓ character ready" : ""}
                  </option>
                ))}
              </select>
              <span className="mt-1 block text-xs text-ink-muted">The style is locked for the whole book.</span>
              {style && !approvedStyles.includes(style) && (
                <span className={needsCharacter ? "ss-note ss-note--warn mt-2" : "mt-1 block text-xs text-ink-muted"}>
                  {needsCharacter ? "No approved character in this style yet. " : `Tip: create a character in this style so the hero looks like ${child.name}. `}
                  <Link href={`/children/${child.id}/character`} className="ss-link">
                    Create one
                  </Link>
                </span>
              )}
            </label>
            <label className="block">
              <span className="font-semibold">Book size</span>
              <select name="trimSize" defaultValue="square-8.5" className={input}>
                <option value="square-8.5">8.5 x 8.5 in square</option>
                <option value="portrait-8.5x11">8.5 x 11 in portrait</option>
              </select>
            </label>
            <label className="block">
              <span className="font-semibold">Lesson</span> <span className="text-sm text-ink-muted">optional</span>
              <input name="lesson" defaultValue={child.lesson ?? ""} placeholder="bravery, sharing..." className={input} />
            </label>
            <label className="block">
              <span className="font-semibold">Dedication</span> <span className="text-sm text-ink-muted">optional, or we&apos;ll write one</span>
              <input name="dedication" maxLength={300} placeholder={`For ${child.name}, with love`} className={input} />
            </label>
            <label className="block sm:col-span-2">
              <span className="font-semibold">Anything else?</span> <span className="text-sm text-ink-muted">optional</span>
              <textarea name="instructions" maxLength={500} rows={2} placeholder="Grandma's garden should appear. Make it rhyme." className={input} />
            </label>
          </div>
        </fieldset>

        <fieldset className="min-w-0">
          <legend className="title">When should we draw the pictures?</legend>
          <p className="mt-1 text-sm text-ink-muted">You&apos;ll read the story first either way. Pictures start after you approve it.</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Picture speed">
            {(
              [
                { id: "now", title: "Right away", text: "Pictures are ready in about 10 to 20 minutes. We'll email you when your book is ready, so there's no need to wait on the page." },
                { id: "overnight", title: "Overnight, about half the cost", text: "Pictures are drawn in Google's slower queue, usually within a few hours and always within a day. We'll email you when your book is ready." },
              ] as const
            ).map((o) => (
              <label key={o.id} className="ss-option min-w-0">
                <input type="radio" name="pictureSpeed" value={o.id} checked={speed === o.id} onChange={() => setSpeed(o.id)} className="ss-check mt-0.5 shrink-0" data-testid={`speed-${o.id}`} />
                <span className="min-w-0">
                  <span className="block font-semibold">{o.title}</span>
                  <span className="block text-sm text-ink-muted">{o.text}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        {state && !state.ok && (
          <div className="ss-note ss-note--error" role="alert">
            <p>{state.message}</p>
            {suggested.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {suggested.map((t) => (
                  <button type="button" key={t.id} onClick={() => pickTheme(t)} className="ss-btn ss-btn--secondary ss-btn--sm" data-testid={`try-${t.slug}`}>
                    Try {t.name}
                  </button>
                ))}
              </div>
            )}
            {state.errors && Object.keys(state.errors).length > 0 && (
              <ul className="mt-2 list-disc pl-5 text-sm">
                {Object.entries(state.errors).map(([k, v]) => (
                  <li key={k}>
                    {k}: {v}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <section className="ss-card ss-card--piped flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 text-sm">
            <p className="font-semibold">
              Estimated cost to make: <span data-testid="estimate">${est.totalUsd.toFixed(2)}</span>
            </p>
            <ul className="mt-1 text-ink-muted">
              {est.lines.map((l) => (
                <li key={l.label}>
                  {l.label}: ${l.usd.toFixed(2)}
                </li>
              ))}
            </ul>
            <p className="mt-1 text-xs text-ink-muted">
              High-side estimate.{!needsCharacter && ` With a real image provider this book would be about $${est.withRealImagesUsd.toFixed(2)}.`}
              {storyProvider === "mock" && " Stories are written by the offline mock until an Anthropic key is added."}
            </p>
          </div>
          <div className="flex min-w-0 flex-col gap-2 sm:max-w-64">
            {!answered && <CastNeeded id="create-needs" grownUp={theme?.needsGrownUp} />}
            <button disabled={!ready || !theme || pending || !answered} aria-describedby={answered ? undefined : "create-needs"} data-testid="create-book" className={`ss-btn ${answered ? "ss-btn--primary" : "ss-btn--secondary"} w-full sm:w-auto`}>
              {!pending && <Star />}
              {pending ? "Starting..." : "Make my book"}
            </button>
          </div>
        </section>
      </form>
      {sample.reader}
    </>
  );
}
