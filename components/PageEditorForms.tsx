"use client";

import { startTransition, useActionState, useRef, useState } from "react";
import { artAction, layoutAction, reviseTextAction, updateTextAction, type EditState } from "@/app/actions";
import { DrawingStatus } from "@/components/DrawingStatus";
import { pageDrawing } from "@/lib/drawingCopy";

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
  const [saveState, save, saving] = useActionState(updateTextAction, null);
  const [aiState, revise, revising] = useActionState(reviseTextAction, null);
  return (
    <div className="space-y-4">
      <form onSubmit={keep(save)} className="space-y-2" key={text}>
        <Hidden bookId={bookId} pageId={pageId} />
        <label className="title block" htmlFor="page-text">
          Page text
        </label>
        <textarea id="page-text" name="text" defaultValue={text} rows={4} maxLength={900} className={input} data-testid="page-text" />
        <div className="flex flex-wrap items-center gap-3">
          <button disabled={saving} className={btn}>
            {saving ? "Saving..." : "Save text"}
          </button>
          <Status state={saveState} />
        </div>
      </form>
      <form onSubmit={keep(revise)} className="space-y-2">
        <Hidden bookId={bookId} pageId={pageId} />
        <label className="label block" htmlFor="revise">
          Or ask for a rewrite
        </label>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <input id="revise" name="instruction" maxLength={300} placeholder="make it rhyme, mention Grandma, make it shorter" className="ss-input min-w-0" />
          <button disabled={revising} className={`${btnAlt} shrink-0`}>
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
export function ArtEditor({ bookId, pageId, busy, hasImage, startedAt, lastError }: { bookId: string; pageId: string; busy: boolean; hasImage: boolean; startedAt: string; lastError: string | null }) {
  const formRef = useRef<HTMLFormElement>(null);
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

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    if (submitter?.name) fd.set(submitter.name, submitter.value);
    if (fd.get("mode") === "edit" && !String(fd.get("note") ?? "").trim()) {
      setNeedNote(true);
      noteRef.current?.focus();
      return;
    }
    setNeedNote(false);
    startTransition(() => action(fd));
  };

  return (
    <form ref={formRef} onSubmit={submit} className="space-y-2">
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
        <button name="mode" value="edit" disabled={pending || !hasImage} className={btnAlt} data-testid="art-edit">
          {pending ? "Sending..." : "Change this picture"}
        </button>
        <button name="mode" value="redraw" disabled={pending} className={btnAlt} data-testid="art-redraw">
          Redraw from scratch
        </button>
      </div>
      {state && !state.ok && <Status state={state} />}
      {asked && state?.ok && !pending && (
        lastError ? (
          <p role="status" className="ss-note ss-note--error py-2 break-words">
            That change didn&apos;t work: {lastError}. Your previous picture is kept.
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
  const [state, action, pending] = useActionState(layoutAction, null);
  return (
    <form onSubmit={keep(action)} className="space-y-2" key={`${layout}-${textZone}`}>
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
        <button disabled={pending} className={btnAlt}>
          Apply layout
        </button>
        <Status state={state} />
      </div>
    </form>
  );
}
