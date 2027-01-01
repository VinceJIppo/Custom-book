"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { WatchKind } from "@/lib/watch/stamps";
import { failureWord, REPORT_AFTER_FAILURES, reportAsksFailing } from "./clientReport";

/** How often a page asks whether its background work changed, unless it asks for another pace. */
export const REFRESH_MS = 5000;
/** How long one ask may take. A stalled request (a half-open phone connection, a starved server) is given up after this. */
export const ASK_TIMEOUT_MS = 8000;
/** The waits after 1, 2, 3, 4 and 5 or more failed asks in a row (never shorter than the page's own pace). */
export const BACKOFF_MS = [5000, 10_000, 20_000, 40_000, 60_000];
/** How long a shown page keeps asking with nothing new, before it stops and offers "Check again". */
export const WATCH_LIMIT_MS = 30 * 60_000;

type VisibleDocument = Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;
export type WorkAnswer = { busy: boolean; stamp: string };

export interface WatchOptions {
  /** The pace while asks are answered. */
  everyMs: number;
  /** Shown time with nothing new before it gives up. */
  limitMs: number;
  /** One ask: resolves with the answer, throws when there is none (pass the signal to fetch). */
  ask: (signal: AbortSignal) => Promise<WorkAnswer>;
  /** The work changed since the page was drawn: re-render it. */
  changed: () => void;
  /** It stopped asking after limitMs with nothing new. */
  gaveUp: () => void;
  /** Asks failed REPORT_AFTER_FAILURES times in a row (once per run of failures), with the last reason. */
  failing?: (why: string) => void;
  /** Each answer's stamp, so a later start can carry on from it. */
  seen?: (stamp: string) => void;
  /** The stamp of the work as the page shows it, when known (a "Check again" carries on from the last one). */
  since?: string;
  /** Ask at once instead of after everyMs. */
  now?: boolean;
  clock?: () => number;
}

/**
 * Asks whether the page's background work changed until the returned stop function is called, one
 * ask at a time, and calls `changed` only when an answer came AND its stamp differs from the last
 * one (the first answer, with no stamp to go by, counts as a change when the work is no longer
 * busy: it finished while the page loaded). A failed or slow ask (over ASK_TIMEOUT_MS) changes
 * nothing on the page: the next ask waits longer each time (BACKOFF_MS), and an answer brings
 * back the usual pace. A hidden tab asks nothing and its time doesn't count; it asks at once when
 * shown again. After limitMs of shown time with nothing new it stops and calls `gaveUp`.
 */
export function watchWork(doc: VisibleDocument, o: WatchOptions): () => void {
  const clock = o.clock ?? Date.now;
  let stopped = false;
  let asking: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let last = o.since;
  // Shown time since the last news: what has gone by, plus the stretch since the tab was last shown.
  let quiet = 0;
  let shownAt: number | undefined = doc.hidden ? undefined : clock();
  const quietFor = () => quiet + (shownAt === undefined ? 0 : clock() - shownAt);

  function stop() {
    stopped = true;
    clearTimeout(timer);
    asking?.abort();
    doc.removeEventListener("visibilitychange", onVisibility);
  }
  /** Gives up (and says so) once limitMs of shown time went by with nothing new. */
  function gaveUp(): boolean {
    if (quietFor() < o.limitMs) return false;
    stop();
    o.gaveUp();
    return true;
  }
  function later() {
    clearTimeout(timer);
    timer = undefined;
    if (stopped || doc.hidden || gaveUp()) return;
    const wait = failures ? Math.max(o.everyMs, BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1]) : o.everyMs;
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
    }, ASK_TIMEOUT_MS);
    // Settles as soon as the ask is given up, even when `ask` itself never answers.
    const givenUp = new Promise<never>((_, reject) => current.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    let answer: WorkAnswer | undefined;
    let why = "";
    try {
      answer = await Promise.race([o.ask(current.signal), givenUp]);
    } catch (err) {
      why = failureWord(err, timedOut);
    } finally {
      clearTimeout(limit);
      asking = undefined;
    }
    if (stopped) return;
    if (answer) {
      failures = 0;
      const changed = last === undefined ? !answer.busy : answer.stamp !== last;
      last = answer.stamp;
      o.seen?.(answer.stamp);
      if (changed) {
        quiet = 0;
        if (shownAt !== undefined) shownAt = clock();
        o.changed();
      }
    } else if (++failures === REPORT_AFTER_FAILURES) {
      o.failing?.(why);
    }
    later();
  }
  function onVisibility() {
    if (stopped) return;
    if (doc.hidden) {
      if (shownAt !== undefined) quiet += clock() - shownAt;
      shownAt = undefined;
      clearTimeout(timer);
      timer = undefined;
      return;
    }
    shownAt ??= clock();
    clearTimeout(timer);
    timer = undefined;
    if (!asking && !gaveUp()) void once();
  }
  doc.addEventListener("visibilitychange", onVisibility);
  if (o.now && !doc.hidden) void once();
  else later();
  return stop;
}

/** One ask of app/api/busy: throws on anything but a proper answer. */
export async function askBusy(what: WatchKind, id: string, signal: AbortSignal): Promise<WorkAnswer> {
  const res = await fetch(`/api/busy?${new URLSearchParams({ what, id }).toString()}`, { cache: "no-store", signal });
  // Deleted meanwhile (on another device, say): news like any other, so the page is asked for again and says it is gone.
  if (res.status === 404) return { busy: false, stamp: "gone" };
  if (!res.ok) throw new Error(`http-${res.status}`);
  const j = (await res.json()) as Partial<WorkAnswer> | null;
  if (typeof j?.busy !== "boolean" || typeof j.stamp !== "string") throw new Error("bad-answer");
  return { busy: j.busy, stamp: j.stamp };
}

/**
 * Re-renders the server page when its background work changes (a drawing, a picture, print files,
 * an order, a story being planned), found by asking app/api/busy for a small stamp of it (see watchWork), never on a timer:
 * a slow or failed ask leaves the page as it is, instead of turning it into an error page. `what`
 * and `id` say what the page watches (lib/watch/stamps.ts). After `stopAfterMs` of shown time with
 * nothing new it stops, with a quiet "Check again" held at the bottom of the window: where this sits on
 * the page is often its top, above the back link, which a parent scrolled down to the status they are
 * waiting on would never see (and which would push the whole page down).
 */
export function AutoRefresh({ active, what, id = "", everyMs = REFRESH_MS, stopAfterMs = WATCH_LIMIT_MS }: { active: boolean; what: WatchKind; id?: string; everyMs?: number; stopAfterMs?: number }) {
  const router = useRouter();
  const [, startRefresh] = useTransition();
  const [stopped, setStopped] = useState(false);
  // "Check again" presses: each starts asking again, at once.
  const [round, setRound] = useState(0);
  // New work (the page drew it just now): a fresh start, asking again even if the last work stopped.
  const [wasActive, setWasActive] = useState(active);
  if (active !== wasActive) {
    setWasActive(active);
    if (active) {
      setStopped(false);
      setRound(0);
    }
  }
  const stamp = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!active || stopped) return;
    return watchWork(document, {
      everyMs,
      limitMs: stopAfterMs,
      // "Check again" carries on from the last answer; a fresh start goes by the page as drawn.
      since: round > 0 ? stamp.current : undefined,
      now: round > 0,
      ask: (signal) => askBusy(what, id, signal),
      seen: (s) => {
        stamp.current = s;
      },
      changed: () => startRefresh(() => router.refresh()),
      gaveUp: () => setStopped(true),
      failing: (why) => reportAsksFailing("refresh", why),
    });
  }, [active, stopped, round, what, id, everyMs, stopAfterMs, router]);
  if (!active || !stopped) return null;
  return (
    <p className="ss-bottom-note ss-pinned ss-card body-s fixed inset-x-4 bottom-4 z-20 mx-auto flex max-w-md flex-wrap items-center gap-x-2 py-1 text-ink-muted shadow-lift" role="status" data-testid="auto-refresh-stopped">
      This page has stopped checking for news.
      <button
        type="button"
        className="ss-link inline-flex min-h-11 items-center"
        onClick={() => {
          setStopped(false);
          setRound((r) => r + 1);
        }}
        data-testid="check-again"
      >
        Check again
      </button>
    </p>
  );
}
