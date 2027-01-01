"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { deviceRate, playAt } from "@/lib/books/speeds";
import { wordsAt, type BookView, type Spot } from "@/lib/books/viewTypes";

const noSubscribe = () => () => {};

/**
 * The Read button of both readers. A published sample is read by its recordings (lib/samples/reading.ts),
 * any other book by the voice of the phone or computer, which also takes over when a recording doesn't
 * play. `spots`: what is on the screen when it is pressed, in reading order.
 */
export function useReadAloud(book: BookView, spots: () => Spot[]) {
  const speed = book.voiceSpeed ?? 1;
  const [reading, setReading] = useState(false);
  const player = useRef<HTMLAudioElement | null>(null);
  /** New each time something starts or stops, so whatever came before it has no more say. */
  const turn = useRef(0);
  // False on the server and during hydration.
  const canRead = useSyncExternalStore(
    noSubscribe,
    () => !!book.voice || "speechSynthesis" in window,
    () => false,
  );

  const quiet = () => {
    turn.current++;
    window.speechSynthesis?.cancel();
    const el = player.current;
    if (!el) return;
    el.pause();
    // With nothing in it, the lock screen's play button can't start it again behind a stopped book.
    el.removeAttribute("src");
    el.load();
  };
  useEffect(() => quiet, []);

  const byDevice = (words: string[]) => {
    quiet();
    if (!("speechSynthesis" in window)) return setReading(false);
    const mine = turn.current;
    const over = () => mine === turn.current && setReading(false);
    const u = new SpeechSynthesisUtterance(words.join(" "));
    u.rate = deviceRate(speed);
    u.onend = over;
    u.onerror = over;
    window.speechSynthesis.speak(u);
    // A phone that refuses to speak may not say so: the button doesn't stay on Stop with nothing to hear.
    setTimeout(() => !window.speechSynthesis.speaking && !window.speechSynthesis.pending && over(), 5000);
  };

  const byRecording = (parts: Array<{ words: string; url?: string }>, mine: number) => {
    const [now, ...rest] = parts;
    if (!now) return setReading(false);
    const failed = () => mine === turn.current && byDevice(parts.map((p) => p.words));
    if (!now.url) return failed();
    const el = (player.current ??= new Audio());
    // The phone can pause it and start it again without this page (a call, headphones): the button follows.
    el.onplay = () => mine === turn.current && setReading(true);
    el.onpause = () => mine === turn.current && !el.ended && setReading(false);
    el.onended = () => mine === turn.current && byRecording(rest, mine);
    // One that breaks off after the phone paused it stays quiet: nobody pressed Read for the device's voice.
    el.onerror = () => mine === turn.current && (el.paused ? quiet() : failed());
    playAt(el, speed);
    el.src = now.url;
    el.play().catch((err: Error) => err.name !== "AbortError" && failed());
  };

  const toggle = () => {
    quiet();
    if (reading) return setReading(false);
    const parts = spots().flatMap((s) => wordsAt(book, s) ? [{ words: wordsAt(book, s), url: book.voice?.[s] }] : []);
    if (!parts.length) return;
    setReading(true);
    // An iPhone lets its own voice speak only once a tap has started it. This says nothing, and lets it take over from a recording later.
    if (book.voice) window.speechSynthesis?.speak(new SpeechSynthesisUtterance(""));
    if (book.voice) byRecording(parts, turn.current);
    else byDevice(parts.map((p) => p.words));
  };

  return { canRead, reading, toggle };
}
