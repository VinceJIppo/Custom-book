import Link from "next/link";
import { notFound } from "next/navigation";
import type { Page } from "@prisma/client";
import { AutoRefresh } from "@/components/AutoRefresh";
import { ProgressSteps } from "@/components/ProgressSteps";
import { Flipbook } from "@/components/flipbook/Flipbook";
import { RedrawCover } from "@/components/RedrawCover";
import { SampleButton } from "@/components/SampleForms";
import { isAdminEmail } from "@/lib/admin";
import { coverIssues, flaggedNote } from "@/lib/books/flagged";
import { plainPictureError } from "@/lib/books/pictureErrors";
import { explainFailure } from "@/lib/books/progress";
import { readingSpeed } from "@/lib/books/readingSpeed";
import { buildBookView } from "@/lib/books/view";
import type { BookView } from "@/lib/books/viewTypes";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { placeholderBook } from "@/lib/samplePlaceholders";
import { storyOf } from "@/lib/samples";
import { sampleEstimateUsd } from "@/lib/samples/make";
import { peopleIn, SAMPLE_PEOPLE } from "@/lib/samples/people";
import { sampleReadings } from "@/lib/samples/reading";
import { redrawing, sampleProgress, sampleState, type SampleState } from "@/lib/samples/state";
import { requireOnboardedUser } from "@/lib/session";
import { viewerTimes } from "@/lib/time";
import { makeSampleAction, publishSampleAction, readSamplesAction, startSampleOverAction, takeSampleDownAction, trySampleAgainAction } from "../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sample book | StoryStar" };


const START_OVER = "Make this sample again from nothing? The people are drawn again and a new story is written, and it costs the same again. This version is deleted.";

/** Each step while it is made, or where it stopped and why. */
async function Progress({ story, state }: { story: string; state: SampleState }) {
  const p = await sampleProgress(story, state);
  const problem = state.draft?.problem;
  const problems = [...(problem ? [{ hint: explainFailure(problem), detail: problem, count: 1 }] : []), ...(state.at === "stopped" ? (p.problems ?? []) : [])];
  return (
    <div className="ss-card ss-card--piped" data-testid="sample-progress">
      <div className="h-2 overflow-hidden rounded-full bg-delft-wash" role="progressbar" aria-label="Sample progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.percent}>
        <div className="h-full rounded-full bg-delft" style={{ width: `${p.percent}%` }} />
      </div>
      <ProgressSteps steps={p.steps} />
      {problems.length > 0 && (
        <div className="ss-note ss-note--warn mt-4 space-y-2" data-testid="sample-problem">
          <p className="font-semibold">Why it stopped</p>
          {problems.map((x) => (
            <div key={x.detail}>
              <p>{x.hint}</p>
              <p className="mt-0.5 break-words font-mono text-xs">{x.detail}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** What needs a look before publishing: pictures that are missing, ones the checks weren't sure of, and redraws that didn't work. */
async function Attention({ id, state, view }: { id: string; state: SampleState; view: BookView }) {
  const book = state.book!;
  // The latest redraw of each picture that didn't work (asking again replaces it). The whole-book check's own redraws are extras.
  const failed = await db.generationJob.findMany({ where: { bookId: book.id, status: "failed", type: { in: ["page.illustrate", "page.edit", "book.cover"] } }, orderBy: { createdAt: "asc" }, select: { pageId: true, error: true, payload: true } });
  const problemOf = (pageId: string | null) => failed.findLast((j) => j.pageId === pageId && !(j.payload as { fix?: unknown } | null)?.fix);
  const story = book.pages.filter((p) => p.kind === "story");
  const cover = book.status === "generating" ? undefined : problemOf(null);
  const missing = story.filter((p) => !p.imageKey && p.imageStatus !== "pending");
  const redraws = story.flatMap((p) => {
    const job = p.imageStatus === "pending" || !p.imageKey ? undefined : problemOf(p.id);
    return job ? [{ page: p, why: plainPictureError(job.error) }] : [];
  });
  const flagged = story.filter((p) => p.imageStatus === "flagged");
  const coverNote = coverIssues(book.outline);
  if (!cover && !coverNote && !missing.length && !redraws.length && !flagged.length && !view.warnings.length) return null;
  const link = (p: Page) => (
    <Link href={`/books/${book.id}/pages/${p.id}`} className="ss-link">
      Page {p.storyNumber}
    </Link>
  );
  return (
    <div className="ss-note ss-note--warn space-y-3" data-testid="sample-attention">
      <ul className="space-y-1">
        {cover && (
          <li>
            {book.coverImageKey ? "The last cover redraw didn't work, so the earlier cover is still there" : "The cover has no picture yet"}: {plainPictureError(cover.error)}.
          </li>
        )}
        {coverNote && <li>The cover: {flaggedNote(coverNote).headline}</li>}
        {missing.map((p) => (
          <li key={p.id}>
            {link(p)} has no picture yet: {plainPictureError(problemOf(p.id)?.error)}. You can change its words, or draw it again with a note.
          </li>
        ))}
        {redraws.map(({ page, why }) => (
          <li key={page.id}>
            {link(page)}: the last redraw didn&apos;t work, so the earlier picture is still there: {why}.
          </li>
        ))}
        {flagged.map((p) => (
          <li key={p.id}>
            {link(p)}: {flaggedNote((p.qaIssues as string[] | null) ?? []).headline}
          </li>
        ))}
        {view.warnings.map((w) => (
          <li key={w}>{w}</li>
        ))}
      </ul>
      {state.at === "finished" && (cover || redraws.length > 0) && !redrawing(state) && <SampleButton story={id} action={trySampleAgainAction} label="Try again" busyLabel="Starting..." testId="try-redraws-again" />}
    </div>
  );
}

/** What may still be wrong with the words as they were written (FINAL_READ in lib/config.ts). Editing a page doesn't change this list. */
function WordsNote({ state }: { state: SampleState }) {
  const raw = (state.book?.outline as { wordsNote?: unknown } | null)?.wordsNote;
  const notes = Array.isArray(raw) ? [...new Set(raw.filter((x): x is string => typeof x === "string"))] : [];
  if (!notes.length || (state.at !== "reading" && state.at !== "finished")) return null;
  return (
    <div className="ss-note ss-note--warn space-y-2" data-testid="sample-words-note">
      <p className="font-semibold">Read these words again before you go on</p>
      <ul className="space-y-1">
        {notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
    </div>
  );
}

/** One story's sample book: make it, read its words, look it over, change it with the same pages as a parent's book (lib/samples/editor.ts) and publish it. */
export default async function AdminSample({ params }: { params: Promise<{ story: string }> }) {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const { story: id } = await params;
  const story = storyOf(id);
  if (!story) notFound();
  const [state, published, times, [reading]] = await Promise.all([sampleState(id), db.sampleBook.findUnique({ where: { storyId: id }, select: { bookId: true, contentKey: true, publishedAt: true, view: true } }), viewerTimes(), sampleReadings(id)]);
  const { at, book } = state;
  // Finished, or finished but for a picture that couldn't be drawn: it can be looked through and changed.
  const view = book && (at === "finished" || book.status === "ready") ? await buildBookView(book, { screen: true }) : null;
  const finished = at === "finished";
  const people = SAMPLE_PEOPLE[id] ? peopleIn(SAMPLE_PEOPLE[id]) : [];
  const drawing = redrawing(state);
  const changed = !!published && finished && !!view && published.contentKey !== view.contentKey;
  // The same book as customers read is read to the admin by the same recordings. Any other draft has other words.
  const voice = published && view && published.contentKey === view.contentKey ? (published.view as unknown as BookView).voice : undefined;
  const about = {
    unchosen: "Placeholder. The cover picture and page count are real. The words and pictures inside are still to come. Its made-up people aren't chosen yet.",
    ready: "Not made yet. This is its placeholder: the cover picture and page count are real, and the words and pictures inside are still to come.",
    making: state.draft?.toldAt || view ? "Its pictures are being drawn again. You can leave this page." : "Being made. You can leave this page. Admins get an email when there is something to read.",
    reading: "Its words are written. Read them and change what you like, then start the pictures. Nothing is painted until you do.",
    stopped: view ? "A picture is missing. Try again draws it once more, or change that page first." : "Making it stopped. Try again carries on from where it was.",
    finished: published ? "Finished and published." : "Finished. Only admins can see it until you publish it.",
  }[at];
  return (
    <div className="space-y-6">
      <AutoRefresh active={at === "making" || drawing || reading?.at === "making"} what="sample" id={id} />
      <Link href="/admin/samples" className="ss-link body-s inline-flex min-h-11 items-center">
        ← Sample books
      </Link>
      <div className="max-w-2xl">
        <h1 className="heading break-words">{story.starter.title}</h1>
        <p className="mt-2 text-ink-muted" data-testid="sample-state">
          {about}
        </p>
        {published && (
          <p className="mt-2 text-ink-muted" data-testid="sample-published">
            Published {times.moment(published.publishedAt)}.{" "}
            <Link href={`/examples/${id}`} className="ss-link">
              Read what customers see
            </Link>
            . {changed ? "This book has changed since. Customers get the changes when you publish again." : finished ? "Changes you make here reach customers only when you publish again." : "It stays up until you publish the new one."}
          </p>
        )}
        {reading && (
          <div className="mt-2 space-y-2 text-ink-muted" data-testid="sample-reading">
            <p>
              {
                {
                  read: "Google's Friendly voice reads it aloud.",
                  making: "It is being recorded in Google's Friendly voice. Until that is done, Read uses the reader's own phone or computer." + (reading.waiting ? " Google had too many requests, so it takes longer. It goes on by itself." : ""),
                  stopped: "Recording it stopped. Try again carries on from where it was.",
                  none: `Read uses the voice in the reader's own phone or computer. Recording it in Google's Friendly voice costs about $${reading.usd.toFixed(2)}, once.`,
                }[reading.at]
              }
            </p>
            {reading.problem && <p className="ss-note ss-note--warn break-words">{reading.problem}</p>}
            {(reading.at === "none" || reading.at === "stopped") && <SampleButton story={id} action={readSamplesAction} label={reading.at === "none" ? "Record it" : "Try again"} busyLabel="Starting..." testId="read-sample-aloud" />}
          </div>
        )}
      </div>

      {at === "ready" && (
        <div className="ss-card max-w-2xl space-y-3" data-testid="sample-people">
          <h2 className="title">Who is in it</h2>
          <ul className="body-s space-y-2">
            {people.map((p) => (
              <li key={p.name}>
                <span className="font-semibold">{p.nickname ?? p.name}:</span> {p.look}.
              </li>
            ))}
          </ul>
          <p className="text-ink-muted" data-testid="sample-cost">
            They are made up and drawn from these words. {getConfig().STORY_REVIEW ? "You read the story and can change it before its pictures are painted. " : ""}Making the whole book costs about ${sampleEstimateUsd(id).toFixed(2)}.
          </p>
          <SampleButton story={id} action={makeSampleAction} label="Make sample" busyLabel="Starting..." primary testId="make-sample" />
        </div>
      )}
      {(at === "making" || at === "stopped") && <Progress story={id} state={state} />}
      {(at === "stopped" || at === "reading" || view || published) && (
        <div className="flex flex-wrap items-start gap-3">
          {at === "stopped" && <SampleButton story={id} action={trySampleAgainAction} label="Try again" busyLabel="Starting..." primary testId="try-sample-again" />}
          {at === "reading" && book && (
            <Link href={`/books/${book.id}`} className="ss-btn ss-btn--primary w-full sm:w-auto" data-testid="read-sample-story">
              Read story
            </Link>
          )}
          {finished && (!published || changed) && !drawing && <SampleButton story={id} action={publishSampleAction} label="Publish sample" askedLabel="Publish anyway" busyLabel="Publishing..." primary testId="publish-sample" />}
          {view && book && (
            <Link href={`/books/${book.id}/edit`} className="ss-btn ss-btn--secondary w-full sm:w-auto" data-testid="edit-sample">
              Edit pages
            </Link>
          )}
          {view && book && at !== "making" && !drawing && <RedrawCover bookId={book.id} />}
          {published && <SampleButton story={id} action={takeSampleDownAction} label="Take it down" busyLabel="Taking down..." confirmText="Take this sample off the site? Customers can't read it until you publish it again." testId="take-sample-down" />}
          {(at === "stopped" || at === "reading" || finished) && people.length > 0 && <SampleButton story={id} action={startSampleOverAction} label="Start over" busyLabel="Starting..." confirmText={START_OVER} testId="start-sample-over" />}
        </div>
      )}
      {drawing && (
        <p className="ss-note" role="status" data-testid="sample-drawing">
          A picture is being drawn again. You can publish once it is done.
        </p>
      )}
      <WordsNote state={state} />
      {view && <Attention id={id} state={state} view={view} />}
      {view ? <Flipbook book={{ ...view, voice }} /> : (at === "ready" || at === "unchosen") && <Flipbook book={{ ...placeholderBook(story), voiceSpeed: await readingSpeed() }} />}
    </div>
  );
}
