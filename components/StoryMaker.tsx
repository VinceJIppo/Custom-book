import Link from "next/link";
import type { ReactNode } from "react";
import { askForChangeAction, deleteStoryAction, moreIdeasAction, planFromCardAction, saveStoryAction, tryStoryAgainAction } from "@/app/storyActions";
import { AutoRefresh } from "@/components/AutoRefresh";
import { BackLink } from "@/components/BackLink";
import { Star } from "@/components/brand/Star";
import { StoryForm, WordsBox, WorkingPanel } from "@/components/StoryForms";
import { WhimsyMeter } from "@/components/WhimsyMeter";
import { MAX_CHANGES, MAX_IDEA_SETS, MAX_OUTLINES, NOTE_MAX, STAND_IN, STORY_FEEL_LABELS, withStandIns, type StoryVersion } from "@/lib/schemas/storyMaker";
import { cleanHeading } from "@/lib/schemas/storyText";
import { WHIMSY_LABELS, type ThemeConfig } from "@/lib/schemas/theme";
import { VOICES } from "@/lib/schemas/voices";
import { FAMILY_PART_LABELS, FAMILY_PARTS, onlyStory } from "@/lib/storyEdit";
import { editsLeftOut, firstShown, isAnotherStory, lineOf, pickValue, seenOf, stepLabel, versionLabels, type ShownCard, type ShownIdeaSet, type StoryScreen } from "@/lib/storyPage";

/**
 * One story in the story maker, in every state it can be in (/themes/stories/[id]): its idea cards, or
 * the outline written from one of them. Drawn on the server from storyView; only the forms
 * (components/StoryForms.tsx) and the watching (AutoRefresh) run in the browser.
 *
 * A button is shown only when the service would take it, so none while a step is under way. Each view has
 * one main (persimmon) button, and "Try again" is it only where there is nothing else to press.
 */

const NEW_STORY = "/themes/stories/new";
/** A link 44px tall to tap, alone on its line or (without pushing the lines around it apart) in a sentence. */
const TAP = "ss-link inline-flex min-h-11 items-center";
const INLINE = `${TAP} -my-2.5`;
const more = (n: number, one: string, many: string) => `${n} more ${n === 1 ? one : many}`;

/** Nothing on its way and everything readable: the service would take a save. */
const canAct = (s: StoryScreen) => s.readable && s.state !== "working";
/** And a step that writes, unless the story rests after failing again and again. */
const canWrite = (s: StoryScreen) => canAct(s) && !s.resting;

/** One version's own address. The one the story opens on needs no ?v=. */
const versionPage = (s: StoryScreen, version: number) => `/themes/stories/${s.id}${version === firstShown(s) ? "" : `?v=${version}`}`;

function Quote({ children }: { children: ReactNode }) {
  return <q className="whitespace-pre-line [overflow-wrap:anywhere]">{children}</q>;
}

/** The step under way, or the one that failed. */
function Progress({ story, main }: { story: StoryScreen; main: boolean }) {
  if (!story.readable) {
    return (
      <p className="ss-note ss-note--error" role="alert" data-testid="story-unreadable">
        This story can&apos;t be opened any more. Please{" "}
        <Link href={NEW_STORY} className={INLINE}>
          start a new one
        </Link>
        .
      </p>
    );
  }
  if (story.state === "working") {
    return (
      <WorkingPanel>
        <Star className="mt-1 size-8 shrink-0 text-persimmon motion-safe:animate-pulse" />
        <div className="min-w-0 space-y-1">
          <h2 className="title">{stepLabel(story.step)}</h2>
          {story.asked && (
            <p>
              You asked: <Quote>{story.asked}</Quote>
            </p>
          )}
          <p className="text-ink-muted">You can close this page and come back.</p>
        </div>
      </WorkingPanel>
    );
  }
  if (story.state !== "failed") return null;
  return (
    <section className="ss-note ss-note--error space-y-3 p-4 sm:p-6" data-testid="story-failed">
      <div role="alert" className="space-y-1">
        <h2 className="title">That didn&apos;t work</h2>
        <p>{story.problem}</p>
        {story.resting && <p data-testid="story-resting">{story.resting}</p>}
      </div>
      {/* The box it was typed in is away until then, so the words can be read, and copied, here. */}
      {story.resting && story.asked && (
        <p>
          You asked: <Quote>{story.asked}</Quote>
        </p>
      )}
      {story.canTryAgain && <StoryForm action={tryStoryAgainAction} hidden={{ projectId: story.id }} button="Try again" busy="Starting..." look={main ? "primary" : "secondary"} testId="try-again" />}
    </section>
  );
}

/** Deleting asks first by opening: it needs no code in the browser, and nothing is one tap away from being gone. */
function DeleteStory({ story }: { story: StoryScreen }) {
  return (
    <details className="border-t border-line pt-6" data-testid="delete-story">
      <summary className="ss-btn ss-btn--danger ss-btn--sm">Delete this story</summary>
      <div className="ss-card mt-4 max-w-xl space-y-3">
        <p>This deletes the idea, its cards and every version of the outline. You can&apos;t get them back.{story.theme && " The theme you saved from it stays, and so do its books."}</p>
        <StoryForm action={deleteStoryAction} hidden={{ projectId: story.id }} button="Yes, delete it" busy="Deleting..." look="danger" />
      </div>
    </details>
  );
}

// ---------------------------------------------------------------- the ideas

/** One idea, laid out like the parents' story cards. With a `pick` it can be chosen; without one it is only to read. */
function IdeaCard({ card, pick, latest }: { card: ShownCard; pick: string | null; latest: boolean }) {
  const inside = (
    <>
      <span className="flex items-start gap-3 px-1">
        {pick && <input type="radio" name="pick" value={pick} className="ss-check mt-1" />}
        <span className="ss-book__title block min-w-0">{cleanHeading(card.title)}</span>
      </span>
      <span className="ss-book__detail block">{card.summary}</span>
      <span className="block px-1 text-[15px] leading-[22px]">
        <span className="font-semibold">The fun:</span> {card.fun}
      </span>
      {/* Trait and make-believe sit at the bottom, so they line up across a row of cards. */}
      <span className="mt-auto flex flex-col gap-3 px-1 pt-1">
        <span className="flex flex-wrap gap-2">
          <span className="ss-pill">
            <span className="sr-only">Builds </span>
            {card.trait}
          </span>
          {latest && <span className="ss-pill ss-pill--working">Your latest outline</span>}
        </span>
        <WhimsyMeter level={card.whimsy} />
      </span>
    </>
  );
  if (!pick) {
    return (
      <div className="ss-book w-auto hover:transform-none" data-testid="idea-card">
        {inside}
      </div>
    );
  }
  return (
    <label className="ss-book w-auto cursor-pointer hover:border-delft has-checked:border-2 has-checked:border-delft has-checked:p-[15px]" data-testid="idea-card">
      {inside}
    </label>
  );
}

function IdeaCards({ set, at, story, pickable }: { set: ShownIdeaSet; at: number; story: StoryScreen; pickable: boolean }) {
  return (
    <div className="grid gap-4 md:grid-cols-3 md:gap-6" role={pickable ? "radiogroup" : undefined} aria-label={pickable ? "Ideas" : undefined}>
      {set.cards.map((card, i) => (
        <IdeaCard key={card.title} card={card} pick={pickable ? pickValue(at, i) : null} latest={story.chosen?.set === at && story.chosen.card === i} />
      ))}
    </div>
  );
}

const AskedFor = ({ note }: { note: string | null }) =>
  note ? (
    <p className="body-s text-ink-muted">
      You asked for: <Quote>{note}</Quote>
    </p>
  ) : null;

/** The latest three ideas, and the sets before them out of the way. */
function AllIdeas({ story, pickable }: { story: StoryScreen; pickable: boolean }) {
  const last = story.ideaSets.length - 1;
  const earlier = story.ideaSets.slice(0, last).map((set, at) => ({ set, at }));
  return (
    <>
      <div className="space-y-3" data-testid="latest-ideas">
        <AskedFor note={story.ideaSets[last].note} />
        <IdeaCards set={story.ideaSets[last]} at={last} story={story} pickable={pickable} />
      </div>
      {earlier.length > 0 && (
        <details data-testid="earlier-ideas">
          <summary className="ss-summary title">Earlier ideas</summary>
          <div className="mt-3 space-y-6">
            {earlier.reverse().map(({ set, at }) => (
              <div key={at} className="space-y-3">
                {set.note ? <AskedFor note={set.note} /> : <p className="body-s text-ink-muted">{at === 0 ? "The first three" : "Three more"}</p>}
                <IdeaCards set={set} at={at} story={story} pickable={pickable} />
              </div>
            ))}
          </div>
        </details>
      )}
    </>
  );
}

const Ideas = ({ story, children }: { story: StoryScreen; children: ReactNode }) => (
  <div className="space-y-8" data-testid="story-ideas">
    <AutoRefresh active={story.state === "working"} what="story" id={story.id} />
    {children}
  </div>
);

/** The cards: before the first outline, and again (?ideas=1) to write another idea's outline. */
export function StoryIdeas({ story }: { story: StoryScreen }) {
  const { ideaSets } = story;
  const act = canAct(story);
  const pickable = canWrite(story) && ideaSets.length > 0 && story.outlinesLeft > 0;
  const none = act && ideaSets.length === 0;
  const outlined = story.versions.length > 0;
  return (
    <Ideas story={story}>
      <div>
        {outlined ? <BackLink href={`/themes/stories/${story.id}`}>Back to the outline</BackLink> : <BackLink href="/themes">Themes</BackLink>}
        <h1 className="heading mt-1">{pickable ? "Pick an idea" : ideaSets.length ? "Ideas for your story" : "Your new story"}</h1>
        {pickable && <p className="mt-1 max-w-2xl text-ink-muted">Pick the one you like best. Next you get its outline: one line for each page, and a few pages in the finished voice.</p>}
        {/* Open while there is nothing else to read, and out of the way of the cards after that. */}
        <details className="mt-2" open={!ideaSets.length} data-testid="your-idea">
          <summary className="ss-summary font-semibold">Your idea</summary>
          <p className="max-w-[60ch]">
            <Quote>{story.idea}</Quote>
          </p>
          <p className="body-s mt-1 text-ink-muted">
            Voice: {VOICES[story.voice].label}. Feel: {STORY_FEEL_LABELS[story.feel]}.
          </p>
        </details>
      </div>

      <Progress story={story} main={!pickable} />

      {pickable && (
        <StoryForm
          action={planFromCardAction}
          hidden={{ projectId: story.id }}
          button="Write this outline"
          busy="Starting..."
          look="primary"
          star
          className="space-y-6"
          testId="pick-idea"
          after={outlined ? `You can have ${more(story.outlinesLeft, "outline", "outlines")} for this story. The ones you have stay.` : `A story can have ${MAX_OUTLINES} outlines, so you can come back for another idea.`}
        >
          <AllIdeas story={story} pickable />
        </StoryForm>
      )}
      {!pickable && ideaSets.length > 0 && (
        <div className="space-y-6">
          {act && story.outlinesLeft === 0 && (
            <p className="ss-note" data-testid="no-outlines-left">
              You&apos;ve had all {MAX_OUTLINES} outlines for this story. Ask for changes to one of them, or{" "}
              <Link href={NEW_STORY} className={INLINE}>
                start a new story
              </Link>
              .
            </p>
          )}
          <AllIdeas story={story} pickable={false} />
        </div>
      )}

      {pickable && (
        <section className="ss-card ss-card--sunk max-w-2xl" data-testid="more-ideas">
          <h2 className="title">None of these?</h2>
          {story.ideaSetsLeft > 0 ? (
            <StoryForm
              key={ideaSets.length}
              action={moreIdeasAction}
              hidden={{ projectId: story.id }}
              button="Show new ideas"
              busy="Starting..."
              className="mt-3 space-y-4"
              after={`You can have ${more(story.ideaSetsLeft, "set", "sets")} of three ideas. These ones stay, so you can still pick one.`}
            >
              <WordsBox name="note" label="What should be different?" hint="Optional. Say it in your own words." max={NOTE_MAX} rows={2} placeholder="More adventurous, and funnier." defaultValue={story.state === "failed" && story.step === "ideas" ? (story.asked ?? "") : ""} />
            </StoryForm>
          ) : (
            <p className="mt-2" data-testid="no-ideas-left">
              You&apos;ve had all {MAX_IDEA_SETS} sets of ideas for this story. Pick one of them, or{" "}
              <Link href={NEW_STORY} className={INLINE}>
                start a new story
              </Link>
              .
            </p>
          )}
        </section>
      )}

      {/* The first ideas never came, and there is no step left to try again. */}
      {none && story.state === "ready" && (
        <StoryForm action={moreIdeasAction} hidden={{ projectId: story.id }} button="Show me three ideas" busy="Starting..." look="primary" star testId="first-ideas">
          <p>There are no ideas for this story yet.</p>
        </StoryForm>
      )}
      {none && story.state === "failed" && (
        <p>
          Or{" "}
          <Link href={NEW_STORY} className={INLINE}>
            start a new story
          </Link>{" "}
          and describe the idea another way.
        </p>
      )}

      {story.state !== "working" && <DeleteStory story={story} />}
    </Ideas>
  );
}

// ---------------------------------------------------------------- the outline

/** The story's title as a heading. A theme with no single story in it goes by its own name. */
const titleOf = (theme: ThemeConfig) => cleanHeading(onlyStory(theme)?.title ?? theme.name);

const New = () => <span className="ss-pill ss-pill--attention align-middle">New</span>;

function BulletCard({ title, lines, testId, intro }: { title: string; lines: string[]; testId: string; intro?: string }) {
  if (!lines.length) return null;
  return (
    <section className="ss-card" data-testid={testId}>
      <h2 className="title">{title}</h2>
      {intro && <p className="body-s mt-1 text-ink-muted">{intro}</p>}
      <ul className="mt-3 list-disc space-y-2 pl-5">
        {lines.map((line) => (
          <li key={line}>{withStandIns(line)}</li>
        ))}
      </ul>
    </section>
  );
}

/** What is new in a version, all of it: the pages below mark only their own lines. And what it doesn't have, when it was written from an older copy. */
function WhatChanged({ story, shown }: { story: StoryScreen; shown: number }) {
  const { changed, alsoChanged, note, kind } = story.versions[shown];
  if (!changed && !alsoChanged.length) return null;
  const without = kind === "change" ? editsLeftOut(story.versions.slice(0, shown + 1), shown) : null;
  return (
    <section className="ss-card" data-testid="what-changed">
      <h2 className="title">What changed</h2>
      {changed && <p className="mt-2">{withStandIns(changed)}</p>}
      {alsoChanged.length > 0 && (
        <div className="mt-3" data-testid="also-changed">
          <p>These changed too:</p>
          <ul className="mt-2 list-disc space-y-2 pl-5">
            {alsoChanged.map((line, i) => (
              <li key={i}>{withStandIns(line)}</li>
            ))}
          </ul>
        </div>
      )}
      {note && (
        <p className="mt-2 text-ink-muted">
          You asked: <Quote>{note}</Quote>
        </p>
      )}
      {without !== null && (
        <p className="ss-note ss-note--warn mt-3" data-testid="without-edits">
          Your own edits from the theme editor are not in this version, because it was written from an older copy. To have both, open your edits and ask for the change there.{" "}
          <Link href={versionPage(story, without)} className={INLINE}>
            Open your edits
          </Link>
        </p>
      )}
    </section>
  );
}

/** The planned pages, each with its sample under it, and a word beside whatever is new in this version. */
function Pages({ version }: { version: StoryVersion }) {
  const plan = onlyStory(version.theme)?.plan;
  if (!plan) return null;
  return (
    <section data-testid="page-by-page">
      <h2 className="title">Page by page</h2>
      <p className="body-s mt-1 max-w-[70ch] text-ink-muted" data-testid="stand-ins">
        {STAND_IN.child} and {STAND_IN.grownup} stand in for the real family here. The words are written fresh for each child, so a book follows these events and not their exact words.
      </p>
      <ol className="mt-4 divide-y divide-line border-y border-line">
        {plan.pages.map((line, i) => {
          const page = i + 1;
          const isNew = version.changedPages.includes(page);
          const samples = plan.samples.filter((s) => s.page === page);
          return (
            <li key={page} className={`grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-2 py-3 ${isNew ? "-mx-3 rounded-[var(--radius-sm)] bg-delft-wash px-3" : ""}`} data-testid={`page-${page}`}>
              <span className="font-display text-ink-muted">
                <span className="sr-only">Page </span>
                {page}
              </span>
              <div className="min-w-0 space-y-3">
                <p className="max-w-[65ch]">
                  {isNew && (
                    <>
                      <New />{" "}
                    </>
                  )}
                  {withStandIns(line)}
                </p>
                {samples.map((s) => (
                  <div key={s.text} className="ss-card border-l-4 border-l-ballet py-3">
                    <p className="body-s text-ink-muted">
                      {version.changedSamples.includes(page) && (
                        <>
                          <New />{" "}
                        </>
                      )}
                      How it could sound
                    </p>
                    <p className="story mt-1 max-w-[60ch] whitespace-pre-line">{withStandIns(s.text)}</p>
                  </div>
                ))}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function FamilyAndWorld({ theme }: { theme: ThemeConfig }) {
  const parts = FAMILY_PARTS.flatMap((k) => (theme.familyParts?.[k] ? [{ key: k, does: theme.familyParts[k] }] : []));
  return (
    <>
      {parts.length > 0 && (
        <section className="ss-card" data-testid="family-parts">
          <h2 className="title">Family parts</h2>
          <p className="body-s mt-1 text-ink-muted">What each person does when they are added to a book. The story never needs them.</p>
          <dl className="mt-3 space-y-3">
            {parts.map(({ key, does }) => (
              <div key={key}>
                <dt className="font-semibold">{FAMILY_PART_LABELS[key]}</dt>
                {/* With no family grown-up in the book, the grown-up is somebody else: never Mama. */}
                <dd>{withStandIns(does, { grownup: key !== "withoutGrownUp" })}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      {theme.supportingCast.length > 0 && (
        <section className="ss-card" data-testid="characters">
          <h2 className="title">Characters</h2>
          <dl className="mt-3 space-y-3">
            {theme.supportingCast.map((c) => (
              <div key={c.name}>
                <dt className="font-semibold">{c.name}</dt>
                <dd>
                  {withStandIns(c.role)}
                  <span className="block text-ink-muted">Looks like: {withStandIns(c.look)}</span>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      <details className="ss-card py-2 sm:py-4" data-testid="the-world">
        <summary className="ss-summary title">The world</summary>
        <dl className="mb-2 mt-2 space-y-3">
          <div>
            <dt className="font-semibold">Setting</dt>
            <dd>{withStandIns(theme.setting)}</dd>
          </div>
          <div>
            <dt className="font-semibold">Mood of the pictures</dt>
            <dd>{theme.artDirection.mood}</dd>
          </div>
        </dl>
      </details>
    </>
  );
}

/** Saving, or what to do with a story that is saved as it stands. Holds the outline's one main button. */
function Save({ story, shown, labels, canTest }: { story: StoryScreen; shown: number; labels: string[]; canTest: boolean }) {
  const { theme, versions } = story;
  if (theme && shown === story.themeVersion) {
    const edit = `/themes/${theme.id}`;
    return (
      <section className="ss-card ss-card--piped space-y-4" data-testid="story-saved">
        <div>
          <h2 className="title">Saved</h2>
          <p className="mt-1">This story is saved as one of your themes{canTest ? ". Try it on a real child next: a test book stops for you to read it before any picture is drawn." : "."}</p>
          {!canTest && <p className="mt-2">It can&apos;t be made into a test book as it is now: that needs one story with a child as its star.</p>}
        </div>
        <div className="flex flex-col gap-3">
          {canTest && (
            <Link href={`/books/new?story=${theme.id}`} className="ss-btn ss-btn--primary" data-testid="make-test-book">
              <Star />
              Make test book
            </Link>
          )}
          <Link href={edit} className={`ss-btn ${canTest ? "ss-btn--secondary" : "ss-btn--primary"}`} data-testid="edit-story">
            Edit the story
          </Link>
        </div>
      </section>
    );
  }
  const older = shown !== versions.length - 1;
  const another = isAnotherStory(story, shown);
  // Hand edits the theme has now and this version doesn't.
  const dropped = theme && !another && story.themeVersion !== null ? lineOf(versions, story.themeVersion).find((i) => versions[i].kind === "saved" && !lineOf(versions, shown).includes(i)) : undefined;
  return (
    <section className="ss-card ss-card--piped space-y-4" data-testid="save-story">
      <div className="space-y-2">
        <h2 className="title">{theme ? "Not saved yet" : "Happy with it?"}</h2>
        {!theme && <p>Saving makes it one of your themes. Then you can change any word by hand and make a test book.{story.savedVersion !== null && " The theme you saved before was deleted, so this makes a new one."}</p>}
        {theme && another && (
          <p data-testid="another-story">
            This is {titleOf(versions[shown].theme) === theme.name ? "another outline of" : "a different story from"}{" "}
            <Link href={`/themes/${theme.id}`} className={INLINE}>
              {theme.name}
            </Link>
            , which stays in your themes. Saving makes this one a theme too, with a story page of its own.
          </p>
        )}
        {theme && !another && (
          <p>
            Saving updates{" "}
            <Link href={`/themes/${theme.id}`} className={INLINE}>
              your saved story
            </Link>
            . Books you already made keep the old version. Make a new test book to see changes.
          </p>
        )}
        {dropped !== undefined && <p data-testid="edits-dropped">Your own edits from the theme editor are not in this version, so saving it takes them out of your theme. They stay here under Versions: {labels[dropped]}.</p>}
        {older && <p>You&apos;re saving the version shown here: {labels[shown]}.</p>}
      </div>
      <StoryForm action={saveStoryAction} hidden={{ projectId: story.id, version: shown, seen: seenOf(versions) }} button="Save this story" busy="Saving..." look="primary" star />
    </section>
  );
}

function AskForChanges({ story, shown, label }: { story: StoryScreen; shown: number; label: string }) {
  const older = shown !== story.versions.length - 1;
  const hidden = { projectId: story.id, version: shown, seen: seenOf(story.versions) };
  return (
    <section className="ss-card space-y-3" data-testid="ask-for-changes">
      <h2 className="title">Ask for changes</h2>
      {story.resting && <p>{story.resting}</p>}
      {!story.resting && story.changesLeft > 0 && (
        <>
          <p>Say what to change in your own words. Only the lines that need to change are written again.</p>
          {older && <p>Your change starts from the version shown here: {label}.</p>}
          <StoryForm action={askForChangeAction} hidden={hidden} button="Make this change" busy="Starting..." after={`${story.changesLeft} of ${MAX_CHANGES} changes left. Saving the story gives you ${MAX_CHANGES} new ones.`}>
            {/* What was asked for last time comes back when it didn't work, so it can be said another way. */}
            <WordsBox
              name="note"
              label="What would you change?"
              max={NOTE_MAX}
              rows={5}
              required
              placeholder="On page 9 make the hen a goat. The ending is too quick, so give it one more page."
              defaultValue={story.state === "failed" && story.step === "change" ? (story.asked ?? "") : ""}
              testId="change-note"
            />
          </StoryForm>
        </>
      )}
      {!story.resting && story.changesLeft === 0 && (
        <div className="space-y-3" data-testid="no-changes-left">
          {/* Each save gives new changes. The saved version has no Save button, so it says so here instead. */}
          {story.theme && shown === story.themeVersion ? (
            <>
              <p>You&apos;ve used all {MAX_CHANGES} changes. You can have {MAX_CHANGES} more, starting from this version: it is the one in your themes.</p>
              <StoryForm action={saveStoryAction} hidden={{ ...hidden, then: "ask" }} button={`Start ${MAX_CHANGES} new changes`} busy="Starting..." testId="new-changes" />
            </>
          ) : (
            <p>
              You&apos;ve used all {MAX_CHANGES} changes. Save the story to get {MAX_CHANGES} more.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function Versions({ story, shown, labels }: { story: StoryScreen; shown: number; labels: string[] }) {
  if (story.versions.length < 2) return null;
  return (
    <section className="ss-card" data-testid="versions">
      <h2 className="title">Versions</h2>
      {/* Newest first. */}
      <ol className="mt-2 divide-y divide-line">
        {story.versions
          .map((version, i) => (
            <li key={i} className="py-2">
              <span className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1">
                {i === shown ? (
                  <span className="font-semibold" aria-current="page">
                    {labels[i]}
                  </span>
                ) : (
                  <Link href={versionPage(story, i)} className={TAP}>
                    {labels[i]}
                  </Link>
                )}
                {i === shown && <span className="ss-pill ss-pill--working">Shown now</span>}
                {i === story.themeVersion && <span className="ss-pill ss-pill--ready">Saved</span>}
              </span>
              {/* What it came from: the note that asked for it, or the idea a first outline was written from. */}
              {(version.note || version.kind === "outline") && <span className="body-s block text-ink-muted">{version.note ? <Quote>{version.note}</Quote> : titleOf(version.theme)}</span>}
            </li>
          ))
          .reverse()}
      </ol>
    </section>
  );
}

/** Which version this is, when it isn't both the newest and the saved one, with a way to the other. */
function WhichVersion({ story, shown, labels, canAsk }: { story: StoryScreen; shown: number; labels: string[]; canAsk: boolean }) {
  const newest = story.versions.length - 1;
  const saved = story.theme && story.themeVersion;
  const open = (version: number, words: string) => (
    <Link href={versionPage(story, version)} className={INLINE}>
      {words}
    </Link>
  );
  if (shown !== newest) {
    return (
      <p className="ss-note" data-testid="earlier-version">
        {shown === saved ? (
          <>
            This is the version in your themes: {labels[shown]}. There is a newer one that isn&apos;t saved.{canAsk && " Asking for a change works on this one."}
          </>
        ) : (
          <>
            You&apos;re looking at an earlier version: {labels[shown]}.{canAct(story) && (canAsk ? " Saving, or asking for a change, works on this one." : " Saving works on this one.")}
          </>
        )}{" "}
        {open(newest, "Open the newest")}
      </p>
    );
  }
  if (saved === null || saved === newest) return null;
  return (
    <p className="ss-note" data-testid="not-the-saved-one">
      This version isn&apos;t saved yet. The one in your themes is {isAnotherStory(story, shown) ? story.theme!.name : labels[saved]}. {open(saved, "Open the saved one")}
    </p>
  );
}

/** The outline: what happens on every page, what to check, and what to do with it. */
export function StoryOutline({ story, shown, cannotChange, canTest }: { story: StoryScreen; shown: number; cannotChange: string | null; canTest: boolean }) {
  const version = story.versions[shown];
  const { theme } = version;
  const starter = onlyStory(theme);
  const labels = versionLabels(story.versions);
  const act = canAct(story);
  const voice = starter?.voice ?? (starter && story.voice);
  return (
    <div className="space-y-6" data-testid="story-outline">
      <AutoRefresh active={story.state === "working"} what="story" id={story.id} />
      <header>
        <BackLink href="/themes">Themes</BackLink>
        <h1 className="heading mt-1 [overflow-wrap:anywhere]">{titleOf(theme)}</h1>
        <p className="mt-2 flex flex-wrap items-center gap-2" data-testid="story-line">
          {voice && <span className="ss-pill">{VOICES[voice].label}</span>}
          {starter?.trait && <span className="ss-pill">{starter.trait}</span>}
          {starter?.whimsy && (
            <span className="ss-pill">
              Make-believe {starter.whimsy} of 5: {WHIMSY_LABELS[starter.whimsy]}
            </span>
          )}
        </p>
        <p className="mt-3 max-w-[65ch]">{starter?.summary ?? theme.pitch}</p>
      </header>

      <Progress story={story} main={false} />

      <WhichVersion story={story} shown={shown} labels={labels} canAsk={canWrite(story) && !cannotChange} />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start lg:gap-8">
        <div className="min-w-0 space-y-6">
          <WhatChanged story={story} shown={shown} />
          <BulletCard title="Things to check" lines={version.check} testId="things-to-check" intro="Worth a second look. Ask for a change if one bothers you." />
          {cannotChange && (
            <p className="ss-note ss-note--warn" data-testid="nothing-to-change">
              {cannotChange}
            </p>
          )}
          {act && (
            <p className="lg:hidden">
              <a href="#next" className={TAP}>
                Skip to saving and changes
              </a>
            </p>
          )}
          <Pages version={version} />
          <BulletCard title="Notes for the writer" lines={starter?.plan?.notes ?? []} testId="writer-notes" intro="The writer follows these in every book." />
          <BulletCard title="Story rules" lines={theme.contentRules} testId="story-rules" intro="These keep the story safe and gentle. They go into every book too." />
          <FamilyAndWorld theme={theme} />
        </div>

        <div id="next" className="min-w-0 scroll-mt-4 space-y-6">
          {act && <Save story={story} shown={shown} labels={labels} canTest={canTest} />}
          {/* A new version empties the box. Opening an earlier one doesn't, so a half-written note is safe. */}
          {act && !cannotChange && <AskForChanges key={story.versions.length} story={story} shown={shown} label={labels[shown]} />}
          <Versions story={story} shown={shown} labels={labels} />
          {canWrite(story) && story.outlinesLeft > 0 && (
            <p>
              <Link href={`/themes/stories/${story.id}?ideas=1`} className={TAP} data-testid="other-ideas">
                Write another idea&apos;s outline instead
              </Link>
              <span className="body-s block text-ink-muted">You can have {more(story.outlinesLeft, "outline", "outlines")}. This one stays.</span>
            </p>
          )}
        </div>
      </div>

      {story.state !== "working" && <DeleteStory story={story} />}
    </div>
  );
}
