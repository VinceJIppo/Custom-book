"use client";

import { startTransition, useActionState, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { approveStoryAction, changeStoryAction, reviewReviseAction, reviewTextAction, undoStoryChangeAction, type EditState } from "@/app/actions";
import { useReading } from "./feedback/reading";
import { useReady } from "./useReady";

export interface ReviewPage {
  id: string;
  storyNumber: number;
  text: string;
  /** What the story's outline planned for this page. Only an admin's page has it (app/books/[id]/page.tsx). */
  planned?: string;
}

const input = "ss-input";

function Status({ state }: { state: EditState | null }) {
  if (!state?.message) return null;
  return (
    <span role="status" className={`ss-note inline-block px-3 py-1.5 ${state.ok ? "ss-note--success" : "ss-note--error"}`}>
      {state.message}
    </span>
  );
}

function submitWith(action: (fd: FormData) => void) {
  return (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => action(fd));
  };
}

/** A text box that grows with its text, so a whole page of the story is always in view. */
function GrowingTextarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const fit = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  };
  return <textarea {...props} ref={fit} onInput={(e) => fit(e.currentTarget)} rows={props.rows ?? 4} style={{ overflow: "hidden", resize: "none" }} />;
}

function PageCard({ bookId, page, canRewrite }: { bookId: string; page: ReviewPage; canRewrite: boolean }) {
  const [asking, setAsking] = useState(false);
  const [editing, setEditing] = useState(false);
  // What the last save or rewrite said, shown under the page once the box closes.
  const [note, setNote] = useState("");
  const done = (r: EditState) => {
    if (r.ok) {
      setEditing(false);
      setAsking(false);
      setNote(r.message ?? "");
    }
    return r;
  };
  const [saved, save, saving] = useActionState(async (prev: EditState | null, fd: FormData) => done(await reviewTextAction(prev, fd)), null);
  const [revised, revise, revising] = useActionState(async (prev: EditState | null, fd: FormData) => done(await reviewReviseAction(prev, fd)), null);
  return (
    <li className="ss-card" data-testid={`review-page-${page.storyNumber}`}>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-semibold uppercase tracking-[0.14em] text-ink-muted">Page {page.storyNumber}</p>
        {!editing && (
          <button
            type="button"
            className="ss-link -my-2 min-h-11 px-1 text-sm"
            onClick={() => {
              setNote("");
              setEditing(true);
            }}
            data-testid={`edit-page-${page.storyNumber}`}
          >
            Edit
          </button>
        )}
      </div>
      {!editing && <p className="story mt-2 max-w-[60ch] whitespace-pre-line">{page.text}</p>}
      {!editing && note && (
        <p role="status" className="ss-note ss-note--success mt-2 inline-block px-3 py-1.5">
          {note}
        </p>
      )}
      {editing && (
      <form onSubmit={submitWith(save)} className="mt-2 space-y-2" key={page.text}>
        <input type="hidden" name="bookId" value={bookId} />
        <input type="hidden" name="pageId" value={page.id} />
        <label className="sr-only" htmlFor={`text-${page.id}`}>
          Words on page {page.storyNumber}
        </label>
        <GrowingTextarea id={`text-${page.id}`} name="text" defaultValue={page.text} maxLength={900} className={`${input} story w-full`} />
        <div className="flex flex-wrap items-center gap-3">
          <button disabled={saving} className="ss-btn ss-btn--secondary ss-btn--sm">
            {saving ? "Saving..." : "Save"}
          </button>
          <button
            type="button"
            className="ss-link min-h-11 px-1 text-sm"
            onClick={() => {
              setEditing(false);
              setAsking(false);
            }}
          >
            Cancel
          </button>
          {canRewrite && (
            <button type="button" className="ss-link min-h-11 px-1 text-sm" onClick={() => setAsking((v) => !v)}>
              Ask for a rewrite
            </button>
          )}
          {saved && !saved.ok && <Status state={saved} />}
        </div>
      </form>
      )}
      {page.planned && (
        <p className="mt-2 max-w-[60ch] text-sm text-ink-muted" data-testid={`planned-${page.storyNumber}`}>
          Planned: {page.planned}
        </p>
      )}
      {editing && asking && (
        <form onSubmit={submitWith(revise)} className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
          <input type="hidden" name="bookId" value={bookId} />
          <input type="hidden" name="pageId" value={page.id} />
          <input name="instruction" maxLength={300} placeholder="make it shorter, mention Grandma, make it rhyme" className={input} aria-label={`What to change on page ${page.storyNumber}`} />
          <button disabled={revising} className="ss-btn ss-btn--secondary ss-btn--sm shrink-0">
            {revising ? "Rewriting..." : "Rewrite"}
          </button>
          {revised && !revised.ok && <Status state={revised} />}
        </form>
      )}
    </li>
  );
}

const IDEAS = ["Make it shorter", "Make it funnier", "Simpler words", "A gentler ending", "More about the pet", "Make it rhyme", "Give the grown-ups a bigger part", "A different problem to solve"];

/** Rewrite the whole story or some pages from the parent's notes, with an Undo. */
function ChangeStory({ bookId, pageCount, left, seen }: { bookId: string; pageCount: number; left: number | null; seen: boolean }) {
  const [state, change, changing] = useActionState(changeStoryAction, null);
  const [undone, undo, undoing] = useActionState(undoStoryChangeAction, null);
  const [scope, setScope] = useState<"all" | "pages">("pages");
  const [note, setNote] = useState("");
  const numbers = Array.from({ length: pageCount }, (_, i) => i + 1);
  const undoTag = state?.ok ? state.undoTag : undefined;
  return (
    <details className="ss-card ss-card--sunk space-y-3" data-testid="change-story">
      <summary className="ss-summary title">Change something</summary>
      <p className="mt-2 text-sm text-ink-muted">Tell us what to change and on which pages, or ask for a fresh version of the whole story.</p>
      <form onSubmit={submitWith(change)} className="space-y-3">
        <input type="hidden" name="bookId" value={bookId} />
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-5">
          <label className="flex min-h-11 cursor-pointer items-center gap-2">
            <input type="radio" name="scope" value="pages" checked={scope === "pages"} onChange={() => setScope("pages")} className="ss-check" />
            <span className="font-semibold">Some pages</span>
          </label>
          {scope === "pages" && (
            <span className="flex flex-wrap items-center gap-2 text-sm">
              from
              <select name="from" defaultValue={1} className="ss-input inline-block w-auto min-w-[4.5rem]" aria-label="From page" data-testid="change-from">
                {numbers.map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
              to
              <select name="to" defaultValue={Math.min(3, pageCount)} className="ss-input inline-block w-auto min-w-[4.5rem]" aria-label="To page" data-testid="change-to">
                {numbers.map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </span>
          )}
          <label className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-2">
            <input type="radio" name="scope" value="all" checked={scope === "all"} onChange={() => setScope("all")} data-testid="change-all" className="ss-check" />
            <span className="font-semibold">The whole story</span> <span className="text-sm text-ink-muted">a fresh version from your notes</span>
          </label>
        </div>
        {seen && scope === "all" && (
          <p className="text-sm text-ink-muted" data-testid="seen-replaced">
            A fresh version gets its own title, cover and first pages, so the ones painted already won&apos;t be in it.
          </p>
        )}
        <label className="block">
          <span className="sr-only">What would you like to change?</span>
          <textarea
            name="instruction"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            maxLength={600}
            placeholder={scope === "all" ? "What should be different? For example: set it at the beach, and let Grandpa save the day." : "What should change on these pages? For example: Pip should be braver here."}
            className={input}
            data-testid="change-note"
          />
        </label>
        <div className="flex flex-wrap gap-2">
          {IDEAS.map((idea) => (
            <button type="button" key={idea} onClick={() => setNote((n) => (n ? `${n}. ${idea}` : idea))} className="ss-chip h-auto min-h-11 whitespace-normal py-2 text-left">
              {idea}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button disabled={changing || !note.trim()} className="ss-btn ss-btn--secondary ss-btn--sm h-auto min-h-11 py-2" data-testid="change-submit">
            {changing ? (scope === "all" ? "Starting over..." : "Rewriting... this takes about a minute") : scope === "all" ? "Rewrite the whole story" : "Rewrite these pages"}
          </button>
          <Status state={state} />
        </div>
      </form>
      {undoTag && (
        <form onSubmit={submitWith(undo)} className="flex items-center gap-3">
          <input type="hidden" name="bookId" value={bookId} />
          <input type="hidden" name="undoTag" value={undoTag} />
          <button disabled={undoing} className="ss-btn ss-btn--secondary ss-btn--sm" data-testid="change-undo">
            {undoing ? "Undoing..." : "Undo that change"}
          </button>
          <Status state={undone} />
        </form>
      )}
      <p className="text-xs text-ink-muted">{left !== null && `${left === 1 ? "1 rewrite is" : `${left} rewrites are`} left for this book. Changing words yourself is always free. `}{seen ? "Nothing more" : "Nothing"} is painted until you approve the story.</p>
    </details>
  );
}

/** "The cover and pages 1 and 2 are painted already ...": what was made before the book was bought, whether they saw it finished or not, and what changing it does. */
export function seenText(seen: { cover: boolean; pages: number[] }): string {
  const pages = seen.pages.length ? `${seen.pages.length === 1 ? "page" : "pages"} ${seen.pages.join(" and ")}` : "";
  const what = [seen.cover ? "the cover" : "", pages].filter(Boolean).join(" and ");
  const one = !(seen.cover && pages) && seen.pages.length < 2;
  const change = seen.pages.length ? ` If you change the words on ${seen.pages.length === 1 ? "that page" : "one of those pages"}, we paint that page again to match.` : "";
  return `${what.charAt(0).toUpperCase()}${what.slice(1)} ${one ? "is" : "are"} painted already, and ${one ? "goes" : "go"} into your book as ${one ? "it is" : "they are"}.${change}`;
}

/** The parent reads the whole story and fixes any words before the rest of its pictures are drawn. */
export function StoryReview({
  bookId,
  title,
  dedication,
  pages,
  speed,
  emailsWhenDone = false,
  error,
  storyHref,
  rewritesLeft = null,
  unbought = false,
  seen = null,
  question,
}: {
  bookId: string;
  title: string;
  dedication: string | null;
  pages: ReviewPage[];
  speed: "now" | "overnight";
  /** We email this account when the pictures are finished (so it can say there's no need to wait). */
  emailsWhenDone?: boolean;
  error?: string;
  /** Where the story itself is changed. Only an admin's page of a book made from their own story has it (app/books/[id]/page.tsx). */
  storyHref?: string;
  /** Rewrites left of those that come with the book, or null when there is no limit (admins). */
  rewritesLeft?: number | null;
  /** Not bought, or its payment is disputed: the words can still be read and edited, and nothing paid for is offered. */
  unbought?: boolean | "disputed";
  /** What was painted before the book was bought and goes into it as it is: those pages, and the cover. */
  seen?: { cover: boolean; pages: number[] } | null;
  /** What we ask a tester once they have read it (components/feedback/ShortQuestion.tsx). */
  question?: ReactNode;
}) {
  const ready = useReady();
  const [choice, setChoice] = useState(speed);
  const [approving, setApproving] = useState(false);
  const cards = useRef<HTMLOListElement>(null);
  // For the Send feedback window: the page in the middle of the screen is the one being read.
  useReading(
    bookId,
    pages.map((p) => ({ number: p.storyNumber, words: p.text })),
    () => {
      const middle = window.innerHeight / 2;
      const at = [...(cards.current?.children ?? [])].findIndex((el) => el.getBoundingClientRect().top <= middle && el.getBoundingClientRect().bottom >= middle);
      return pages[at]?.storyNumber ?? null;
    },
  );
  return (
    <div className="space-y-6" data-testid="story-review">
      <div>
        <p className="eyebrow">Step 1 of 2: read your story</p>
        <h1 className="heading mt-2" data-testid="book-title">
          {title}
        </h1>
        <p className="mt-2 max-w-2xl text-ink-muted">
          Read it through. Tap Edit on any page to change the words{unbought ? "" : ", or use Change something below"}. When it reads right, we&apos;ll draw the pictures to match.
        </p>
        {seen && !unbought && (
          <p className="mt-2 max-w-2xl text-ink-muted" data-testid="seen-pages">
            {seenText(seen)}
          </p>
        )}
        {dedication && <p className="mt-2 italic text-ink-muted">Dedication: {dedication}</p>}
      </div>

      {pages.some((p) => p.planned) && (
        <p className="max-w-2xl text-sm text-ink-muted" data-testid="planned-note">
          Planned lines are from this story&apos;s outline. Only admins see them. The words are written fresh for each child, so they follow the outline&apos;s events and not its exact words.
        </p>
      )}
      {storyHref && (
        <p className="max-w-2xl" data-testid="story-note">
          Changes here are only for this book. To change the story itself,{" "}
          <Link href={storyHref} className="ss-link -my-2.5 inline-flex min-h-11 items-center">
            open the story
          </Link>
          .
        </p>
      )}

      <ol ref={cards} className="space-y-3">
        {pages.map((p) => (
          <PageCard key={p.id} bookId={bookId} page={p} canRewrite={!unbought} />
        ))}
      </ol>

      {question}

      {!unbought && <ChangeStory bookId={bookId} pageCount={pages.length} left={rewritesLeft} seen={!!seen} />}

      {unbought === true && (
        <Link href={`/books/${bookId}/order`} className="ss-btn ss-btn--primary" data-testid="buy-this-book">
          Buy this book
        </Link>
      )}
      {/* The bar floats over the pages; a paper backdrop runs to the screen edge so no text shows under it. */}
      {!unbought && (
      <div className="ss-bottom-bar sticky bottom-0 z-10 bg-gradient-to-t from-paper from-75% to-transparent pb-3 pt-4">
      <form
        action={approveStoryAction}
        onSubmit={() => setApproving(true)}
        className="ss-card space-y-3"
        // Ballet piping (as ss-card--piped) plus a lift, since the bar floats over the pages.
        style={{ boxShadow: "inset 0 0 0 6px var(--paper-raised), inset 0 0 0 7.5px var(--ballet), var(--shadow-lift)" }}
      >
        <input type="hidden" name="bookId" value={bookId} />
        {error && (
          <p className="ss-note ss-note--error" role="alert">
            {error}
          </p>
        )}
        <input type="hidden" name="pictureSpeed" value={choice} />
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <button disabled={!ready || approving} className="ss-btn ss-btn--primary w-full sm:w-auto" data-testid="approve-story">
            {approving ? "Starting the pictures..." : "Draw the pictures"}
          </button>
          {/* Slower pictures save the site money, not the parent, so only admins choose. */}
          {rewritesLeft === null && (
            <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" checked={choice === "overnight"} onChange={(e) => setChoice(e.currentTarget.checked ? "overnight" : "now")} data-testid="review-speed-overnight" className="ss-check shrink-0" />
              <span>
                No rush: draw overnight for about half the cost <span className="text-ink-muted">(ready within a day)</span>
              </span>
            </label>
          )}
        </div>
        <p className="text-xs text-ink-muted" data-testid="pictures-wait-note">
          {choice === "now" ? "Pictures take about 10 to 20 minutes. " : ""}
          {emailsWhenDone ? "No need to wait here: we\u2019ll email you when your book is ready." : "You can leave this page while they\u2019re drawn."}
          {/* Admins don't buy their books. */}
          {rewritesLeft !== null && <span data-testid="no-refund-note"> Once we start on them, the book can&apos;t be cancelled for a refund.</span>}
        </p>
      </form>
      </div>
      )}
    </div>
  );
}
