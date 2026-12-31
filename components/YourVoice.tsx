"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { bytesAsText } from "@/lib/images/photoText";
import type { OwnVoiceResult } from "@/lib/samples/ownVoice";
import { CONSENT_SECONDS, CONSENT_SENTENCE, talkText, TALK_SECONDS } from "@/lib/samples/ownVoiceRules";
import { asksForReload, RefreshButton } from "./RefreshButton";
import { readRecording, RecordingProblem, startRecording, type Recording, type Running } from "./recordVoice";
import { useReady } from "./useReady";

type Take = "talk" | "consent";
interface Taken extends Recording {
  url: string;
}

const SECONDS = { talk: TALK_SECONDS, consent: CONSENT_SECONDS };
const NO_ANSWER = "We didn't get an answer in time. It may still finish, so reload the page in a minute.";

async function ask(method: "POST" | "DELETE", body?: object): Promise<OwnVoiceResult> {
  try {
    const res = await fetch("/api/own-voice", { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
    return (await res.json()) as OwnVoiceResult;
  } catch {
    return { ok: false, message: NO_ANSWER };
  }
}

/**
 * An admin's own voice (lib/samples/ownVoice.ts): two short recordings, made here and sent together, or the
 * way to delete the copy. `playButton`: the list's own player, so only one thing is heard at a time.
 */
export function YourVoice({
  made,
  pages,
  usd,
  primary,
  playButton,
  quiet,
  onMade,
  onDeleted,
}: {
  made: boolean;
  /** The story's words, to have something to read. */
  pages: string[];
  usd: number;
  /** Whether its button is the main one on the page. */
  primary: boolean;
  playButton: (id: string, what: string, url: string) => ReactNode;
  /** Stops what is playing. `take`: that recording is being made again, so what was said about playing it goes. */
  quiet: (take?: string) => void;
  /** Has the new voice read the story. Whether that worked. */
  onMade: () => Promise<boolean>;
  onDeleted: () => void;
}) {
  const ready = useReady();
  const [taken, setTaken] = useState<Partial<Record<Take, Taken>>>({});
  const [recording, setRecording] = useState<Take | null>(null);
  const [busy, setBusy] = useState<"" | "copying" | "reading" | "deleting">("");
  const [problem, setProblem] = useState("");
  const [finished, setFinished] = useState("");
  const said = useRef<HTMLParagraphElement>(null);

  // The recordings live in this page only, until they are sent.
  const urls = useRef<string[]>([]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  // The two steps go, or come back, above this message: an iPhone doesn't keep the reader's place by itself.
  useEffect(() => {
    if (made ? busy === "reading" : finished) said.current?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [made, busy, finished]);

  const keep = (take: Take, r: Recording) => {
    const url = URL.createObjectURL(new Blob([r.wav], { type: "audio/wav" }));
    urls.current.push(url);
    setTaken((t) => ({ ...t, [take]: { ...r, url } }));
  };

  const make = async () => {
    if (!taken.talk || !taken.consent) return;
    quiet();
    setProblem("");
    setFinished("");
    setBusy("copying");
    said.current?.focus({ preventScroll: true });
    const r = await ask("POST", { talk: bytesAsText(taken.talk.wav), consent: bytesAsText(taken.consent.wav) });
    if (r.ok) {
      setBusy("reading");
      setFinished((await onMade()) ? "Your voice is ready. Press Play beside it in the list." : "Your voice was copied, but it couldn't read the story yet. The list above says why.");
      setTaken({});
    } else setProblem(r.message);
    setBusy("");
  };
  const remove = async () => {
    if (!window.confirm("Delete the copy of your voice, here and at Google? To have it back you would record it again.")) return;
    quiet();
    setProblem("");
    setFinished("");
    setBusy("deleting");
    const r = await ask("DELETE");
    setBusy("");
    if (r.ok) {
      setFinished("Your voice was deleted.");
      onDeleted();
    } else setProblem(r.message);
  };

  return (
    <section id="your-voice" className="ss-card max-w-2xl scroll-mt-6 space-y-4" data-testid="your-voice">
      <h2 className="title">Your voice</h2>
      {made ? (
        <p>Google made a copy of your voice, and only you can hear it here. This site didn&apos;t keep your two recordings. Google deletes the copy after a year without use, or when you delete it here.</p>
      ) : (
        <>
          <p>Hear a copy of your own voice read this story. Google makes it from two short recordings, and only you can hear it here. It has to be your own voice.</p>
          <p className="body-s text-ink-muted">Record both in the same quiet room, with the phone about a hand away.</p>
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
        {made ? (
          <button type="button" disabled={!ready || !!busy} onClick={remove} className="ss-btn ss-btn--secondary w-full sm:w-auto" data-testid="delete-my-voice">
            {busy === "deleting" ? "Deleting..." : "Delete my voice"}
          </button>
        ) : (
          <button type="button" disabled={!ready || !!busy || !!recording || !taken.talk || !taken.consent} onClick={make} className={`ss-btn ${primary ? "ss-btn--primary" : "ss-btn--secondary"} w-full sm:w-auto`} data-testid="make-my-voice">
            {busy ? "Making..." : "Make my voice"}
          </button>
        )}
        {!made && usd > 0 && <p className="body-s text-ink-muted">About ${usd.toFixed(2)}, for reading the start of this story. Google lists no price for the copy itself.</p>}
        <p ref={said} role="status" tabIndex={-1} className="body-s empty:-mt-3" data-testid="your-voice-said">
          {busy === "copying" ? "Google is copying your voice." : busy === "reading" ? "Your voice is ready and is reading the story. This usually takes less than a minute." : finished}
        </p>
        <div role="alert" className="empty:-mt-3">{problem && <p className="ss-note ss-note--error break-words">{problem}</p>}</div>
        {asksForReload(problem) && <RefreshButton how="page" />}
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
          <button type="button" disabled={seconds === null} onClick={() => running.current?.stop()} className="ss-btn ss-btn--secondary" data-testid={`stop-${take}`}>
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
      <div role="alert" className="empty:-mt-3">{problem && !mine && <p className="ss-note ss-note--error break-words">{problem}</p>}</div>
      {!mine && asksForReload(problem) && <RefreshButton how="page" />}
    </li>
  );
}
