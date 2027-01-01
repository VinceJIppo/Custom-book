"use client";

import { useState } from "react";
import { speedName, SPEEDS } from "@/lib/books/speeds";
import { useReady } from "./useReady";

/** The speed chosen on the page: the one every book has (`saved`) until another is tried, and again once another admin saves one. */
export function useSpeed(saved: number) {
  const [speed, setSpeed] = useState(saved);
  const [from, setFrom] = useState(saved);
  if (from !== saved) {
    setFrom(saved);
    if (speed === from) setSpeed(saved);
  }
  return [speed, setSpeed] as const;
}

type Save = (speed: number) => Promise<boolean>;

/** The speed on its own, when there is no sample book for the voices to read. */
export function ReadingSpeedOnly({ saved, save }: { saved: number; save: Save }) {
  const [speed, setSpeed] = useSpeed(saved);
  return <ReadingSpeed saved={saved} speed={speed} onSpeed={setSpeed} save={save} hint="Save a speed, and Read goes at it in every book." />;
}

/**
 * How fast books are read aloud. Choosing a speed plays the voices on this page at it, and Save gives it to
 * every book. Save always works, also for the speed the page thinks books have: it may have missed a change.
 */
export function ReadingSpeed({ saved, speed, onSpeed, save, hint }: { saved: number; speed: number; onSpeed: (speed: number) => void; save: Save; hint?: string }) {
  const ready = useReady();
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ text: string; ok: boolean; speed: number } | null>(null);
  const said = result && result.speed === speed && (result.ok || saved !== speed) ? result : null;
  const choose = (s: number) => {
    setResult(null);
    onSpeed(s);
  };
  const press = async () => {
    if (saving) return;
    setSaving(true);
    setResult(null);
    const ok = await save(speed).catch(() => null);
    setSaving(false);
    const text = ok
      ? `Saved. ${speed === 1 ? "Books are read as recorded." : `Every book is now read ${speedName(speed)}.`}`
      : ok === null
        ? "We didn't get an answer, so the speed may not be saved. Check your connection and press Save speed again."
        : "The speed wasn't saved. Press Save speed again.";
    setResult({ ok: !!ok, speed, text });
  };
  return (
    <section className="max-w-2xl" data-testid="reading-speed">
      <div className="flex flex-wrap items-end gap-3">
        <label className="block min-w-48 flex-1 sm:flex-none">
          <span className="label">Reading speed</span>
          <select value={speed} disabled={!ready || saving} onChange={(e) => choose(Number(e.target.value))} className="ss-input mt-1" data-testid="speed">
            {SPEEDS.map((s) => (
              <option key={s} value={s}>
                {speedName(s)}
              </option>
            ))}
          </select>
        </label>
        <button type="button" disabled={!ready} aria-disabled={saving} onClick={press} className="ss-btn ss-btn--secondary aria-disabled:opacity-45" data-testid="save-speed">
          {saving ? "Saving..." : "Save speed"}
        </button>
      </div>
      <p className="body-s mt-2 text-ink-muted">
        {hint ?? "Pick a speed, then play any voice below to hear it. Save it, and Read goes at that speed in every book. Nothing is recorded again, so it's free."}
      </p>
      <p role="status" className={`body-s min-h-6 ${said && !said.ok ? "ss-note ss-note--error" : ""}`} data-testid="speed-said">
        {said?.text}
      </p>
    </section>
  );
}
