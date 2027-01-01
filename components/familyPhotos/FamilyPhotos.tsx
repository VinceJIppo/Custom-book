"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import Link from "next/link";
import { unstable_isUnrecognizedActionError, unstable_rethrow, useRouter } from "next/navigation";
import { closeRunAction, cropUrlsAction, deleteRunAction, dropCropAction, makeAction, planAction, resumeRunAction, startRunAction } from "@/app/family/photos/actions";
import { SAVE_UNSURE, SavedLine } from "@/components/FamilyForm";
import { isPhotoFile, usePhotoDrop } from "@/components/PhotoDrop";
import { useReady } from "@/components/useReady";
import { asksForReload, RefreshButton } from "@/components/RefreshButton";
import { Star } from "@/components/brand/Star";
import { FaceMenu } from "@/components/familyPhotos/FaceMenu";
import { PersonCard, plural } from "@/components/familyPhotos/PersonCard";
import { CANT_LOOK, StartView } from "@/components/familyPhotos/StartView";
import { useCheckQueue } from "@/components/familyPhotos/useCheckQueue";
import { useDraftSaver } from "@/components/familyPhotos/useDraftSaver";
import { FAMILY_MAX_ROWS, type FamilyRowProblem, type FamilySaved, type FamilyState } from "@/lib/family";
import { CHECK_BUSY_NOTE, cardCheck, coveredNote, heldLines, heldUntil, makePeople, makePlan, makeRounds, noMoreChecks, photoTarget, unready, unreadyText } from "@/lib/familyPhotos/checks";
import {
  CARD_PHOTOS,
  FAMILY_CONSENT_VERSION,
  UNDO_MS,
  type CardKind,
  type CheckJob,
  type CheckPlan,
  type CheckSubject,
  type DraftStats,
  type Face,
  type PageOffer,
  type PersonWho,
} from "@/lib/familyPhotos/contract";
import { decodeDraft } from "@/lib/familyPhotos/draft";
import {
  MAX_SORT_CARDS,
  atCardLimit,
  canJoin,
  emptyPicker,
  faceOwner,
  isBlocked,
  isComplete,
  isRefused,
  joinTargets,
  makeLabel,
  missing,
  missingText,
  moveTargets,
  nextKey,
  openCard,
  pickerReducer,
  rounds,
  summaryLine,
  tapOutcome,
  unsaved,
  type Card,
  type Pick,
  type PickerAction,
  type PickerState,
} from "@/lib/familyPhotos/picker";
import { nearFor, recutBox } from "@/lib/familyPhotos/recut";
import type { FaceEngine, FoundDog, FoundFace, PhotoResult } from "@/lib/familyPhotos/types";

/**
 * How long the finder may take to load (about 9 MB the first time) before the screen says so. It is
 * a slow connection, not a browser that can't: choosing photos, or Try again, loads it again (the
 * files already downloaded come from the browser's cache).
 */
const LOAD_LIMIT_MS = 120_000;

/** Said when the finder is still loading after LOAD_LIMIT_MS. */
const SLOW_LOAD = "The photo finder is taking a while to load. Check your connection, then try again.";

/** Ticking the box didn't open a sort (no answer, or the server said no without a message of its own). */
const RUN_FAILED = "We couldn’t start just now. Check your connection and tick the box again.";
/** Pick up found nothing to pick up. */
const PICK_UP_FAILED = "We couldn’t pick up where you left off. Please start again.";
/** Make with no sort on record (the server's RUN_GONE words; the screen can't import the server's module). */
const NO_RUN = "This photo sort has ended. Please reload the page to start again.";

/** A checked photo's link that didn't load is asked for again after this long (the ids that failed together go in one request)... */
const URL_BATCH_MS = 300;
/** ...and at most this often per photo. */
const URL_AGAIN_MS = 60_000;

/** The finder didn't load within LOAD_LIMIT_MS. */
class LoadTooSlow extends Error {
  constructor() {
    super("The finder took too long to load");
  }
}

const tile =
  "relative block aspect-square w-full overflow-hidden rounded-[var(--radius-sm)] bg-paper-sunk ring-1 ring-line aria-pressed:ring-[3px] aria-pressed:ring-delft aria-disabled:cursor-not-allowed aria-disabled:opacity-40";

/**
 * Loads the finder (its code and model files come from this site only). Its code is fetched here,
 * not with the page, so the start screen stays light; a finder that can't load is freed at once.
 */
async function loadEngine(): Promise<FaceEngine> {
  const { createFaceEngine } = await import("@/components/familyPhotos/engine");
  const engine = createFaceEngine();
  try {
    await withLimit(engine.load(), LOAD_LIMIT_MS);
  } catch (e) {
    engine.dispose();
    throw e;
  }
  return engine;
}

function withLimit<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((done, fail) => {
    const t = setTimeout(() => fail(new LoadTooSlow()), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        done(v);
      },
      (e) => {
        clearTimeout(t);
        fail(e);
      },
    );
  });
}

type Phase = "start" | "resume" | "sorting" | "making" | "done";
/** checking: the check queue drains (left: photos still to check); making: a round of Make is on the server. */
type Making = { stage: "checking" | "making" | "opening"; round: number; rounds: number; left: number };
/** token: one per opening (the menu's key), so a face renamed by bind keeps its menu. */
type Menu = { faceId: string; opener: HTMLElement | null; token: number };
type Found = { item: FoundFace | FoundDog; result: PhotoResult };

const NO_PLAN: CheckPlan = { checksLeft: null, nextCheckAt: null, drawingsCovered: null };
const NO_STATS: DraftStats = { photosLooked: 0, facesFound: 0, facesTooSmall: 0, dogsFound: 0, faceMoves: 0 };

/** Only the face's own fields (a found face also carries scores and a thumbnail). */
const toFace = (x: FoundFace | FoundDog): Face => ({ id: x.id, photo: x.photo, photoKey: x.photoKey, box: x.box });

/** The pick a face menu is for: on an unsaved card, else null (the menu then closes). */
function menuPick(s: PickerState, id: string): { card: Card; pick: Pick; index: number } | null {
  const owner = faceOwner(s, id);
  if (!owner || owner.as !== "pick" || owner.card.savedId) return null;
  const index = owner.card.picks.findIndex((p) => p.id === id);
  return { card: owner.card, pick: owner.card.picks[index], index };
}

/** The new id of a pick that bind renamed (bind renames in place: same card, same position). */
function renamedTo(before: PickerState, after: PickerState, id: string): string | null {
  const ci = before.cards.findIndex((c) => c.picks.some((p) => p.id === id));
  if (ci < 0) return null;
  const pi = before.cards[ci].picks.findIndex((p) => p.id === id);
  const now = after.cards[ci]?.key === before.cards[ci].key ? after.cards[ci].picks[pi] : undefined;
  return now && now.id !== id ? now.id : null;
}

/** The keyboard focus is inside the face menu (it is about to close: the focus must not drop to the page). */
const focusInMenu = () => !!document.activeElement?.closest("[data-testid=face-menu]");

/** Some card still holds this checked crop. */
const holdsCrop = (s: PickerState, cropId: string) => s.cards.some((c) => c.picks.some((p) => p.cropId === cropId));

const cardLabel = (c: Card) => c.name.trim() || (c.kind === "dog" ? "this dog" : "this person");

/**
 * Add the family from photos (every signed-in parent): tick the permission box (it opens a sort on the
 * server, with the permission on record), choose up to `maxPhotos` photos, and the browser finds the
 * faces and dogs (nothing leaves the device while it looks). The parent taps who is who; each card's
 * photos are cut and checked as they go (useCheckQueue), and the sort is saved as a draft so a reload
 * can pick it up (useDraftSaver). "Make N characters" waits for the last checks, then makes everyone
 * from the checked photos, FAMILY_MAX_ROWS at a time, and moves on to "Your new characters". Someone
 * whose photos wait for the hourly check limit is left out (lib/familyPhotos/checks.ts makePlan): the
 * others are made in rounds that keep the sort open, this screen stays with a note saying when, and
 * the Make that makes the last of them sends the final round and moves on with everyone (leaving the
 * last of them out instead closes the sort the same way: finishSort).
 * pets: dogs are offered (lib/features.ts). offer: a sort to pick up, or characters just made (read once).
 */
export function FamilyPhotos({ pets, maxPhotos, offer }: { pets: boolean; maxPhotos: number; offer: PageOffer }) {
  const router = useRouter();
  const ready = useReady();
  // Read once (decision 21): an action that revalidates renders this page again mid-visit with a new offer.
  const [initial] = useState(offer);
  const [phase, setPhase] = useState<Phase>(initial.resume ? "resume" : "start");
  const [consent, setConsent] = useState(false);
  // slow: it didn't load within LOAD_LIMIT_MS (the next start loads it again). failed: it can't run here.
  const [engineState, setEngineState] = useState<"loading" | "ready" | "slow" | "failed">("loading");
  const [results, setResults] = useState<PhotoResult[]>([]);
  const [chosen, setChosen] = useState(0);
  const [looked, setLooked] = useState(0);
  const [leftOver, setLeftOver] = useState(0);
  // Every picker action goes through apply (decision 20): the ref is up to date before React renders.
  const pickerRef = useRef<PickerState>(emptyPicker());
  const [picker, dispatch] = useReducer(pickerReducer, undefined, emptyPicker);
  const [making, setMaking] = useState<Making | null>(null);
  const [saved, setSaved] = useState<FamilySaved[]>([]);
  const [problems, setProblems] = useState<Record<string, FamilyRowProblem>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [makeNote, setMakeNote] = useState<{ key: string; text: string } | null>(null);
  const [changing, setChanging] = useState<Set<string>>(new Set());
  // A page opened before StoryStar was updated can never save: the error page says so and offers to reload.
  const [fatal, setFatal] = useState<unknown>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [plan, setPlan] = useState<CheckPlan>(NO_PLAN);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [menu, setMenuState] = useState<Menu | null>(null);
  const [joining, setJoining] = useState<string | null>(null);
  // The counts saved before Pick up (zeros otherwise): the photos chosen again are not counted twice.
  const [base, setBase] = useState<DraftStats>(NO_STATS);
  // The final round of Make went through: the run is closed, so the draft is no longer saved.
  const [made, setMade] = useState(false);
  // The last Make held someone back for the hourly check limit: how many it made ("We made 2
  // characters.", said while any of those cards is still held back) and the cards it held back.
  const [heldMake, setHeldMake] = useState<{ made: number; held: string[] } | null>(null);
  const [resumeBusy, setResumeBusy] = useState(false);
  // State A's made note: the page's offer, or what Pick up or Start over found (the final round of Make closed the sort).
  const [madeIds, setMadeIds] = useState(initial.madeIds);

  const startEngine = useRef<(() => Promise<FaceEngine>) | null>(null);
  const files = useRef<File[]>([]);
  const lookedRef = useRef(0);
  const looking = useRef(false);
  const gone = useRef(false);
  const thumbs = useRef(new Set<string>());
  const found = useRef(new Map<string, Found>());
  const savedRef = useRef<FamilySaved[]>([]);
  const root = useRef<HTMLDivElement>(null);
  const nextName = useRef<HTMLInputElement>(null);
  /** After the next render: focus the first of these that is on the page. */
  const focusAfter = useRef<string[] | null>(null);
  /** After the next render: focus this element if it is still on the page, else the first match of `fallback` (without scrolling the page when asked). */
  const focusEl = useRef<{ el: HTMLElement | null; fallback: string | null; preventScroll?: boolean } | null>(null);
  const scrollTo = useRef<string | null>(null);
  /** The one way anything learns the run (startRunAction, or Pick up). */
  const runPromise = useRef<Promise<string | null> | null>(null);
  const runIdRef = useRef<string | null>(null);
  const phaseRef = useRef<Phase>(phase);
  const menuRef = useRef<Menu | null>(null);
  const menuSeq = useRef(0);
  const urlAsked = useRef(new Map<string, number>());
  const urlBatch = useRef(new Set<string>());
  const urlTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The finder starts loading once the page has settled (nothing personal is involved), so it is
  // ready by the time the box is ticked and the photos are chosen; choosing photos sooner starts it
  // then. One that didn't load is tried again on the next start. On leaving, it is freed with every
  // thumbnail it made.
  useEffect(() => {
    gone.current = false;
    let p: Promise<FaceEngine> | null = null;
    const start = () => {
      if (!p) {
        const mine = loadEngine();
        p = mine;
        if (!gone.current) setEngineState("loading");
        mine.then(
          () => !gone.current && setEngineState("ready"),
          (e) => {
            if (p === mine) p = null;
            if (!gone.current) setEngineState(e instanceof LoadTooSlow ? "slow" : "failed");
          },
        );
      }
      return p;
    };
    startEngine.current = start;
    const idle = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(() => void start(), { timeout: 2000 }) : null;
    const timer = idle === null ? window.setTimeout(() => void start(), 300) : null;
    const made = thumbs.current;
    const later = urlTimer;
    return () => {
      gone.current = true;
      startEngine.current = null;
      if (idle !== null) window.cancelIdleCallback(idle);
      if (timer !== null) window.clearTimeout(timer);
      if (later.current) clearTimeout(later.current);
      void p?.then(
        (e) => e.dispose(),
        () => {},
      );
      for (const url of made) URL.revokeObjectURL(url);
      made.clear();
    };
  }, []);
  const engine = () => startEngine.current?.() ?? Promise.reject(new Error("The photo finder was closed"));

  // After a who chip opens or closes its list, or the face menu closes, focus goes where it belongs (never lost to the page).
  useEffect(() => {
    const sel = focusAfter.current;
    if (sel) {
      focusAfter.current = null;
      for (const s of sel) {
        const el = root.current?.querySelector<HTMLElement>(s);
        if (el) {
          el.focus();
          break;
        }
      }
    }
    const back = focusEl.current;
    if (back) {
      focusEl.current = null;
      const how = back.preventScroll ? { preventScroll: true } : undefined;
      if (back.el?.isConnected) back.el.focus(how);
      else if (back.fallback) root.current?.querySelector<HTMLElement>(back.fallback)?.focus(how);
    }
    // A new card opens above the grid: bring it into view, its name box already focused.
    const key = scrollTo.current;
    if (key) {
      scrollTo.current = null;
      root.current?.querySelector<HTMLElement>(`[data-card="${key}"]`)?.scrollIntoView({ block: "nearest" });
    }
  });

  const toPhase = (p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  };

  /** A checked crop that is no longer on any card (left out, a baby face, a join's leftover). */
  const drop = useCallback((cropId: string) => {
    const id = runIdRef.current;
    if (id) dropCropAction(id, cropId).catch(() => {});
  }, []);

  const setMenu = useCallback((m: Menu | null) => {
    menuRef.current = m;
    setMenuState(m);
  }, []);

  /** Every picker action goes through here: the ref is up to date before React renders (decision 20). */
  const apply = useCallback(
    (a: PickerAction) => {
      const before = pickerRef.current;
      const after = pickerReducer(before, a);
      pickerRef.current = after;
      dispatch(a);
      // An Undo entry that ended without Undo (it ran out, or another action replaced or cleared it):
      // the photos a join left out are gone for good, with their checked crops.
      const u = before.undo;
      if (u && after.undo?.token !== u.token && !(a.type === "undo" && a.token === u.token) && u.kind === "join") {
        for (const l of u.leftOut) if (l.pick.cropId && !holdsCrop(after, l.pick.cropId)) drop(l.pick.cropId);
      }
      // The face whose menu is open was found again after a reload (bind renamed it): the menu stays,
      // for its new id. It left its card (a refusal, Leave out on the card): the menu closes, and a
      // focus inside it goes to that card, never to the page.
      const m = menuRef.current;
      if (m && !menuPick(after, m.faceId)) {
        const renamed = a.type === "bind" ? renamedTo(before, after, m.faceId) : null;
        if (renamed && menuPick(after, renamed)) setMenu({ ...m, faceId: renamed });
        else {
          const was = menuPick(before, m.faceId);
          if (focusInMenu()) focusEl.current = { el: null, fallback: was ? `[data-card="${was.card.key}"]` : null };
          setMenu(null);
        }
      }
    },
    [drop, setMenu],
  );

  const getRunId = () => runPromise.current ?? Promise.resolve(null);

  /** The job that cuts and checks one pick, or null when its face or photo is not in this visit. */
  const jobFor = (pickId: string, subject: CheckSubject): { job: CheckJob; face: Face } | null => {
    const hit = found.current.get(pickId);
    const file = hit ? files.current[hit.item.photo] : undefined;
    const crop = hit?.item.crop;
    if (!hit || !file || !crop) return null;
    const { item, result } = hit;
    const kind: CardKind = subject === "pet" ? "dog" : "person";
    const size = { width: result.width, height: result.height };
    const job: CheckJob = {
      pickId,
      subject,
      cut: async () => (await engine()).cut(file, crop),
      recut: async (hint) => {
        const box = recutBox(kind, item.box, crop, hint, size, nearFor(result, item.box));
        return box ? (await engine()).cut(file, box) : null;
      },
    };
    return { job, face: toFace(item) };
  };

  const checks = useCheckQueue({ runId, picker, pickerRef, apply, jobFor, onPlan: setPlan, onLostPass: drop });

  const faces = useMemo(() => results.flatMap((r) => r.faces).filter((f) => f.crop), [results]);
  const dogs = useMemo(() => (pets ? results.flatMap((r) => r.dogs).filter((d) => d.crop) : []), [results, pets]);
  // In the order the photos were looked at (each photo's best face first, as the finder gives them):
  // a tile never moves once it is on screen, so a tap made while more photos arrive lands on the
  // face it was aimed at.
  const byId = useMemo(() => new Map<string, FoundFace | FoundDog>([...faces, ...dogs].map((x) => [x.id, x])), [faces, dogs]);
  const unreadable = results.filter((r) => r.error).length;
  const tooSmall = results.reduce((n, r) => n + r.tooSmall, 0);
  const tooClose = results.reduce((n, r) => n + r.tooClose, 0);
  const dogsSeen = results.reduce((n, r) => n + r.dogs.length, 0);
  const hiddenDogs = pets ? results.reduce((n, r) => n + r.dogs.filter((d) => !d.crop).length, 0) : 0;
  const stillLooking = looked < chosen && engineState !== "failed" && engineState !== "slow";

  // Counts only. After Pick up the parent chooses the same photos again, so each count is the larger
  // of the saved one and this visit's (approximate: photos added beyond the first set are undercounted).
  const facesFound = faces.length;
  const moves = picker.moves;
  const stats = useMemo<DraftStats>(
    () => ({
      photosLooked: Math.max(base.photosLooked, looked),
      facesFound: Math.max(base.facesFound, facesFound),
      facesTooSmall: Math.max(base.facesTooSmall, tooSmall + tooClose),
      dogsFound: Math.max(base.dogsFound, dogsSeen),
      faceMoves: moves,
    }),
    [base, looked, facesFound, tooSmall, tooClose, dogsSeen, moves],
  );
  const draft = useDraftSaver({ runId, enabled: (phase === "sorting" || phase === "making") && !!runId && !made, picker, saved, stats });

  // "Moved to Leo. Undo" lasts UNDO_MS.
  const undoToken = picker.undo?.token ?? null;
  useEffect(() => {
    if (undoToken === null) return;
    const t = setTimeout(() => {
      // The Undo button goes: when it had the focus, the card the photo is on now takes it.
      const u = pickerRef.current.undo;
      const focused = document.activeElement?.getAttribute("data-testid") === "undo";
      apply({ type: "undoExpired", token: undoToken });
      if (focused && u) focusAfter.current = [`[data-card="${u.kind === "move" ? u.to : u.into}"]`];
    }, UNDO_MS);
    return () => clearTimeout(t);
  }, [undoToken, apply]);

  // While this screen is open, a photo dropped outside the drop area is ignored instead of opening in the browser (and losing everything).
  usePhotoDrop(() => {}, false);
  if (fatal) throw fatal;

  /** The run didn't start: back to the start, box unticked, photos forgotten (a later tick starts a new run). */
  const failRun = (text: string) => {
    runPromise.current = null;
    if (gone.current) return;
    const p = phaseRef.current;
    if (p === "start" || (p === "sorting" && pickerRef.current.cards.length === 0)) {
      setConsent(false);
      files.current = [];
      lookedRef.current = 0;
      found.current.clear();
      setResults([]);
      setChosen(0);
      setLooked(0);
      setLeftOver(0);
      toPhase("start");
    }
    setRunError(text);
  };

  /** Ticking the box: the permission goes on record with a new run (once a visit); the chooser works at once. */
  const onConsent = (v: boolean) => {
    setConsent(v);
    if (!v) return;
    setRunError(null);
    if (runPromise.current) return;
    runPromise.current = startRunAction(FAMILY_CONSENT_VERSION).then(
      (r) => {
        if (!r.ok) {
          failRun(r.message);
          return null;
        }
        runIdRef.current = r.runId;
        setRunId(r.runId);
        planAction().then(
          (p) => !gone.current && setPlan(p),
          () => {},
        );
        return r.runId;
      },
      (e) => {
        unstable_rethrow(e);
        if (unstable_isUnrecognizedActionError(e)) setFatal(e);
        failRun(RUN_FAILED);
        return null;
      },
    );
  };

  /** Pick up: the cards, names and checked photos come back from the run's draft. */
  const pickUp = async () => {
    const offered = initial.resume;
    if (!offered || resumeBusy) return;
    setResumeBusy(true);
    let res: Awaited<ReturnType<typeof resumeRunAction>>;
    try {
      res = await resumeRunAction(offered.runId);
    } catch (e) {
      unstable_rethrow(e);
      if (unstable_isUnrecognizedActionError(e)) return setFatal(e);
      res = { ok: false, message: PICK_UP_FAILED };
    }
    setResumeBusy(false);
    if (gone.current) return;
    if (!res.ok) {
      // The final round of Make closed the sort meanwhile (a reload while it ran): its characters, not an error.
      if ("madeIds" in res && res.madeIds.length) setMadeIds(res.madeIds);
      else setRunError(PICK_UP_FAILED);
      toPhase("start");
      return;
    }
    const d = decodeDraft(res.draft);
    apply({ type: "restore", state: d.picker });
    savedRef.current = d.saved;
    setSaved(d.saved);
    setBase(d.stats);
    setUrls(res.urls);
    setPlan(res.plan);
    setConsent(true);
    runPromise.current = Promise.resolve(offered.runId);
    runIdRef.current = offered.runId;
    setRunId(offered.runId);
    toPhase("sorting");
  };

  /** Start over: the sort ends (its photos and draft go), and the start screen shows with the box unticked. */
  const startOver = async () => {
    const offered = initial.resume;
    if (!offered || resumeBusy) return;
    setResumeBusy(true);
    let madeNow: string[] = [];
    try {
      madeNow = (await deleteRunAction(offered.runId)).madeIds ?? [];
    } catch (e) {
      unstable_rethrow(e);
    }
    setResumeBusy(false);
    if (gone.current) return;
    // The final round of Make closed the sort first (nothing was deleted): say so, with its characters.
    if (madeNow.length) setMadeIds(madeNow);
    setConsent(false);
    runPromise.current = null;
    runIdRef.current = null;
    setRunId(null);
    setRunError(null);
    toPhase("start");
  };

  /** Looks at every chosen photo not looked at yet, one at a time, letting the page breathe between photos. */
  const lookAll = async () => {
    if (looking.current) return;
    looking.current = true;
    try {
      // The permission is on record before any face is looked for.
      let id: string | null = null;
      try {
        id = await getRunId();
      } catch {
        id = null;
      }
      if (!id || gone.current) return;
      let eng: FaceEngine;
      try {
        eng = await engine();
      } catch (e) {
        if (!gone.current) setEngineState(e instanceof LoadTooSlow ? "slow" : "failed");
        return;
      }
      let crashes = 0;
      while (!gone.current && lookedRef.current < files.current.length) {
        const i = lookedRef.current;
        const file = files.current[i];
        let r: PhotoResult;
        try {
          r = await eng.analyze(file, i);
          crashes = 0;
        } catch {
          // The finder stopped on this photo: skip it, and give up if it happens twice running.
          if (++crashes >= 2) {
            if (!gone.current) setEngineState("failed");
            return;
          }
          r = { photo: i, photoKey: "", width: 0, height: 0, faces: [], dogs: [], faceBoxes: [], persons: [], tooSmall: 0, tooClose: 0, error: "unreadable" };
        }
        if (gone.current || files.current[i] !== file) return;
        for (const x of [...r.faces, ...r.dogs]) {
          if (x.thumb) thumbs.current.add(x.thumb);
          found.current.set(x.id, { item: x, result: r });
        }
        lookedRef.current = i + 1;
        setResults((rs) => [...rs, r]);
        setLooked(i + 1);
        // A face picked before a reload is recognised by its photo's key and box.
        apply({ type: "bind", faces: [...r.faces, ...r.dogs].map(toFace) });
        await new Promise((done) => setTimeout(done, 0));
      }
    } finally {
      looking.current = false;
    }
  };

  const choose = (list: File[]) => {
    if (!consent || phase === "making" || phase === "done") return;
    const photos = list.filter((f) => f.type.startsWith("image/") || isPhotoFile(f));
    const room = Math.max(0, maxPhotos - files.current.length);
    const take = photos.slice(0, room);
    setLeftOver(photos.length - take.length);
    if (!take.length) return;
    files.current = [...files.current, ...take];
    setChosen(files.current.length);
    toPhase("sorting");
    void lookAll();
  };

  const tap = (kind: CardKind, item: FoundFace | FoundDog, opener: HTMLElement) => {
    if (phase !== "sorting") return;
    const face = toFace(item);
    const s = pickerRef.current;
    const target = photoTarget(plan, s);
    const out = tapOutcome(s, kind, face, target);
    if (out.does === "nothing") return;
    if (out.does === "menu") return setMenu({ faceId: face.id, opener, token: ++menuSeq.current });
    // A new card's name box is already on the page (out of sight): focusing it inside the tap lets a
    // phone raise its keyboard, which it won't do for a focus that comes later.
    if (out.does === "new") {
      nextName.current?.focus({ preventScroll: true });
      scrollTo.current = out.key;
    }
    setMakeNote(null);
    apply({ type: "tap", kind, pick: face, target });
  };

  /**
   * A card left out: its queued checks are cancelled and its checked crops dropped. When it was the
   * last card still to make after a Make that kept the sort open (someone held back for the hourly
   * check limit, or a round that stopped), nobody is left to make: the sort ends (finishSort).
   */
  const act = (a: PickerAction) => {
    if (makeNote && "key" in a && a.key === makeNote.key) setMakeNote(null);
    if (a.type === "leaveOut") {
      const c = pickerRef.current.cards.find((x) => x.key === a.key);
      if (c && !c.savedId) {
        checks.cancel(c.picks.map((p) => p.id));
        for (const p of c.picks) if (p.status === "passed" && p.cropId) drop(p.cropId);
        if (joining === a.key) setJoining(null);
      }
    }
    apply(a);
    if (a.type === "leaveOut" && savedRef.current.length > 0 && !unsaved(pickerRef.current).length) finishSort();
  };

  /**
   * Nobody is left to make, and someone was made: the sort is closed as the final round of Make closes
   * it (its unused photos and draft go, and the next visit says who was made instead of offering to
   * pick up), and the screen moves on to what happened to each person.
   */
  const finishSort = () => {
    const id = runIdRef.current;
    if (!id || made || phaseRef.current !== "sorting") return;
    setMade(true);
    setHeldMake(null);
    setMakeNote(null);
    setMessage(null);
    setMenu(null);
    setJoining(null);
    toPhase("done");
    focusAfter.current = ['[data-testid="see-characters"]'];
    closeRunAction(id).catch(() => {});
  };

  const chooseWho = (c: Card, w: PersonWho) => {
    // A baby is drawn from words: its faces are never checked, and a crop already checked goes.
    if (w === "baby") {
      const cur = pickerRef.current.cards.find((x) => x.key === c.key);
      if (cur && !cur.savedId && cur.who !== "baby") {
        checks.cancel(cur.picks.map((p) => p.id));
        for (const p of cur.picks) if (p.status === "passed" && p.cropId) drop(p.cropId);
      }
    }
    act({ type: "who", key: c.key, who: w });
    setChanging((s) => {
      const n = new Set(s);
      n.delete(c.key);
      return n;
    });
    const name = root.current?.querySelector<HTMLInputElement>(`#name-${c.key}`);
    if (name && !name.value) name.focus();
    else focusAfter.current = [`[data-who-chosen="${c.key}"]`];
  };

  /**
   * Make with a card still missing something: that field gets the focus (inside the tap, so a phone's
   * keyboard opens) and says what it needs. later: after the next render (Make found it only once the
   * checks were done, while the cards were still disabled).
   */
  const focusMissing = (c: Card, later = false) => {
    const m = missing(c);
    const inCard = (sel: string) => `[data-card="${c.key}"] ${sel}`;
    const field =
      m === "name"
        ? inCard(`#name-${c.key}`)
        : m === "who"
          ? inCard("[data-who-list] button")
          : m === "age"
            ? inCard("[data-ages] button")
            : m === "relationship"
              ? inCard(`#rel-${c.key}`)
              : m === "pronouns"
                ? inCard("[data-pronouns] button")
                : m === "look"
                  ? inCard("[data-baby-form] input[type=radio]")
                  : m === "photo"
                    ? "[data-grid] button:not([aria-disabled='true'])"
                    : null;
    if (m === "photo") apply({ type: "open", key: c.key });
    if (field && later) focusAfter.current = [field];
    else if (field) root.current?.querySelector<HTMLElement>(field)?.focus();
    setMakeNote({ key: c.key, text: missingText(c) });
  };

  const make = () => {
    if (phase !== "sorting" || stillLooking) return;
    const todo = unsaved(pickerRef.current);
    // A card held back for the hourly check limit is left out of this Make (makePlan), so only the
    // others are asked for what they are missing here, inside the tap (a photo too).
    const plan = makePlan(todo);
    const first = plan.now.find((c) => missing(c) !== null);
    if (first) return focusMissing(first);
    if (!plan.now.length) return;
    const keys = todo.map((c) => c.key);
    setMakeNote(null);
    setMessage(null);
    setProblems({});
    setMenu(null);
    setJoining(null);
    setHeldMake(null);
    toPhase("making");
    // Every photo still to check goes now, without waiting for its card's pause (one held back for
    // the hourly limit waits with the rest: the queue gives it the same time).
    checks.flush(keys);
    setMaking({ stage: "checking", round: 1, rounds: rounds(plan.now).length, left: checks.pending() });
    void makeAll(keys);
  };

  const stop = (note: string | null) => {
    if (note) setMessage(note);
    setMaking(null);
    toPhase("sorting");
  };

  /** The cards being made, as they are now (the queue's last result may not be rendered yet). */
  const cardsFor = (keys: string[]) => unsaved(pickerRef.current).filter((c) => keys.includes(c.key));

  /**
   * Waits for every check, then makes the cards FAMILY_MAX_ROWS at a time from their checked photos.
   * A card waiting for the hourly check limit is held back (makePlan): everyone else is made in rounds
   * that keep the sort open, and this screen stays until a later Make makes the last of them.
   */
  const makeAll = async (keys: string[]) => {
    const tick = setInterval(() => setMaking((m) => (m && m.stage === "checking" ? { ...m, left: checks.pending() } : m)), 250);
    let cards: Card[];
    try {
      await checks.idle();
      cards = cardsFor(keys);
      // A pick can still be unchecked, queued or checking: check those cards again, a few times at most
      // (not a card held back for the hourly limit: it is out of this Make).
      for (let pass = 0; pass < 3; pass++) {
        const again = cards.filter((c) => !heldUntil(c) && unready(c) === "pending").map((c) => c.key);
        if (!again.length) break;
        checks.flush(again);
        await checks.idle();
        cards = cardsFor(keys);
      }
    } finally {
      clearInterval(tick);
    }
    if (gone.current) return;
    // Still not checked after that: a moment's trouble, said on the card with "Check again".
    for (const c of cards) {
      if (heldUntil(c) || unready(c) !== "pending") continue;
      for (const p of c.picks) {
        if (p.status !== "unchecked" && p.status !== "queued" && p.status !== "checking") continue;
        checks.cancel([p.id]);
        apply({ type: "checked", id: p.id, result: { status: "error", note: CHECK_BUSY_NOTE, retry: true } });
      }
    }
    cards = cardsFor(keys);
    // Everyone made now needs a photo that passed (a baby needs none): the first that hasn't says why.
    // A card waiting for the hourly check limit is held back instead (makePlan).
    const plan = makePlan(cards);
    const blocker = plan.blocker;
    if (blocker) {
      stop(null);
      // A card held back when Make was tapped whose photo passed meanwhile, still missing something.
      if ("missing" in blocker) return focusMissing(blocker.card, true);
      const { card: c, unready: u } = blocker;
      // Leave out makes "everyone else" only when this Make would make someone else.
      setMakeNote({ key: c.key, text: unreadyText(c, u, plan.now.length > 1) });
      if (u === "refused" && !pickerRef.current.open) apply({ type: "open", key: c.key });
      const retryable = u === "error" && c.picks.some((p) => p.status === "error" && p.retry === true);
      focusAfter.current = retryable
        ? [`[data-card="${c.key}"] [data-testid="check-again"]`]
        : u === "error" && noMoreChecks(c)
          ? [`[data-card="${c.key}"] [data-leave-out]`]
          : [`[data-card="${c.key}"] [data-add-photo]`, "[data-grid] button:not([aria-disabled='true'])"];
      return;
    }
    // Everyone left waits for the hourly check limit: nobody to make yet (the note by the button says when).
    if (!plan.now.length) return stop(null);

    const id = runIdRef.current;
    if (!id) return stop(NO_RUN);
    const groups = makeRounds(pickerRef.current, plan);
    for (const g of groups) apply({ type: "round", roundKey: g.roundKey, slots: g.cards.map((c) => c.key) });
    // The round keys are saved first, so a retry after a reload sends the same ones.
    await draft.flush(pickerRef.current);
    if (gone.current) return;

    const before = savedRef.current.length;
    const done = [...savedRef.current];
    for (let r = 0; r < groups.length; r++) {
      setMaking({ stage: "making", round: r + 1, rounds: groups.length, left: 0 });
      let res: FamilyState;
      try {
        res = await makeAction(id, { roundKey: groups[r].roundKey, final: groups[r].final, people: makePeople(groups[r].cards) });
      } catch (e) {
        unstable_rethrow(e);
        if (unstable_isUnrecognizedActionError(e)) return setFatal(e);
        return stop(SAVE_UNSURE);
      }
      if (gone.current) return;
      if (!res.ok) {
        setProblems(res.rows);
        return stop(res.consent ?? res.message);
      }
      // A made card's photos still waiting or queued are never checked: they would be paid for and never used.
      for (const s of res.saved) {
        const c = pickerRef.current.cards.find((x) => x.key === s.key);
        if (c) checks.cancel(c.picks.filter((p) => p.status !== "passed").map((p) => p.id));
      }
      apply({ type: "saved", ids: Object.fromEntries(res.saved.map((s) => [s.key, s.id])) });
      done.push(...res.saved);
      savedRef.current = [...done];
      setSaved([...done]);
      // After a round that keeps the sort open: the draft says who is made now, so a reload during the
      // next round (or while someone is held back) never shows them as unsaved.
      if (!groups[r].final) {
        await draft.flush(pickerRef.current, savedRef.current);
        if (gone.current) return;
      }
    }
    if (plan.held.length) {
      // Someone waits for the hourly check limit: the sort stays open and this screen stays, with the
      // people just made under "Saved so far" and a note by the Make area saying when the rest can be
      // made. The queue sends their photos again by itself; the free drawings note counts afresh.
      setHeldMake({ made: done.length - before, held: plan.held.map((h) => h.card.key) });
      setMaking(null);
      toPhase("sorting");
      planAction().then(
        (p) => !gone.current && setPlan(p),
        () => {},
      );
      focusAfter.current = ['[data-testid="held-note"]', '[data-testid="see-characters"]'];
      return;
    }
    setMade(true);
    // Every drawing started: on to "Your new characters". A photo not kept (or a drawing that didn't
    // start) stays here, saying what happened to each person.
    if (done.every((s) => s.photo === "drawing")) {
      setMaking((m) => m && { ...m, stage: "opening" });
      router.push(`/family/ready?people=${done.map((s) => s.id).join(",")}`);
      return;
    }
    setMaking(null);
    toPhase("done");
  };

  // ---------------------------------------------------------------- the face menu, joins and Undo

  const openMenu = (_c: Card, p: Pick, opener: HTMLElement) => {
    if (phase === "sorting") setMenu({ faceId: p.id, opener, token: ++menuSeq.current });
  };

  /**
   * Escape, Close or a tap outside: back to the photo that opened the menu (its card when that photo
   * was renamed meanwhile), without scrolling, so a click outside lands where it was aimed.
   */
  const closeMenu = () => {
    const m = menuRef.current;
    setMenu(null);
    if (!m) return;
    const at = menuPick(pickerRef.current, m.faceId);
    focusEl.current = { el: m.opener, fallback: at ? `[data-card="${at.card.key}"]` : null, preventScroll: true };
  };

  /**
   * A pick about to move to another card whose check wasn't sent yet: that job goes (it was made for
   * the old card's chip), and the pick waits to be checked as what the new card is (the reducer makes
   * it unchecked).
   */
  const unsend = (p: Pick) => {
    if (p.status === "queued" || p.status === "waiting") checks.cancel([p.id]);
  };

  /** After Move, Leave out and Use first: back to the photo that opened the menu, or its card when that photo moved. */
  const backFrom = (m: Menu, cardKey: string) => {
    focusEl.current = { el: m.opener, fallback: `[data-card="${cardKey}"]` };
  };

  const onMove = (to: string) => {
    const m = menuRef.current;
    const at = m && menuPick(pickerRef.current, m.faceId);
    if (!m || !at) return closeMenu();
    setMenu(null);
    unsend(at.pick);
    apply({ type: "move", id: at.pick.id, to });
    backFrom(m, at.card.key);
  };

  const onNew = () => {
    const m = menuRef.current;
    if (!m) return;
    // The next card's name box takes the focus inside the tap, so a phone raises its keyboard.
    nextName.current?.focus({ preventScroll: true });
    setMenu(null);
    const at = menuPick(pickerRef.current, m.faceId);
    if (at) unsend(at.pick);
    scrollTo.current = nextKey(pickerRef.current);
    apply({ type: "newPerson", id: m.faceId });
  };

  const onLeaveOut = () => {
    const m = menuRef.current;
    const at = m && menuPick(pickerRef.current, m.faceId);
    if (!m || !at) return closeMenu();
    setMenu(null);
    checks.cancel([at.pick.id]);
    if (at.pick.cropId) drop(at.pick.cropId);
    apply({ type: "leaveOutFace", id: at.pick.id });
    backFrom(m, at.card.key);
  };

  const onUseFirst = () => {
    const m = menuRef.current;
    const at = m && menuPick(pickerRef.current, m.faceId);
    if (!m || !at) return closeMenu();
    setMenu(null);
    apply({ type: "useFirst", id: at.pick.id });
    backFrom(m, at.card.key);
  };

  const startJoin = (c: Card) => {
    setMenu(null);
    setJoining(c.key);
    // "Join with…" makes way for Cancel: the focus goes to the first "Join here", never to the page.
    focusAfter.current = ['[data-testid="join-here"]', `[data-card="${c.key}"] [data-testid="join-cancel"]`];
  };

  const cancelJoin = () => {
    const from = joining;
    setJoining(null);
    if (from) focusAfter.current = [`[data-card="${from}"] [data-testid="join-with"]`, `[data-card="${from}"]`];
  };

  /** Undo: the photo or card that came back takes the focus (the Undo button goes). */
  const undo = () => {
    const u = pickerRef.current.undo;
    if (!u) return;
    apply({ type: "undo", token: u.token });
    focusAfter.current = [`[data-card="${u.kind === "move" ? u.from : u.from.key}"]`];
  };

  const joinHere = (c: Card) => {
    const from = joining;
    setJoining(null);
    if (!from) return;
    apply({ type: "join", from, into: c.key });
    // The photos the join left out are not checked any more (an Undo brings them back to be checked).
    const u = pickerRef.current.undo;
    if (u?.kind === "join") checks.cancel(u.leftOut.map((l) => l.pick.id));
    focusAfter.current = [`[data-card="${c.key}"]`];
  };

  const readBaby = (c: Card, form: HTMLFormElement) => {
    const fd = new FormData(form);
    const look: Record<string, string> = {};
    const read = (field: string, as: string) => {
      const v = fd.get(`${field}_${c.key}`);
      if (typeof v === "string" && v) look[as] = v;
    };
    read("babyHair", "hairAmount");
    read("babyHairColor", "hairColor");
    read("babyHairTexture", "hairTexture");
    read("babyEyeColor", "eyeColor");
    read("babySkinTone", "skinTone");
    read("babyDetails", "details");
    act({ type: "babyLook", key: c.key, look });
  };

  /** The grid's thumbnail, or for a photo picked before a reload, a short-lived link to its checked crop. */
  const thumb = (p: Pick) => byId.get(p.id)?.thumb ?? (p.cropId ? urls[p.cropId] : undefined);

  /** A link that didn't load has run out: ask for fresh ones (batched, and at most once a minute per photo). */
  const onThumbError = (p: Pick) => {
    const id = runIdRef.current;
    if (!id || !p.cropId || byId.has(p.id)) return;
    const now = Date.now();
    if (now - (urlAsked.current.get(p.cropId) ?? -Infinity) < URL_AGAIN_MS) return;
    urlAsked.current.set(p.cropId, now);
    urlBatch.current.add(p.cropId);
    if (urlTimer.current) return;
    urlTimer.current = setTimeout(() => {
      urlTimer.current = null;
      const ids = [...urlBatch.current];
      urlBatch.current.clear();
      cropUrlsAction(id, ids).then(
        (fresh) => !gone.current && setUrls((u) => ({ ...u, ...fresh })),
        () => {},
      );
    }, URL_BATCH_MS);
  };

  // ---------------------------------------------------------------- rendering

  const readyHref = `/family/ready?people=${saved.map((s) => s.id).join(",")}`;
  const todo = unsaved(picker);
  // The Make button shows once someone it would make is complete, and counts everyone it makes: every
  // card not held back for the hourly check limit (makePlan), or it stops at the first one still
  // missing something and says what. With everyone left held back there is no Make button, only the note.
  const nextMake = makePlan(todo);
  const toMake = nextMake.now;
  const makeable = toMake.filter(isComplete).length;
  const stillHeld = !!heldMake && nextMake.held.some((h) => heldMake.held.includes(h.card.key));
  const heldNote = heldLines(stillHeld ? heldMake.made : 0, nextMake.held);
  const open = openCard(picker);
  const busy = phase === "making";
  const target = photoTarget(plan, picker);
  const covered = coveredNote(plan.drawingsCovered, toMake.length);
  const joinFrom = joining ? picker.cards.find((c) => c.key === joining) : undefined;
  const joinKeys = new Set(joining ? joinTargets(picker, joining).map((c) => c.key) : []);

  /** The sticky line over the grid: where the next tap goes. */
  const helperText = () => {
    if (joinFrom) return `Tap Join here on the card that is also ${joinFrom.name.trim() || (joinFrom.kind === "dog" ? "this dog" : "this person")}.`;
    const limit = `You've added ${MAX_SORT_CARDS}, the most we make at once. Make these first, then come back for more.`;
    if (!open) return atCardLimit(picker) ? limit : "Tap someone to add them";
    const name = open.name.trim();
    const dog = open.kind === "dog";
    const n = open.picks.length;
    if (n < target) return `Adding photos of ${name || (dog ? "this dog" : "this person")} (${n} of ${target})`;
    if (atCardLimit(picker)) return limit;
    return `${name || (dog ? "This dog" : "This person")} has ${n} ${plural(n, "photo", "photos")}. Tap someone else to add them.`;
  };

  const head =
    phase === "start" || phase === "resume" ? (
      <div>
        <h1 className="heading">Add your family from photos</h1>
        <p className="mt-2 text-ink-muted">
          {pets
            ? `Choose up to ${maxPhotos} everyday photos of the children, grown-ups and dogs you want in your books. Group photos are fine. Your browser finds the faces and dogs on this phone or computer, and you tap who is who. Only the photos cut out for the people and dogs you add leave your device.`
            : `Choose up to ${maxPhotos} everyday photos of the children and grown-ups you want in your books. Group photos are fine. Your browser finds the faces on this phone or computer, and you tap who is who. Only the photos cut out for the people you add leave your device.`}
        </p>
      </div>
    ) : (
      <div>
        <h1 className="heading">{phase === "done" ? "Your family is saved" : "Tap who is who"}</h1>
        {phase !== "done" && (
          <p className="mt-2 text-ink-muted">
            Tap a face to add that person, then tap up to {CARD_PHOTOS - 1} more photos of them for a better likeness. Pick faces that are clear and facing the camera.
          </p>
        )}
      </div>
    );

  const fileInput = (label: string, primary: boolean, testId: string) => (
    <label
      className={`ss-btn ${primary ? "ss-btn--primary w-full sm:w-auto" : "ss-btn--secondary ss-btn--sm"} focus-within:shadow-[0_0_0_3px_var(--paper),0_0_0_5px_var(--focus-ring)] ${consent && ready && !busy ? "cursor-pointer" : "cursor-not-allowed opacity-50"}`}
    >
      {primary && <Star />}
      {label}
      <input
        type="file"
        multiple
        accept="image/*"
        className="sr-only"
        disabled={!consent || !ready || busy}
        data-testid={testId}
        onChange={(e) => {
          const list = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = "";
          if (list.length) choose(list);
        }}
      />
    </label>
  );

  const oneAtATime = (
    <Link href="/people/new" className="ss-link body-s inline-flex min-h-11 items-center">
      Add people one at a time
    </Link>
  );

  if (phase === "start" || phase === "resume")
    return (
      <div ref={root} className="space-y-6" data-testid="family-photos" data-state={phase} data-draft={draft.state}>
        <StartView
          mode={phase}
          head={head}
          names={initial.resume?.names ?? []}
          madeIds={madeIds}
          consent={consent}
          ready={ready}
          engineState={engineState}
          runError={runError}
          fileInput={fileInput("Choose photos", true, "choose-photos")}
          oneAtATime={oneAtATime}
          maxPhotos={maxPhotos}
          onConsent={onConsent}
          onPickUp={() => void pickUp()}
          onStartOver={() => void startOver()}
          onPhotos={choose}
          busy={resumeBusy}
        />
      </div>
    );

  if (phase === "done")
    return (
      <div ref={root} className="space-y-6" data-testid="family-photos" data-state="done" data-draft={draft.state}>
        {head}
        <section className="ss-card ss-card--piped space-y-3" role="status" data-testid="family-photos-summary">
          <h2 className="title">What happened to each photo</h2>
          <ul className="list-disc space-y-2 pl-5">
            {saved.map((s) => (
              <SavedLine key={s.id} s={s} />
            ))}
          </ul>
        </section>
        <Link href={readyHref} className="ss-btn ss-btn--primary w-full sm:w-auto" data-testid="see-characters">
          See your characters
        </Link>
      </div>
    );

  /** One tile of the grid: a free face, a face on a card (its name), a baby's face, or one that didn't pass. */
  const tileFor = (kind: CardKind, item: FoundFace | FoundDog, label: string, testId: string) => {
    const owner = faceOwner(picker, item.id);
    const tag =
      owner?.as === "baby"
        ? owner.card.name.trim() || "Baby"
        : isRefused(picker, item.id)
          ? "Didn’t pass"
          : owner
            ? owner.card.name.trim() || "Added"
            : null;
    return (
      <li key={item.id} className="min-w-0">
        <button
          type="button"
          className={tile}
          aria-label={label}
          aria-describedby={tag ? `tag-${item.id}` : undefined}
          aria-pressed={owner?.as === "pick" && owner.card.key === picker.open}
          aria-disabled={isBlocked(picker, kind, toFace(item), target) || undefined}
          onClick={(e) => tap(kind, item, e.currentTarget)}
          data-testid={testId}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={item.thumb} alt="" className="h-full w-full object-cover" />
          {tag && <NameTag id={`tag-${item.id}`} text={tag} />}
        </button>
      </li>
    );
  };

  // The next card is always on the page, out of sight, so a tap can focus its name box straight away.
  const cardList = [...todo, null].map((c) => {
    const key = c?.key ?? nextKey(picker);
    return (
      <PersonCard
        key={key}
        cardKey={key}
        card={c}
        open={!!c && open?.key === c.key}
        target={target}
        thumb={thumb}
        onThumbError={onThumbError}
        check={c ? cardCheck(c, picker.refused) : null}
        problem={problems[key]}
        note={makeNote?.key === key ? makeNote.text : undefined}
        changing={changing.has(key)}
        joining={c && joinFrom && (c.key === joinFrom.key || joinKeys.has(c.key)) ? { from: joinFrom.key, fromName: joinFrom.name.trim() } : null}
        canJoin={!!c && !joinFrom && canJoin(picker, c.key)}
        nameRef={c ? undefined : nextName}
        act={act}
        chooseWho={chooseWho}
        change={() => {
          setChanging((s) => new Set(s).add(key));
          focusAfter.current = [`[data-who-list="${key}"] button[aria-pressed="true"]`];
        }}
        openMenu={openMenu}
        startJoin={startJoin}
        joinHere={joinHere}
        cancelJoin={cancelJoin}
        retry={(card) => {
          checks.retry(card.key);
          // "Check again" goes once its photos are on their way: the card keeps the focus.
          focusAfter.current = [`[data-card="${card.key}"]`];
        }}
        readBaby={readBaby}
      />
    );
  });

  const menuAt = menu && phase === "sorting" ? menuPick(picker, menu.faceId) : null;

  return (
    <div ref={root} className="space-y-6" data-testid="family-photos" data-state={phase} data-draft={draft.state}>
      {head}

      {stillLooking && (
        <div className="ss-card space-y-3" role="status" data-testid="looking">
          <p className="label flex items-center gap-2">
            <Star className="h-4 w-4 text-persimmon motion-safe:animate-pulse" />
            {engineState === "loading" ? "Getting the photo finder ready" : `Looking at photo ${Math.min(looked + 1, chosen)} of ${chosen}`}
          </p>
          <div className="h-2 overflow-hidden rounded-[var(--radius-pill)] bg-paper-sunk" aria-hidden="true">
            <div className="h-2 rounded-[var(--radius-pill)] bg-delft transition-[width]" style={{ width: `${Math.round((looked / Math.max(1, chosen)) * 100)}%` }} />
          </div>
        </div>
      )}
      {(engineState === "failed" || engineState === "slow" || unreadable > 0 || tooSmall > 0 || tooClose > 0 || hiddenDogs > 0 || leftOver > 0) && (
        <div className="space-y-2">
          {engineState === "slow" && looked < chosen && (
            <div className="ss-note flex flex-wrap items-center gap-x-4 gap-y-2" role="status" data-testid="slow-load">
              <span>{SLOW_LOAD}</span>
              <button type="button" className="ss-btn ss-btn--secondary ss-btn--sm" onClick={() => void lookAll()} data-testid="try-again">
                Try again
              </button>
            </div>
          )}
          {engineState === "failed" && (
            <p className="ss-note" role="status">
              {CANT_LOOK} {oneAtATime}
            </p>
          )}
          {leftOver > 0 && (
            <p className="body-s text-ink-muted">
              We look at up to {maxPhotos} photos at a time, so we left out {leftOver} {plural(leftOver, "photo", "photos")}.
            </p>
          )}
          {unreadable > 0 && (
            <p className="body-s text-ink-muted" data-testid="unreadable-note">
              {unreadable} {plural(unreadable, "photo", "photos")} couldn&apos;t be opened in this browser.
            </p>
          )}
          {tooSmall > 0 && (
            <p className="body-s text-ink-muted" data-testid="too-small-note">
              {tooSmall} {plural(tooSmall, "face was too small to draw from, so we've hidden it.", "faces were too small to draw from, so we've hidden them.")}
            </p>
          )}
          {tooClose > 0 && (
            <p className="body-s text-ink-muted" data-testid="too-close-note">
              {tooClose}{" "}
              {plural(
                tooClose,
                "face was too close to someone else to cut out on its own, so we’ve hidden it.",
                "faces were too close to someone else to cut out on their own, so we’ve hidden them.",
              )}
            </p>
          )}
          {hiddenDogs > 0 && (
            <p className="body-s text-ink-muted">
              {hiddenDogs} {plural(hiddenDogs, "dog was too small or too close to someone to cut out, so we've hidden it.", "dogs were too small or too close to someone to cut out, so we've hidden them.")}
            </p>
          )}
        </div>
      )}

      {/* While making, nothing here changes: the photos and answers go as they were. */}
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-6">
        {/* After a round that stopped, or a Make that held someone back for the hourly check limit, the people saved so far stay reachable, each saying what happened. */}
        {saved.length > 0 && (
          <section className="ss-card ss-card--piped space-y-3" aria-labelledby="saved-so-far" data-testid="saved-cards">
            <h2 className="title" id="saved-so-far">
              Saved so far
            </h2>
            <ul className="list-disc space-y-2 pl-5">
              {saved.map((s) => (
                <SavedLine key={s.id} s={s} />
              ))}
            </ul>
            {/* A link isn't disabled by the fieldset: while making it does nothing (leaving now would leave the round's draft behind). */}
            <Link
              href={readyHref}
              className={`ss-btn ${makeable > 0 || busy ? "ss-btn--secondary" : "ss-btn--primary"} w-full sm:w-auto ${busy ? "pointer-events-none opacity-50" : ""}`}
              aria-disabled={busy || undefined}
              tabIndex={busy ? -1 : undefined}
              onClick={(e) => busy && e.preventDefault()}
              data-testid="see-characters"
            >
              See your characters
            </Link>
          </section>
        )}
        {/* With no one to show it takes no room: only the out-of-sight next card is in it. */}
        <section className={todo.length ? "space-y-4" : "absolute"} aria-labelledby={todo.length ? "your-people" : undefined}>
          {todo.length > 0 && (
            <h2 className="title" id="your-people">
              Your people
            </h2>
          )}
          <ul className="flex flex-col gap-4">{cardList}</ul>
        </section>

        <section className="space-y-4" aria-labelledby="faces-found">
          <div className="ss-top-bar sticky z-10 -mx-1 bg-paper px-1 py-2">
            <div className="flex min-h-10 flex-wrap items-center justify-between gap-3">
              <p className="body-s font-semibold" data-testid="helper">
                {helperText()}
              </p>
              {open && !joinFrom && (
                <button type="button" className="ss-btn ss-btn--secondary ss-btn--sm" onClick={() => apply({ type: "close" })} data-testid="add-someone-else">
                  Add someone else
                </button>
              )}
            </div>
            <div role="status" aria-live="polite" data-testid="undo-status" className="body-s flex flex-wrap items-center gap-x-3 gap-y-2 not-empty:mt-2">
              {picker.undo && phase === "sorting" ? (
                <>
                  <span>{picker.undo.text}</span>
                  <button type="button" className="ss-btn ss-btn--secondary ss-btn--sm" onClick={undo} data-testid="undo">
                    Undo
                  </button>
                </>
              ) : null}
            </div>
          </div>
          <h2 className="title" id="faces-found">
            Faces we found
          </h2>
          {faces.length > 0 ? (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(72px,1fr))] gap-2" data-grid="faces">
              {faces.map((f) => tileFor("person", f, `Face from photo ${f.photo + 1}`, "face-tile"))}
            </ul>
          ) : (
            !stillLooking &&
            engineState === "ready" &&
            chosen > 0 && (
              <p className="body-s text-ink-muted" data-testid="no-faces">
                {tooClose > 0
                  ? "We couldn't find a face we could cut out on its own to draw from. Try other photos, or add people one at a time."
                  : "We couldn't find faces big enough to draw from. Try photos where faces are closer to the camera, or add people one at a time."}
              </p>
            )
          )}
          {dogs.length > 0 && (
            <>
              <h2 className="title">Dogs we found</h2>
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(72px,1fr))] gap-2" data-grid="dogs">
                {dogs.map((d) => tileFor("dog", d, `Dog from photo ${d.photo + 1}`, "dog-tile"))}
              </ul>
            </>
          )}
          {chosen === 0 && engineState !== "failed" && (
            <p className="body-s text-ink-muted" data-testid="choose-again-note">
              Choose the same photos again to see their faces here.
            </p>
          )}
          {chosen < maxPhotos && engineState !== "failed" && (
            <div>{chosen === 0 ? fileInput("Choose photos again", false, "choose-again") : fileInput("Add more photos", false, "add-more-photos")}</div>
          )}
        </section>

        {menuAt && menu && (
          <FaceMenu
            key={menu.token}
            face={{ id: menuAt.pick.id, label: `Photo ${menuAt.index + 1} of ${cardLabel(menuAt.card)}`, thumb: thumb(menuAt.pick) }}
            first={menuAt.index === 0}
            targets={moveTargets(picker, menuAt.pick.id).map((c) => ({
              key: c.key,
              label: c.name.trim() ? `Move to ${c.name.trim()}` : "Move to someone not named yet",
              thumb: c.picks[0] ? thumb(c.picks[0]) : undefined,
            }))}
            onMove={onMove}
            onNew={atCardLimit(picker) ? null : onNew}
            onUseFirst={onUseFirst}
            onLeaveOut={onLeaveOut}
            onClose={closeMenu}
          />
        )}
      </fieldset>

      <div className="space-y-3 border-t border-line pt-4">
        {toMake.length > 0 && <p className="body-s text-ink-muted">{summaryLine(toMake)}</p>}
        {toMake.length > FAMILY_MAX_ROWS && (
          <p className="body-s text-ink-muted">
            We make {FAMILY_MAX_ROWS} at a time, so this takes {rounds(toMake).length} rounds.
          </p>
        )}
        {covered && (
          <p className="ss-note ss-note--warn" data-testid="covered-note">
            {covered}
          </p>
        )}
        {/* Someone waits for the hourly check limit: who, and from when (the server's time only). */}
        {heldNote.length > 0 && (
          <div className="ss-note space-y-1" role="status" tabIndex={-1} data-testid="held-note">
            {heldNote.map((line, i) => (
              <p key={i}>{line}</p>
            ))}
          </div>
        )}
        {makeNote && (
          <p className="ss-note ss-note--warn" role="alert">
            {makeNote.text}
          </p>
        )}
        {message && (
          <p className="ss-note ss-note--error" role="alert" data-testid="make-message">
            {message}
          </p>
        )}
        {/* "Please reload the page to start again": this page's sort is over, so the whole page loads again. */}
        {asksForReload(message) && <RefreshButton how="page" testId="make-message-refresh" />}
        {busy && making ? (
          <div className="ss-card space-y-1" role="status" data-testid="making">
            <p className="label flex items-center gap-2">
              <Star className="h-4 w-4 text-persimmon motion-safe:animate-pulse" />
              {making.stage === "checking" && making.left > 0
                ? `Checking ${making.left} more ${plural(making.left, "photo", "photos")}`
                : making.stage === "opening"
                  ? "Opening your characters"
                  : "Making characters"}
            </p>
            {making.rounds > 1 && (
              <p className="body-s text-ink-muted">
                Round {making.round} of {making.rounds}
              </p>
            )}
          </div>
        ) : (
          // While photos are still being looked at there is no primary button yet, only a note.
          makeable > 0 &&
          (stillLooking ? (
            <p className="body-s text-ink-muted" data-testid="make-soon">
              {makeLabel(toMake.length)} once we&apos;ve looked at every photo.
            </p>
          ) : (
            <button type="button" className="ss-btn ss-btn--primary w-full sm:w-auto" disabled={!ready} onClick={make} data-testid="make-characters">
              {makeLabel(toMake.length)}
            </button>
          ))
        )}
      </div>
    </div>
  );
}

/** The name of the person (or dog) a tile is on, so the grid shows who is done. */
function NameTag({ id, text }: { id: string; text: string }) {
  return <span id={id} className="absolute inset-x-1 bottom-1 truncate rounded-[var(--radius-sm)] bg-paper-raised px-1 text-center text-xs font-semibold text-ink ring-1 ring-line">{text}</span>;
}
