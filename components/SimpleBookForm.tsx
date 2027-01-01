"use client";

import { startTransition, useActionState, useState } from "react";
import { LOOK_OVER_LINE } from "@/lib/books/lookOver";
import Link from "next/link";
import { createBookAction } from "@/app/actions";
import { Star } from "@/components/brand/Star";
import { DreamBoxes } from "./DreamBoxes";
import { CastNeeded, CastPicker, type CastOption } from "./CastPicker";
import type { Portrait } from "@/lib/books/thumbs";
import { SampleButton, useSampleReader } from "./SampleReader";
import { useReady } from "./useReady";
import { WhimsyMeter } from "./WhimsyMeter";
import type { FamilyParts } from "@/lib/schemas/theme";
import { DEFAULT_STORY_LENGTH } from "@/lib/schemas/book";

export interface StoryCard {
  id: string;
  /** The story's own world (theme): sent with the book so the right setting and characters are used. */
  themeId: string;
  title: string;
  summary: string;
  /** Voice id the story is told in, and its label for the card. */
  voice: string;
  voiceLabel: string;
  /** The one main trait the story builds, shown on the card. */
  trait: string | null;
  /** How much make-believe the story holds, 1 (real life) to 5, shown as a marker on a line at the bottom of the card. */
  whimsy: number | null;
  /** Story pages for this story (most base stories are 16). */
  length: number;
  /** The parts family members play in this story, if the parent adds them. */
  familyParts: FamilyParts | null;
  /** The family's own dog leads the story. */
  familyDog?: boolean;
  /** The story can't be told without a grown-up from the family. */
  needsGrownUp?: boolean;
  /** The question about the family's dreams for the baby, in a story with pages for them. */
  dreams?: { question: string; ideas: string[]; max: number } | null;
  picture: string | null;
  /** Where the story's whole sample book is read, when it has one (lib/samples): it opens over the form. */
  sampleHref?: string | null;
  /** The story's own colors, for a soft wash on the card until it has a sample picture. */
  palette: string[];
  /** How many other people the story has room for (most have 3; a story made for grandparents has more). */
  maxCast?: number;
}

const input = "ss-input mt-1";

/** A soft painted wash in a story's own colors (theme data, not brand colors), over the paper. */
function washOf(palette: string[]) {
  const c = palette.filter((x) => /^#[0-9a-f]{6}$/i.test(x)).slice(0, 3);
  if (c.length < 2) return undefined;
  return { backgroundImage: `radial-gradient(circle at 30% 30%, ${c[0]}66, transparent 60%), radial-gradient(circle at 75% 70%, ${c[1]}66, transparent 55%)${c[2] ? `, radial-gradient(circle at 70% 20%, ${c[2]}44, transparent 45%)` : ""}` };
}

/**
 * Starting a book in two questions: which story, and who's in it. Everything
 * else is set for the parent: the story's own world, the house art style, the story's own
 * length (DEFAULT_STORY_LENGTH pages unless the story sets it), the reading level for the child's age, the story's own voice,
 * and pictures drawn right away.
 */
export function SimpleBookForm({
  child,
  style,
  readingLevel,
  stories,
  people,
  needsCharacter,
  heroReady,
  payFirst = false,
  firstPages = false,
  startWith,
  testStory,
}: {
  /**
   * newborn: a newborn baby, drawn from the parent's description (the page offers only the newborn stories).
   * pet: the family's pet stars (the page offers only the stories made for pets), with its kind of animal.
   * grandparent: a grandparent stars (the page offers only the stories made for grandparents).
   */
  child: { id: string; name: string; age: number; newborn?: boolean; pet?: boolean; grandparent?: boolean; species?: string; petName: string | null; petType?: string | null; friend: string | null; picture?: Portrait | null };
  style: string;
  readingLevel: string;
  stories: StoryCard[];
  people: CastOption[];
  needsCharacter: boolean;
  /** The child already has a character in the house style. */
  heroReady: boolean;
  /** The book is bought before it is written (lib/books/paid.ts). */
  payFirst?: boolean;
  /** Its cover and first pages come first, before it is bought (lib/books/preview.ts). */
  firstPages?: boolean;
  /** The story picked before going to add someone to it. */
  startWith?: string;
  /** An admin's test book: its story's theme id, which ?story= carries instead (app/books/new/page.tsx). */
  testStory?: string;
}) {
  const ready = useReady();
  const [state, action, pending] = useActionState(createBookAction, null);
  const [storyId, setStoryId] = useState<string>((stories.find((s) => s.id === startWith) ?? stories[0])?.id ?? "");
  const story = stories.find((s) => s.id === storyId);
  const blocked = needsCharacter && !heroReady;
  const [answered, setAnswered] = useState(false);
  const [dreams, setDreams] = useState<string[]>([]);
  const sample = useSampleReader({ heroName: child.name, busy: pending });

  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          startTransition(() => action(fd));
        }}
        className="space-y-8"
        data-testid="simple-book-form"
      >
        <input type="hidden" name="childId" value={child.id} />
        <input type="hidden" name="themeId" value={story?.themeId ?? ""} />
        <input type="hidden" name="style" value={style} />
        <input type="hidden" name="length" value={String(story?.length ?? DEFAULT_STORY_LENGTH)} />
        <input type="hidden" name="readingLevel" value={readingLevel} />
        <input type="hidden" name="trimSize" value="square-8.5" />
        <input type="hidden" name="pictureSpeed" value="now" />
        <input type="hidden" name="voice" value={story?.voice ?? ""} />

        {blocked && (
          <div className="ss-note ss-note--warn" role="alert">
            {child.grandparent ? (
              // A grandparent is drawn from photos, like any grown-up.
              <>
                First let&apos;s draw {child.name}: a couple of photos and about a minute, and you only do it once.{" "}
                <Link href={`/children/${child.id}/character`} className="ss-link">
                  Add photos of {child.name}
                </Link>
              </>
            ) : child.pet ? (
              // A pet is drawn from photos, or (a dog) from the family's description.
              <>
                First let&apos;s draw {child.name}: a photo or two (or for a dog, a description) and about a minute, and you only do it once.{" "}
                <Link href={`/children/${child.id}/character`} className="ss-link">
                  Draw {child.name}
                </Link>
              </>
            ) : child.newborn ? (
              // A newborn is drawn from the parent's description, never from photos.
              <>
                First let&apos;s draw {child.name} from your description. It takes about a minute, and you only do it once.{" "}
                <Link href={`/children/${child.id}/character`} className="ss-link">
                  Draw {child.name}
                </Link>
              </>
            ) : (
              <>
                First, let&apos;s draw {child.name}: it takes a couple of photos and about a minute, and you only do it once.{" "}
                <Link href={`/children/${child.id}/character`} className="ss-link">
                  Add photos of {child.name}
                </Link>
              </>
            )}
          </div>
        )}

        <fieldset className="min-w-0">
          <legend className="title">1. Pick a story</legend>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:gap-6 lg:grid-cols-3" role="radiogroup" aria-label="Story">
            {stories.map((s) => {
              const selected = storyId === s.id;
              return (
                <div
                  key={s.id}
                  data-testid={`story-${s.id}`}
                  className={`ss-book relative w-auto gap-3 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-[3px] has-[input:focus-visible]:outline-[color:var(--focus-ring)] ${selected ? "border-2 border-delft p-[9px] sm:p-[15px]" : "p-2.5 hover:border-delft sm:p-4"}`}
                >
                  {/* The whole card picks the story (the label reaches its edges); only the sample's button doesn't. */}
                  <label className="flex flex-1 cursor-pointer flex-col gap-2 after:absolute after:inset-0 sm:gap-3">
                    <input type="radio" autoComplete="off" name="starterId" value={s.id} checked={selected} onChange={() => setStoryId(s.id)} className="sr-only" />
                    <span className="relative block">
                      {s.picture ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={s.picture} alt="" className="block aspect-square w-full rounded-[var(--radius-book)] object-cover" />
                      ) : (
                        <span
                          className="block aspect-square w-full rounded-[var(--radius-book)] bg-paper-sunk"
                          style={washOf(s.palette)}
                          data-testid={`wash-${s.id}`}
                        />
                      )}
                      {selected && (
                        <span className="absolute right-2 top-2 grid size-8 place-items-center rounded-full bg-paper-raised text-persimmon shadow-lift">
                          <Star />
                        </span>
                      )}
                    </span>
                    <span className="ss-book__title block px-1 text-[17px] leading-[23px] sm:text-[21px] sm:leading-[27px]">{s.title}</span>
                    <span className="ss-book__detail block text-sm sm:text-[15px]">{s.summary}</span>
                    {/* Trait and make-believe sit at the bottom, so they line up across a row of cards. */}
                    <span className="mt-auto flex flex-col gap-3 px-1 pt-1">
                      {s.trait && (
                        <span className="ss-pill self-start" data-testid={`trait-${s.id}`}>
                          <span className="sr-only">Builds </span>
                          {s.trait}
                        </span>
                      )}
                      {s.whimsy != null && <WhimsyMeter level={s.whimsy} />}
                    </span>
                  </label>
                  {s.sampleHref && <SampleButton story={s} href={s.sampleHref} open={sample.open} className="z-10 px-2 whitespace-nowrap sm:px-5" />}
                </div>
              );
            })}
          </div>
        </fieldset>

        <CastPicker
          heroId={child.id}
          heroName={child.name}
          heroPicture={child.picture}
          heroAge={child.age}
          heroNewborn={child.newborn}
          heroPet={child.pet}
          heroGrandparent={child.grandparent}
          max={story?.maxCast}
          people={people}
          petName={child.petName}
          petType={child.petType}
          friend={child.friend}
          style={style}
          needsCharacter={needsCharacter}
          showAbout={false}
          step={2}
          storyParts={story?.familyParts ?? null}
          familyDog={story?.familyDog}
          needsGrownUp={story?.needsGrownUp}
          storyId={testStory ?? storyId}
          onAnswered={setAnswered}
        />

        {story?.dreams && <DreamBoxes {...story.dreams} step={3} dreams={dreams} onChange={setDreams} />}

        <details className="ss-card">
          <summary className="ss-summary title">
            Add a personal touch <span className="font-sans text-sm text-ink-muted">optional</span>
          </summary>
          <div className="mt-4 grid gap-4">
            <label className="block">
              <span className="font-semibold">Dedication</span> <span className="text-sm text-ink-muted">or we&apos;ll write one</span>
              <input name="dedication" maxLength={300} placeholder={child.grandparent ? `For ${child.name}, with love from all of us` : `For ${child.name}, with love`} className={input} />
            </label>
            <label className="block">
              <span className="font-semibold">Anything we should include?</span>
              <textarea name="instructions" maxLength={500} rows={2} placeholder="Grandma's red garden boots. Theo is learning to share." className={input} />
            </label>
          </div>
        </details>

        {state && !state.ok && (
          <div className="ss-note ss-note--error" role="alert">
            {/* A dream says itself what is wrong with it. Never which box: empty ones are left out before the check. */}
            {Object.entries(state.errors ?? {}).find(([field]) => field.startsWith("dreams."))?.[1] ?? state.message}
          </div>
        )}

        <div className="flex flex-col items-start gap-2">
          {!answered && <CastNeeded id="create-needs" grownUp={story?.needsGrownUp} />}
          <button disabled={!ready || !story || pending || blocked || !answered} aria-describedby={answered ? undefined : "create-needs"} data-testid="create-book" className={`ss-btn ${answered ? "ss-btn--primary" : "ss-btn--secondary"} w-full sm:w-auto`}>
            {!pending && <Star />}
            {pending ? (payFirst && !firstPages ? "Saving..." : "Starting...") : firstPages ? "See first pages" : payFirst ? "Buy this book" : "Write my story"}
          </button>
          {firstPages && <input type="hidden" name="firstPages" value="1" />}
          <p className="text-sm text-ink-muted" data-testid="create-next">
            {firstPages && "We write and paint the cover and first two pages for free, so you can see them before you decide to buy the book. "}
            {payFirst &&
              !firstPages &&
              `Next you choose shipping and pay. Then we write the story, you read it and change what you like, and we paint the pictures. ${LOOK_OVER_LINE} `}
            {/* A longer story (the 24-page saga) took about ten minutes to write in a real run. */}
            {(story?.length ?? DEFAULT_STORY_LENGTH) > DEFAULT_STORY_LENGTH
              ? payFirst
                ? firstPages
                  ? ""
                  : "This is a longer story, so writing it can take ten minutes or more."
                : "We write the story first. This is a longer story, so it can take ten minutes or more. You read it before any pictures are drawn."
              : payFirst
                ? ""
                : "We write the story first (about two minutes). You read it before any pictures are drawn."}
          </p>
        </div>
      </form>
      {sample.reader}
    </>
  );
}
