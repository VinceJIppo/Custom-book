"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { ReaderIcon } from "@/components/flipbook/PhoneReader";
import type { VoiceResult } from "@/lib/samples/voices";
import { deviceRate, playAt } from "@/lib/books/speeds";
import { ReadingSpeed, useSpeed } from "./ReadingSpeed";
import { asksForReload, RefreshButton } from "./RefreshButton";
import { useReady } from "./useReady";
import { useDraft, YourVoices, type RecordedVoice } from "./YourVoices";

interface Voice {
  id: string;
  /** What it sounds like, in a word, or what the admin called it. */
  about: string;
  /** The provider's name for it. None for a recorded one. */
  voice?: string;
  /** Where to play it, once it is made. */
  url: string | null;
  /** The one that reads the sample books to everyone. */
  reads?: boolean;
}

interface Sample {
  story: string;
  voices: Voice[];
  /** The rest of the provider's voices, one fold away. */
  more: Voice[];
  /** The ones the admin recorded (YourVoices). */
  own: Array<RecordedVoice & { url: string | null }>;
  passage: string[];
  /** About what one voice costs. 0 when they are free. */
  usd: number;
}

const DEVICE = "device";
const noSubscribe = () => () => {};

/** Which sample book is read (choosing one opens it), then its voices. */
export function ReadingVoices({ stories, speed: saved, saveSpeed, ...sample }: Sample & { stories: Array<{ id: string; title: string }>; speed: number; saveSpeed: (speed: number) => Promise<boolean> }) {
  const router = useRouter();
  const ready = useReady();
  const draft = useDraft();
  const [picked, setPicked] = useState(sample.story);
  /** What the voices here are played at. */
  const [speed, setSpeed] = useSpeed(saved);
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
      <ReadingSpeed saved={saved} speed={speed} onSpeed={setSpeed} save={saveSpeed} />
      <Voices key={sample.story} {...sample} speed={speed} opening={opening} draft={draft} />
    </>
  );
}

/** Each AI voice with a button to make it or play it, after the device's own voice. One plays at a time. */
function Voices({ story, voices: theirs, more, own, passage, usd, speed, opening, draft }: Sample & { speed: number; opening: boolean; draft: ReturnType<typeof useDraft> }) {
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
  // Known here first, right after one is recorded or deleted; the page follows.
  const [added, setAdded] = useState<RecordedVoice[]>([]);
  const [gone, setGone] = useState<string[]>([]);
  const mine = [...own, ...added.filter((a) => !own.some((v) => v.id === a.id))].filter((v) => !gone.includes(v.id));
  const yours = mine.map((v): Voice => ({ id: v.id, about: v.name, url: own.find((o) => o.id === v.id)?.url ?? null }));
  const voices = [...theirs, ...yours];
  const urlOf = (v: Voice) => made[v.id] ?? v.url;
  const toMake = voices.filter((v) => !urlOf(v) && !busy.includes(v.id));
  /** Whether "Make all" was pressed and is still at it. */
  const [makingAll, setMakingAll] = useState(false);
  /** With one left, its own button is enough. */
  const all = makingAll || toMake.length > 1;
  /** Its place is kept, so nothing below moves under a finger when it goes. */
  const [hadAll] = useState(all);
  /** What was made last, for the words that say so. */
  const [last, setLast] = useState("");
  const [moreOpen] = useState(() => more.some((v) => v.url));

  useEffect(() => () => window.speechSynthesis?.cancel(), []);
  /** A recording of the admin's own is heard as it was said. */
  const asSaid = useRef(false);
  // Also the voice that is playing. The device's own changes the next time it is played.
  useEffect(() => {
    if (player.current) playAt(player.current, asSaid.current ? 1 : speed);
  }, [speed]);

  // "Make all" goes away once it has done its work: whoever pressed it is left on the words below it.
  const pressedAll = useRef(false);
  useEffect(() => {
    if (makingAll || !pressedAll.current) return;
    pressedAll.current = false;
    if (!all && (!document.activeElement || document.activeElement === document.body)) said.current?.focus({ preventScroll: true });
  }, [makingAll, all]);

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
  const make = async (wanted: Voice[]) => {
    const now = wanted.filter((v) => !busy.includes(v.id));
    setLast("");
    setBusy((b) => [...b, ...now.map((v) => v.id)]);
    const ok = await Promise.all(now.map(makeOne));
    if (!ok.some(Boolean)) return;
    // One that failed says so on its own row.
    if (ok.every(Boolean)) setLast(now.length === 1 ? `${now[0].about}${now[0].voice ? ` (${now[0].voice})` : ""} is ready to play.` : "The voices are ready to play.");
    // The browser keeps a copy of the page for its Back button: it should have the voices too. Never with
    // nothing made: with the connection down, asking for the page again loses it, and what the rows say.
    router.refresh();
  };
  const makeAll = async () => {
    if (makingAll) return;
    pressedAll.current = true;
    setMakingAll(true);
    await make(toMake);
    setMakingAll(false);
  };

  const failed = (id: string) => {
    over(id);
    say(id, "This voice didn't play. Reload the page and try again.", true);
  };
  const play = (id: string, url: string | null, plain = false) => {
    const el = player.current;
    if (!el || !url) return;
    stop();
    say(id, "");
    loaded.current = id;
    asSaid.current = plain;
    playAt(el, plain ? 1 : speed);
    el.src = url;
    setPlaying(id);
    // Stopped, or another one started, before this one began: not a problem.
    el.play().catch((err: Error) => err.name !== "AbortError" && failed(id));
  };

  const readIn = async (v: RecordedVoice) => {
    setAdded((a) => [...a, v]);
    setBusy((b) => [...b, v.id]);
    // Another story may have been opened meanwhile: that page learns of the voice too.
    router.refresh();
    const ok = await makeOne({ id: v.id, about: v.name, url: null });
    if (ok) router.refresh();
    return ok;
  };
  const forget = (id: string) => {
    setGone((g) => [...g, id]);
    setLast("");
    router.refresh();
  };

  /** Just as the Read button does it for a book with no recording (components/flipbook/readAloud.ts). */
  const playDevice = () => {
    stop();
    const u = new SpeechSynthesisUtterance(passage.join(" "));
    u.rate = deviceRate(speed);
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
      {button(id, what, () => play(id, url, true))}
      {problems[id]?.text && <span className="body-s">It didn&apos;t play. Record it again.</span>}
    </>
  );
  const ROW = "flex min-h-11 items-center justify-between gap-4 px-4 py-3";
  const LIST = "divide-y divide-line overflow-hidden rounded-[var(--radius-md)] border border-line bg-paper-raised";

  const row = (v: Voice) => {
    const url = urlOf(v);
    const making = busy.includes(v.id);
    const name = v.voice ? `${v.about}, ${v.voice}` : v.about;
    return (
      <li key={v.id} data-testid={`voice-${v.id}`}>
        <div className={ROW}>
          <span className="min-w-0">
            <span className="block break-words font-semibold">{v.about}</span>
            <span className="body-s block text-ink-muted">
              {v.voice ? `Google's ${v.voice}` : "Copied from recordings"}
              {v.reads && ". Chosen for the sample books"}
            </span>
          </span>
          {url ? (
            button(v.id, name, () => play(v.id, url))
          ) : (
            <button type="button" disabled={!ready || opening} aria-disabled={making} onClick={() => !making && make([v])} aria-label={`${making ? "Making" : "Make"}: ${name}`} className="ss-btn ss-btn--secondary shrink-0 aria-disabled:opacity-45" data-testid={`make-${v.id}`}>
              {making ? "Making..." : "Make"}
            </button>
          )}
        </div>
        <div role="status">{problemOf(v) && <p className="ss-note ss-note--error mx-4 mb-3 break-words">{problemOf(v)}</p>}</div>
        {/* A link that has run out needs a new page. One that may still be made doesn't, and recordings not yet sent stay. */}
        {asksForReload(problemOf(v)) && <RefreshButton how={url ? "page" : "data"} className="mx-4 mb-3" />}
      </li>
    );
  };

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
      <ul className={`max-w-2xl ${LIST}`} data-testid="voices">
        {canSpeak && (
          <li className={ROW}>
            <span className="min-w-0">
              <span className="block font-semibold">This device</span>
              <span className="body-s block text-ink-muted">What Read uses in customers&apos; own books</span>
            </span>
            {button(DEVICE, "This device", playDevice)}
          </li>
        )}
        {voices.map(row)}
        {!mine.length && (
          <li className={ROW} data-testid="voice-yours-none">
            <span className="min-w-0">
              <span className="block font-semibold">Your voice</span>
              <span className="body-s block text-ink-muted">A copy made from two short recordings</span>
            </span>
            <a href="#your-voices" className="ss-btn ss-btn--secondary shrink-0">
              Add it
            </a>
          </li>
        )}
      </ul>
      <div className="max-w-2xl space-y-3">
        {(all || hadAll) && (
          <div className="min-h-[52px]">
            {all && (
              <button type="button" disabled={!ready || opening} aria-disabled={makingAll} onClick={makeAll} className="ss-btn ss-btn--primary w-full aria-disabled:opacity-45 sm:w-auto" data-testid="make-voices">
                {makingAll ? "Making..." : `Make all ${toMake.length}`}
              </button>
            )}
          </div>
        )}
        {usd > 0 && (
          <p className="body-s text-ink-muted" data-testid="voices-cost">
            About ${usd.toFixed(2)} for each voice. Playing them is free. You pay again only if the start of the story changes.
          </p>
        )}
        <p ref={said} role="status" tabIndex={-1} className="body-s min-h-11" data-testid="voices-said">
          {busy.length > 0 ? `Making ${busy.length === 1 ? "1 voice" : `${busy.length} voices`}. This usually takes less than a minute.` : last}
        </p>
      </div>
      <details className="max-w-2xl" open={moreOpen} data-testid="more-voices">
        <summary className="ss-summary font-semibold">More of Google&apos;s voices</summary>
        <div className="mt-2 space-y-3">
          <p className="body-s text-ink-muted">Another {more.length} to try. The word is Google&apos;s own for how each one sounds.</p>
          <ul className={LIST}>{more.map(row)}</ul>
        </div>
      </details>
      <YourVoices draft={draft} voices={mine} pages={passage.slice(1)} usd={usd} primary={!all} playButton={playRecording} quiet={quiet} onMade={readIn} onDeleted={forget} />
    </div>
  );
}
