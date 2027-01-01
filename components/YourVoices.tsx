"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { bytesAsText } from "@/lib/images/photoText";
import type { DeletedResult, OwnVoiceResult } from "@/lib/samples/ownVoice";
import { CONSENT_SECONDS, CONSENT_SENTENCE, OWN_VOICES_MOST, talkText, TALK_SECONDS, VOICE_NAME_MOST } from "@/lib/samples/ownVoiceRules";
import { asksForReload, RefreshButton } from "./RefreshButton";
import { readRecording, RecordingProblem, startRecording, type Recording, type Running } from "./recordVoice";
import { useReady } from "./useReady";

/** One the admin recorded, by the name they gave it. */
export interface RecordedVoice {
  id: string;
  name: string;
}

type Take = "talk" | "consent";
interface Taken extends Recording {
  url: string;
}

const SECONDS = { talk: TALK_SECONDS, consent: CONSENT_SECONDS };
const NO_ANSWER = "We didn't get an answer in time. It may still finish, so reload the page in a minute.";

async function ask<R extends OwnVoiceResult | DeletedResult>(url: string, init: RequestInit): Promise<R | { ok: false; message: string }> {
  try {
    return (await (await fetch(url, init)).json()) as R;
  } catch {
    return { ok: false, message: NO_ANSWER };
  }
}

interface Draft {
  /** Whether the two steps are open. With no voice yet they always are. */
  asked: boolean;
  name: string;
  /** Asked to be made with no name. */
  unnamed: boolean;
  taken: Partial<Record<Take, Taken>>;
  /** "copying", "reading", or the id of the one being deleted. */
  busy: string;
  problem: string;
  finished: string;
}

/** What is being recorded and what was said about it. Kept by the page, so choosing another sample book doesn't lose a recording. */
export function useDraft() {
  const [draft, setDraft] = useState<Draft>({ asked: false, name: "", unnamed: false, taken: {}, busy: "", problem: "", finished: "" });
  const change = useCallback((to: Partial<Draft> | ((d: Draft) => Partial<Draft>)) => setDraft((d) => ({ ...d, ...(typeof to === "function" ? to(d) : to) })), []);
  // The recordings live in this page only, until they are sent.
  const urls = useRef<string[]>([]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);
  const keep = useCallback(
    (take: Take, r: Recording) => {
      const url = URL.createObjectURL(new Blob([r.wav], { type: "audio/wav" }));
      urls.current.push(url);
      change((d) => ({ taken: { ...d.taken, [take]: { ...r, url } } }));
    },
    [change],
  );
  return { ...draft, change, keep };
}

/**
 * The voices an admin recorded (lib/samples/ownVoice.ts), each with a way to delete it, and the two short
 * recordings that make another one: made here and sent together. `playButton`: the list's own player, so
 * only one thing is heard at a time.
 */
export function YourVoices({
  draft: { asked, name, unnamed, taken, busy, problem, finished, change, keep },
  voices,
  pages,
  usd,
  primary,
  playButton,
  quiet,
  onMade,
  onDeleted,
}: {
  draft: ReturnType<typeof useDraft>;
  voices: RecordedVoice[];
  /** The story's words, to have something to read. */
  pages: string[];
  usd: number;
  /** Whether its button is the main one on the page. */
  primary: boolean;
  playButton: (id: string, what: string, url: string) => ReactNode;
  /** Stops what is playing. `take`: that recording is being made again, so what was said about playing it goes. */
  quiet: (take?: string) => void;
  /** Has the new voice read the story. Whether that worked. */
  onMade: (voice: RecordedVoice) => Promise<boolean>;
  onDeleted: (id: string) => void;
}) {
  const ready = useReady();
  const [recording, setRecording] = useState<Take | null>(null);
  /** Counts the times the steps or a row above the message went away. */
  const [moved, setMoved] = useState(0);
  const said = useRef<HTMLParagraphElement>(null);
  const nameBox = useRef<HTMLInputElement>(null);
  const some = voices.length > 0;
  const full = voices.length >= OWN_VOICES_MOST;
  const adding = (asked || !some) && !full && busy !== "reading";

  // An iPhone doesn't keep the reader's place by itself when something above it goes.
  useEffect(() => {
    if (moved) said.current?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [moved]);

  const start = (what: string) => {
    quiet();
    change({ problem: "", finished: "", busy: what });
  };
  const open = () => {
    change({ problem: "", finished: "", asked: true });
    requestAnimationFrame(() => nameBox.current?.focus());
  };

  const make = async () => {
    if (!taken.talk || !taken.consent) return;
    if (!name.trim()) {
      change({ unnamed: true });
      return nameBox.current?.focus();
    }
    start("copying");
    said.current?.focus({ preventScroll: true });
    const body = JSON.stringify({ name, talk: bytesAsText(taken.talk.wav), consent: bytesAsText(taken.consent.wav) });
    const r = await ask<OwnVoiceResult>("/api/own-voice", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    if (r.ok) {
      change({ busy: "reading", asked: false, taken: {}, name: "" });
      setMoved((n) => n + 1);
      const read = await onMade(r.voice);
      change({ busy: "", finished: read ? `${r.voice.name} is ready. Press Play beside it in the list.` : `${r.voice.name} was copied, but couldn't read the story yet. The list above says why.` });
    } else change({ busy: "", problem: r.message });
  };
  const remove = async (v: RecordedVoice) => {
    if (!window.confirm(`Delete ${v.name}, here and at Google? To have it back it has to be recorded again.`)) return;
    start(v.id);
    const r = await ask<DeletedResult>(`/api/own-voice?voice=${encodeURIComponent(v.id)}`, { method: "DELETE" });
    if (r.ok) {
      change({ busy: "", finished: `${v.name} was deleted.` });
      setMoved((n) => n + 1);
      said.current?.focus({ preventScroll: true });
      onDeleted(v.id);
    } else change({ busy: "", problem: r.message });
  };

  return (
    <section id="your-voices" className="ss-card max-w-2xl scroll-mt-6 space-y-4" data-testid="your-voices">
      <h2 className="title">Your voices</h2>
      {some && (
        <>
          <p>Google made a copy of each voice, and only you can hear them here. This site didn&apos;t keep the recordings. Google deletes a copy after a year without use, or when you delete it here.</p>
          <ul className="divide-y divide-line border-y border-line">
            {voices.map((v) => (
              <li key={v.id} className="flex min-h-11 items-center justify-between gap-4 py-3">
                <span className="min-w-0 break-words font-semibold">{v.name}</span>
                <button type="button" disabled={!ready || !!busy || !!recording} onClick={() => remove(v)} aria-label={`Delete: ${v.name}`} className="ss-btn ss-btn--secondary shrink-0" data-testid={`delete-${v.id}`}>
                  {busy === v.id ? "Deleting..." : "Delete"}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {adding && (
        <>
          {!some && <p>Hear a copy of your own voice read this story. Google makes it from two short recordings, and only you can hear it here.</p>}
          <p>
            It has to be your own voice, or the voice of another adult who makes both recordings here in person. Record both in the same quiet room, with the phone about a hand away.
          </p>
          <label className="block">
            <span className="label">Name for this voice</span>
            <input
              ref={nameBox}
              value={name}
              onChange={(e) => change({ name: e.target.value, unnamed: false })}
              maxLength={VOICE_NAME_MOST}
              disabled={!ready || !!busy}
              aria-invalid={unnamed || undefined}
              autoComplete="off"
              className="ss-input mt-1"
              data-testid="voice-name"
            />
          </label>
          <div role="alert" className="empty:-mt-4">{unnamed && <p className="ss-note ss-note--error">Give this voice a name first.</p>}</div>
          <ol className="space-y-4">
            <TakeStep
              n={1}
              take="talk"
              title="Read this aloud"
              words={talkText(pages)}
              hint={`Read it the way you would at bedtime, or say something else, for ${TALK_SECONDS.least} to ${TALK_SECONDS.most} seconds.`}
              {...{ taken: taken.talk, recording, setRecording, keep, quiet, playButton }}
              disabled={!ready || !!busy}
            />
            <TakeStep
              n={2}
              take="consent"
              title="Say this sentence"
              words={CONSENT_SENTENCE}
              hint="Google asks for it word for word, and checks that it is the same voice."
              {...{ taken: taken.consent, recording, setRecording, keep, quiet, playButton }}
              disabled={!ready || !!busy}
            />
          </ol>
        </>
      )}
      <div className="space-y-3">
        {adding ? (
          <>
            <button type="button" disabled={!ready || !!busy || !!recording || !taken.talk || !taken.consent} onClick={make} className={`ss-btn ${primary ? "ss-btn--primary" : "ss-btn--secondary"} w-full sm:w-auto`} data-testid="make-my-voice">
              {busy === "copying" ? "Making..." : "Make this voice"}
            </button>
            {usd > 0 && <p className="body-s text-ink-muted">About ${usd.toFixed(2)}, for reading the start of this story. Google lists no price for the copy itself.</p>}
          </>
        ) : full ? (
          <p className="body-s text-ink-muted">That is the most this page keeps. Delete one to record another.</p>
        ) : (
          <button type="button" disabled={!ready || !!busy} onClick={open} className="ss-btn ss-btn--secondary w-full sm:w-auto" data-testid="add-voice">
            Record another
          </button>
        )}
        <p ref={said} role="status" tabIndex={-1} className="body-s empty:-mt-3" data-testid="your-voice-said">
          {busy === "copying" ? "Google is copying the voice." : busy === "reading" ? "The voice is ready and is reading the story. This usually takes less than a minute." : finished}
        </p>
        <div role="alert" className="empty:-mt-3">{problem && <p className="ss-note ss-note--error break-words">{problem}</p>}</div>
        {/* Never the whole page again: the recordings would be lost, and the server has the news. */}
        {asksForReload(problem) && <RefreshButton />}
      </div>
    </section>
  );
}

/** One of the two recordings: what to say, Record and Stop, and once it is there a way to hear it. */
function TakeStep({
  n,
  take,
  title,
  words,
  hint,
  taken,
  recording,
  setRecording,
  keep,
  quiet,
  playButton,
  disabled,
}: {
  n: number;
  take: Take;
  title: string;
  words: string;
  hint: string;
  taken?: Taken;
  recording: Take | null;
  setRecording: (take: Take | null) => void;
  keep: (take: Take, r: Recording) => void;
  quiet: (take?: string) => void;
  playButton: (id: string, what: string, url: string) => ReactNode;
  disabled: boolean;
}) {
  const { least, most } = SECONDS[take];
  const running = useRef<Running | null>(null);
  const gone = useRef(false);
  /** Null until the microphone is on: what is said before that is lost. */
  const [seconds, setSeconds] = useState<number | null>(null);
  const [problem, setProblem] = useState("");
  const mine = recording === take;

  // Leaving the page lets go of the microphone.
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      running.current?.stop();
    };
  }, []);

  const record = async () => {
    quiet(take);
    setProblem("");
    setSeconds(null);
    setRecording(take);
    let clock: ReturnType<typeof setInterval> | undefined;
    try {
      const now = await startRecording();
      // Left while the browser was still asking.
      if (gone.current) return now.stop();
      running.current = now;
      setSeconds(0);
      const from = performance.now();
      clock = setInterval(() => {
        const s = (performance.now() - from) / 1000;
        setSeconds(Math.floor(s));
        if (s >= most) now.stop();
      }, 200);
      const blob = await now.done;
      clearInterval(clock);
      if (gone.current) return;
      const r = await readRecording(blob, most);
      if (r.seconds < least) throw new RecordingProblem(`That was ${Math.floor(r.seconds)} seconds. Record at least ${least}.`);
      keep(take, r);
    } catch (err) {
      if (!gone.current) setProblem(err instanceof RecordingProblem ? err.message : "The recording didn't work. Reload the page and try again.");
    } finally {
      clearInterval(clock);
      running.current = null;
      if (!gone.current) setRecording(null);
    }
  };

  return (
    <li className="space-y-3 rounded-[var(--radius-md)] border border-line p-4" data-testid={`take-${take}`}>
      <h3>
        {n}. {title}
      </h3>
      <p className="whitespace-pre-line">&ldquo;{words}&rdquo;</p>
      <p className="body-s text-ink-muted">{hint}</p>
      <div className="flex flex-wrap items-center gap-3">
        {mine ? (
          <button type="button" aria-disabled={seconds === null} onClick={() => running.current?.stop()} className="ss-btn ss-btn--secondary aria-disabled:opacity-45" data-testid={`stop-${take}`}>
            Stop
          </button>
        ) : (
          <button type="button" disabled={disabled || !!recording} onClick={record} className="ss-btn ss-btn--secondary" data-testid={`record-${take}`}>
            {taken ? "Record again" : "Record"}
          </button>
        )}
        {taken && !recording && playButton(take, n === 1 ? "First recording" : "Second recording", taken.url)}
        <span className="body-s tabular-nums text-ink-muted" data-testid={`seconds-${take}`}>
          {mine ? (seconds === null ? "Starting the microphone..." : `Recording, ${seconds} of ${most} seconds`) : taken ? `${Math.round(taken.seconds)} seconds` : ""}
        </span>
      </div>
      <p role="status" className="sr-only">
        {mine && seconds !== null && "Recording"}
      </p>
      <div role="alert" className="empty:-mt-3">{problem && !mine && <p className="ss-note ss-note--error break-words">{problem}</p>}</div>
      {!mine && asksForReload(problem) && <RefreshButton how="page" />}
    </li>
  );
}
