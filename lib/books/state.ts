/**
 * The book's continuity plan, in plain code. The art director writes it once (SetSheet.states):
 * one track per subject and kind of state, each a list of steps that hold from the page whose words
 * cause them until the next step. When the plans are saved (book.artdirect, or book.pages when there
 * is no review), applyPlans cleans the plan and works out each page's lines once, for every story
 * provider, and freezes them into scene.plan, so the picture prompt, the page check and the book
 * check all read the same words. A page whose words changed since then ignores its plan (freshScene).
 */
import { newSteps } from "./newSteps";
import crypto from "node:crypto";
import type { Book } from "@prisma/client";
import { completeGuide, mentions } from "./appearance";
import { callThemFor, hasName, heroCallName } from "./familyNames";
import { heroIsGrownUp } from "../schemas/child";
import { log } from "../log";
import {
  MAX_STATE_STEPS,
  MAX_STATE_TRACKS,
  SceneSchema,
  STATE_ASPECTS,
  type CharacterGuide,
  type PagePlan,
  type Scene,
  type SetPlace,
  type SetSheet,
  type StateAspect,
  type StateStep,
  type StateTrack,
} from "../schemas/story";
import type { StoryContext } from "../providers/story/types";

/** A place (or spot) id as the app keeps it: lowercase words joined by dashes. */
export function placeId(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
}

/** The names the plan may use as subjects. */
export interface PlanNames {
  /** The hero's nickname and first name. */
  hero: string[];
  /** Everyone drawn from a guide entry or a sheet: the hero, the character guide and the cast. */
  people: string[];
  /** The set's props. */
  things: string[];
  /**
   * People drawn where each page's scene puts them, with no where of their own: the grandkids of a
   * grandparent's book (ten of them would each need a spot on every page, and the plan would never fit).
   */
  crowd?: string[];
  /** A story without the steps of 2027 (lib/books/newSteps.ts): names and values are told as they always were. */
  asBefore?: boolean;
}

const filled = (x: string | null | undefined): x is string => !!x && !!x.trim();

/** The plan's names: the hero, the completed character guide, the cast and the set's props. */
export function planNames(
  ctx: Pick<StoryContext, "theme" | "child" | "options"> & Partial<Pick<StoryContext, "cast" | "appearance">>,
  characters: CharacterGuide[],
  set?: Pick<SetSheet, "props"> | null,
): PlanNames {
  // A grandparent star goes by what the grandkids call them ("Grandma Linda"); a child's or pet's list is as it was.
  const hero = [...new Set([heroCallName(ctx.child), ctx.child.nickname, ctx.child.firstName].filter(filled))];
  let guide: string[];
  try {
    guide = completeGuide(characters, ctx).map((c) => c.name);
  } catch {
    guide = characters.map((c) => c.name);
  }
  // A parent the words call "Mom" is one person with their first name: "Jess (Mom)" names both, so a
  // guide entry "Mom" and a cast name "Jess" are never two people. The cast comes before the guide for that.
  const cast = (ctx.cast ?? [])
    .flatMap((m) => {
      const c = callThemFor(m, ctx.cast ?? []);
      return [c && !hasName(c, m.name) ? `${m.name} (${c})` : m.name, m.nickname];
    })
    .filter(filled);
  const crowd = heroIsGrownUp(ctx.child) ? (ctx.cast ?? []).filter((m) => m.kind === "child").flatMap((m) => [m.name, m.nickname]).filter(filled) : undefined;
  return { hero, people: [...new Set([...hero, ...cast, ...guide])], things: (set?.props ?? []).map((p) => p.name).filter(filled), ...(crowd?.length ? { crowd } : {}), ...(newSteps(ctx.theme) ? {} : { asBefore: true }) };
}

/** Every name in the plan, and whether they are told apart as they were before (PlanNames asBefore). */
type AllNames = string[] & { asBefore?: boolean };
const allNames = (names: string[], asBefore?: boolean): AllNames => Object.assign([...new Set(names)], asBefore ? { asBefore } : {});
const everyName = (names: PlanNames) => allNames([...names.hero, ...names.people, ...names.things], names.asBefore);

const ARTICLE = /^(the|a|an)\s+/i;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * True when the text names this subject. A character's name goes through mentions(); a thing named
 * by a description ("the small grey bird", "the water bag") is matched by the whole phrase or its last
 * word ("bird", "bag"), never by an adjective that would match half the book ("small", "grey").
 */
export function refersTo(text: string, subject: string, all: AllNames = []): boolean {
  const name = subject.trim();
  if (!ARTICLE.test(name)) return mentions(text, name, all);
  const bare = name.replace(ARTICLE, "").toLowerCase();
  // "the snails on the wall" are snails: naming the wall does not name them.
  const coreOf = (x: string) => x.trim().replace(ARTICLE, "").toLowerCase().split(/\s+(?:on|in|of|at|by|under|beside|behind|with|from|between)\s+/)[0].split(/\s+/);
  const core = all.asBefore ? bare.split(/\s+/) : coreOf(name);
  const head = core[core.length - 1] ?? bare;
  const hay = text.toLowerCase();
  const word = (w: string) => new RegExp(`(^|[^\\p{L}])${escapeRe(w)}(s|es)?($|[^\\p{L}])`, "u").test(hay);
  if (word(bare)) return true;
  if (head.length < 3 || !word(head)) return false;
  if (all.asBefore) return true;
  // Two things that share their last word ("the windowsill row", "the treasure row") need one more word of their own.
  const twins = all.filter((x) => ARTICLE.test(x.trim()) && x.trim().toLowerCase() !== name.toLowerCase()).map(coreOf).filter((x) => x[x.length - 1] === head);
  const own = core.slice(0, -1).filter((w) => w.length >= 3 && !twins.some((x) => x.includes(w)));
  return !twins.length || !own.length || own.some(word);
}

/** True when two names are the same character or thing ("Dad" and "Dad", "the round rock" and "round rock"). */
function sameName(a: string, b: string, all: AllNames) {
  return refersTo(a, b, all) || refersTo(b, a, all);
}

/* ------------------------------------------------------------------ choices */

const CHOICE_WORD = /\b(maybe|perhaps|possibly|either)\b/i;
const NEGATION = /\b(no|not|never|without|nor|neither)\b/i;

/** Where a phrase first offers a choice ("in the carrier or beside", "maybe walking", "bike/scooter"), or null. */
function choiceAt(text: string): { at: number; len: number } | null {
  const found: Array<{ at: number; len: number }> = [];
  const word = CHOICE_WORD.exec(text);
  if (word) found.push({ at: word.index, len: word[0].length });
  const slash = text.indexOf("/");
  if (slash >= 0) found.push({ at: slash, len: 1 });
  for (const m of text.matchAll(/\bor\b/gi)) {
    const at = m.index ?? 0;
    // "no hat or glasses", "never on the bank or the flowers": a list of what is not there, not a choice.
    const clauseStart = Math.max(text.lastIndexOf(",", at), text.lastIndexOf(";", at), text.lastIndexOf(".", at), text.lastIndexOf(":", at), text.lastIndexOf("(", at)) + 1;
    if (NEGATION.test(text.slice(clauseStart, at))) continue;
    found.push({ at, len: m[0].length });
    break;
  }
  return found.length ? found.reduce((a, b) => (b.at < a.at ? b : a)) : null;
}

/** True when a phrase offers a choice instead of deciding. */
export function offersChoice(text: string): boolean {
  return choiceAt(text) != null;
}

/** A phrase cut to its first option: "in the carrier or beside" becomes "in the carrier", "maybe walking" becomes "walking". */
export function firstOption(text: string): string {
  let t = text.trim();
  for (let guard = 0; guard < 6; guard++) {
    const c = choiceAt(t);
    if (!c) break;
    const before = t.slice(0, c.at).replace(/[\s,;:(-]+$/, "").replace(/\s+(and|but|then)$/i, "").trim();
    t = before || t.slice(c.at + c.len).replace(/^[\s,;:)-]+/, "").trim();
  }
  return t;
}

/* ------------------------------------------------------------------ cleaning */

const noEndDot = (s: string) => s.trim().replace(/[.\s]+$/, "");
const AWAY = "away";

/** The step in force on page p (the last one on or before it), or null before the first. Steps must be in page order. */
export function stepAt(track: Pick<StateTrack, "steps">, p: number): StateStep | null {
  let found: StateStep | null = null;
  for (const s of track.steps) {
    if (s.page > p) break;
    found = s;
  }
  return found;
}

/** Steps in page order, one per page (the later of two on the same page wins). */
function onePerPage(steps: StateStep[]): StateStep[] {
  const byPage = new Map<number, StateStep>();
  for (const s of steps) byPage.set(s.page, s);
  return [...byPage.values()].sort((a, b) => a.page - b.page);
}

/**
 * Cleans the art director's plan (idempotent): spot ids become lowercase-with-dashes and unique (and
 * different from every place id); a where step's spot becomes its spot id or place id, "away" or ""
 * (an unknown one becomes ""); other aspects get no spot or facing; steps outside 1..n go and each
 * page keeps one step; a value that offers a choice keeps its first option (scene text is never
 * changed); the sky is "the sky" with one track; subjects nobody can draw are dropped; tracks for
 * the same subject and aspect are merged. A step is never dropped for its because. Logs every cut.
 */
export function normalizeStates(set: SetSheet, n: number, manuscript: Array<{ pageNumber: number; text: string }>, names: PlanNames): SetSheet {
  const raw = set.states ?? [];
  if (raw.length > MAX_STATE_TRACKS) log.warn(`The continuity plan has ${raw.length} tracks; only ${MAX_STATE_TRACKS} are kept`, { tracks: raw.length });
  const placeBySlug = new Map(set.places.map((p) => [placeId(p.id), p.id]));
  const taken = new Set<string>([...set.places.map((p) => p.id), AWAY]);
  const spotBySlug = new Map<string, string>();
  const places = set.places.map((pl) => ({
    ...pl,
    spots: (pl.spots ?? []).map((sp) => {
      const base = placeId(sp.id) || placeId(sp.at) || "spot";
      let id = base;
      for (let i = 2; taken.has(id); i++) id = `${base.slice(0, 36)}-${i}`;
      taken.add(id);
      const rawSlug = placeId(sp.id);
      if (rawSlug && !spotBySlug.has(rawSlug)) spotBySlug.set(rawSlug, id);
      if (!spotBySlug.has(id)) spotBySlug.set(id, id);
      return { ...sp, id };
    }),
  }));
  const spotOf = (rawSpot: string) => {
    const t = rawSpot.trim();
    if (!t) return "";
    if (t.toLowerCase() === AWAY) return AWAY;
    const slug = placeId(t);
    return placeBySlug.get(slug) ?? spotBySlug.get(slug) ?? "";
  };
  const all = everyName(names);
  const manuscriptText = manuscript.map((p) => p.text).join(" ");
  const known = (subject: string) => subject === "the sky" || all.some((nm) => sameName(subject, nm, all)) || refersTo(manuscriptText, subject, allNames([], names.asBefore));

  const merged = new Map<string, StateTrack & { steps: StateStep[] }>();
  let skySeen = false;
  for (const t of raw) {
    const sky = t.aspect === "sky";
    if (sky && skySeen) continue;
    if (sky) skySeen = true;
    const subject = sky ? "the sky" : noEndDot(t.subject);
    if (!subject || !known(subject)) continue;
    const steps = t.steps
      .filter((s) => Number.isInteger(s.page) && s.page >= 1 && s.page <= n)
      .map((s): StateStep => {
        const value = noEndDot(firstOption(s.value ?? ""));
        return t.aspect === "where" ? { ...s, spot: spotOf(s.spot ?? ""), facing: s.facing ?? "", value, because: s.because ?? "" } : { ...s, spot: "", facing: "", value, because: s.because ?? "" };
      });
    const key = `${subject.toLowerCase()}|${t.aspect}`;
    const prev = merged.get(key);
    // The later track wins on a page both give a step for.
    merged.set(key, { subject: prev?.subject ?? subject, aspect: t.aspect, steps: onePerPage([...(prev?.steps ?? []), ...steps]) });
  }
  const states: StateTrack[] = [];
  for (const t of merged.values()) {
    if (!t.steps.length) continue;
    if (t.steps.length > MAX_STATE_STEPS) log.warn(`The continuity plan's ${t.aspect} track for ${t.subject} has ${t.steps.length} steps; only ${MAX_STATE_STEPS} are kept`, { subject: t.subject, steps: t.steps.length });
    states.push({ ...t, steps: t.steps.slice(0, MAX_STATE_STEPS) });
  }
  if (states.length > MAX_STATE_TRACKS) log.warn(`The cleaned continuity plan still has ${states.length} tracks; only ${MAX_STATE_TRACKS} are kept`, { tracks: states.length });
  return { ...set, places, states: states.slice(0, MAX_STATE_TRACKS) };
}

/* ------------------------------------------------------------------ problems worth a retry */

const wordsOf = (s: string) => new Set((s.toLowerCase().match(/[\p{L}']+/gu) ?? []).map((w) => w.replace(/'s$/, "")).filter((w) => w.length >= 3));
const quote = (s: string) => (s.length > 90 ? `${s.slice(0, 87)}...` : s);

/**
 * Plan problems only the art director can settle, for the art direction's one extra try (shared
 * with setProblems, at most 8 here): a value or scene text that offers a choice, a where step naming
 * an unknown spot, a character listed on two or more pages of a place with spots but with no where
 * track, someone listed on a page their where says they are not in, and a change whose because shares
 * no word with that page. Everything else is settled in code (normalizeStates, planPages).
 */
export function stateProblems(
  set: SetSheet | undefined,
  pages: Array<{ pageNumber: number; scene: Scene }>,
  manuscript: Array<{ pageNumber: number; text: string }>,
  names: PlanNames,
  /** Pages whose picture is painted already: their scenes can't change, only where the plan puts them. */
  kept: ReadonlySet<number> = new Set(),
): string[] {
  if (!set) return [];
  const out: string[] = [];
  const all = allNames([...everyName(names), ...set.states.map((t) => t.subject)], names.asBefore);
  const tracks = set.states.map((t) => ({ ...t, steps: [...t.steps].sort((a, b) => a.page - b.page) }));
  const words = new Map(manuscript.map((p) => [p.pageNumber, p.text]));

  // 1. Choices.
  for (const t of tracks) for (const s of t.steps) if (offersChoice(s.value)) out.push(`Page ${s.page}: "${quote(`${t.subject} ${s.value}`)}" offers a choice: pick one.`);
  for (const pg of pages) {
    if (kept.has(pg.pageNumber)) continue;
    for (const text of [pg.scene.action, ...(pg.scene.mustShow ?? [])]) if (offersChoice(text)) out.push(`Page ${pg.pageNumber}: "${quote(text)}" offers a choice: pick one.`);
  }

  // 2. Unknown spots.
  const placeSlugs = new Map(set.places.map((p) => [placeId(p.id), p]));
  const spotSlugs = new Map(set.places.flatMap((p) => (p.spots ?? []).map((s) => [placeId(s.id), p] as const)));
  const ids = [...set.places.flatMap((p) => [p.id, ...(p.spots ?? []).map((s) => s.id)])].join(", ") || "none";
  const placeOfSpot = (spot: string): SetPlace | undefined => {
    const slug = placeId(spot);
    return placeSlugs.get(slug) ?? spotSlugs.get(slug);
  };
  for (const t of tracks) {
    if (t.aspect !== "where") continue;
    for (const s of t.steps) {
      const spot = s.spot.trim();
      if (spot && spot.toLowerCase() !== AWAY && !placeOfSpot(spot)) out.push(`${t.subject}'s where on page ${s.page} names "${quote(spot)}", which is not one of your spot or place ids (${ids}).`);
    }
  }

  // 3. A character who moves through a place with spots but has no where track. Someone carried goes
  // with their carrier ("rides in the back carrier on Dad's back"), so they need none of their own.
  const whereTracks = tracks.filter((t) => t.aspect === "where");
  const carried = (person: string) =>
    tracks.some((t) => t.aspect === "moves" && sameName(t.subject, person, all) && t.steps.some((s) => whereTracks.some((w) => !sameName(w.subject, person, all) && refersTo(s.value, w.subject, all))));
  const people: string[] = [];
  // The crowd (a grandparent's grandkids) is placed by each page's scene: no where, seat or vanishing rules for them.
  const crowd = names.crowd ?? [];
  for (const nm of [...names.hero, ...names.people]) if (!people.some((p) => sameName(p, nm, all)) && !crowd.some((c) => sameName(c, nm, all))) people.push(nm);
  for (const person of people) {
    if (whereTracks.some((t) => sameName(t.subject, person, all)) || carried(person)) continue;
    const count = new Map<string, number>();
    for (const pg of pages) {
      const place = placeSlugs.get(placeId(pg.scene.place ?? ""));
      if (!place?.spots?.length || !refersTo(pg.scene.characters.join(" "), person, all)) continue;
      count.set(place.name, (count.get(place.name) ?? 0) + 1);
    }
    const busiest = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
    if (busiest && busiest[1] >= 2) {
      out.push(`${person} is on ${busiest[1]} pages in ${busiest[0]} but has no where: give their spot and facing on each page where they move.`);
      continue;
    }
    // A shared place nobody moves through (a porch table, a kitchen): people who sit or stand there on
    // two or more pages need a seat, or each picture puts them somewhere new.
    const shared = new Map<string, number>();
    for (const pg of pages) {
      const place = placeSlugs.get(placeId(pg.scene.place ?? ""));
      if (!place || place.spots?.length || !refersTo(pg.scene.characters.join(" "), person, all)) continue;
      const others = people.filter((o) => !sameName(o, person, all) && refersTo(pg.scene.characters.join(" "), o, all));
      if (others.length) shared.set(place.name, (shared.get(place.name) ?? 0) + 1);
    }
    const sharedMost = [...shared.entries()].sort((a, b) => b[1] - a[1])[0];
    if (sharedMost && sharedMost[1] >= 2)
      out.push(`${person} is with others in ${sharedMost[0]} on ${sharedMost[1]} pages but has no where: give ${sharedMost[0]} spots for its seats (for example "left chair at the table", "top step") and give ${person} a where at their seat, so they keep it on every page.`);
  }

  // 3b. Nobody vanishes: someone in a picture is still there on the next page in the same place, unless
  // a where step sends them away or the words make them leave. A thought ("games are no fun alone") is not leaving.
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  for (let i = 1; i < sorted.length; i++) {
    const before = sorted[i - 1];
    const now = sorted[i];
    const place = placeId(now.scene.place ?? "");
    if (!place || placeId(before.scene.place ?? "") !== place || now.pageNumber !== before.pageNumber + 1) continue;
    const thenChars = before.scene.characters.join(" ");
    const nowChars = now.scene.characters.join(" ");
    const gone = people.filter((person) => {
      if (!refersTo(thenChars, person, all) || refersTo(nowChars, person, all)) return false;
      // A where step on this page (away, or somewhere else) says they left; so does being carried by someone who left.
      const w = whereTracks.find((t) => sameName(t.subject, person, all));
      const step = w && stepAt(w, now.pageNumber);
      // Painted already: with no where in force, nothing in the plan says they are there.
      if (kept.has(now.pageNumber) && !step) return false;
      if (step && step.page === now.pageNumber) return false;
      if (step && (step.spot.trim().toLowerCase() === AWAY || placeOfSpot(step.spot)?.id !== placeSlugs.get(place)?.id)) return false;
      return !carried(person);
    });
    if (gone.length) {
      const who = gone.length === 1 ? gone[0] : `${gone.slice(0, -1).join(", ")} and ${gone[gone.length - 1]}`;
      if (kept.has(now.pageNumber)) {
        out.push(`Page ${now.pageNumber} is painted already without ${who}, but their where still puts them there: give a where step on page ${now.pageNumber} with the spot "away", or the spot they went to.`);
        continue;
      }
      out.push(`Page ${now.pageNumber} happens in the same place as page ${before.pageNumber} but leaves out ${who}, and no where step sends them away: list them in characters, or give a where "away" step on the page whose words make them leave (a thought or feeling is not leaving).`);
    }
  }

  // 4. Presence conflicts.
  for (const pg of pages) {
    const chars = pg.scene.characters.join(" ");
    const here = placeSlugs.get(placeId(pg.scene.place ?? ""));
    for (const t of whereTracks) {
      const s = stepAt(t, pg.pageNumber);
      if (!s || !refersTo(chars, t.subject, all)) continue;
      if (s.spot.trim().toLowerCase() === AWAY) {
        out.push(`Page ${pg.pageNumber} lists ${t.subject} in characters, but their where says "away" from page ${s.page}.`);
        continue;
      }
      const there = placeOfSpot(s.spot);
      if (here && there && here.id !== there.id) out.push(`Page ${pg.pageNumber} happens in ${here.name} and lists ${t.subject}, but their where puts them in ${there.name} from page ${s.page}: give their where on the page they move.`);
    }
  }

  // 5. A change whose cause is not on its page.
  for (const t of tracks) {
    t.steps.slice(1).forEach((s) => {
      const page = wordsOf(words.get(s.page) ?? "");
      if (![...wordsOf(s.because)].some((w) => page.has(w))) out.push(`${t.subject}'s ${t.aspect} changes on page ${s.page}, but its because ("${quote(s.because)}") shares no words with page ${s.page}: put each change on the page whose words cause it.`);
    });
  }
  return [...new Set(out)].slice(0, 8);
}

/* ------------------------------------------------------------------ working out the pages */

type Resolved = { place: SetPlace; index?: number; at?: string };
type Presence = { how: "place" | "listed" | "carried" | "sky"; where: boolean } | "away";
interface Subject {
  key: string;
  name: string;
  sky: boolean;
  hero: boolean;
  person: boolean;
  tracks: Partial<Record<StateAspect, StateTrack>>;
}
interface PlanContext {
  set: SetSheet;
  all: AllNames;
  subjects: Subject[];
  resolve: (spot: string) => Resolved | null;
}

function planContext(set: SetSheet, names: PlanNames): PlanContext {
  const all = allNames([...everyName(names), ...set.states.map((t) => t.subject)], names.asBefore);
  const subjects = new Map<string, Subject>();
  for (const t of set.states) {
    const sky = t.aspect === "sky";
    const name = sky ? "the sky" : t.subject;
    const key = name.toLowerCase();
    const s = subjects.get(key) ?? {
      key,
      name,
      sky,
      hero: !sky && names.hero.some((h) => sameName(name, h, all)),
      person: !sky && [...names.hero, ...names.people].some((h) => sameName(name, h, all)),
      tracks: {},
    };
    if (!s.tracks[t.aspect]) s.tracks[t.aspect] = { ...t, steps: [...t.steps].sort((a, b) => a.page - b.page) };
    subjects.set(key, s);
  }
  const spots = new Map<string, Resolved>();
  const places = new Map<string, SetPlace>();
  for (const pl of set.places) {
    places.set(pl.id, pl);
    (pl.spots ?? []).forEach((sp, index) => spots.set(sp.id, { place: pl, index, at: sp.at }));
  }
  return {
    set,
    all,
    subjects: [...subjects.values()],
    resolve: (spot) => {
      if (!spot || spot === AWAY) return null;
      return spots.get(spot) ?? (places.has(spot) ? { place: places.get(spot)! } : null);
    },
  };
}

const capFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const present = (p: Presence | undefined): p is Exclude<Presence, "away"> => !!p && p !== "away";

/** A where that says in words what "away" is for ("inside at the window, out of this picture"). */
const OUT_OF_IT = /\b(?:out of|outside|not in) (?:this|the) picture$/i;

/** Who is in the picture on one page, and whether their where part applies there. */
function presenceOn(c: PlanContext, p: number, scene: Scene): Map<string, Presence> {
  const res = new Map<string, Presence>();
  const chars = scene.characters.join(" ");
  const named = [scene.action, ...(scene.mustShow ?? [])].join(" ");
  const placeHere = scene.place ?? "";
  for (const s of c.subjects) {
    if (s.sky) {
      if (s.tracks.sky) res.set(s.key, { how: "sky", where: false });
      continue;
    }
    const listed = refersTo(chars, s.name, c.all);
    const w = s.tracks.where ? stepAt(s.tracks.where, p) : null;
    if (w && (w.spot === AWAY || (!c.all.asBefore && !w.spot && OUT_OF_IT.test(noEndDot(w.value))))) {
      res.set(s.key, "away");
      continue;
    }
    const r = w ? c.resolve(w.spot) : null;
    if (r) {
      if (r.place.id === placeHere) res.set(s.key, { how: "place", where: true });
      // A forgotten step must not drop a character the scene lists: they are here, with no where part.
      else if (listed) res.set(s.key, { how: "listed", where: false });
      continue;
    }
    // No where yet, or somewhere seen once ("" said in value): here when the scene names them, or
    // when this very page's where step puts them here. A seen-once where never applies in a set place.
    if (listed || refersTo(named, s.name, c.all) || (w && w.page === p)) res.set(s.key, { how: "listed", where: !!w && !placeHere });
  }
  // The carried one goes with the carrier (only the "moves" value counts, never a where's company).
  for (let changed = true; changed; ) {
    changed = false;
    for (const s of c.subjects) {
      if (res.has(s.key) || s.sky) continue;
      const m = s.tracks.moves ? stepAt(s.tracks.moves, p) : null;
      if (!m?.value) continue;
      const carrier = c.subjects.find((o) => o.key !== s.key && !o.sky && present(res.get(o.key)) && refersTo(m.value, o.name, c.all));
      if (!carrier) continue;
      const w = s.tracks.where ? stepAt(s.tracks.where, p) : null;
      const r = w ? c.resolve(w.spot) : null;
      res.set(s.key, { how: "carried", where: !!w && (r ? r.place.id === placeHere : !placeHere) });
      changed = true;
    }
  }
  return res;
}

/**
 * A where step in words: the spot's place in the picture (or the place's name), its value, and the
 * facing. A place reads "at" outdoors and "in" indoors ("at the end of the lane", "at the Lookout", "in
 * the kitchen"): "in the low stone wall at home" would put someone inside the wall.
 */
function whereText(c: PlanContext, w: StateStep): string {
  const r = c.resolve(w.spot);
  const base = r ? (r.at ?? `${r.place.indoor ? "in" : "at"} ${r.place.name}`) : "";
  const text = [base, w.value].filter(Boolean).join(", ");
  return w.facing ? (text ? `${text}, facing ${w.facing}` : `facing ${w.facing}`) : text;
}

/** What stays true of a body until something undoes it. A mood, a look or a yawn does not. */
const LASTING = /\b(wet|dry|damp|soaked|dripping|mud|muddy|dirty|dusty|sandy|snowy|sticky|messy|clean|flour\w*|paint\w*|tiny|huge|giant|shrunk\w*|grown|taller|smaller|bigger|bandage\w*|plaster|hurt|lost|missing|invisible|glowing)\b/i;
const PUT_DOWN = /^(?:setting|putting|laying|placing)\b.*\bdown$/i;
/** Ways of being somewhere, which last. Any other "-ing" that opens a clause is something done once. */
const POSTURE = /^(standing|sitting|seated|lying|kneeling|crouching|perching|hanging(?! up\b)|leaning back|riding|walking|waiting|resting)\b/i;
const PASSING = /^(\p{L}+ing)\b|\b(asleep|awake|eyes|smil\w+)\b|^(one|both|two|a|his|her|their)?\s*(hand|hands|arm|arms|nose|head|paw|paws)\b/iu;

/**
 * A value on a page after the one it was written for. What somebody did only then ("nosing her pockets", "asleep
 * with eyes closed", "carrying the baby past the hooks") is left out: told again on the next page, it was painted
 * there too, against that page's words. Where they are, what they hold and how things stand goes on.
 */
export function carriedOn(aspect: StateAspect, value: string, person: boolean): string {
  if (!person || (aspect !== "state" && aspect !== "where" && aspect !== "holds")) return value;
  const clauses = noEndDot(value).split(/\s*[,;]\s*/);
  if (aspect === "state") return clauses.filter((x) => LASTING.test(x)).join(", ");
  // Put down on that page: on the next the hands are empty.
  if (aspect === "holds" && clauses.slice(1).some((x) => PUT_DOWN.test(x))) return "nothing";
  return clauses.filter((x, i) => (aspect === "holds" && i === 0) || POSTURE.test(x) || !PASSING.test(x)).join(", ");
}

const PART_ORDER: StateAspect[] = ["moves", "holds", "wears", "state", "count"];

/** The subjects in line order: the hero, then the scene's characters in order, then the rest in track order, the sky last. */
function inLineOrder(c: PlanContext, characters: string[]): Subject[] {
  const out: Subject[] = [];
  const add = (s: Subject | undefined) => s && !out.includes(s) && out.push(s);
  for (const s of c.subjects) if (s.hero) add(s);
  for (const entry of characters) add(c.subjects.find((s) => !s.sky && refersTo(entry, s.name, c.all)));
  for (const s of c.subjects) if (!s.sky) add(s);
  for (const s of c.subjects) if (s.sky) add(s);
  return out;
}

/** What a page's plan says someone wears, exactly as their wears track has it, or "" when it doesn't say. */
export function wearsIn(set: SetSheet, plan: PagePlan | undefined, subject: string): string {
  const line = plan?.lines.find((l) => l.startsWith(`${capFirst(subject)}: `));
  if (!line) return "";
  const values = set.states.filter((t) => t.aspect === "wears" && t.subject === subject).flatMap((t) => t.steps.map((s) => noEndDot(s.value)));
  // One may start with the whole of another ("... sheet" and "... sheet plus a coat"): the longest is the one said.
  return values.filter((v) => v && line.includes(v)).sort((a, b) => b.length - a.length)[0] ?? "";
}

/** The plan's sky on page p ("" when the plan has none): the set picture is drawn in the light of its place's first page. */
export function skyOn(set: SetSheet, p: number): string {
  const t = set.states.find((x) => x.aspect === "sky");
  if (!t?.steps.length) return "";
  const steps = [...t.steps].sort((a, b) => a.page - b.page);
  return noEndDot((stepAt({ steps }, p) ?? steps[0]).value);
}

/** The sky's value on page p: before its first step, the first step (the light the book starts in). */
function skyAt(s: Subject, p: number): string {
  const t = s.tracks.sky;
  return t ? noEndDot((stepAt(t, p) ?? t.steps[0])?.value ?? "") : "";
}

const BESIDE = /\s*\b(?:(?:just|right|close)\s+)?(?:left of|right of|beside|next to|behind|in front of|near|between)\s+/iu;

/**
 * A where of an earlier page, without "just left of Nia" once Nia has gone somewhere else (or isn't here). Told again
 * then, it put a toadstool beside her on the other side of the meadow.
 */
function besideThoseStillThere(c: PlanContext, self: Subject, value: string, from: number, p: number, here: Map<string, Presence>): string {
  const spotOn = (o: Subject, n: number) => (o.tracks.where ? stepAt(o.tracks.where, n)?.spot : undefined) ?? "";
  // With no spot to tell by, a step of their own since then that no longer names the one they sat beside.
  const apart = (o: Subject, n: number, to: number) => {
    const then = o.tracks.where && stepAt(o.tracks.where, n);
    const now = o.tracks.where && stepAt(o.tracks.where, to);
    return !!then && !!now && then.page !== now.page && !now.spot && !refersTo(now.value, self.name, c.all);
  };
  return value
    .split(/\s*,\s*/)
    .map((clause) => {
      const at = BESIDE.exec(clause);
      if (!at) return clause;
      const named = c.subjects.filter((o) => o !== self && o.person && refersTo(clause.slice(at.index + at[0].length), o.name, c.all));
      const went = (o: Subject) => !present(here.get(o.key)) || (spotOn(o, from) !== spotOn(o, p) && spotOn(o, p) !== spotOn(self, p)) || apart(o, from, p);
      const moved = named.some(went);
      return moved ? clause.slice(0, at.index).trim() : clause;
    })
    .filter(Boolean)
    .join(", ");
}

function pagePlan(c: PlanContext, page: { pageNumber: number; text?: string; scene: Scene }, here: Map<string, Presence>, before: Map<string, Presence> | null): PagePlan {
  const p = page.pageNumber;
  const lines: string[] = [];
  const order = inLineOrder(c, page.scene.characters);
  for (const s of order) {
    const pres = here.get(s.key);
    if (!present(pres)) continue;
    if (s.sky) {
      const v = skyAt(s, p);
      if (v) lines.push(`The sky and light: ${v}.`);
      continue;
    }
    const parts: string[] = [];
    const w = s.tracks.where ? stepAt(s.tracks.where, p) : null;
    if (pres.where && w) {
      const t = whereText(c, w.page < p && !c.all.asBefore ? { ...w, value: besideThoseStillThere(c, s, carriedOn("where", w.value, s.person), w.page, p, here) } : w);
      if (t) parts.push(t);
    }
    for (const a of PART_ORDER) {
      const st = s.tracks[a] ? stepAt(s.tracks[a]!, p) : null;
      const v = st && (st.page < p && !c.all.asBefore ? carriedOn(a, st.value, s.person) : st.value);
      if (v) parts.push(noEndDot(v));
    }
    if (parts.length) lines.push(`${capFirst(s.name)}: ${parts.join("; ")}.`);
  }
  const named = [page.scene.action, ...(page.scene.mustShow ?? []), ...page.scene.characters, page.text ?? ""].join(" ");
  const away = c.subjects
    .filter((s) => here.get(s.key) === "away" && (present(before?.get(s.key)) || refersTo(named, s.name, c.all)))
    .map((s) => {
      const v = s.tracks.where ? stepAt(s.tracks.where, p)?.value : "";
      return v ? `${s.name} (${v})` : s.name;
    });
  const changed: string[] = [];
  if (p > 1) {
    for (const s of order) {
      const nowHere = present(here.get(s.key));
      const wasHere = present(before?.get(s.key));
      if (!nowHere && !wasHere) continue;
      for (const a of STATE_ASPECTS) {
        const t = s.tracks[a];
        const step = t?.steps.find((x) => x.page === p);
        if (!t || !step) continue;
        const prev = stepAt(t, p - 1);
        const line = changeLine(c, s, a, step, prev, nowHere);
        if (line) changed.push(line);
      }
    }
  }
  return { lines: lines.slice(0, 16), away: away.slice(0, 6), changed: changed.slice(0, 8) };
}

/** One "since the page before" line for a step on this page. */
function changeLine(c: PlanContext, s: Subject, aspect: StateAspect, step: StateStep, prev: StateStep | null, nowHere: boolean): string {
  const Name = capFirst(s.name);
  if (aspect === "sky") {
    const before = prev ? noEndDot(prev.value) : "";
    return before && before !== noEndDot(step.value) ? `The sky and light now: ${noEndDot(step.value)} (before: ${before}).` : "";
  }
  if (!prev) {
    if (!nowHere) return "";
    const v = aspect === "where" ? whereText(c, step) : noEndDot(step.value);
    return v ? `New on this page: ${Name}, ${v}.` : `New on this page: ${Name}.`;
  }
  if (aspect !== "where") {
    const now = noEndDot(step.value);
    const was = noEndDot(prev.value);
    return now && now !== was ? `${Name} now ${now} (before: ${was || "nothing said"}).` : "";
  }
  if (step.spot === AWAY) return prev.spot === AWAY ? "" : `${Name} has left the picture${step.value ? ` (${noEndDot(step.value)})` : ""}.`;
  const now = whereText(c, step);
  if (prev.spot === AWAY) return now ? `${Name} is now ${now} (on the page before: out of the picture).` : "";
  const a = c.resolve(prev.spot);
  const b = c.resolve(step.spot);
  if (a?.at && b?.at && a.place.id === b.place.id && a.index !== b.index) {
    const turned = step.facing && step.facing !== prev.facing ? `, and turned to face ${step.facing}` : "";
    return `${Name} moved ${b.index! > a.index! ? "right" : "left"}, from "${a.at}" to "${b.at}"${turned}.`;
  }
  if (prev.spot === step.spot && step.facing && step.facing !== prev.facing && noEndDot(prev.value) === noEndDot(step.value)) return `${Name} turned to face ${step.facing}.`;
  const was = whereText(c, prev);
  return now && now !== was ? `${Name} is now ${now} (on the page before: ${was || "somewhere else"}).` : "";
}

/** The scene's characters made to agree with the plan: everyone present added by name (place-present first, at most 6), anyone away removed. */
function syncCharacters(c: PlanContext, characters: string[], here: Map<string, Presence>): string[] {
  const awayNames = c.subjects.filter((s) => here.get(s.key) === "away").map((s) => s.name);
  const out = characters.filter((entry) => !awayNames.some((nm) => refersTo(entry, nm, c.all)));
  const missing = c.subjects.filter((s) => s.person && present(here.get(s.key)) && !out.some((entry) => refersTo(entry, s.name, c.all)));
  const rank = (s: Subject) => (here.get(s.key) as Exclude<Presence, "away">).how === "place" ? 0 : 1;
  for (const s of [...missing].sort((a, b) => rank(a) - rank(b))) {
    if (out.length >= 6) break;
    out.push(s.name);
  }
  return out;
}

/** The cover's plan: for subjects the cover names, how they get about, what they hold and wear on most story pages. */
function coverPlanOf(c: PlanContext, cover: Scene, pageNumbers: number[]): PagePlan {
  const named = [cover.action, ...cover.characters, ...(cover.mustShow ?? [])].join(" ");
  const lines: string[] = [];
  for (const s of inLineOrder(c, cover.characters)) {
    if (s.sky || !refersTo(named, s.name, c.all)) continue;
    const parts: string[] = [];
    for (const a of ["moves", "holds", "wears"] as const) {
      const t = s.tracks[a];
      if (!t) continue;
      const tally = new Map<string, { count: number; first: number }>();
      for (const p of pageNumbers) {
        const v = noEndDot(stepAt(t, p)?.value ?? "");
        if (!v) continue;
        const cur = tally.get(v) ?? { count: 0, first: p };
        tally.set(v, { count: cur.count + 1, first: cur.first });
      }
      const best = [...tally.entries()].sort((x, y) => y[1].count - x[1].count || x[1].first - y[1].first)[0];
      if (best) parts.push(best[0]);
    }
    if (parts.length) lines.push(`${capFirst(s.name)}: ${parts.join("; ")}.`);
  }
  return { lines: lines.slice(0, 16), away: [], changed: [] };
}

/** The cover's plan on its own (applyPlans writes it to coverScene.plan). */
export function coverPlan(set: SetSheet, cover: Scene, pageNumbers: number[], names: PlanNames): PagePlan {
  return coverPlanOf(planContext(set, names), cover, pageNumbers);
}

/**
 * Works out every page's plan from a cleaned set: its lines (one per subject in the picture), who
 * is not in it, and what changed since the page before. Each scene gets its plan, and its characters
 * gain everyone the plan puts in the picture (so their sheet is attached) and lose anyone away.
 * The cover gets how people get about, what they hold and what they wear.
 */
export function planPages<P extends { pageNumber: number; text?: string; scene: Scene }>(set: SetSheet, pages: P[], coverScene: Scene, names: PlanNames): { pages: P[]; coverScene: Scene } {
  if (!set.states.length) return { pages, coverScene };
  const c = planContext(set, names);
  const byNumber = new Map(pages.map((pg) => [pg.pageNumber, pg]));
  const cache = new Map<number, Map<string, Presence>>();
  const presence = (p: number) => {
    if (!cache.has(p)) {
      const pg = byNumber.get(p);
      cache.set(p, pg ? presenceOn(c, p, pg.scene) : new Map());
    }
    return cache.get(p)!;
  };
  const out = pages.map((pg) => {
    const here = presence(pg.pageNumber);
    const before = pg.pageNumber > 1 ? presence(pg.pageNumber - 1) : null;
    const plan = pagePlan(c, pg, here, before);
    return { ...pg, scene: { ...pg.scene, characters: syncCharacters(c, pg.scene.characters, here), plan } };
  });
  return { pages: out, coverScene: { ...coverScene, plan: coverPlanOf(c, coverScene, pages.map((pg) => pg.pageNumber)) } };
}

/**
 * Cleans the plan and freezes each page's lines into its scene (normalizeStates, then planPages).
 * Called where the plans are saved, for every story provider. A set without states is returned as
 * cleaned, with no plans: those books are drawn as before.
 */
/**
 * A grandparent's book: every grandkid the family added is drawn on at least one page. A grandkid
 * the picture plans never list joins the last page (the thank-you ending, where everyone is together).
 */
export function withEveryGrandkid<A extends { pages: Array<{ pageNumber: number; scene: Scene }> }>(art: A, ctx: Pick<StoryContext, "child" | "cast">): A {
  if (!heroIsGrownUp(ctx.child) || !art.pages.length) return art;
  const listed = art.pages.flatMap((p) => p.scene?.characters ?? []);
  const missing = (ctx.cast ?? []).filter((m) => m.kind === "child" && !listed.some((c) => [m.nickname, m.name].some((n) => !!n && hasName(c, n))));
  if (!missing.length) return art;
  const last = art.pages.reduce((a, b) => (b.pageNumber > a.pageNumber ? b : a));
  log.info("Grandkids missing from the picture plans join the last page", { missing: missing.map((m) => m.nickname || m.name) });
  return {
    ...art,
    pages: art.pages.map((p) => (p === last ? { ...p, scene: { ...p.scene, characters: [...p.scene.characters, ...missing.map((m) => m.nickname || m.name)].slice(0, 16) } } : p)),
  };
}

export function applyPlans<A extends { pages: Array<{ pageNumber: number; scene: Scene }>; coverScene: Scene; set?: SetSheet }>(
  art: A,
  manuscript: Array<{ pageNumber: number; text: string }>,
  names: PlanNames,
): A {
  if (!art.set) return art;
  const set = normalizeStates(art.set, Math.max(manuscript.length, art.pages.length), manuscript, names);
  if (!set.states.length) return { ...art, set };
  const text = new Map(manuscript.map((p) => [p.pageNumber, p.text]));
  const planned = planPages(set, art.pages.map((p) => ({ ...p, text: text.get(p.pageNumber) ?? "" })), art.coverScene, names);
  return { ...art, set, pages: art.pages.map((p, i) => ({ ...p, scene: planned.pages[i].scene })), coverScene: planned.coverScene };
}

/**
 * A fresh key for the whole-book check (Book.outline.bookCheckKey), written whenever the plans are
 * saved: the check runs once per key (its job id is chk_<key>), so new plans get one fresh check.
 */
export function newBookCheckKey(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

/**
 * A page's scene for a picture, its plan kept only while the page's words are still the ones the
 * plans were made for (Book.outline.artText). A page whose words were edited or that moved gets no
 * plan: today's picture, with no plan lines that could fight its new words.
 */
export function freshScene(page: { scene: unknown; text: string; storyNumber: number | null }, book: Pick<Book, "outline">): Scene {
  const scene: Scene = SceneSchema.parse(page.scene);
  if (!scene.plan) return scene;
  const artText = (book.outline as { artText?: Record<string, string> } | null)?.artText;
  if (page.storyNumber != null && artText?.[String(page.storyNumber)] === page.text) return scene;
  const { plan: _stale, ...rest } = scene;
  void _stale;
  return rest;
}

/** The spots of a place, left to right, as the plan block and the checks say them ("" when it has none). */
export function spotOrderText(place: { name: string; spots?: string[] } | undefined): string {
  return place?.spots?.length ? `In ${place.name}, from left to right: ${place.spots.map(noEndDot).join("; ")}.` : "";
}
