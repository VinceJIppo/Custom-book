/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Star } from "@/components/brand/Star";
import { Disclosure } from "@/components/Disclosure";
import { Flipbook } from "@/components/flipbook/Flipbook";
import { SampleButton, SampleRedraw, SampleWords } from "@/components/SampleForms";
import { isAdminEmail } from "@/lib/admin";
import { flaggedNote } from "@/lib/books/flagged";
import { plainPictureError } from "@/lib/books/pictureErrors";
import { explainFailure, type StepState } from "@/lib/books/progress";
import { buildBookView } from "@/lib/books/view";
import type { BookView } from "@/lib/books/viewTypes";
import { db } from "@/lib/db";
import { placeholderBook } from "@/lib/samplePlaceholders";
import { storyOf } from "@/lib/samples";
import { sampleEstimateUsd } from "@/lib/samples/make";
import { peopleIn, SAMPLE_PEOPLE } from "@/lib/samples/people";
import { redrawing, sampleProgress, sampleState, type SampleState } from "@/lib/samples/state";
import { requireOnboardedUser } from "@/lib/session";
import { viewerTimes } from "@/lib/time";
import { makeSampleAction, publishSampleAction, redrawSampleCoverAction, redrawSamplePageAction, saveSampleWordsAction, startSampleOverAction, takeSampleDownAction, trySampleAgainAction } from "../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sample book | StoryStar" };

const ICON: Record<StepState, string> = { waiting: "○", working: "◐", done: "●", failed: "✕" };
const COLOR: Record<StepState, string> = { waiting: "text-ink-muted", working: "text-delft", done: "text-persimmon", failed: "text-persimmon" };
const STATE_LABEL: Record<StepState, string> = { waiting: "Waiting", working: "Working", done: "Done", failed: "Didn't finish" };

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
      <ul className="mt-4 grid gap-2 sm:grid-cols-2">
        {p.steps.map((s) => (
          <li key={s.id} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className={`inline-flex h-5 w-5 shrink-0 items-center justify-center ${COLOR[s.state]}`} aria-hidden>
              {s.state === "done" ? <Star className="h-4 w-4 rotate-[-12deg]" /> : ICON[s.state]}
            </span>
            <span className="font-semibold">{s.label}</span>
            <span className="sr-only">{STATE_LABEL[s.state]}</span>
            {s.detail && <span className="body-s min-w-0 break-words text-ink-muted">{s.detail}</span>}
          </li>
        ))}
      </ul>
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

/** Small changes to a finished sample: a page's words, or a picture drawn again. */
async function Fixes({ story, state, view }: { story: string; state: SampleState; view: BookView }) {
  const book = state.book!;
  // The latest redraw of each picture that didn't work (asking again replaces it). The whole-book check's own redraws are extras.
  const failed = await db.generationJob.findMany({ where: { bookId: book.id, status: "failed", type: { in: ["page.illustrate", "page.edit", "book.cover"] } }, orderBy: { createdAt: "asc" }, select: { pageId: true, error: true, payload: true } });
  const problemOf = (pageId: string | null) => failed.findLast((j) => j.pageId === pageId && !(j.payload as { fix?: unknown } | null)?.fix);
  const coverBusy = book.status === "generating";
  const drawingAny = redrawing(state);
  const failure = (pageId: string | null) => {
    const job = problemOf(pageId);
    return job && <p className="ss-note ss-note--warn body-s">The last redraw didn&apos;t work, so the earlier picture is still there: {plainPictureError(job.error)}.</p>;
  };
  return (
    <Disclosure summary="Change words or pictures" summaryClassName="label inline-flex min-h-11 cursor-pointer items-center" className="ss-card" testId="sample-fixes">
      <p className="body-s mb-4 text-ink-muted">Customers see a change only once you publish again. Each picture drawn again costs a little.</p>
      <ul className="space-y-6">
        <li className="grid gap-3 sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-4">
          {view.cover.imageUrl && <img src={view.cover.imageUrl} alt="The cover picture" loading="lazy" className="block aspect-square w-32 rounded-[var(--radius-book)] object-cover ring-1 ring-line" />}
          <div className="min-w-0 space-y-2">
            <p className="font-semibold">Cover</p>
            {failure(null)}
            <SampleRedraw story={story} what="on the cover" label="Redraw cover" drawing={coverBusy} waiting={drawingAny} action={redrawSampleCoverAction} />
          </div>
        </li>
        {book.pages
          .filter((p) => p.kind === "story")
          .map((p) => {
            const picture = view.pages.find((x) => x.pageId === p.id)?.imageUrl;
            const drawing = p.imageStatus === "pending";
            return (
              <li key={p.id} className="grid gap-3 border-t border-line pt-6 sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-4" data-testid="sample-page">
                {picture && <img src={picture} alt={`The picture on page ${p.storyNumber}`} loading="lazy" className="block aspect-square w-32 rounded-[var(--radius-book)] object-cover ring-1 ring-line" />}
                <div className="min-w-0 space-y-3">
                  <p className="flex flex-wrap items-center gap-2 font-semibold">
                    Page {p.storyNumber}
                    {p.imageStatus === "flagged" && <span className="ss-pill ss-pill--attention">Check picture</span>}
                  </p>
                  {p.imageStatus === "flagged" && <p className="body-s text-ink-muted">{flaggedNote((p.qaIssues as string[] | null) ?? []).headline}</p>}
                  {!drawing && failure(p.id)}
                  <SampleWords story={story} page={p.id} number={p.storyNumber!} words={p.text} action={saveSampleWordsAction} />
                  <SampleRedraw story={story} page={p.id} what={`in the picture on page ${p.storyNumber}`} label="Redraw picture" drawing={drawing} waiting={coverBusy} action={redrawSamplePageAction} />
                </div>
              </li>
            );
          })}
      </ul>
    </Disclosure>
  );
}

/** One story's sample book: make it, look it over, change what needs it and publish it. */
export default async function AdminSample({ params }: { params: Promise<{ story: string }> }) {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const { story: id } = await params;
  const story = storyOf(id);
  if (!story) notFound();
  const [state, published, times] = await Promise.all([sampleState(id), db.sampleBook.findUnique({ where: { storyId: id }, select: { bookId: true, contentKey: true, publishedAt: true } }), viewerTimes()]);
  const { at, book } = state;
  const view = at === "finished" && book ? await buildBookView(book, { screen: true }) : null;
  const people = SAMPLE_PEOPLE[id] ? peopleIn(SAMPLE_PEOPLE[id]) : [];
  const drawing = redrawing(state);
  const changed = !!published && !!view && published.contentKey !== view.contentKey;
  const about = {
    unchosen: "Placeholder. The cover picture and page count are real. The words and pictures inside are still to come. Its made-up people aren't chosen yet.",
    ready: "Not made yet. This is its placeholder: the cover picture and page count are real, and the words and pictures inside are still to come.",
    making: "Being made. You can leave this page. Admins get an email when it is finished.",
    stopped: "Making it stopped. Try again carries on from where it was.",
    finished: published ? "Finished and published." : "Finished. Only admins can see it until you publish it.",
  }[at];
  return (
    <div className="space-y-6">
      <AutoRefresh active={at === "making" || drawing} what="sample" id={id} />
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
            . {changed ? "This book has changed since. Customers get the changes when you publish again." : view ? "Changes you make here reach customers only when you publish again." : "It stays up until you publish the new one."}
          </p>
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
            They are made up and drawn from these words. Making the whole book costs about ${sampleEstimateUsd(id).toFixed(2)}.
          </p>
          <SampleButton story={id} action={makeSampleAction} label="Make sample" busyLabel="Starting..." primary testId="make-sample" />
        </div>
      )}
      {(at === "making" || at === "stopped") && <Progress story={id} state={state} />}
      {(at === "stopped" || at === "finished" || published) && (
        <div className="flex flex-wrap items-start gap-3">
          {at === "stopped" && <SampleButton story={id} action={trySampleAgainAction} label="Try again" busyLabel="Starting..." primary testId="try-sample-again" />}
          {view && (!published || changed) && !drawing && <SampleButton story={id} action={publishSampleAction} label="Publish sample" busyLabel="Publishing..." primary testId="publish-sample" />}
          {published && <SampleButton story={id} action={takeSampleDownAction} label="Take it down" busyLabel="Taking down..." confirmText="Take this sample off the site? Customers can't read it until you publish it again." testId="take-sample-down" />}
          {(at === "stopped" || at === "finished") && people.length > 0 && <SampleButton story={id} action={startSampleOverAction} label="Start over" busyLabel="Starting..." confirmText={START_OVER} testId="start-sample-over" />}
        </div>
      )}
      {drawing && (
        <p className="ss-note" role="status" data-testid="sample-drawing">
          A picture is being drawn again. You can publish once it is done.
        </p>
      )}
      {view ? <Flipbook book={view} /> : (at === "ready" || at === "unchosen") && <Flipbook book={placeholderBook(story)} />}
      {view && <Fixes story={id} state={state} view={view} />}
    </div>
  );
}
