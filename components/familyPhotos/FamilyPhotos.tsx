"use client";

import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import Link from "next/link";
import { unstable_isUnrecognizedActionError, unstable_rethrow, useRouter } from "next/navigation";
import { familyDrawingsAction, familyPhotoAction, saveFamilyAction } from "@/app/people/actions";
import { SAVE_UNSURE, SavedLine, saveFamilyInSteps, type FamilyStep } from "@/components/FamilyForm";
import { PhotoDropZone, isPhotoFile, usePhotoDrop } from "@/components/PhotoDrop";
import { useReady } from "@/components/useReady";
import { Star } from "@/components/brand/Star";
import { FAMILY_MAX_ROWS, WHO, type FamilyRowProblem, type FamilySaved, type FamilyState, type Who } from "@/lib/family";
import { MAX_SORT_PHOTOS, type Box, type FaceEngine, type FoundDog, type FoundFace, type PhotoResult } from "@/lib/familyPhotos/types";
import {
  AGES,
  CARD_PHOTOS,
  MAX_SORT_CARDS,
  PERSON_WHO_GROUPS,
  atCardLimit,
  cardOf,
  emptyPicker,
  familyFormData,
  isBlocked,
  isFull,
  makeLabel,
  missing,
  missingText,
  nextKey,
  openCard,
  pickerReducer,
  readyToMake,
  rounds,
  summaryLine,
  tapOutcome,
  unsaved,
  type Card,
  type CardKind,
  type Pick,
  type PickerAction,
} from "@/lib/familyPhotos/picker";

/**
 * How long the finder may take to load (about 9 MB the first time) before the screen says so. It is
 * a slow connection, not a browser that can't: choosing photos, or Try again, loads it again (the
 * files already downloaded come from the browser's cache).
 */
const LOAD_LIMIT_MS = 120_000;

/** The permission box (it is the save's consent=on, as on the "Add family members" page). */
export const SORT_PERMISSION =
  "I am the parent or legal guardian of each child I add from these photos, or I have permission from their parent or legal guardian, and each grown-up I add is me or has given me permission.";

/** Said when the finder can't run in this browser (no WebAssembly, the files didn't load, or it stopped working). */
const CANT_LOOK = "This browser can't look through photos here.";

/** Said when the finder is still loading after LOAD_LIMIT_MS. */
const SLOW_LOAD = "The photo finder is taking a while to load. Check your connection, then try again.";

/** The finder didn't load within LOAD_LIMIT_MS. */
class LoadTooSlow extends Error {
  constructor() {
    super("The finder took too long to load");
  }
}

const quiet = "min-h-11 px-1 font-semibold text-ink-muted underline underline-offset-4";
const tile =
  "relative block aspect-square w-full overflow-hidden rounded-[var(--radius-sm)] bg-paper-sunk ring-1 ring-line aria-pressed:ring-[3px] aria-pressed:ring-delft aria-disabled:cursor-not-allowed aria-disabled:opacity-40";

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

function FieldError({ text }: { text?: string }) {
  return text ? <span className="body-s mt-1 block text-persimmon">{text}</span> : null;
}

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

type Phase = "start" | "sorting" | "making" | "done";
type Making = { stage: "cutting" | "saving" | "checking" | "drawing" | "opening"; step: FamilyStep; round: number; rounds: number };

/**
 * Add the family from photos (admin preview): tick the permission box, choose up to 30 photos, and
 * the browser finds the faces and dogs (nothing leaves the device while it looks). The parent taps
 * who is who, and "Make N characters" cuts a photo for each chosen face or dog and saves everyone
 * through the "Add family members" save (components/FamilyForm.tsx saveFamilyInSteps), FAMILY_MAX_ROWS
 * at a time. Then on to "Your new characters". pets: dogs are offered (lib/features.ts).
 */
export function FamilyPhotos({ pets }: { pets: boolean }) {
  const router = useRouter();
  const ready = useReady();
  const [phase, setPhase] = useState<Phase>("start");
  const [consent, setConsent] = useState(false);
  // slow: it didn't load within LOAD_LIMIT_MS (the next start loads it again). failed: it can't run here.
  const [engineState, setEngineState] = useState<"loading" | "ready" | "slow" | "failed">("loading");
  const [results, setResults] = useState<PhotoResult[]>([]);
  const [chosen, setChosen] = useState(0);
  const [looked, setLooked] = useState(0);
  const [leftOver, setLeftOver] = useState(0);
  const [picker, dispatch] = useReducer(pickerReducer, undefined, emptyPicker);
  const [making, setMaking] = useState<Making | null>(null);
  const [saved, setSaved] = useState<FamilySaved[]>([]);
  const [problems, setProblems] = useState<Record<string, FamilyRowProblem>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [makeNote, setMakeNote] = useState<{ key: string; text: string } | null>(null);
  const [changing, setChanging] = useState<Set<string>>(new Set());
  // A page opened before StoryStar was updated can never save: the error page says so and offers to reload.
  const [fatal, setFatal] = useState<unknown>(null);

  const startEngine = useRef<(() => Promise<FaceEngine>) | null>(null);
  const files = useRef<File[]>([]);
  const lookedRef = useRef(0);
  const looking = useRef(false);
  const gone = useRef(false);
  const thumbs = useRef(new Set<string>());
  const savedRef = useRef<FamilySaved[]>([]);
  const root = useRef<HTMLDivElement>(null);
  const nextName = useRef<HTMLInputElement>(null);
  const focusAfter = useRef<string | null>(null);
  const scrollTo = useRef<string | null>(null);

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
    return () => {
      gone.current = true;
      startEngine.current = null;
      if (idle !== null) window.cancelIdleCallback(idle);
      if (timer !== null) window.clearTimeout(timer);
      void p?.then(
        (e) => e.dispose(),
        () => {},
      );
      for (const url of made) URL.revokeObjectURL(url);
      made.clear();
    };
  }, []);
  const engine = () => startEngine.current?.() ?? Promise.reject(new Error("The photo finder was closed"));

  // After a who chip opens or closes its list, focus goes to the list or the chosen chip (never lost to the page).
  useEffect(() => {
    const sel = focusAfter.current;
    if (sel) {
      focusAfter.current = null;
      root.current?.querySelector<HTMLElement>(sel)?.focus();
    }
    // A new card opens above the grid: bring it into view, its name box already focused.
    const key = scrollTo.current;
    if (key) {
      scrollTo.current = null;
      root.current?.querySelector<HTMLElement>(`[data-card="${key}"]`)?.scrollIntoView({ block: "nearest" });
    }
  });

  const faces = useMemo(() => results.flatMap((r) => r.faces).filter((f) => f.crop), [results]);
  const dogs = useMemo(() => (pets ? results.flatMap((r) => r.dogs).filter((d) => d.crop) : []), [results, pets]);
  // In the order the photos were looked at (each photo's best face first, as the finder gives them):
  // a tile never moves once it is on screen, so a tap made while more photos arrive lands on the
  // face it was aimed at.
  const faceGrid = faces;
  const dogGrid = dogs;
  const byId = useMemo(() => new Map<string, FoundFace | FoundDog>([...faces, ...dogs].map((x) => [x.id, x])), [faces, dogs]);
  const unreadable = results.filter((r) => r.error).length;
  const tooSmall = results.reduce((n, r) => n + r.tooSmall, 0);
  const hiddenDogs = pets ? results.reduce((n, r) => n + r.dogs.filter((d) => !d.crop).length, 0) : 0;
  const stillLooking = looked < chosen && engineState !== "failed" && engineState !== "slow";
  // While this screen is open, a photo dropped outside the drop area is ignored instead of opening in the browser (and losing everything).
  usePhotoDrop(() => {}, false);
  if (fatal) throw fatal;

  /** Looks at every chosen photo not looked at yet, one at a time, letting the page breathe between photos. */
  const lookAll = async () => {
    if (looking.current) return;
    looking.current = true;
    try {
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
        let r: PhotoResult;
        try {
          r = await eng.analyze(files.current[i], i);
          crashes = 0;
        } catch {
          // The finder stopped on this photo: skip it, and give up if it happens twice running.
          if (++crashes >= 2) {
            if (!gone.current) setEngineState("failed");
            return;
          }
          r = { photo: i, width: 0, height: 0, faces: [], dogs: [], tooSmall: 0, error: "unreadable" };
        }
        if (gone.current) return;
        for (const x of [...r.faces, ...r.dogs]) if (x.thumb) thumbs.current.add(x.thumb);
        lookedRef.current = i + 1;
        setResults((rs) => [...rs, r]);
        setLooked(i + 1);
        await new Promise((done) => setTimeout(done, 0));
      }
    } finally {
      looking.current = false;
    }
  };

  const choose = (list: File[]) => {
    if (!consent || phase === "making" || phase === "done") return;
    const photos = list.filter((f) => f.type.startsWith("image/") || isPhotoFile(f));
    const room = Math.max(0, MAX_SORT_PHOTOS - files.current.length);
    const take = photos.slice(0, room);
    setLeftOver(photos.length - take.length);
    if (!take.length) return;
    files.current = [...files.current, ...take];
    setChosen(files.current.length);
    setPhase("sorting");
    void lookAll();
  };

  const tap = (kind: CardKind, pick: Pick) => {
    if (phase !== "sorting") return;
    const out = tapOutcome(picker, kind, pick);
    if (out.does === "nothing") return;
    // A new card's name box is already on the page (out of sight): focusing it inside the tap lets a
    // phone raise its keyboard, which it won't do for a focus that comes later.
    if (out.does === "new") {
      nextName.current?.focus({ preventScroll: true });
      scrollTo.current = out.key;
    }
    setMakeNote(null);
    dispatch({ type: "tap", kind, pick });
  };

  const act = (a: PickerAction) => {
    if (makeNote && "key" in a && a.key === makeNote.key) setMakeNote(null);
    dispatch(a);
  };

  const chooseWho = (c: Card, w: Who) => {
    act({ type: "who", key: c.key, who: w });
    setChanging((s) => {
      const n = new Set(s);
      n.delete(c.key);
      return n;
    });
    const name = root.current?.querySelector<HTMLInputElement>(`#name-${c.key}`);
    if (name && !name.value) name.focus();
    else focusAfter.current = `[data-who-chosen="${c.key}"]`;
  };

  /** Make with a card still missing something: that field gets the focus (inside the tap, so a phone's keyboard opens) and says what it needs. */
  const focusMissing = (c: Card) => {
    const m = missing(c);
    const card = root.current?.querySelector<HTMLElement>(`[data-card="${c.key}"]`);
    const el =
      m === "name"
        ? card?.querySelector<HTMLElement>(`#name-${c.key}`)
        : m === "who"
          ? card?.querySelector<HTMLElement>("[data-who-list] button")
          : m === "age"
            ? card?.querySelector<HTMLElement>("[data-ages] button")
            : m === "relationship"
              ? card?.querySelector<HTMLElement>(`#rel-${c.key}`)
              : m === "pronouns"
                ? card?.querySelector<HTMLElement>("[data-pronouns] button")
                : null;
    if (m === "photo") {
      dispatch({ type: "open", key: c.key });
      root.current?.querySelector<HTMLElement>("[data-grid] button:not([aria-disabled='true'])")?.focus();
    } else el?.focus();
    setMakeNote({ key: c.key, text: missingText(c) });
  };

  const make = () => {
    if (phase !== "sorting" || stillLooking) return;
    const todo = unsaved(picker);
    const first = todo.find((c) => missing(c) !== null);
    if (first) return focusMissing(first);
    if (!todo.length) return;
    setMakeNote(null);
    setMessage(null);
    setProblems({});
    setPhase("making");
    setMaking({ stage: "cutting", step: null, round: 1, rounds: rounds(todo).length });
    void makeAll(todo);
  };

  const stop = (note: string) => {
    setMessage(note);
    setMaking(null);
    setPhase("sorting");
  };

  const cropOf = (id: string): Box | null => byId.get(id)?.crop ?? null;

  /** Cuts each chosen photo, then saves the cards FAMILY_MAX_ROWS at a time, each round in steps as the family screen does. */
  const makeAll = async (todo: Card[]) => {
    let eng: FaceEngine;
    try {
      eng = await engine();
    } catch {
      return stop(`${CANT_LOOK} Add people one at a time instead.`);
    }
    const groups = rounds(todo);
    const done = [...savedRef.current];
    for (let r = 0; r < groups.length; r++) {
      const group = groups[r];
      setMaking({ stage: "cutting", step: null, round: r + 1, rounds: groups.length });
      const photos = new Map<string, File[]>();
      try {
        for (const c of group) {
          const cut: File[] = [];
          for (const [j, p] of c.picks.entries()) {
            const crop = cropOf(p.id);
            if (!crop) continue;
            const blob = await eng.cut(files.current[p.photo], crop);
            cut.push(new File([blob], `${c.key}-${j + 1}.jpg`, { type: blob.type || "image/jpeg" }));
          }
          photos.set(c.key, cut);
        }
      } catch {
        return stop("We couldn't cut out one of these photos. Remove it from its card, or tap another photo of them.");
      }
      if (gone.current) return;
      setMaking((m) => m && { ...m, stage: "saving" });
      let res: FamilyState;
      try {
        res = await saveFamilyInSteps(
          familyFormData(group, photos, consent),
          { save: (fd) => saveFamilyAction(null, fd), photo: familyPhotoAction, drawings: familyDrawingsAction },
          (step) => setMaking((m) => m && { ...m, step, stage: step ? "checking" : m.stage === "checking" ? "drawing" : m.stage }),
        );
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
      dispatch({ type: "saved", ids: Object.fromEntries(res.saved.map((s) => [s.key, s.id])) });
      done.push(...res.saved);
      savedRef.current = done;
      setSaved(done);
    }
    // Every drawing started: on to "Your new characters". A photo refused (or a drawing that didn't
    // start) stays here, saying what happened to each person.
    if (done.every((s) => s.photo === "drawing")) {
      setMaking((m) => m && { ...m, stage: "opening", step: null });
      router.push(`/family/ready?people=${done.map((s) => s.id).join(",")}`);
      return;
    }
    setMaking(null);
    setPhase("done");
  };

  const readyHref = `/family/ready?people=${saved.map((s) => s.id).join(",")}`;
  const todo = unsaved(picker);
  const makeable = readyToMake(picker).length;
  const open = openCard(picker);
  const busy = phase === "making";

  /** The sticky line over the grid: where the next tap goes. */
  const helperText = () => {
    const limit = `You've added ${MAX_SORT_CARDS}, the most we make at once. Make these first, then come back for more.`;
    if (!open) return atCardLimit(picker) ? limit : "Tap someone to add them";
    const name = open.name.trim();
    const dog = open.kind === "dog";
    if (!isFull(open)) return `Adding photos of ${name || (dog ? "this dog" : "this person")} (${open.picks.length} of ${CARD_PHOTOS})`;
    if (atCardLimit(picker)) return limit;
    return `${name || (dog ? "This dog" : "This person")} has ${CARD_PHOTOS} photos. Tap someone else to add them.`;
  };

  const head =
    phase === "start" ? (
      <div>
        <p className="eyebrow">Admin preview</p>
        <h1 className="heading mt-1">Add your family from photos</h1>
        <p className="mt-2 text-ink-muted">
          {pets
            ? "Choose up to 30 everyday photos of the children, grown-ups and dogs you want in your books. Group photos are fine. Your browser finds the faces and dogs on this phone or computer, and you tap who is who. Only the photos cut out for the people and dogs you add leave your device."
            : "Choose up to 30 everyday photos of the children and grown-ups you want in your books. Group photos are fine. Your browser finds the faces on this phone or computer, and you tap who is who. Only the photos cut out for the people you add leave your device."}
        </p>
      </div>
    ) : (
      <div>
        <p className="eyebrow">Admin preview</p>
        <h1 className="heading mt-1">{phase === "done" ? "Your family is saved" : "Tap who is who"}</h1>
        {phase !== "done" && (
          <p className="mt-2 text-ink-muted">
            Tap a face to add that person, then tap up to {CARD_PHOTOS - 1} more photos of them for a better likeness. Pick faces that are clear and facing the camera.
          </p>
        )}
      </div>
    );

  const fileInput = (label: string, primary: boolean) => (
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
        data-testid={primary ? "choose-photos" : "add-more-photos"}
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

  if (phase === "start")
    return (
      <div ref={root} className="space-y-6" data-testid="family-photos" data-state="start">
        {head}
        <PhotoDropZone onPhotos={choose} enabled={consent && ready && engineState !== "failed"} className="space-y-4 p-2" testId="family-photos-drop">
          <label className="ss-option body-s">
            <input
              type="checkbox"
              name="consent"
              checked={consent}
              disabled={!ready}
              onChange={(e) => setConsent(e.currentTarget.checked)}
              className="ss-check mt-0.5 shrink-0"
              data-testid="family-photos-consent"
            />
            <span>{SORT_PERMISSION}</span>
          </label>
          {engineState === "failed" ? (
            <p className="ss-note" role="status">
              {CANT_LOOK} {oneAtATime}
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
              {fileInput("Choose photos", true)}
              {oneAtATime}
            </div>
          )}
          {engineState === "slow" && (
            <p className="body-s text-ink-muted" role="status" data-testid="slow-load">
              The photo finder is taking a while to load. Choose your photos and we&apos;ll keep trying.
            </p>
          )}
          <p className="body-s text-ink-muted">
            Up to {MAX_SORT_PHOTOS} photos<span className="hidden pointer-fine:inline">. Or drag them here</span>.
          </p>
        </PhotoDropZone>
      </div>
    );

  if (phase === "done")
    return (
      <div ref={root} className="space-y-6" data-testid="family-photos" data-state="done">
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

  // The next card is always on the page, out of sight, so a tap can focus its name box straight away.
  const cardList = [...todo, null].map((c) => {
    const key = c?.key ?? nextKey(picker);
    return (
      <CardView
        key={key}
        cardKey={key}
        card={c}
        open={!!c && open?.key === c.key}
        byId={byId}
        problem={problems[key]}
        note={makeNote?.key === key ? makeNote.text : undefined}
        changing={changing.has(key)}
        nameRef={c ? undefined : nextName}
        act={act}
        chooseWho={chooseWho}
        change={() => {
          setChanging((s) => new Set(s).add(key));
          focusAfter.current = `[data-who-list="${key}"] button[aria-pressed="true"]`;
        }}
      />
    );
  });

  return (
    <div ref={root} className="space-y-6" data-testid="family-photos" data-state={phase}>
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
      {(engineState === "failed" || engineState === "slow" || unreadable > 0 || tooSmall > 0 || hiddenDogs > 0 || leftOver > 0) && (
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
              We look at up to {MAX_SORT_PHOTOS} photos at a time, so we left out {leftOver} {plural(leftOver, "photo", "photos")}.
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
          {hiddenDogs > 0 && (
            <p className="body-s text-ink-muted">
              {hiddenDogs} {plural(hiddenDogs, "dog was too small or too close to someone to cut out, so we've hidden it.", "dogs were too small or too close to someone to cut out, so we've hidden them.")}
            </p>
          )}
        </div>
      )}

      {/* While making, nothing here changes: the photos and answers go as they were. */}
      <fieldset disabled={busy} className="contents">
        {/* After a round that stopped, the people saved before it stay reachable, each saying what happened. */}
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
            <Link
              href={readyHref}
              className={`ss-btn ${makeable > 0 || busy ? "ss-btn--secondary" : "ss-btn--primary"} w-full sm:w-auto`}
              data-testid="see-characters"
            >
              See your characters
            </Link>
          </section>
        )}
        <section className="space-y-4" aria-labelledby={todo.length ? "your-people" : undefined}>
          {todo.length > 0 && (
            <h2 className="title" id="your-people">
              Your people
            </h2>
          )}
          <ul className="space-y-4">{cardList}</ul>
        </section>

        <section className="space-y-4" aria-labelledby="faces-found">
          <div className="sticky top-0 z-10 -mx-1 flex min-h-14 flex-wrap items-center justify-between gap-3 bg-paper px-1 py-2">
            <p className="body-s font-semibold" data-testid="helper">
              {helperText()}
            </p>
            {open && (
              <button type="button" className="ss-btn ss-btn--secondary ss-btn--sm" onClick={() => dispatch({ type: "close" })} data-testid="add-someone-else">
                Add someone else
              </button>
            )}
          </div>
          <h2 className="title" id="faces-found">
            Faces we found
          </h2>
          {faceGrid.length > 0 ? (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(72px,1fr))] gap-2" data-grid="faces">
              {faceGrid.map((f) => {
                const owner = cardOf(picker, f.id);
                const pick = { id: f.id, photo: f.photo };
                return (
                  <li key={f.id} className="min-w-0">
                    <button
                      type="button"
                      className={tile}
                      aria-label={`Face from photo ${f.photo + 1}`}
                      aria-describedby={owner ? `tag-${f.id}` : undefined}
                      aria-pressed={!!owner && owner.key === picker.open}
                      aria-disabled={isBlocked(picker, "person", pick) || undefined}
                      onClick={() => tap("person", pick)}
                      data-testid="face-tile"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={f.thumb} alt="" className="h-full w-full object-cover" />
                      {owner && <NameTag id={`tag-${f.id}`} text={owner.name.trim() || "Added"} />}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            !stillLooking &&
            engineState === "ready" && (
              <p className="body-s text-ink-muted" data-testid="no-faces">
                We couldn&apos;t find faces big enough to draw from. Try photos where faces are closer to the camera, or add people one at a time.
              </p>
            )
          )}
          {dogGrid.length > 0 && (
            <>
              <h2 className="title">Dogs we found</h2>
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(72px,1fr))] gap-2" data-grid="dogs">
                {dogGrid.map((d) => {
                  const owner = cardOf(picker, d.id);
                  const pick = { id: d.id, photo: d.photo };
                  return (
                    <li key={d.id} className="min-w-0">
                      <button
                        type="button"
                        className={tile}
                        aria-label={`Dog from photo ${d.photo + 1}`}
                        aria-describedby={owner ? `tag-${d.id}` : undefined}
                        aria-pressed={!!owner && owner.key === picker.open}
                        aria-disabled={isBlocked(picker, "dog", pick) || undefined}
                        onClick={() => tap("dog", pick)}
                        data-testid="dog-tile"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={d.thumb} alt="" className="h-full w-full object-cover" />
                        {owner && <NameTag id={`tag-${d.id}`} text={owner.name.trim() || "Added"} />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {chosen < MAX_SORT_PHOTOS && engineState !== "failed" && <div>{fileInput("Add more photos", false)}</div>}
        </section>
      </fieldset>

      <div className="space-y-3 border-t border-line pt-4">
        {todo.length > 0 && <p className="body-s text-ink-muted">{summaryLine(todo)}</p>}
        {todo.length > FAMILY_MAX_ROWS && (
          <p className="body-s text-ink-muted">
            We make {FAMILY_MAX_ROWS} at a time, so this takes {rounds(todo).length} rounds.
          </p>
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
        {busy && making ? (
          <div className="ss-card space-y-1" role="status" data-testid="making">
            <p className="label flex items-center gap-2">
              <Star className="h-4 w-4 text-persimmon motion-safe:animate-pulse" />
              {making.stage === "checking" && making.step
                ? `Checking ${making.step.name}’s photo, ${making.step.n} of ${making.step.of}`
                : making.stage === "cutting"
                  ? "Getting the photos ready"
                  : making.stage === "saving"
                    ? "Saving everyone"
                    : making.stage === "drawing"
                      ? "Starting the drawings"
                      : "Opening your characters"}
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
              {makeLabel(makeable)} once we&apos;ve looked at every photo.
            </p>
          ) : (
            <button type="button" className="ss-btn ss-btn--primary w-full sm:w-auto" disabled={!ready} onClick={make} data-testid="make-characters">
              {makeLabel(makeable)}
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

/**
 * One person or dog. Rendered ahead of time (card null) as the next card's name box, out of sight:
 * its name box is the same element once the card opens, so a focus given in the tap stays.
 */
function CardView({
  cardKey,
  card,
  open,
  byId,
  problem,
  note,
  changing,
  nameRef,
  act,
  chooseWho,
  change,
}: {
  cardKey: string;
  card: Card | null;
  open: boolean;
  byId: Map<string, FoundFace | FoundDog>;
  problem?: FamilyRowProblem;
  note?: string;
  changing: boolean;
  nameRef?: React.RefObject<HTMLInputElement | null>;
  act: (a: PickerAction) => void;
  chooseWho: (c: Card, w: Who) => void;
  change: () => void;
}) {
  const k = cardKey;
  const dog = card?.kind === "dog";
  const label = card?.name.trim() || (dog ? "this dog" : "this person");
  const w = card?.who ? WHO[card.who] : null;
  const errors = problem?.errors ?? {};
  return (
    <li
      data-card={k}
      data-testid={card ? "photo-card" : undefined}
      aria-hidden={card ? undefined : true}
      className={card ? `ss-card min-w-0 space-y-4 ${open ? "border-2 border-delft" : ""}` : "pointer-events-none fixed left-0 top-0 h-px w-px overflow-hidden opacity-0"}
    >
      {card ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            {dog && <span className="ss-pill">Dog</span>}
            {open && (
              <span className="body-s text-ink-muted">
                {isFull(card)
                  ? `${label.charAt(0).toUpperCase()}${label.slice(1)} has ${CARD_PHOTOS} photos. Remove one to swap in another.`
                  : card.picks.length
                    ? `Tap up to ${CARD_PHOTOS - card.picks.length} more ${plural(CARD_PHOTOS - card.picks.length, "photo", "photos")} of ${label} below.`
                    : `Tap a photo of ${label} below.`}
              </span>
            )}
          </div>
          {card.picks.length > 0 && (
            <ul className="flex flex-wrap gap-3">
              {card.picks.map((p, j) => (
                <li key={p.id} className="flex flex-col items-center gap-1">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={byId.get(p.id)?.thumb} alt={`Photo ${j + 1} of ${label}`} className="h-14 w-14 rounded-[var(--radius-sm)] bg-paper-sunk object-cover ring-1 ring-line" />
                  <button type="button" className={quiet} aria-label={`Remove photo ${j + 1} of ${label}`} onClick={() => act({ type: "removePhoto", key: k, id: p.id })}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
      <label className="block min-w-0">
        <span className="label">{dog ? "The dog’s name" : "Name"}</span>
        <input
          ref={nameRef}
          id={`name-${k}`}
          value={card?.name ?? ""}
          onChange={(e) => card && act({ type: "name", key: k, name: e.currentTarget.value })}
          maxLength={40}
          autoComplete="off"
          autoCapitalize="words"
          enterKeyHint="done"
          tabIndex={card ? undefined : -1}
          className="ss-input mt-1"
          data-testid={card ? "card-name" : undefined}
        />
        <FieldError text={errors.firstName} />
      </label>
      {card && !dog ? (
        <div className="space-y-3" role="group" aria-labelledby={`who-${k}`}>
          <span className="label block" id={`who-${k}`}>
            Who is this?
          </span>
          {w && !changing ? (
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" className="ss-chip" aria-pressed="true" aria-label={`${w.label} (chosen)`} onClick={change} data-who-chosen={k}>
                <Star />
                {w.label}
              </button>
              <button type="button" className={quiet} onClick={change} aria-label={`Change who ${label} is`}>
                Change
              </button>
            </div>
          ) : (
            <div className="space-y-3" data-who-list={k}>
              {PERSON_WHO_GROUPS.map((g) => (
                <div key={g.label} className="space-y-2">
                  <p className="body-s text-ink-muted">{g.label}</p>
                  <div className="flex flex-wrap gap-2">
                    {g.who.map((id) => (
                      <button key={id} type="button" className="ss-chip" aria-pressed={card.who === id} onClick={() => chooseWho(card, id)}>
                        <Star />
                        {WHO[id].label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
      {card && w?.kind === "child" ? (
        <div className="min-w-0">
          <span className="label" id={`age-${k}`}>
            Age
          </span>
          <div className="mt-2 grid max-w-sm grid-cols-6 gap-2" role="group" aria-labelledby={`age-${k}`} data-ages>
            {AGES.map((a) => (
              <button
                key={a}
                type="button"
                className="ss-chip justify-center px-0"
                aria-pressed={card.age === a}
                aria-label={`${a} year${a === 1 ? "" : "s"} old`}
                onClick={() => act({ type: "age", key: k, age: a })}
              >
                {a}
              </button>
            ))}
          </div>
          <FieldError text={errors.age} />
        </div>
      ) : card && card.who === "grownup" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block min-w-0">
            <span className="label">Who are they to the children?</span>
            <input
              id={`rel-${k}`}
              value={card.relationship}
              onChange={(e) => act({ type: "relationship", key: k, relationship: e.currentTarget.value })}
              maxLength={40}
              placeholder="Big brother, Nana, Godmother..."
              autoComplete="off"
              autoCapitalize="sentences"
              className="ss-input mt-1"
            />
            <FieldError text={errors.relationship} />
          </label>
          <div className="min-w-0">
            <span className="label" id={`pron-${k}`}>
              He or she
            </span>
            <div className="mt-2 flex flex-wrap gap-2" role="group" aria-labelledby={`pron-${k}`} data-pronouns>
              {(
                [
                  ["he", "He"],
                  ["she", "She"],
                ] as const
              ).map(([v, l]) => (
                <button key={v} type="button" className="ss-chip" aria-pressed={card.pronouns === v} onClick={() => act({ type: "pronouns", key: k, pronouns: v })}>
                  {l}
                </button>
              ))}
            </div>
            <FieldError text={errors.pronouns} />
          </div>
        </div>
      ) : null}
      {card && (problem?.message || note || (!w && (errors.relationship || errors.pronouns || errors.age)) || errors.species) ? (
        <div className="space-y-2">
          {problem?.message && (
            <p className="ss-note ss-note--error" role="alert">
              {problem.message}
            </p>
          )}
          <FieldError text={note ?? errors.species ?? (!w ? (errors.relationship ?? errors.pronouns ?? errors.age) : undefined)} />
        </div>
      ) : null}
      {card ? (
        <div className="flex flex-wrap items-center gap-x-4">
          {!open && card.picks.length < CARD_PHOTOS && (
            <button type="button" className={quiet} onClick={() => act({ type: "open", key: k })} aria-label={`Add a photo of ${label}`}>
              Add a photo
            </button>
          )}
          <button type="button" className={quiet} onClick={() => act({ type: "leaveOut", key: k })} aria-label={`Leave out ${label}`}>
            Leave out
          </button>
        </div>
      ) : null}
    </li>
  );
}
