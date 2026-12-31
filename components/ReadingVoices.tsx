"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { ReaderIcon } from "@/components/flipbook/PhoneReader";
import type { VoiceResult } from "@/lib/samples/voices";
import { OWN_VOICE } from "@/lib/samples/ownVoiceRules";
import { asksForReload, RefreshButton } from "./RefreshButton";
import { useReady } from "./useReady";
import { YourVoice } from "./YourVoice";

interface Voice {
  id: string;
  /** What it sounds like, in a word. */
  about: string;
  /** The provider's name for it. */
  voice: string;
  /** Where to play it, once it is made. */
  url: string | null;
  /** The one that reads the sample books to everyone. */
  reads: boolean;
}

interface Sample {
  story: string;
  voices: Voice[];
  /** The admin's own voice (YourVoice), once it was copied. */
  own: { url: string | null } | null;
  passage: string[];
  /** About what one voice costs. 0 when they are free. */
  usd: number;
}

const DEVICE = "device";
const noSubscribe = () => () => {};

/** Which sample book is read (choosing one opens it), then its voices. */
export function ReadingVoices({ stories, ...sample }: Sample & { stories: Array<{ id: string; title: string }> }) {
  const router = useRouter();
  const ready = useReady();
  const [picked, setPicked] = useState(sample.story);
  const [opening, startOpening] = useTransition();
  const open = (id: string) => {
    setPicked(id);
    startOpening(() => router.push(`/admin/voices?story=${encodeURIComponent(id)}`));
  };
  return (
    <>
      <div className="max-w-md">
        <label className="block">
          <span className="label">Sample book</span>
          <select value={opening ? picked : sample.story} disabled={!ready} onChange={(e) => open(e.target.value)} className="ss-input mt-1" data-testid="voice-story">
            {stories.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>
        </label>
        <p role="status" className="body-s text-ink-muted">
          {opening && "Opening..."}
        </p>
      </div>
      <Voices key={sample.story} {...sample} opening={opening} />
    </>
  );
}

/** Each AI voice with a button to play it, after the device's own voice. One plays at a time. */
function Voices({ story, voices: theirs, own, passage, usd, opening }: Sample & { opening: boolean }) {
  const router = useRouter();
  const ready = useReady();
  const canSpeak = useSyncExternalStore(noSubscribe, () => "speechSynthesis" in window, () => false);
  const player = useRef<HTMLAudioElement>(null);
  /** The voice the player holds. */
  const loaded = useRef<string | null>(null);
  const said = useRef<HTMLParagraphElement>(null);
  const [made, setMade] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string[]>([]);
  /** `play`: it was made and didn't play. One about making it is over once its link is there. */
  const [problems, setProblems] = useState<Record<string, { text: string; play: boolean }>>({});
  const [playing, setPlaying] = useState<string | null>(null);
  // Known here first, right after it is made or deleted; the page follows.
  const [mineHere, setMine] = useState<boolean | null>(null);
  const mine = mineHere ?? !!own;
  const yours: Voice = { id: OWN_VOICE, about: "Your voice", voice: "", url: own?.url ?? null, reads: false };
  const voices = mine ? [...theirs, yours] : theirs;
  const urlOf = (v: Voice) => made[v.id] ?? v.url;
  const toMake = voices.filter((v) => !urlOf(v));
  const finished = Object.keys(made).length > 0 && toMake.length === 0;

  useEffect(() => () => window.speechSynthesis?.cancel(), []);

  // The button that was pressed goes away with the last voice made: whoever was on it is left on the words that say so.
  useEffect(() => {
    if (finished && (!document.activeElement || document.activeElement === document.body)) said.current?.focus({ preventScroll: true });
  }, [finished]);

  const say = (id: string, text: string, play = false) => setProblems((p) => ({ ...p, [id]: { text, play } }));
  const problemOf = (v: Voice) => (problems[v.id]?.play === !!urlOf(v) ? problems[v.id].text : "");
  const over = (id: string | null) => setPlaying((p) => (p === id ? null : p));
  const stop = () => {
    window.speechSynthesis?.cancel();
    player.current?.pause();
    setPlaying(null);
  };

  /** Whether it was made. */
  const makeOne = async (v: Voice): Promise<boolean> => {
    say(v.id, "");
    try {
      const res = await fetch("/api/voice-samples", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ story, voice: v.id }) });
      const r = (await res.json()) as VoiceResult;
      if (r.ok) setMade((m) => ({ ...m, [v.id]: r.url }));
      else say(v.id, r.message);
      return r.ok;
    } catch {
      say(v.id, "We didn't get an answer in time. It may still finish, so reload the page in a minute.");
      return false;
    } finally {
      setBusy((b) => b.filter((id) => id !== v.id));
    }
  };
  const makeAll = async () => {
    setBusy(toMake.map((v) => v.id));
    const ok = await Promise.all(toMake.map(makeOne));
    // The browser keeps a copy of the page for its Back button: it should have the voices too. Never with
    // nothing made: with the connection down, asking for the page again loses it, and what the rows say.
    if (ok.some(Boolean)) router.refresh();
  };

  const failed = (id: string) => {
    over(id);
    say(id, "This voice didn't play. Reload the page and try again.", true);
  };
  const play = (id: string, url: string | null) => {
    const el = player.current;
    if (!el || !url) return;
    stop();
    say(id, "");
    loaded.current = id;
    el.src = url;
    setPlaying(id);
    // Stopped, or another one started, before this one began: not a problem.
    el.play().catch((err: Error) => err.name !== "AbortError" && failed(id));
  };

  const readInMine = async () => {
    setMine(true);
    setBusy((b) => [...b, OWN_VOICE]);
    // Another story may have been opened meanwhile: that page learns of the voice too.
    router.refresh();
    const ok = await makeOne(yours);
    if (ok) router.refresh();
    return ok;
  };
  const forgetMine = () => {
    setMine(false);
    setMade((m) => Object.fromEntries(Object.entries(m).filter(([id]) => id !== OWN_VOICE)));
    say(OWN_VOICE, "");
    router.refresh();
  };

  /** Just as the Read button does it for a book with no recording (components/flipbook/readAloud.ts). */
  const playDevice = () => {
    stop();
    const u = new SpeechSynthesisUtterance(passage.join(" "));
    u.rate = 0.9;
    u.onend = u.onerror = () => over(DEVICE);
    setPlaying(DEVICE);
    window.speechSynthesis.speak(u);
  };

  const button = (id: string, about: string, start: () => void) => (
    <button type="button" disabled={!ready} onClick={playing === id ? stop : start} aria-label={`${playing === id ? "Stop" : "Play"}: ${about}`} className="ss-btn ss-btn--secondary shrink-0" data-testid={`play-${id}`}>
      <ReaderIcon name={playing === id ? "stop" : "speaker"} />
      {playing === id ? "Stop" : "Play"}
    </button>
  );
  const quiet = (take?: string) => {
    stop();
    if (take) say(take, "");
  };
  /** For a recording just made in YourVoice. */
  const playRecording = (id: string, what: string, url: string) => (
    <>
      {button(id, what, () => play(id, url))}
      {problems[id]?.text && <span className="body-s">It didn&apos;t play. Record it again.</span>}
    </>
  );
  const ROW = "flex min-h-11 items-center justify-between gap-4 px-4 py-3";

  return (
    <div className="space-y-6">
      {/* The phone can pause it and start it again without this page (a call, headphones, the lock screen), so the buttons follow the player. */}
      <audio
        ref={player}
        preload="none"
        className="hidden"
        onPlay={() => {
          window.speechSynthesis?.cancel();
          setPlaying(loaded.current);
        }}
        onPause={(e) => e.currentTarget.paused && over(loaded.current)}
        onEnded={() => over(loaded.current)}
        onError={() => loaded.current && failed(loaded.current)}
      />
      <ul className="max-w-2xl divide-y divide-line overflow-hidden rounded-[var(--radius-md)] border border-line bg-paper-raised" data-testid="voices">
        {canSpeak && (
          <li className={ROW}>
            <span className="min-w-0">
              <span className="block font-semibold">This device</span>
              <span className="body-s block text-ink-muted">What Read uses in customers&apos; own books</span>
            </span>
            {button(DEVICE, "This device", playDevice)}
          </li>
        )}
        {voices.map((v) => (
          <li key={v.id} data-testid={`voice-${v.id}`}>
            <div className={ROW}>
              <span className="min-w-0">
                <span className="block font-semibold">{v.about}</span>
                <span className="body-s block text-ink-muted">
                  {v.id === OWN_VOICE ? "Copied from your recordings" : `Google's ${v.voice}`}
                  {v.reads && ". Chosen for the sample books"}
                </span>
              </span>
              {urlOf(v) ? button(v.id, v.about, () => play(v.id, urlOf(v))) : <span className="body-s shrink-0 text-ink-muted">{busy.includes(v.id) ? "Being made..." : "Not made yet"}</span>}
            </div>
            <div role="status">{problemOf(v) && <p className="ss-note ss-note--error mx-4 mb-3 break-words">{problemOf(v)}</p>}</div>
            {asksForReload(problemOf(v)) && <RefreshButton how="page" className="mx-4 mb-3" />}
          </li>
        ))}
        {!mine && (
          <li className={ROW} data-testid="voice-yours-none">
            <span className="min-w-0">
              <span className="block font-semibold">Your voice</span>
              <span className="body-s block text-ink-muted">A copy made from two short recordings</span>
            </span>
            <a href="#your-voice" className="ss-btn ss-btn--secondary shrink-0">
              Add it
            </a>
          </li>
        )}
      </ul>
      <div className="max-w-2xl space-y-3">
        {toMake.length > 0 && (
          <>
            <button type="button" disabled={!ready || busy.length > 0 || opening} onClick={makeAll} className="ss-btn ss-btn--primary w-full sm:w-auto" data-testid="make-voices">
              {busy.length > 0 ? "Making..." : "Make voices"}
            </button>
            {usd > 0 && (
              <p className="body-s text-ink-muted" data-testid="voices-cost">
                About ${(usd * toMake.length).toFixed(2)} for {toMake.length === 1 ? "this voice" : `these ${toMake.length}`}. Playing them is free. You pay again only if the start of the story changes.
              </p>
            )}
          </>
        )}
        <p ref={said} role="status" tabIndex={-1} className="body-s" data-testid="voices-said">
          {busy.length > 0 ? `Making ${busy.length === 1 ? "1 voice" : `${busy.length} voices`}. This usually takes less than a minute.` : finished ? "The voices are ready to play." : ""}
        </p>
      </div>
      <YourVoice made={mine} pages={passage.slice(1)} usd={usd} primary={toMake.length === 0} playButton={playRecording} quiet={quiet} onMade={readInMine} onDeleted={forgetMine} />
    </div>
  );
}
