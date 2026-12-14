"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { saveDraftAction } from "@/app/family/photos/actions";
import type { FamilySaved } from "@/lib/family";
import { DRAFT_SAVE_MS, type DraftSaveState, type DraftStats, type FamilyDraft, type PickerState } from "@/lib/familyPhotos/contract";
import { encodeDraft } from "@/lib/familyPhotos/draft";

export interface DraftSaver {
  /** For the root's data-draft: "pending" while the draft on screen differs from the last one saved. */
  state: DraftSaveState;
  /**
   * Saves the draft at once and resolves when that save is answered. `picker` and `saved` are as they
   * are now (pickerRef.current and the saved list just set), for code that runs before React has
   * rendered its last change.
   */
  flush(picker?: PickerState, saved?: FamilySaved[]): Promise<void>;
}

/**
 * Saves the sort's draft to the run (saveDraftAction) DRAFT_SAVE_MS after the last change, so a
 * reload can pick up where the parent left off. The state is worked out while rendering, from the
 * draft this render would save and the last one the server took, so the same commit that shows a
 * change (a pill turning "Photos ready") already says it isn't saved.
 */
export function useDraftSaver(o: { runId: string | null; enabled: boolean; picker: PickerState; saved: FamilySaved[]; stats: DraftStats }): DraftSaver {
  const { runId, enabled, picker, saved, stats } = o;
  const json = useMemo(() => JSON.stringify(encodeDraft(picker, saved, stats)), [picker, saved, stats]);
  const [savedJson, setSavedJson] = useState<string | null>(null);
  const [failedJson, setFailedJson] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  // The run is gone (made elsewhere, ended, too old): no more saves.
  const [gone, setGone] = useState(false);
  const goneRef = useRef(false);
  const savedRef = useRef<string | null>(null);
  const latest = useRef({ runId, saved, stats, json });
  useEffect(() => {
    latest.current = { runId, saved, stats, json };
  });

  /** One save of exactly this draft. */
  const send = async (draft: string, id: string) => {
    if (goneRef.current) return;
    setSending(draft);
    try {
      const res = await saveDraftAction(id, JSON.parse(draft) as FamilyDraft);
      if (res.ok) {
        savedRef.current = draft;
        setSavedJson(draft);
      } else {
        setFailedJson(draft);
        if (res.gone) {
          goneRef.current = true;
          setGone(true);
        }
      }
    } catch {
      // No answer: this draft says "error", and the next change tries again.
      setFailedJson(draft);
    } finally {
      setSending((s) => (s === draft ? null : s));
    }
  };
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  });

  useEffect(() => {
    if (!enabled || !runId || json === savedJson || json === failedJson || gone) return;
    const t = setTimeout(() => void sendRef.current(json, runId), DRAFT_SAVE_MS);
    return () => clearTimeout(t);
  }, [enabled, runId, json, savedJson, failedJson, gone]);

  const state: DraftSaveState = !enabled ? "idle" : json === savedJson ? "saved" : json === failedJson || gone ? "error" : json === sending ? "saving" : "pending";

  return {
    state,
    flush: async (now, savedNow) => {
      const cur = latest.current;
      if (!cur.runId || goneRef.current) return;
      const draft = now ? JSON.stringify(encodeDraft(now, savedNow ?? cur.saved, { ...cur.stats, faceMoves: now.moves })) : cur.json;
      if (draft === savedRef.current) return;
      await sendRef.current(draft, cur.runId);
    },
  };
}
