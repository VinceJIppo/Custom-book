"use client";

import { useEffect, useRef } from "react";
import { checkCropAction } from "@/app/family/photos/actions";
import { createCheckQueue } from "@/components/familyPhotos/checkQueue";
import { CHOOSE_AGAIN_NOTE, CUT_FAILED_NOTE, checkSignature, checkSubject, checkablePicks } from "@/lib/familyPhotos/checks";
import { CHECK_DEBOUNCE_MS, type CheckJob, type CheckPlan, type CheckQueue, type CheckSubject, type Face, type PickerAction, type PickerState } from "@/lib/familyPhotos/contract";
import { cardOf, holdsPick, unsaved } from "@/lib/familyPhotos/picker";
import { photoAsText } from "@/lib/images/photoText";

export interface CheckQueueOptions {
  runId: string | null;
  picker: PickerState;
  pickerRef: React.RefObject<PickerState>;
  apply: (a: PickerAction) => void;
  jobFor: (pickId: string, subject: CheckSubject) => { job: CheckJob; face: Face } | null;
  onPlan: (p: CheckPlan) => void;
  onLostPass: (cropId: string) => void;
}

export interface CheckQueueHandle {
  /** Queues the unchecked picks of these cards (every unsaved card when omitted) at once. */
  flush(keys?: string[]): void;
  pending(): number;
  idle(): Promise<void>;
  cancel(pickIds: string[]): void;
  /** "Check again": the queue sends again after a stop, and the card's failed picks are checked once more. */
  retry(key: string): void;
}

/**
 * The sorter's photo checks (components/familyPhotos/checkQueue.ts), for the run on screen. A card's
 * new faces are checked once its face list and chips stayed the same for CHECK_DEBOUNCE_MS (so a baby
 * tapped as Girl by mistake is never sent), or at once when Make asks. Each result goes into the
 * picker; a passed crop whose face left its card meanwhile is dropped (onLostPass).
 */
export function useCheckQueue(o: CheckQueueOptions): CheckQueueHandle {
  const latest = useRef(o);
  useEffect(() => {
    latest.current = o;
  });
  const queue = useRef<CheckQueue | null>(null);
  /** The face each queued pick was cut from, so a refusal for a pick that left its card is still remembered. */
  const faces = useRef(new Map<string, Face>());
  const timers = useRef(new Map<string, { sig: string; timer: ReturnType<typeof setTimeout> }>());

  /** Queues the unchecked picks of these cards, reading the picker as it is now. */
  const queueCards = (keys?: string[]) => {
    const q = queue.current;
    if (!q) return;
    const { pickerRef, apply, jobFor } = latest.current;
    for (const c of unsaved(pickerRef.current)) {
      if (keys && !keys.includes(c.key)) continue;
      const subject = checkSubject(c);
      if (!subject) continue;
      for (const id of checkablePicks(c)) {
        if (q.has(id)) continue;
        const j = jobFor(id, subject);
        if (!j) {
          // No face or file to cut it from: never "queued" with no job behind it. A face picked before a
          // reload whose photo isn't chosen again yet can't be cut until it is ("Check again" can't help;
          // bind sends it back to be checked).
          const away = c.picks.find((p) => p.id === id)?.photo === -1;
          apply({ type: "checked", id, result: away ? { status: "error", note: CHOOSE_AGAIN_NOTE, retry: false } : { status: "error", note: CUT_FAILED_NOTE, retry: true } });
          continue;
        }
        apply({ type: "queued", ids: [id] });
        faces.current.set(id, j.face);
        q.add(j.job);
      }
    }
  };
  const flushRef = useRef(queueCards);
  useEffect(() => {
    flushRef.current = queueCards;
  });

  // One queue per run (StrictMode safe: disposed in the cleanup).
  const { runId, picker } = o;
  useEffect(() => {
    if (!runId) return;
    const q = createCheckQueue({
      send: async (subject, jpeg) => {
        const fd = new FormData();
        fd.set("runId", runId);
        fd.set("subject", subject);
        fd.set("photo", await photoAsText(new File([jpeg], "crop.jpg", { type: "image/jpeg" })));
        return checkCropAction(fd);
      },
      update: (id, result) => {
        const { apply, pickerRef, onLostPass } = latest.current;
        if (result.status === "checking") {
          apply({ type: "checking", id });
          return;
        }
        apply({ type: "checked", id, result, face: faces.current.get(id) });
        // Left out, joined away or turned into a baby face while it was checked, or its card was made
        // meanwhile (a made card is never sent again, and a round leaves the sort open while someone
        // waits for the hourly limit): its crop goes.
        const s = pickerRef.current;
        if (result.status === "passed" && (!holdsPick(s, id) || cardOf(s, id)?.savedId)) onLostPass(result.cropId);
      },
      plan: (p) => latest.current.onPlan(p),
    });
    queue.current = q;
    return () => {
      q.dispose();
      if (queue.current === q) queue.current = null;
    };
  }, [runId]);

  // Per card: CHECK_DEBOUNCE_MS after its face list or chips last changed, its unchecked picks are queued.
  useEffect(() => {
    const live = new Set<string>();
    const map = timers.current;
    if (runId) {
      for (const c of unsaved(picker)) {
        if (!checkablePicks(c).length) continue;
        const sig = checkSignature(c);
        live.add(c.key);
        const had = map.get(c.key);
        if (had?.sig === sig) continue;
        if (had) clearTimeout(had.timer);
        const key = c.key;
        const timer = setTimeout(() => {
          map.delete(key);
          const now = latest.current.pickerRef.current.cards.find((x) => x.key === key);
          if (now && !now.savedId && checkSignature(now) === sig) flushRef.current([key]);
        }, CHECK_DEBOUNCE_MS);
        map.set(key, { sig, timer });
      }
    }
    for (const [key, t] of map) {
      if (live.has(key)) continue;
      clearTimeout(t.timer);
      map.delete(key);
    }
  }, [runId, picker]);

  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const t of map.values()) clearTimeout(t.timer);
      map.clear();
    };
  }, []);

  return {
    flush: (keys) => flushRef.current(keys),
    pending: () => queue.current?.pending() ?? 0,
    idle: () => queue.current?.idle() ?? Promise.resolve(),
    cancel: (ids) => {
      for (const id of ids) queue.current?.cancel(id);
    },
    retry: (key) => {
      queue.current?.resume();
      latest.current.apply({ type: "retry", key });
      flushRef.current([key]);
    },
  };
}
