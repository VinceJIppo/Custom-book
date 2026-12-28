"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Flipbook } from "@/components/flipbook/Flipbook";
import { retryBookAction } from "@/app/actions";
import { addToCartAction } from "@/app/cart/actions";
import { RedrawCover } from "@/components/RedrawCover";
import { Star } from "@/components/brand/Star";
import { GiftIcon } from "@/components/gift/GiftIcon";
import { HomeScreenTip } from "@/components/HomeScreenTip";
import { HideTips } from "@/components/homeScreen/HideTips";
import type { BookView } from "@/lib/books/viewTypes";
import type { BookProgress, StepState } from "@/lib/books/progress";
import { failureWord, REPORT_AFTER_FAILURES, reportAsksFailing } from "@/components/clientReport";

interface LiveState {
  status: string;
  title: string | null;
  progress: BookProgress;
  view: BookView | null;
}

const ICON: Record<StepState, string> = { waiting: "○", working: "◐", done: "●", failed: "✕" };
const COLOR: Record<StepState, string> = { waiting: "text-ink-muted", working: "text-delft animate-pulse", done: "text-persimmon", failed: "text-persimmon" };
const STATE_LABEL: Record<StepState, string> = { waiting: "Waiting", working: "Working", done: "Done", failed: "Didn't finish" };

/** How often the progress is asked for, and how often once QUIET_AFTER answers in a row brought nothing new. */
export const POLL_MS = 4000;
export const QUIET_POLL_MS = 10_000;
export const QUIET_AFTER = 5;
/**
 * How long one ask may take. A stalled request (a half-open phone connection, a starved database) is
 * given up after this, a little before the server's own budget for it (lib/watch/tryLater.ts
 * STATUS_BUDGET_MS), so the server stops the work it was doing for this ask instead of finishing it
 * for nobody.
 */
export const ASK_LIMIT_MS = 9000;
/** The waits after 1, 2 and 3 or more failed or given-up asks in a row. An answer brings back the usual pace. */
export const FAILURE_BACKOFF_MS = [8000, 16_000, 30_000];

type VisibleDocument = Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;

/**
 * Calls `ask` (one request for the progress; it says whether the answer brought anything new, and
 * throws when there is no proper answer) until the returned stop function is called. The next ask
 * goes out only once the last one has answered, POLL_MS later, or QUIET_POLL_MS once QUIET_AFTER
 * answers in a row brought nothing new. An ask that fails, or takes longer than ASK_LIMIT_MS and is
 * given up, is followed by a longer wait each time (FAILURE_BACKOFF_MS), so a struggling server gets
 * fewer asks, not more; one stalled request never stops the polling. `failing` hears once when
 * REPORT_AFTER_FAILURES asks in a row failed, with the last reason. A hidden tab asks nothing; it
 * asks at once when shown again (or, while an ask is on its way, once that one answers or is given
 * up). Each ask gets a signal that aborts once its answer is no longer wanted: when it is given up,
 * or when the polling stops. Pass it to fetch, and use no answer after it aborts.
 */
export function pollProgress(doc: VisibleDocument, ask: (signal: AbortSignal) => Promise<boolean>, failing?: (why: string) => void): () => void {
  let stopped = false;
  let asking: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unchanged = 0;
  let failures = 0;
  function later() {
    clearTimeout(timer);
    timer = undefined;
    if (stopped || doc.hidden) return;
    const wait = failures ? FAILURE_BACKOFF_MS[Math.min(failures, FAILURE_BACKOFF_MS.length) - 1] : unchanged >= QUIET_AFTER ? QUIET_POLL_MS : POLL_MS;
    timer = setTimeout(once, wait);
  }
  async function once() {
    timer = undefined;
    if (stopped || asking || doc.hidden) return;
    const current = new AbortController();
    asking = current;
    let timedOut = false;
    const limit = setTimeout(() => {
      timedOut = true;
      current.abort();
    }, ASK_LIMIT_MS);
    // Settles as soon as the ask is given up, even when `ask` itself never answers.
    const givenUp = new Promise<never>((_, reject) => current.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    let changed: boolean | undefined;
    let why = "";
    try {
      changed = await Promise.race([ask(current.signal), givenUp]);
    } catch (err) {
      /* network blip, a busy server or given up; ask again after a longer wait */
      why = failureWord(err, timedOut);
    } finally {
      clearTimeout(limit);
      asking = undefined;
    }
    if (stopped) return;
    if (changed === undefined) {
      if (++failures === REPORT_AFTER_FAILURES) failing?.(why);
    } else {
      failures = 0;
      unchanged = changed ? 0 : unchanged + 1;
    }
    later();
  }
  const onVisibility = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!doc.hidden && !asking) void once();
  };
  doc.addEventListener("visibilitychange", onVisibility);
  later();
  return () => {
    stopped = true;
    clearTimeout(timer);
    asking?.abort();
    doc.removeEventListener("visibilitychange", onVisibility);
  };
}

/**
 * Polls the book's status while it is being generated, then shows the flipbook. `homeScreenTips`: the
 * page may show its "put StoryStar on your home screen" tips (lib/homeScreen/tips.ts, asked on the
 * server): while the pictures are painted, and under the finished book with "Hide this tip".
 * `gift`: the parent may send this book as a digital gift (lib/books/gift.ts giftAllowed).
 * `approve`: it is bought already and waits for the parent to approve it for printing (lib/books/paid.ts).
 * `unbought`: it is still to be bought, or its payment is disputed: nothing that costs money is offered.
 */
export function BookLive({ bookId, initial, admin = false, emailsWhenDone = false, homeScreenTips = false, gift = false, approve = false, unbought = false }: { bookId: string; initial: LiveState; admin?: boolean; emailsWhenDone?: boolean; homeScreenTips?: boolean; gift?: boolean; approve?: boolean; unbought?: boolean | "disputed" }) {
  const [state, setState] = useState(initial);
  // What the server says now takes over when the book's status changed there ("Try again", a redraw of the cover).
  const [from, setFrom] = useState(initial.status);
  if (from !== initial.status) {
    setFrom(initial.status);
    setState(initial);
  }
  const generating = state.status === "generating";
  const router = useRouter();
  // The words are written: show the story review screen. The pictures are done: the page adds what goes with a
  // finished book (until when to look it over), and the reader stays on its page.
  const wasReady = initial.status === "ready";
  useEffect(() => {
    if (state.status === "story_review" || (state.status === "ready" && !wasReady)) router.refresh();
  }, [state.status, wasReady, router]);

  // Asks for the book's progress while it is being made (see pollProgress). The page view comes only
  // when it changed since the stamp of the last answer (app/api/books/[id]/status).
  useEffect(() => {
    if (!generating) return;
    let stamp = "";
    let last = "";
    return pollProgress(
      document,
      async (signal) => {
        const res = await fetch(`/api/books/${bookId}/status${stamp ? `?since=${encodeURIComponent(stamp)}` : ""}`, { cache: "no-store", signal });
        // Deleted (on another device, say): the page is asked for again, and says it isn't there.
        if (res.status === 404) {
          router.refresh();
          return false;
        }
        // A busy server (503) or any other trouble: the page keeps what it shows and asks again later.
        if (!res.ok) throw new Error(`http-${res.status}`);
        const next = (await res.json()) as Omit<LiveState, "view"> & { stamp?: string; view?: BookView | null };
        if (signal.aborted) return false;
        const seen = JSON.stringify([next.status, next.title, next.progress]);
        const changed = "view" in next || seen !== last;
        last = seen;
        stamp = next.stamp ?? "";
        setState((s) => ({ status: next.status, title: next.title, progress: next.progress, view: "view" in next ? (next.view ?? null) : s.view }));
        return changed;
      },
      (why) => reportAsksFailing("progress", why),
    );
  }, [bookId, generating, router]);

  const p = state.progress;
  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="heading min-w-0 break-words" data-testid="book-title">
            {state.title ?? "Planning your story..."}
          </h1>
          {generating && p.premise && <p className="max-w-2xl italic text-ink-muted" data-testid="book-premise">{p.premise}</p>}
          {state.view && (
            <p className="body-s text-ink-muted">
              {state.view.themeName} · {state.view.voiceLabel} voice · {state.view.pages.length} printed pages ·{" "}
              {/* The same window: in the installed app a new window is a browser sheet that isn't signed in. The preview has its own way back. */}
              <Link href={`/print/${bookId}`} className="ss-link">
                print layout preview
              </Link>
              {" · "}
              <Link href={`/books/${bookId}/edit#title-and-cover`} className="ss-link" data-testid="change-title">
                change the title and cover
              </Link>
            </p>
          )}
        </div>
        {state.view && !generating && (
          <div className="flex flex-wrap items-center gap-3">
            <Link href={`/books/${bookId}/edit`} className="ss-btn ss-btn--secondary" data-testid="edit-pages">
              Edit pages
            </Link>
            {admin && (
              <Link href={`/books/${bookId}/print`} className="ss-btn ss-btn--secondary" data-testid="print-files">
                Print files
              </Link>
            )}
            {!unbought && <RedrawCover bookId={bookId} />}
            {unbought !== "disputed" && (
            <Link href={`/books/${bookId}/order`} className="ss-btn ss-btn--primary order-first w-full sm:order-none sm:w-auto" data-testid="order-book">
              <svg aria-hidden viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2V5Z" />
                <path d="M4 19a2 2 0 0 1 2-2h13" />
              </svg>
              {approve ? "Print my book" : unbought ? "Buy this book" : "Order a printed copy"}
            </Link>
            )}
            {/* Several books in one order are printed and shipped together. */}
            {state.status === "ready" && !approve && !unbought && (
              <form action={addToCartAction}>
                <input type="hidden" name="bookId" value={bookId} />
                <button className="ss-btn ss-btn--secondary" data-testid="add-to-cart">
                  <svg aria-hidden viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 4h2l2.4 11.2a1 1 0 0 0 1 .8h9.2a1 1 0 0 0 1-.8L20 8H6.2" />
                    <circle cx="9.5" cy="19.5" r="1.25" />
                    <circle cx="17" cy="19.5" r="1.25" />
                  </svg>
                  Add to cart
                </button>
              </form>
            )}
            {gift && state.status === "ready" && (
              <Link href={`/books/${bookId}/gift?from=book`} className="ss-btn ss-btn--secondary" data-testid="send-gift">
                <GiftIcon />
                Send gift link
              </Link>
            )}
          </div>
        )}
      </div>

      {(generating || state.status === "failed" || p.failedJobs > 0) && (
        <div className="ss-card ss-card--piped" data-testid="progress">
          <div
            className="h-2 overflow-hidden rounded-full bg-delft-wash"
            role="progressbar"
            aria-label="Book progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(p.percent)}
          >
            <div className="h-full rounded-full bg-delft transition-all duration-700" style={{ width: `${p.percent}%` }} />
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
          {(state.status === "failed" || p.failedJobs > 0) && !generating && !unbought && (
            <form action={retryBookAction} className="ss-note ss-note--warn mt-4 flex flex-wrap items-center gap-3">
              <input type="hidden" name="bookId" value={bookId} />
              <p className="min-w-0 flex-1">Something didn&apos;t finish. Only the missing parts will be redone.</p>
              {/* The order button is the one primary action once the book can be read. */}
              <button className={`ss-btn ss-btn--sm ${state.view ? "ss-btn--secondary" : "ss-btn--primary"}`}>Try again</button>
            </form>
          )}
          {!generating && p.problems && p.problems.length > 0 && (
            <div className="ss-note ss-note--warn mt-4 space-y-2" data-testid="failure-details">
              <p className="font-semibold">Why it stopped (only admins see this)</p>
              {p.problems.map((x, i) => (
                <div key={i}>
                  <p>
                    {x.hint} {x.count > 1 && <span>({x.count} times)</span>}
                  </p>
                  <p className="mt-0.5 break-words font-mono text-xs">{x.detail}</p>
                </div>
              ))}
            </div>
          )}
          <p className="mt-3 text-xs text-ink-muted">
            {p.phase === "story"
              ? "Writing a story usually takes about 2 minutes. You can leave this page; we'll email you when it's ready to read."
              : p.overnight
                ? `Overnight pictures are drawn in Google's slower, cheaper queue. You can close this page${emailsWhenDone ? "; we'll email you when the book is ready." : ": the book keeps going in the background."}`
                : emailsWhenDone
                  ? "Pictures take about 10 to 20 minutes. You can close this page; we'll email you when the book is ready."
                  : "You can leave this page; the book keeps going in the background."}{" "}
            {admin && `Spent so far: $${p.costUsd.toFixed(4)}`}
          </p>
          {/* No "Hide this tip": it goes away by itself when the book is done. Hidden inside the home screen app (ss-home-tip). */}
          {homeScreenTips && generating && p.phase === "pictures" && <HomeScreenTip className="mt-3">put StoryStar on your home screen and this book is one tap away when it&apos;s ready.</HomeScreenTip>}
        </div>
      )}

      {state.view && state.view.pages.some((p) => p.imageStatus === "flagged") && (
        <p className="ss-note ss-note--warn">
          Some pictures may not match {state.view.childName}&apos;s character exactly.{" "}
          <Link href={`/books/${bookId}/edit`} className="ss-link">
            Review them
          </Link>
        </p>
      )}

      {state.view ? (
        <>
          {state.view.warnings.length > 0 && (
            <ul className="ss-note ss-note--warn space-y-1">
              {state.view.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          <Flipbook book={state.view} />
          {/* Under the finished book, quiet: "Order a printed copy" stays the one persimmon button. On Android, once Chrome can install
              StoryStar, a quiet Install StoryStar link too. Hidden inside the home screen app (ss-home-tip). */}
          {homeScreenTips && state.status === "ready" && (
            <HomeScreenTip label={null} install dismiss={<HideTips />} testId="book-ready-tip">
              Read it again at bedtime in one tap.
            </HomeScreenTip>
          )}
        </>
      ) : (
        generating && <p className="text-center text-ink-muted">The flipbook appears as soon as the pages are written.</p>
      )}
    </div>
  );
}
