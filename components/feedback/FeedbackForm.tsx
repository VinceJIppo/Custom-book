"use client";

import { useState } from "react";
import { sendFeedbackAction, type FeedbackState } from "@/app/feedback/actions";
import { AboutPicker, KindPicker } from "@/components/feedback/KindPicker";
import { PagePicker } from "@/components/feedback/PagePicker";
import type { Reading } from "@/components/feedback/reading";
import { ScreenshotInput } from "@/components/feedback/ScreenshotInput";
import { fillIn } from "@/components/feedback/trail";
import { useSend } from "@/components/feedback/useSend";
import { aboutPage, likelyAbout, MAX_SCREENSHOTS, MESSAGE_MAX, type FeedbackAbout, type FeedbackKind } from "@/lib/feedback/rules";

/** What is copied along with a note, by what the page is about (lib/feedback/record.ts). */
const ALSO = {
  book: "a copy of this book as it is now and how it was made, ",
  order: "a copy of the books in this order and how they were made, ",
  person: "a copy of this character and how it was drawn, ",
  nothing: "",
};

/** What a note is about: the page they are on, and the story on it with the page of it in view. */
type Place = { path: string; reading: Reading | null };
const samePlace = (a: Place, b: Place) => a.path === b.path && a.reading?.ref === b.reading?.ref && String(a.reading?.page) === String(b.reading?.page);

type Picks = { kind?: FeedbackKind; about?: FeedbackAbout; storyPage?: string };
const pickedPage = (value: string | undefined) => (value === undefined || value === "all" ? value : Number(value));

/**
 * A tester's note to us. `path` is the page it is about and `reading` the story on it. It is the same in the
 * window the Send feedback button opens and on /feedback, where it also sends before the page's code has
 * loaded. `open`: whether that window is showing.
 */
export function FeedbackForm({ path, reading = null, open = true, onClose }: { path: string; reading?: Reading | null; open?: boolean; onClose?: () => void }) {
  const { state, action, pending, send } = useSend<FeedbackState>(sendFeedbackAction);
  const [preparing, setPreparing] = useState(false);
  const [photoNote, setPhotoNote] = useState<string | null>(null);
  // The send whose thank you was put away to write another.
  const [seen, setSeen] = useState(0);
  const busy = pending || preparing;
  const sent = state?.sent ?? 0;
  const thanks = sent > seen && !state?.message;
  /** Where they were when they started writing: they may look at another page before they send it. */
  const [place, setPlace] = useState<Place>({ path, reading });
  const [written, setWritten] = useState(false);
  /** What they ticked and picked, to go along when nothing is written yet and they have moved on to another page. */
  const [picks, setPicks] = useState<Picks>({});
  /** The refused note they emptied and left: nothing of it comes back on another page's form. */
  const [putAway, setPutAway] = useState<FeedbackState | null>(null);
  if (thanks && (written || Object.keys(picks).length)) {
    setWritten(false);
    setPicks({});
  }
  // A thank you that was read is put away with the window, so the next tap on the button has the form.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (!open && thanks) setSeen(sent);
    if (open && !written && !samePlace(place, { path, reading })) {
      setPlace({ path, reading });
      setPutAway(state);
      if (place.reading?.ref !== reading?.ref) setPicks(({ storyPage: _, ...rest }) => rest);
    }
  }
  if (thanks) {
    return (
      <div className="space-y-4" role="status" data-testid="feedback-thanks">
        <p className="lead">Thank you. We have it.</p>
        {state?.lost && <p>We couldn&apos;t keep a screenshot this time, but your words are saved.</p>}
        <div className="flex flex-wrap gap-3">
          {/* A link, so it also works when the page's code never loaded. */}
          <a
            href={`/feedback?from=${encodeURIComponent(place.path)}`}
            onClick={(e) => {
              e.preventDefault();
              setSeen(sent);
              // They may have gone on to another page while the first one was being sent.
              setPlace({ path, reading });
            }}
            className="ss-btn ss-btn--secondary"
            data-testid="feedback-again"
          >
            Send another
          </a>
          {onClose && (
            <button type="button" onClick={onClose} className="ss-btn ss-btn--secondary">
              Done
            </button>
          )}
        </div>
      </div>
    );
  }
  const at = aboutPage(place.path);
  const what = place.reading || at.bookId || at.sampleOf ? "book" : at.orderId ? "order" : at.personId ? "person" : "nothing";
  const refused = state?.message && state !== putAway ? state : null;
  const typed = refused?.typed;
  const problem = (field: FeedbackState["field"]) => (!busy && refused?.field === field ? refused?.message : undefined);
  return (
    <form
      // A fresh form for each note, and for each place while nothing is written.
      key={`${seen} ${place.path} ${place.reading?.ref} ${place.reading?.page}`}
      // The action also lets it send before the page's code loads (or if that fails).
      action={action}
      // Otherwise it is sent by hand, so it keeps what was typed when something needs fixing.
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        const fd = new FormData(e.currentTarget);
        setPhotoNote(null);
        if (fd.getAll("photos").some((f) => f instanceof File && f.size > 0)) {
          setPreparing(true);
          // Only fetched when there is a picture to get ready: this form is on every page.
          const wrong = await import("@/components/preparePhotos").then((m) => m.preparePhotos(fd, MAX_SCREENSHOTS, { keepTall: true })).catch(() => null);
          setPreparing(false);
          if (wrong) return setPhotoNote(wrong);
        }
        fillIn(fd);
        send(fd);
      }}
      // Words and pictures stay with the page they are about.
      onChange={(e) => {
        const fd = new FormData(e.currentTarget);
        const { name, value } = e.target as unknown as HTMLInputElement;
        if (name === "kind" || name === "about" || name === "storyPage") setPicks((was) => ({ ...was, [name]: value }));
        setWritten(!!String(fd.get("message")).trim() || fd.getAll("photos").some((f) => f instanceof File && f.size > 0));
      }}
      className="space-y-5"
      data-testid="feedback-form"
    >
      <input type="hidden" name="path" value={place.path} />
      <input type="hidden" name="reading" value={place.reading?.ref ?? ""} />
      <KindPicker id="feedback-kind" chosen={typed?.kind ?? picks.kind} problem={problem("kind")} />
      <AboutPicker id="feedback-about" chosen={typed?.about ?? picks.about ?? (place.reading ? null : likelyAbout(place.path))} problem={problem("about")} />
      {place.reading && <PagePicker pages={place.reading.pages} chosen={typed?.storyPage ?? pickedPage(picks.storyPage) ?? place.reading.page} />}
      <label className="block min-w-0">
        <span className="label">In your own words</span>
        <textarea
          name="message"
          required
          maxLength={MESSAGE_MAX}
          rows={4}
          className="ss-input mt-1"
          defaultValue={typed?.message}
          placeholder="What did you expect, and what happened?"
          aria-describedby={problem("message") ? "feedback-message-problem" : undefined}
          data-testid="feedback-message"
        />
        {problem("message") && (
          <span id="feedback-message-problem" className="body-s mt-1 block text-persimmon" role="alert">
            {problem("message")}
          </span>
        )}
      </label>
      <ScreenshotInput id="feedback-photos" problem={photoNote ?? problem("photos")} onPick={() => setPhotoNote(null)} />
      {refused && !refused.field && !busy && (
        <p className="ss-note ss-note--error" role="alert">
          {refused.message}
        </p>
      )}
      <button className="ss-btn ss-btn--primary w-full sm:w-auto" disabled={busy} data-testid="feedback-send">
        {preparing ? "Getting pictures ready..." : pending ? "Sending..." : "Send"}
      </button>
      <p className="body-s text-ink-muted" data-testid="feedback-also">
        We also get {ALSO[what]}the last few pages you opened, any errors on them and what kind of phone or computer you use, so you don&apos;t need to say.
      </p>
    </form>
  );
}
