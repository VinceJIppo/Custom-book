"use client";

import { startTransition, useActionState, useRef, useState } from "react";
import { artAction, layoutAction, reviseTextAction, updateTextAction, type EditState } from "@/app/actions";
import { DrawingStatus } from "@/components/DrawingStatus";
import { pageDrawing } from "@/lib/drawingCopy";
import { useReady } from "./useReady";

const input = "ss-input mt-1";
// "Save text" is the one primary action on the page editor; everything else is secondary.
const btn = "ss-btn ss-btn--primary ss-btn--sm";
const btnAlt = "ss-btn ss-btn--secondary ss-btn--sm";

function keep(action: (fd: FormData) => void) {
  return (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    if (submitter?.name) fd.set(submitter.name, submitter.value);
    startTransition(() => action(fd));
  };
}

// Every form here has method="post": sent before the page's code runs (its buttons wait for it, but
// Enter in a box doesn't), the browser posts instead of putting what was typed in the web address.

function Status({ state }: { state: EditState | null }) {
  if (!state?.message) return null;
  return (
    <p role="status" className={`ss-note py-2 ${state.ok ? "ss-note--success" : "ss-note--error"}`}>
      {state.message}
    </p>
  );
}

function Hidden({ bookId, pageId }: { bookId: string; pageId: string }) {
  return (
    <>
      <input type="hidden" name="bookId" value={bookId} />
      <input type="hidden" name="pageId" value={pageId} />
    </>
  );
}

export function TextEditor({ bookId, pageId, text }: { bookId: string; pageId: string; text: string }) {
  const ready = useReady();
  const [saveState, save, saving] = useActionState(updateTextAction, null);
  const [aiState, revise, revising] = useActionState(reviseTextAction, null);
  return (
    <div className="space-y-4">
      <form method="post" onSubmit={keep(save)} className="space-y-2" key={text}>
        <Hidden bookId={bookId} pageId={pageId} />
        <label className="title block" htmlFor="page-text">
          Page text
        </label>
        <textarea id="page-text" name="text" defaultValue={text} rows={4} maxLength={900} className={input} data-testid="page-text" />
        <div className="flex flex-wrap items-center gap-3">
          <button disabled={!ready || saving} className={btn}>
            {saving ? "Saving..." : "Save text"}
          </button>
          <Status state={saveState} />
        </div>
      </form>
      <form method="post" onSubmit={keep(revise)} className="space-y-2">
        <Hidden bookId={bookId} pageId={pageId} />
        <label className="label block" htmlFor="revise">
          Or ask for a rewrite
        </label>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <input id="revise" name="instruction" maxLength={300} placeholder="make it rhyme, mention Grandma, make it shorter" className="ss-input min-w-0" />
          <button disabled={!ready || revising} className={`${btnAlt} shrink-0`}>
            {revising ? "Rewriting..." : "Rewrite"}
          </button>
        </div>
        <Status state={aiState} />
      </form>
    </div>
  );
}

/**
 * Change or redraw one page's picture. Everything about the request shows inside this card:
 * a missing note, the drawing in progress (with a running clock), and how it went.
 */
export function ArtEditor({
  bookId,
  pageId,
  busy,
  hasImage,
  startedAt,
  failed,
  bookBusy = false,
}: {
  bookId: string;
  pageId: string;
  busy: boolean;
  hasImage: boolean;
  startedAt: string;
  /** The last picture change for this page didn't work (the reason is shown under the picture). */
  failed: boolean;
  /** The whole book is still being drawn or checked: single pages can be changed once it's done. */
  bookBusy?: boolean;
}) {
  const ready = useReady();
  const formRef = useRef<HTMLFormElement>(null);
  // The button last pressed, for browsers that don't say which button sent the form (older Safari).
  const clicked = useRef<"edit" | "redraw" | null>(null);
  const [sending, setSending] = useState<"edit" | "redraw" | null>(null);
  const noteRef = useRef<HTMLInputElement>(null);
  const [needNote, setNeedNote] = useState(false);
  // Set once a change asked for here was accepted, so the card can say when it is done.
  const [asked, setAsked] = useState(false);
  const [state, action, pending] = useActionState(async (prev: EditState | null, fd: FormData) => {
    const r = await artAction(prev, fd);
    if (r.ok) {
      formRef.current?.reset();
      setAsked(true);
    }
    return r;
  }, null);

  if (busy) {
    return (
      <div data-testid="art-busy">
        <p className="title">Change the picture</p>
        <DrawingStatus {...pageDrawing} startedAt={startedAt} />
      </div>
    );
  }
  if (bookBusy) {
    return (
      <div data-testid="art-book-busy">
        <p className="title">Change the picture</p>
        <p className="body-s mt-2 text-ink-muted">The book&apos;s pictures are still being drawn or checked. You can change this picture as soon as the book is finished.</p>
      </div>
    );
  }

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    if (submitter?.name) fd.set(submitter.name, submitter.value);
    // Enter in the box (or a browser that doesn't name the button) means the last button pressed, else a change.
    if (!fd.get("mode")) fd.set("mode", clicked.current ?? "edit");
    if (fd.get("mode") === "edit" && !String(fd.get("note") ?? "").trim()) {
      setNeedNote(true);
      noteRef.current?.focus();
      return;
    }
    setNeedNote(false);
    setSending(fd.get("mode") === "redraw" ? "redraw" : "edit");
    startTransition(() => action(fd));
  };

  return (
    <form ref={formRef} method="post" onSubmit={submit} className="space-y-2">
      <Hidden bookId={bookId} pageId={pageId} />
      <label className="title block" htmlFor="art-note">
        Change the picture
      </label>
      <input
        ref={noteRef}
        id="art-note"
        name="note"
        maxLength={300}
        placeholder={'"make him smile", "add the dog", "nighttime"'}
        className={input}
        aria-describedby={needNote ? "art-note-needed" : undefined}
        onInput={() => setNeedNote(false)}
        data-testid="art-note"
      />
      {needNote && (
        <p id="art-note-needed" role="alert" className="body-s text-persimmon">
          Type what to change first, for example: make him smile. Or use Redraw from scratch.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button name="mode" value="edit" disabled={!ready || pending || !hasImage} onClick={() => (clicked.current = "edit")} className={btnAlt} data-testid="art-edit">
          {pending && sending === "edit" ? "Sending..." : "Change this picture"}
        </button>
        <button name="mode" value="redraw" disabled={!ready || pending} onClick={() => (clicked.current = "redraw")} className={btnAlt} data-testid="art-redraw">
          {pending && sending === "redraw" ? "Sending..." : "Redraw from scratch"}
        </button>
      </div>
      {pending && (
        <p role="status" className="body-s animate-pulse font-semibold text-delft" data-testid="art-sending">
          Sending your change. The new picture starts in a moment...
        </p>
      )}
      {!hasImage && <p className="body-s text-ink-muted">This page has no picture yet, so use Redraw from scratch.</p>}
      {state && !state.ok && <Status state={state} />}
      {asked && state?.ok && !pending && (
        failed ? (
          <p role="status" className="ss-note ss-note--error py-2 break-words">
            That change didn&apos;t work. {hasImage ? "Your previous picture is kept; the reason is under the picture." : "The reason is under the picture."}
          </p>
        ) : (
          <p role="status" className="ss-note ss-note--success py-2" data-testid="art-done">
            The new picture is ready.{" "}
            <a href="#picture" className="ss-link">
              See it
            </a>
            . Not quite right? Change it again, or bring back an earlier one from the history.
          </p>
        )
      )}
      <p className="text-xs text-ink-muted">Only this page is redrawn. Your current picture is kept in the history.</p>
    </form>
  );
}

const LAYOUTS: Array<[string, string]> = [
  ["fullBleed", "Full-page picture, text over it"],
  ["imageTop", "Picture on top, text below"],
  ["textSpot", "Text page with a small picture"],
  ["spread", "Two-page spread"],
];

export function LayoutEditor({ bookId, pageId, layout, textZone }: { bookId: string; pageId: string; layout: string; textZone: string }) {
  const ready = useReady();
  const [state, action, pending] = useActionState(layoutAction, null);
  return (
    <form method="post" onSubmit={keep(action)} className="space-y-2" key={`${layout}-${textZone}`}>
      <Hidden bookId={bookId} pageId={pageId} />
      <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <label className="block">
          <span className="label">Layout</span>
          <select name="layout" defaultValue={layout} className={input} data-testid="layout-select">
            {LAYOUTS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="label">Text position</span>
          <select name="textZone" defaultValue={textZone} className={input}>
            <option value="top">Top</option>
            <option value="bottom">Bottom</option>
            <option value="left">Left</option>
            <option value="right">Right</option>
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button disabled={!ready || pending} className={btnAlt}>
          Apply layout
        </button>
        <Status state={state} />
      </div>
    </form>
  );
}
