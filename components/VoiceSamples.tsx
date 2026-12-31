"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ReaderIcon } from "@/components/flipbook/PhoneReader";
import type { VoiceResult } from "@/lib/samples/voices";
import { useReady } from "./useReady";

interface Voice {
  id: string;
  /** What it sounds like, in a word. */
  about: string;
  /** The provider's name for it. */
  voice: string;
  /** Where to play it, once it is made. */
  url: string | null;
}

const TODAY = "today";
const noSubscribe = () => () => {};

/** Which sample book is read: choosing one opens it. */
export function VoiceStory({ stories, story }: { stories: Array<{ id: string; title: string }>; story: string }) {
  const router = useRouter();
  const ready = useReady();
  return (
    <label className="block max-w-md">
      <span className="label">Sample book</span>
      <select value={story} disabled={!ready} onChange={(e) => router.push(`/admin/voices?story=${encodeURIComponent(e.target.value)}`)} className="ss-input mt-1" data-testid="voice-story">
        {stories.map((s) => (
          <option key={s.id} value={s.id}>
            {s.title}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Each AI voice with a button to play it, after the voice the Read button uses today. One plays at a time. */
export function VoiceSamples({ story, voices, passage, usd }: { story: string; voices: Voice[]; passage: string[]; usd: number }) {
  const ready = useReady();
  const canSpeak = useSyncExternalStore(noSubscribe, () => "speechSynthesis" in window, () => false);
  const player = useRef<HTMLAudioElement>(null);
  const [made, setMade] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string[]>([]);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [playing, setPlaying] = useState<string | null>(null);
  const urlOf = (v: Voice) => made[v.id] ?? v.url;
  const toMake = voices.filter((v) => !urlOf(v));

  useEffect(() => () => window.speechSynthesis?.cancel(), []);

  const say = (id: string, message: string) => setProblems((p) => ({ ...p, [id]: message }));
  const stop = () => {
    window.speechSynthesis?.cancel();
    player.current?.pause();
    setPlaying(null);
  };

  const makeOne = async (v: Voice) => {
    say(v.id, "");
    setBusy((b) => [...b, v.id]);
    try {
      const res = await fetch("/api/voice-samples", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ story, voice: v.id }) });
      const r = (await res.json()) as VoiceResult;
      if (r.ok) setMade((m) => ({ ...m, [v.id]: r.url }));
      else say(v.id, r.message);
    } catch {
      say(v.id, "We didn't get an answer in time. It may still finish, so reload the page in a minute.");
    } finally {
      setBusy((b) => b.filter((id) => id !== v.id));
    }
  };

  const play = (v: Voice) => {
    const el = player.current;
    const url = urlOf(v);
    if (!el || !url) return;
    stop();
    say(v.id, "");
    el.src = url;
    setPlaying(v.id);
    el.play().catch((err: Error) => {
      // Stopped, or another one started, before this one began.
      if (err.name === "AbortError") return;
      setPlaying(null);
      say(v.id, "This voice didn't play. Reload the page and try again.");
    });
  };

  /** Just as the Read button does it (components/flipbook). */
  const playToday = () => {
    stop();
    const u = new SpeechSynthesisUtterance(passage.join(" "));
    u.rate = 0.9;
    u.onend = u.onerror = () => setPlaying((p) => (p === TODAY ? null : p));
    setPlaying(TODAY);
    window.speechSynthesis.speak(u);
  };

  const button = (id: string, about: string, start: () => void) => (
    <button type="button" disabled={!ready} onClick={playing === id ? stop : start} aria-label={`${playing === id ? "Stop" : "Play"}: ${about}`} className="ss-btn ss-btn--secondary shrink-0" data-testid={`play-${id}`}>
      <ReaderIcon name={playing === id ? "stop" : "speaker"} />
      {playing === id ? "Stop" : "Play"}
    </button>
  );
  const ROW = "flex min-h-11 items-center justify-between gap-4 px-4 py-3";

  return (
    <div className="space-y-6">
      <audio ref={player} preload="none" onEnded={() => setPlaying(null)} className="hidden" />
      <ul className="max-w-2xl divide-y divide-line overflow-hidden rounded-[var(--radius-md)] border border-line bg-paper-raised" data-testid="voices">
        {canSpeak && (
          <li className={ROW}>
            <span className="min-w-0">
              <span className="block font-semibold">Today&apos;s voice</span>
              <span className="body-s block text-ink-muted">What Read uses now, on this device</span>
            </span>
            {button(TODAY, "Today's voice", playToday)}
          </li>
        )}
        {voices.map((v) => (
          <li key={v.id} data-testid={`voice-${v.id}`}>
            <div className={ROW}>
              <span className="min-w-0">
                <span className="block font-semibold">{v.about}</span>
                <span className="body-s block text-ink-muted">Google&apos;s {v.voice}</span>
              </span>
              {urlOf(v) ? button(v.id, v.about, () => play(v)) : <span className="body-s shrink-0 text-ink-muted">{busy.includes(v.id) ? "Being made..." : "Not made yet"}</span>}
            </div>
            <div role="status">{problems[v.id] && <p className="ss-note ss-note--error mx-4 mb-3 break-words">{problems[v.id]}</p>}</div>
          </li>
        ))}
      </ul>
      {toMake.length > 0 && (
        <div className="max-w-2xl space-y-3">
          <button type="button" disabled={!ready || busy.length > 0} onClick={() => toMake.forEach(makeOne)} className="ss-btn ss-btn--primary w-full sm:w-auto" data-testid="make-voices">
            {busy.length > 0 ? "Making..." : "Make voices"}
          </button>
          <p className="body-s text-ink-muted" data-testid="voices-cost">
            About ${(usd * toMake.length).toFixed(2)} for {toMake.length === 1 ? "this voice" : `these ${toMake.length}`}, and up to a minute or so. You pay once for each story. After that, playing them is free.
          </p>
        </div>
      )}
    </div>
  );
}
