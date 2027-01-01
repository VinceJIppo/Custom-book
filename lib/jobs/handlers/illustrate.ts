import type { Book, GenerationJob, Page, Prisma } from "@prisma/client";
import sharp from "sharp";
import { errorMessage, log } from "../../log";
import { db } from "../../db";
import { getConfig } from "../../config";
import {
  getImageProvider,
  getUpscaler,
  getVisionProvider,
} from "../../providers/registry";
import { getStorage, keys } from "../../storage";
import { outlineFor, storyContextFor } from "../../books/context";
import { completeGuide, guideFor, guideLines, withSpecies } from "../../books/appearance";
import {
  CharacterBibleSchema,
  SceneSchema,
  type CharacterBible,
  type Layout,
  type Scene,
  type TextZone,
} from "../../schemas/story";
import { COVER_TITLE_BAND, getTrim, illustrationTargetPx } from "../../print/geometry";
import {
  afterPaid,
  costOf,
  PermanentProviderError,
  sumUsage,
  type ImageData,
  type Usage,
} from "../../providers/types";
import { toReference } from "../../images/process";
import { isWrittenAbout } from "../../feedback/record";
import { deleteWithScreenCopy, storeScreenCopy } from "../../images/screen";
import { checkCeilingUsd, withCostCeiling } from "../../cost/ceiling";
import { VISION_CHECK_USD } from "../../cost/prices";
import { maybeFinalizeBook } from "./finalize";
import { loadImage } from "./characters";
import { pagesFromPreview } from "../../books/preview";
import { OPENING_PAGES } from "../../schemas/opening";
import { snapshotPage } from "../../books/pages";
import type { JobOutcome } from "../types";
import { VIGNETTE_STYLES, babyGrows, babyRides, type ArtStyle } from "../../schemas/theme";
import type { CastLineup, CastRef, EditCastRef, IllustrationRequest, SceneSet, StoryContextForArt } from "../../providers/image/types";
import type { PersonProblem } from "../../providers/vision/types";
import { buildLineup, MAX_LINEUP } from "../../images/lineup";
import type { WithUsage } from "../../providers/types";
import { hairLengthText, heroIsGrownUp, heroSpecies, isGrandparent, type CastMemberSnapshot } from "../../schemas/child";
import { keepText, plateOf, sceneSet, setCheckText, setOf } from "../../books/set";
import { blockedWaySketch } from "../../books/sketch";
import { queuePictures } from "../../books/pictures";
import { freshScene, skyOn, spotOrderText } from "../../books/state";
import { hasName, heroCallName } from "../../books/familyNames";
import { bookLooks } from "../../books/realLooks";
import { CONSISTENCY_THRESHOLD, STORY_MATCH_THRESHOLD } from "../../providers/anthropic/vision";

export function extFor(mime: string) {
  return mime === "image/svg+xml"
    ? "svg"
    : mime === "image/jpeg"
      ? "jpg"
      : mime === "image/webp"
        ? "webp"
        : "png";
}

interface CharacterRef {
  image: ImageData;
  bible: CharacterBible | null;
}

/** The book's approved character (reference image + bible), or null. */
export async function characterFor(book: Book): Promise<CharacterRef | null> {
  if (!book.characterSheetId) return null;
  const sheet = await db.characterSheet.findUnique({
    where: { id: book.characterSheetId },
  });
  if (!sheet || sheet.selectedIndex == null) return null;
  const key = (sheet.imageKeys as string[])[sheet.selectedIndex];
  if (!key) return null;
  const bible = sheet.bible
    ? CharacterBibleSchema.safeParse(sheet.bible)
    : null;
  return {
    image: await toReference(await loadImage(key)),
    bible: bible?.success ? bible.data : null,
  };
}

/** True when the scene's characters list the hero (by what the book calls them, or their first name). */
export function heroInPicture(ctx: Pick<ReturnType<typeof storyContextFor>, "child">, scene: Pick<Scene, "characters">, heroName: string): boolean {
  // Whole words only: "Ian" is never in "Brian", and a grandparent's "Gran" is never "Grandpa Joe" or "a woman".
  return scene.characters.some((c) => hasName(c, heroName) || hasName(c, ctx.child.firstName));
}

/**
 * The real people from the cast a picture of this scene shows, most wanted first: named in the request
 * (a parent's note or a check's fix), in the page's words, in the scene's action, or only listed among
 * its characters (or in a group like "all the grandkids"). castRefsFor gives the first 3 their sheets.
 * Pure: it draws nothing and loads nothing.
 */
export function castInScene(
  ctx: Pick<ReturnType<typeof storyContextFor>, "cast" | "child">,
  scene: Pick<Scene, "action" | "mustShow" | "characters">,
  heroName: string,
  extra: { words?: string; asked?: string; page?: number } = {},
): Array<{ m: CastMemberSnapshot; rank: number; order: number }> {
  const people = ctx.cast ?? [];
  // A grandparent's book: the other grandparents star too, and the grandkids are many.
  const grand = heroIsGrownUp(ctx.child);
  const coStar = (m: (typeof people)[number]) => grand && m.kind === "grownup" && isGrandparent(m);
  const lower = (...xs: Array<string | undefined>) => xs.filter(Boolean).join(" ").toLowerCase();
  const inScene = lower(scene.action, ...(scene.mustShow ?? []));
  const listed = lower(...scene.characters);
  const words = lower(extra.words);
  // The parent's note or a check's fix ("add the dog") names people the picture must now show.
  const asked = lower(extra.asked);
  const found: Array<{ m: (typeof people)[number]; rank: number; order: number }> = [];
  // "All the grandkids", "the whole family" or "everyone" in the scene's characters names every grandkid
  // (and, for the whole family or everyone, every grown-up too). Only the characters list counts: an
  // action that mentions the grandkids ("packs the grandkids' lunches") never puts them in the picture.
  const groupOf = (text: string) => (!grand || !text ? null : /\b(whole family|everyone|everybody|all of them)\b/.test(text) ? "all" : /\b(grandkids|grandchildren|cousins)\b/.test(text) ? "kids" : null);
  const inGroup = (m: (typeof people)[number], text: string) => {
    const g = groupOf(text);
    return g === "all" ? m.kind !== "pet" : g === "kids" ? m.kind === "child" : false;
  };
  people.forEach((m, order) => {
    // A pet is found by its name only: "a dog" in a scene may be any dog, not the family's. In a
    // grandparent's book a relationship two people share ("Mom" for two cousins' moms, or "Grandma"
    // for the hero and the other grandma) names neither.
    // Two relationships told apart only by a note ("Pop (Mom's dad)" and "Pop (Dad's dad)") share the word "Pop".
    const callWord = (r: string | null | undefined) => r?.split("(")[0].trim().toLowerCase() ?? "";
    const sameRel = (r: string | null | undefined) => !!callWord(r) && callWord(r) === callWord(m.relationship);
    const sharedRel =
      grand && !!m.relationship && (people.some((o) => o.id !== m.id && sameRel(o.relationship)) || sameRel(ctx.child.relationship) || hasName(heroName, m.relationship.split("(")[0].trim()));
    // A relationship with a note in brackets ("Pop (Mom's dad)") is called by the word before it.
    const rel = m.relationship?.split("(")[0].trim() || undefined;
    const names = (m.kind === "pet" ? [m.nickname, m.name] : [m.nickname, m.name, sharedRel ? undefined : rel]).filter(
      (x): x is string => !!x,
    );
    const named = (text: string) =>
      !!text &&
      names.some((n) =>
        new RegExp(
          `(^|[^\\p{L}])${n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}])`,
          "u",
        ).test(text),
      );
    // In a note, "the dog" means the family's dog when there is only one (never in a scene, where it may be any dog).
    const species = m.kind === "pet" && m.species ? m.species.toLowerCase().trim() : "";
    const onlyOne = !!species && people.filter((o) => o.kind === "pet" && o.species?.toLowerCase().trim() === species).length === 1;
    const askedFor = named(asked) || (onlyOne && [species, species.split(/\s+/).pop() ?? ""].some((w) => !!w && new RegExp(`(^|[^\\p{L}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}])`, "u").test(asked)));
    const rank = askedFor ? 3 : named(words) ? 2 : named(inScene) ? 1 : named(listed) || inGroup(m, listed) ? 0 : -1;
    // The other grandparent who stars is drawn from their sheet before anyone the words name as often.
    if (rank >= 0) found.push({ m, rank: rank + (coStar(m) ? 0.5 : 0), order });
  });
  // At most 3 sheets fit beside the hero's: the people the request and the words name come first. Anyone
  // past that keeps a written description (castLines) instead of being left out. In a grandparent's book
  // the grandkids take turns: who comes first among equals moves along with the page number, so a
  // crowd of grandkids is drawn from different sheets on different pages.
  const turn = (order: number) => (grand && extra.page ? (order - extra.page + people.length * 100) % people.length : order);
  found.sort((a, b) => b.rank - a.rank || turn(a.order) - turn(b.order));
  return found;
}

/**
 * Character references for the other real people who appear in this scene
 * (matched by name in the scene's characters or action). Their sheets go to
 * the image model after the hero's; people without one are described in words.
 */
export async function castRefsFor(
  ctx: ReturnType<typeof storyContextFor>,
  scene: Scene,
  heroName: string,
  extra: { words?: string; asked?: string; page?: number; retired?: Record<string, string> } = {},
): Promise<CastRef[]> {
  const people = ctx.cast ?? [];
  if (!people.length) return [];
  const grand = heroIsGrownUp(ctx.child);
  const coStar = (m: (typeof people)[number]) => grand && m.kind === "grownup" && isGrandparent(m);
  const found = castInScene(ctx, scene, heroName, extra);
  // Each person's approved drawing and notes.
  const drawings = new Map<number, { key: string | null; bible: CharacterBible | null }>();
  for (const { m, order } of found) {
    if (!m.characterSheetId) continue;
    const sheet = await db.characterSheet.findUnique({ where: { id: m.characterSheetId } });
    const key = sheet && sheet.selectedIndex != null ? ((sheet.imageKeys as string[])[sheet.selectedIndex] ?? null) : null;
    const parsed = sheet?.bible ? CharacterBibleSchema.safeParse(sheet.bible) : null;
    drawings.set(order, { key, bible: parsed?.success ? parsed.data : null });
  }
  // The image model takes the hero's drawing and 3 more. On a crowded page (more people with a drawing
  // than that) the first 2 keep their own and the last place holds the family lineup: one picture of
  // everyone else's drawings, so nobody is drawn from words alone (lib/images/lineup.ts).
  // Someone this page's plan keeps out of the picture never goes in the lineup (it says everyone in it is here).
  const away = scene.plan?.away ?? [];
  // An away line names its person before any note in brackets ("Anthony (drove Joe's truck home)" keeps Joe here).
  const isAway = (m: (typeof people)[number]) => away.some((a) => [m.nickname, m.name].some((n) => !!n && hasName(a.split("(")[0], n)));
  const drawn = found.filter((f) => drawings.get(f.order)?.key);
  const lineable = drawn.filter((f) => !isAway(f.m));
  const crowd = lineable.length > 3;
  // In a grandparent's book the other grandparent who stars always keeps their own drawing; then the order above.
  const partner = lineable.find((f) => coStar(f.m));
  const own = new Set([...(partner ? [partner] : []), ...lineable.filter((f) => f !== partner)].slice(0, crowd ? 2 : 3).map((f) => f.order));
  const slots = new Map((crowd ? lineable.filter((f) => !own.has(f.order)).slice(0, MAX_LINEUP) : []).map((f, i) => [f.order, i + 1]));
  const described = found.filter((f) => !own.has(f.order) && !slots.has(f.order));
  if (described.length) log.info("More people than character drawings fit: described in words instead", { described: described.map((f) => f.m.nickname || f.m.name) });
  const refs: CastRef[] = [];
  for (const { m, order } of found) {
    const drawing = drawings.get(order);
    const key = drawing?.key ?? null;
    const bible = drawing?.bible ?? null;
    const image = key && own.has(order) ? await toReference(await loadImage(key)) : null;
    const slot = key ? slots.get(order) : undefined;
    const name = m.nickname || m.name;
    // A grown-up the words may call by their role ("Mom") is labeled with both.
    const called = m.relationship?.split("(")[0].trim();
    const role = m.kind === "grownup" && called && !name.toLowerCase().includes(called.toLowerCase()) ? ` (${called})` : "";
    const sheetImage = slot
      ? await loadImage(key!).catch((err) => {
          log.warn("A lineup drawing couldn't be read: described in words instead", { name, err: errorMessage(err) });
          return null;
        })
      : null;
    const lineup = slot && sheetImage ? { lineupSlot: slot, lineupSheet: sheetImage, lineupName: `${name}${role}` } : {};
    // "Teddy's new baby" would read as Teddy's own child, so a baby with no he or she says whose family.
    const baby = m.pronouns === "he" ? `${heroName}'s baby brother` : m.pronouns === "she" ? `${heroName}'s baby sister` : `the new baby in ${heroName}'s family`;
    // A grandparent star's people are the grandkids' family, never "Grandma Linda's mom" or "Grandma Linda's friend".
    const grandFamily = grand
      ? coStar(m)
        ? `the grandchildren's ${m.relationship?.toLowerCase() ?? "grandparent"}, a grown-up who stars with ${heroName}`
        : m.kind === "grownup"
          ? `${m.relationship ?? "a grown-up"} to the grandchildren, a grown-up`
          : m.kind === "pet"
            ? `the family's ${m.species?.toLowerCase() || "pet"}`
            : m.newborn
              ? `${heroName}'s newborn grandchild`
              : `${heroName}'s grandchild`
      : null;
    // A pet star's people are its family, never "Rex's mom" or "Rex's friend".
    const petFamily = heroSpecies(ctx.child)
      ? m.kind === "grownup"
        ? `${m.relationship ?? "a grown-up"} in ${heroName}'s family`
        : m.kind === "pet"
          ? `another pet in ${heroName}'s family`
          : m.newborn
            ? `the new baby in ${heroName}'s family`
            : `a child in ${heroName}'s family`
      : null;
    refs.push({
      name: m.nickname || m.name,
      label:
        grandFamily ??
        petFamily ??
        (m.kind === "grownup"
          ? `${heroName}'s ${m.relationship?.toLowerCase() ?? "grown-up"}`
          : m.kind === "pet"
            ? `${heroName}'s ${m.species?.toLowerCase() || "pet"}`
            : m.newborn
              ? baby
              : `${heroName}'s friend`),
      kind: m.kind,
      newborn: m.newborn || undefined,
      species: m.kind === "pet" ? m.species : undefined,
      image,
      bible,
      look: m.look,
      hairLength: hairLengthText(m.hairLength) || undefined,
      ...(extra.retired?.[m.id] ? { retiredLook: extra.retired[m.id] } : {}),
      ...(isAway(m) ? { away: true } : {}),
      ...lineup,
    });
  }
  return refs;
}

/**
 * Builds the family lineup picture for the people castRefsFor put in it. If it can't be made, the first
 * of them gets the third drawing of their own back and the rest are described in words, as before the
 * lineup. The drawings never go into the request on their own; `drawings` keeps everyone's (by name)
 * for fixing one person later (renderArt's fix passes and edits).
 */
export async function withLineup(cast: CastRef[], where: { book?: string; label?: string } = {}): Promise<{ cast: CastRef[]; lineup?: CastLineup; drawings: Map<string, ImageData> }> {
  const plain = (c: CastRef): CastRef => {
    const { lineupSheet: _sheet, lineupSlot: _slot, lineupName: _name, ...rest } = c;
    return rest;
  };
  const drawings = new Map<string, ImageData>();
  for (const c of cast) {
    const d = c.image ?? c.lineupSheet;
    if (d) drawings.set(c.name, d);
  }
  const members = cast.filter((c) => c.lineupSlot && c.lineupSheet).sort((a, b) => a.lineupSlot! - b.lineupSlot!);
  if (!members.length) return { cast: cast.map(plain), drawings };
  const names = members.map((c) => c.name);
  const fallBack = async () => {
    const first = members[0];
    const image = await toReference(first.lineupSheet!).catch(() => null);
    return { cast: cast.map((c) => (c === first && image ? { ...plain(c), image } : plain(c))), drawings };
  };
  try {
    const lineup = await buildLineup(members.map((c) => ({ name: c.lineupName ?? c.name, sheet: c.lineupSheet! })));
    if (!lineup) return await fallBack();
    // Numbered in the order the lineup shows them.
    const slot = new Map(lineup.names.map((n, i) => [members[i], i + 1] as const));
    log.info("Family lineup made", { ...where, names });
    return { cast: cast.map((c) => (slot.has(c) ? { ...plain(c), lineupSlot: slot.get(c)! } : plain(c))), lineup, drawings };
  } catch (err) {
    log.warn("Couldn't make the family lineup picture: the first of them gets their own drawing, the rest are described in words", { ...where, names, err: errorMessage(err) });
    return await fallBack();
  }
}

/**
 * Everyone in a crowded picture, as the page check counts them: the hero first when the hero is in it,
 * then everyone else not away. drawn: false for someone with no drawing to compare (described in words).
 */
export function rosterOf(childName: string, hero: { grownUp?: boolean; species?: string; here?: boolean }, cast: CastRef[], drawings?: Map<string, ImageData>) {
  const group = (k: CastRef["kind"]): "grown-up" | "child" | "pet" => (k === "grownup" ? "grown-up" : k === "pet" ? "pet" : "child");
  const heroGroup = hero.species ? ("pet" as const) : hero.grownUp ? ("grown-up" as const) : ("child" as const);
  return [
    ...(hero.here === false ? [] : [{ name: childName, group: heroGroup }]),
    ...cast.filter((c) => !c.away).map((c) => ({ name: c.name, group: group(c.kind), ...(drawings && !drawings.has(c.name) ? { drawn: false } : {}) })),
  ];
}

/**
 * Is the hero in this picture? Named among the scene's characters (or the whole family is there), and not
 * sent away by this page's plan. Only a crowded page's head count asks; the likeness check keeps heroInPicture.
 */
export function heroCounted(ctx: Pick<ReturnType<typeof storyContextFor>, "child">, scene: Pick<Scene, "characters" | "plan">, heroName: string): boolean {
  const away = (scene.plan?.away ?? []).some((a) => hasName(a.split("(")[0], heroName) || hasName(a.split("(")[0], ctx.child.firstName));
  return !away && (heroInPicture(ctx, scene, heroName) || /\b(whole family|everyone|everybody)\b/i.test(scene.characters.join(" ")));
}

/**
 * The fix for the people a crowded page's check found missing or drawn like someone else, as an edit
 * instruction: only they change, each drawn from their own drawing (attached in this order).
 */
/**
 * Fix passes for a crowded page whose check found people missing or drawn like someone else: each pass
 * edits the picture with the drawings of at most 3 of them (the missing first) beside the hero's sheet,
 * then checks it again. A pass is kept only when fewer people are wrong and the rest of the check holds
 * up (its score stays at or near the threshold); otherwise the next pass tries again from the same picture.
 */
export async function mendCrowd<C extends { people?: PersonProblem[] }>(o: {
  working: ImageData;
  result: C;
  drawings: Map<string, ImageData>;
  cast: CastRef[];
  roster: Array<{ name: string; group: string }>;
  passes: number;
  /** The story has a drive in it (babyRides): a newborn may be buckled in a car seat. */
  rides?: boolean;
  canDraw: () => boolean;
  edit: (src: ImageData, instruction: string, others: EditCastRef[]) => Promise<ImageData>;
  check: (img: ImageData) => Promise<C | null>;
  /** The rest of the check (likeness, words, plan) is no worse after than before. */
  noWorse: (after: C, before: C) => boolean;
  /** People the parent's note names: what the note asked about them wins, so no pass changes them. */
  leave?: Set<string>;
  /** A pass whose edit fails: what it cost is recorded and the picture so far is kept. */
  onError?: (err: unknown) => void;
  where?: Record<string, unknown>;
}): Promise<{ working: ImageData; result: C; passes: number }> {
  let { working, result } = o;
  const wrong = (c: C) => c.people?.length ?? 0;
  let pass = 0;
  while (wrong(result) && pass < o.passes && o.canDraw()) {
    const todo = [...result.people!]
      .filter((p) => p.status !== "twice" && o.drawings.has(p.name) && !o.leave?.has(p.name))
      .sort((a, b) => (a.status === b.status ? 0 : a.status === "missing" ? -1 : 1))
      .slice(0, 3);
    if (!todo.length) break;
    pass++;
    const others: EditCastRef[] = [];
    for (const p of todo) {
      const c = o.cast.find((x) => x.name === p.name);
      others.push({ name: p.name, label: c?.label ?? "", image: await toReference(o.drawings.get(p.name)!), ...(c?.kind ? { kind: c.kind } : {}), ...(c?.newborn ? { newborn: true } : {}), ...(c?.species ? { species: c.species } : {}) });
    }
    let fixed: ImageData;
    try {
      fixed = await o.edit(working, peopleFixText(todo, o.cast, o.roster, o.rides), others);
    } catch (err) {
      log.warn("Crowded page fix pass failed: keeping the picture so far", { ...o.where, pass, err: errorMessage(err) });
      o.onError?.(err);
      break;
    }
    const after = await o.check(fixed);
    log.info("Crowded page fix pass", { ...o.where, pass, fixing: todo.map((p) => `${p.name} ${p.status}`), after: after ? (after.people ?? []).map((p) => `${p.name} ${p.status}`) : "unchecked" });
    if (after && wrong(after) < wrong(result) && o.noWorse(after, result)) {
      working = fixed;
      result = after;
    }
  }
  return { working, result, passes: pass };
}

export function peopleFixText(problems: PersonProblem[], cast: CastRef[], roster: Array<{ name: string; group: string }>, rides = false): string {
  const label = (name: string) => cast.find((c) => c.name === name)?.label;
  const lines = problems.map((p) => {
    const c = cast.find((x) => x.name === p.name);
    const who = label(p.name) ? `${p.name} (${label(p.name)})` : p.name;
    const seen = p.seen ? ` (the check saw: ${p.seen.replace(/\.$/, "")})` : "";
    // A pet stays a real animal and a newborn stays a baby in someone's arms.
    if (c?.kind === "pet")
      return p.status === "missing"
        ? `- ${who} is missing${seen}: add ${p.name} near the family as a real ${c.species || "animal"} on all fours, drawn exactly like the drawing of ${p.name}.`
        : `- ${who} looks like a different animal${seen}: give ${p.name} the coat colors, markings, size and eyes of the drawing of ${p.name}, keeping the pose and place.`;
    if (c?.newborn)
      return p.status === "missing"
        ? `- ${who} is missing${seen}: add ${p.name} as a tiny newborn held in a grown-up's arms or lying in a carrier${rides ? " (in a car, buckled in a rear-facing baby car seat on the back seat)" : ""}, drawn exactly like the drawing of ${p.name}.`
        : `- ${who} is drawn like someone else${seen}: give that baby ${p.name}'s face, hair and skin tone from the drawing of ${p.name}, keeping them a newborn held or lying down.`;
    return p.status === "missing"
      ? `- ${who} is missing${seen}: add ${p.name} to the scene in a natural open spot near the others, doing what everyone else is doing, drawn exactly like the drawing of ${p.name}.`
      : `- ${who} is drawn like someone else${seen}: give that person ${p.name}'s face, hair color and style, skin tone, eye color and age from the drawing of ${p.name}, keeping the pose, place and clothes they have now.`;
  });
  const grown = roster.filter((r) => r.group === "grown-up").length;
  const kids = roster.filter((r) => r.group === "child").length;
  return [
    "Fix only these people and keep everything else in the picture exactly as it is: every other person's face, hair, clothes, pose and place, the room or land, the light and the composition. Add nobody else.",
    ...lines,
    `When you finish, the picture shows exactly ${grown} ${grown === 1 ? "grown-up" : "grown-ups"} and ${kids} ${kids === 1 ? "child" : "children"}, each once, every one their own person: ${roster.map((r) => r.name).join(", ")}.`,
  ].join("\n");
}

export interface RenderResult {
  working: ImageData;
  print: ImageData;
  qaScore: number | null;
  qaIssues: string[];
  flagged: boolean;
  usage: Usage;
}

/**
 * Draws one illustration with the character reference and the whole-story
 * context, then checks it: does the hero match the character sheet, and does
 * the picture show what the words say? If either check fails, it redraws once
 * with the specific problems as corrections, keeps the better picture, and
 * flags the page for the parent if it still fails. Then upscales to print pixels.
 */
export interface ArtArgs {
  book: Book;
  scene: Scene;
  layout: Layout;
  textZone: TextZone | null;
  label: string;
  note?: string;
  /** When editing, the current working image to modify. */
  editFrom?: ImageData;
  aspectOverride?: number;
  /** Story summary, this page's words and the neighboring moments. */
  story?: StoryContextForArt;
  /** Pictures already drawn (and paid for) by earlier tries of the same job. */
  priorDraws?: number;
  /** A picture already drawn elsewhere (an overnight batch): checked and finished, not redrawn first. */
  predrawn?: WithUsage<ImageData>;
  /** Exact print pixels for the picture (the cover's area under its title band). */
  targetOverride?: { widthPx: number; heightPx: number };
  /** "set": the book's set picture (no character sheet or cast, always redrawn once if its check fails, never upscaled). */
  kind?: "set";
  /** The story page number (null for the cover): which props are here, and whether the page is in the set picture's place. */
  pageNumber?: number | null;
  /** The set facts to use instead of reading them from the book (the set picture brings its own). */
  set?: SceneSet;
  /** A whole-book check's correction for this redraw (lib/jobs/handlers/bookCheck.ts); never the parent's note. */
  fix?: string;
  /** Draw once: no automatic second draw after a failed check (a continuity fix keeps the old picture instead). */
  oneDraw?: boolean;
  /** False: the picture isn't checked (a book's first pages, before it is bought), unless it is a crowded one, where people go missing. */
  check?: boolean;
}

/**
 * Print pixels for a picture. The vignette looks print every picture except a spread under
 * the words, in the same space, so those pictures are all drawn at one shape (the imageTop
 * shape: the page width and about two thirds of its height) whatever layout the plan names.
 * The page shows a vignette picture whole at any shape, so an edit keeps the shape it was drawn at.
 */
export function artTargetPx(args: Pick<ArtArgs, "book" | "layout" | "targetOverride" | "editFrom">) {
  if (args.targetOverride) return { ...args.targetOverride, aspect: args.targetOverride.widthPx / args.targetOverride.heightPx };
  const trim = getTrim(args.book.trimSize);
  if (!VIGNETTE_STYLES.has(args.book.style) || args.layout === "spread") return illustrationTargetPx(args.layout, trim);
  const target = illustrationTargetPx("imageTop", trim);
  const src = args.editFrom;
  if (!src?.width || !src?.height) return target;
  const aspect = src.width / src.height;
  return { widthPx: target.widthPx, heightPx: Math.round(target.widthPx / aspect), aspect: Math.round(aspect * 10000) / 10000 };
}

/** Where the words sit on the picture: nowhere when they're printed beside it (imageTop and textSpot pages). */
export function pictureTextZone(page: Pick<Page, "layout" | "textZone">): TextZone | null {
  return page.layout === "textSpot" || page.layout === "imageTop" ? null : (page.textZone as TextZone);
}

/** Everything the image model needs for one new picture. Shared by single pictures and overnight batches. */
export async function prepareIllustration(args: ArtArgs) {
  const { book } = args;
  const ctx = storyContextFor(book);
  const target = artTargetPx(args);
  const aspect = args.aspectOverride ?? target.aspect;
  // The set picture is drawn from words only: no character sheet and nobody from the cast.
  const character = args.kind === "set" ? null : await characterFor(book);
  const childName = heroCallName(ctx.child);
  // Someone drawn again since the book was made: what their earlier drawing had is left out (lib/books/realLooks.ts).
  const looks = args.kind === "set" ? null : await bookLooks(book);
  const { cast, lineup, drawings } =
    args.kind === "set"
      ? { cast: [] as CastRef[], lineup: undefined, drawings: new Map<string, ImageData>() }
      : await withLineup(await castRefsFor(ctx, args.scene, childName, { words: args.story?.pageText, asked: [args.note, args.fix].filter(Boolean).join(" "), page: args.pageNumber ?? undefined, retired: looks?.retired }), { book: book.id, label: args.label });
  // An edit ("Change this picture") sends the drawings of the people its note names, at most 3 beside the
  // hero's sheet (the image model keeps at most 4 people's likeness), so "add Anthony" has him to copy.
  const askedFor = args.editFrom && args.note && args.kind !== "set" ? castInScene(ctx, args.scene, childName, { asked: args.note }).filter((f) => f.rank >= 3).map((f) => f.m.nickname || f.m.name) : [];
  const editCast: EditCastRef[] = [];
  for (const name of askedFor) {
    const d = drawings.get(name);
    const c = cast.find((x) => x.name === name);
    if (!d || !c || editCast.length >= 3) continue;
    editCast.push({ name, label: c.label, image: await toReference(d), ...(c.kind ? { kind: c.kind } : {}), ...(c.newborn ? { newborn: true } : {}), ...(c.species ? { species: c.species } : {}) });
  }
  const found = args.set ?? (await sceneSet(book, ctx, args.scene, args.pageNumber ?? null));
  // A set picture whose way a prop blocks gets a layout sketch of where the way, the prop and its gap go. It
  // goes alone: a page painted before the thing arrived shows the way clear.
  const sketch = args.kind === "set" && !found.sketch ? await blockedWaySketch(found, aspect) : null;
  const set = sketch ? { ...found, painted: undefined, sketch: { image: sketch.image, ...sketch.info } } : found;
  const request = (note?: string): IllustrationRequest => ({
    characterRef: character?.image ?? null,
    bible: character?.bible ?? null,
    ...(looks?.retired[book.childId] ? { heroRetiredLook: looks.retired[book.childId] } : {}),
    childName,
    scene: args.scene,
    style: book.style as ArtStyle,
    aspect,
    targetPx: target,
    textZone: args.textZone,
    layout: args.layout,
    palette: ctx.theme.artDirection.palette,
    label: args.label,
    note,
    story: args.story,
    cast,
    ...(lineup ? { lineup } : {}),
    heroNewborn: ctx.child.newborn || undefined,
    heroGrows: babyGrows(ctx) || undefined,
    heroRides: babyRides(ctx) || undefined,
    heroSpecies: heroSpecies(ctx.child),
    heroGrownUp: heroIsGrownUp(ctx.child) || undefined,
    ...(lineup && !heroCounted(ctx, args.scene, childName) ? { heroInPicture: false } : {}),
    kind: args.kind,
    set,
    fix: args.fix,
  });
  return { ctx, target, character, childName, request, set, cast, lineup, drawings, editCast };
}

export async function renderArt(args: ArtArgs): Promise<RenderResult> {
  const { book } = args;
  const { ctx, target, character, childName, request, set, cast, lineup, drawings, editCast } = await prepareIllustration(args);
  const image = getImageProvider();
  const usages: Usage[] = [];
  let draws = 0;
  const maxDraws = getConfig().MAX_DRAWS_PER_PICTURE;
  // drawsCounted marks usage whose imageCalls is the exact number of pictures drawn.
  const spent = (): Usage =>
    ({
      ...sumUsage(image.name, usages),
      imageCalls: draws,
      drawsCounted: true,
    }) as Usage;

  const stopIfDrawnOut = () => {
    // Hard stop: every drawn picture is paid for, including ones a retry throws away.
    if ((args.priorDraws ?? 0) + draws >= maxDraws) {
      throw Object.assign(
        new PermanentProviderError(
          `This picture was already drawn ${(args.priorDraws ?? 0) + draws} times without finishing, so we stopped to avoid more charges. Redraw it later from the page editor.`,
        ),
        { usage: spent() },
      );
    }
  };
  /** One edit of `src`: the hero's sheet, then `others`' drawings. */
  const editOf = async (src: ImageData, instruction: string, others: EditCastRef[]) => {
    stopIfDrawnOut();
    const r = await image.editIllustration({
      image: await toReference(src),
      instruction,
      characterRef: character?.image ?? null,
      ...(others.length ? { cast: others } : {}),
      style: book.style as ArtStyle,
      childName,
      textZone: args.textZone,
      targetPx: target,
      heroNewborn: ctx.child.newborn || undefined,
      heroGrows: babyGrows(ctx) || undefined,
      heroRides: babyRides(ctx) || undefined,
      heroSpecies: heroSpecies(ctx.child),
      heroGrownUp: heroIsGrownUp(ctx.child) || undefined,
      // Edits send no set picture: the picture being edited already shows the place.
      keep: keepText(set) || undefined,
    });
    usages.push(r.usage);
    draws++;
    return r.value;
  };
  const draw = async (extraNote?: string) => {
    stopIfDrawnOut();
    const note = [args.note, extraNote].filter(Boolean).join(" ") || undefined;
    if (args.predrawn && draws === 0 && !extraNote) {
      usages.push(args.predrawn.usage);
      draws++;
      return args.predrawn.value;
    }
    if (args.editFrom) return editOf(args.editFrom, note ?? "Improve the picture.", editCast);
    const r = await image.generateIllustration(request(note));
    usages.push(r.usage);
    draws++;
    return r.value;
  };

  try {
    let working = await draw();
    let qaScore: number | null = null;
    let qaIssues: string[] = [];
    let flagged = false;

    const heroInScene = heroInPicture(ctx, args.scene, childName);
    const canCheck =
      getConfig().CONSISTENCY_QA && working.mimeType !== "image/svg+xml" && (args.check !== false || !!lineup);
    // This page's plan (lib/books/state.ts): each line, and each "not in this picture" line, is answered yes, no or hidden.
    const plan = args.scene.plan;
    const planCheck = plan?.lines.length ? [...plan.lines, ...plan.away.map((a) => `${a.charAt(0).toUpperCase()}${a.slice(1)} is not in this picture.`)] : [];
    // A crowded page (drawn with a family lineup): the check is told everyone who should be there and
    // shown their drawings, so it can name who is missing or drawn like someone else.
    // A continuity fix redraw (oneDraw) is judged on its fix, as before: no head count.
    const roster = lineup && !args.oneDraw ? rosterOf(childName, { grownUp: heroIsGrownUp(ctx.child), species: heroSpecies(ctx.child), here: heroCounted(ctx, args.scene, childName) }, cast, drawings) : [];
    const people = lineup && !args.oneDraw
      ? {
          roster,
          refs: [
            ...cast.filter((c) => c.image).map((c) => ({ image: c.image!, caption: `the approved character drawing of ${c.name}, ${c.label}` })),
            {
              image: lineup.image,
              caption: `the family lineup: the approved character drawings of ${lineup.names.length} more people, numbered left to right and then top to bottom, each with their name under it: ${lineup.names.map((n, i) => `${i + 1} ${n}`).join(", ")}`,
            },
          ],
        }
      : undefined;
    if (canCheck) {
      const vision = getVisionProvider();
      const sheet = heroInScene ? character : null;
      // Each check has its own cost ceiling, like a photo check (lib/cost/ceiling.ts). A crowded page's
      // check reads every drawing too, so it has twice the room.
      const checkCap = checkCeilingUsd(vision.model, (VISION_CHECK_USD[vision.name] ?? 0.03) * (people ? 2 : 1));
      const check = async (img: ImageData) => {
        const r = await withCostCeiling("picture.check", checkCap, async () => vision.checkPage({
          page: await toReference(img),
          sheet: sheet?.image ?? null,
          bible: sheet?.bible ?? null,
          childName,
          pageText: args.story?.pageText ?? "",
          mustShow: args.scene.mustShow ?? [],
          // The picture check also holds every character to the book's guide (species, colors, glasses...),
          // and the picture to the book's land, place and props.
          continuity: [args.scene.continuity ?? "", ...(args.story?.characters ?? []), setCheckText(set)].filter(Boolean).join(" "),
          // A newborn hero drawn older (standing, walking, sitting up alone) is drift.
          heroNewborn: ctx.child.newborn || undefined,
          heroGrows: babyGrows(ctx) || undefined,
          heroRides: babyRides(ctx) || undefined,
          heroSpecies: heroSpecies(ctx.child),
          heroGrownUp: heroIsGrownUp(ctx.child) || undefined,
          // What the parent asked for on this picture is never counted as a mistake.
          parentNote: args.note,
          subject: args.kind,
          ...(planCheck.length ? { plan: planCheck, changed: plan?.changed ?? [], spotOrder: spotOrderText(set.place) } : {}),
          ...(people ? { people } : {}),
        }));
        usages.push(r.usage);
        return r.value;
      };
      const scoreOf = (c: Awaited<ReturnType<typeof check>>) =>
        Math.min(c.likeness?.score ?? 1, c.story.score);
      // A failed check never costs a redraw: keep the picture, note it wasn't checked. What the
      // failed check spent (its paid tries) is still charged with the picture.
      const safeCheck = async (img: ImageData) => {
        try {
          return await check(img);
        } catch (err) {
          const paid = costOf(err);
          if (paid) usages.push(paid);
          log.warn("Picture check failed; keeping the picture unchecked", {
            err: errorMessage(err),
            costUsd: paid?.costUsd ?? 0,
          });
          return null;
        }
      };
      let result = await safeCheck(working);
      let unchecked = false;
      if (!result) {
        qaIssues = ["Not checked: the picture check was unavailable"];
      } else if (!result.ok) {
        // One automatic redraw, telling the model exactly what was wrong.
        const fixes: string[] = [];
        // Someone missing or drawn like someone else, and nothing else: the fix passes below mend just them.
        const peopleOnly =
          !!result.people?.length && (!result.likeness || result.likeness.score >= CONSISTENCY_THRESHOLD) && result.story.score >= STORY_MATCH_THRESHOLD && !result.plan?.length;
        if (result.likeness && result.likeness.issues.length)
          fixes.push(
            `${childName} must match the character sheet: ${result.likeness.issues.join("; ")}.`,
          );
        else if (result.likeness && !result.ok && !peopleOnly && (result.likeness.score < CONSISTENCY_THRESHOLD || !result.plan?.length))
          fixes.push(
            heroSpecies(ctx.child)
              ? `${childName} must match the character sheet (breed look, coat colors and markings, size and build), as a real ${heroSpecies(ctx.child)} on four legs.`
              : heroIsGrownUp(ctx.child)
                ? `${childName} must match the character sheet (face, hair and skin tone), as the grown-up on the sheet.`
                : `${childName} must match the character sheet (face, hair and skin tone).`,
          );
        if (result.story.missing.length)
          fixes.push(
            `${args.kind === "set" ? "The picture must match the place's description" : "The picture must match the words on the page"}. Fix: ${result.story.missing.join("; ")}.`,
          );
        if (result.plan?.length) fixes.push(`The picture must follow this page's plan: ${result.plan.join("; ")}.`);
        // In "flag" mode (the default) the parent decides whether to redraw. The set picture is always
        // redrawn once: every page copies it, and the parent never sees it. A continuity fix draws once.
        if ((getConfig().PICTURE_CHECK === "redraw" || args.kind === "set") && !peopleOnly && !args.oneDraw && (args.priorDraws ?? 0) + draws < maxDraws) {
          const second = await draw(
            `Important corrections: ${fixes.join(" ")}`,
          );
          const secondResult = await safeCheck(second);
          // A redraw that passes always beats the first picture (which failed). Otherwise the higher score
          // wins, and on a tie the redraw is kept unless it breaks more of the page's plan. With no plan this
          // is exactly as before: there a passing redraw always scores higher than a failing first picture.
          const better = (b: NonNullable<typeof secondResult>, a: NonNullable<typeof secondResult>) =>
            (b.ok && !a.ok) || scoreOf(b) > scoreOf(a) || (scoreOf(b) === scoreOf(a) && (b.plan?.length ?? 0) <= (a.plan?.length ?? 0));
          if (!secondResult || better(secondResult, result)) {
            working = second;
            if (secondResult) result = secondResult;
            // The picture kept was never checked: what the first check found may not be in it.
            else unchecked = true;
          }
        }
      }
      // A crowded page with someone missing or drawn like someone else: fix just those people, from
      // their own drawings, up to CROWD_FIXES times (in "flag" mode too: the image model keeps at most
      // 4 people's likeness in one go, so a whole family often needs a pass). A fix is kept only when
      // fewer people are wrong and the rest of the check holds up.
      if (result && people && !unchecked) {
        const mended = await mendCrowd({
          rides: babyRides(ctx),
          working,
          result,
          drawings,
          cast,
          roster,
          passes: getConfig().CROWD_FIXES,
          canDraw: () => (args.priorDraws ?? 0) + draws < maxDraws,
          edit: editOf,
          check: safeCheck,
          noWorse: (a, b) =>
            (a.likeness?.score ?? 1) >= Math.min(b.likeness?.score ?? 1, CONSISTENCY_THRESHOLD) &&
            a.story.score >= Math.min(b.story.score, STORY_MATCH_THRESHOLD) &&
            (a.plan?.length ?? 0) <= (b.plan?.length ?? 0),
          // What the parent's note asked about someone wins over the head count (it may take them out).
          leave: new Set(args.note ? castInScene(ctx, args.scene, childName, { asked: args.note }).filter((f) => f.rank >= 3).map((f) => f.m.nickname || f.m.name) : []),
          onError: (err) => {
            const paid = costOf(err);
            if (paid) usages.push(paid);
          },
          where: { book: book.id, label: args.label },
        });
        working = mended.working;
        result = mended.result;
      }
      if (result) {
        qaScore = scoreOf(result);
        qaIssues = [
          ...(result.likeness?.issues ?? []).map((i) => `Likeness: ${i}`),
          ...result.story.missing.map((m) => `Story: ${m}`),
          ...(result.plan ?? []).map((l) => `Plan: ${l}`),
          ...(result.people ?? []).map((p) => `People: ${p.name} ${p.status === "missing" ? "is missing" : p.status === "twice" ? "is drawn twice" : "looks like someone else"}${p.seen ? ` (${p.seen.replace(/\.$/, "")})` : ""}`),
        ];
        flagged = !result.ok;
      }
    }

    // The set picture is never printed, so it isn't enlarged.
    const up =
      args.kind === "set"
        ? null
        : await getUpscaler().upscale(working, {
            widthPx: target.widthPx,
            heightPx: target.heightPx,
          });
    if (up) usages.push(up.usage);
    return {
      working,
      print: up?.value ?? working,
      qaScore,
      qaIssues,
      flagged,
      usage: spent(),
    };
  } catch (err) {
    // Keep the bill for pictures drawn before the failure, so spend and caps stay accurate.
    if (!(err as { usage?: Usage }).usage)
      Object.assign(err as object, { usage: spent() });
    throw err;
  }
}

async function storeRender(
  book: Book,
  page: Page,
  version: number,
  r: RenderResult,
) {
  const storage = getStorage();
  const printKey = keys.pageImage(
    book.userId,
    book.childId,
    book.id,
    page.id,
    version,
    extFor(r.print.mimeType),
  );
  await storage.put(printKey, r.print.data, r.print.mimeType);
  // A light copy for browsers; the print file stays as it is (lib/images/screen.ts).
  await storeScreenCopy(printKey, r.print.data);
  let workingKey = printKey;
  if (r.working.data !== r.print.data) {
    workingKey = keys.pageWorking(
      book.userId,
      book.childId,
      book.id,
      page.id,
      version,
      extFor(r.working.mimeType),
    );
    await storage.put(workingKey, r.working.data, r.working.mimeType);
  }
  return { printKey, workingKey };
}

function pageUpdate(
  r: RenderResult,
  keys: { printKey: string; workingKey: string },
) {
  return {
    imageKey: keys.printKey,
    workingImageKey: keys.workingKey,
    imageStatus: r.flagged ? "flagged" : "ready",
    qaScore: r.qaScore,
    qaIssues: r.qaIssues as unknown as Prisma.InputJsonValue,
  };
}

/** The whole-story context for one page: summary, its words, and what the pages around it show. */
async function storyFor(
  book: Book,
  page: Page | null,
): Promise<StoryContextForArt> {
  const summary = String(
    (book.outline as { storySummary?: unknown } | null)?.storySummary ?? "",
  );
  let outline: ReturnType<typeof outlineFor> = null;
  try {
    outline = outlineFor(book);
  } catch {
    outline = null;
  }
  const sceneOf = (raw: unknown) => {
    const parsed = SceneSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  };
  const scene = sceneOf(page ? page.scene : (book.outline as { coverScene?: unknown } | null)?.coverScene);
  // Anyone drawn again since the book was made is described from their current drawing (lib/books/realLooks.ts).
  const guide = (await bookLooks(book)).fixGuide(bookGuide(book, outline));
  const characters = scene
    ? guideLines(guideFor({ characters: guide }, scene.characters, [scene.action, ...(scene.mustShow ?? []), page?.text ?? ""].join(" ")))
    : [];
  if (!page) return { summary, pageText: "", characters };
  const all = await db.page.findMany({
    where: { bookId: book.id, storyNumber: { not: null } },
    orderBy: { index: "asc" },
    select: { id: true, scene: true },
  });
  const i = all.findIndex((p) => p.id === page.id);
  const moment = (p?: { scene: unknown }) => {
    const parsed = p ? SceneSchema.safeParse(p.scene) : null;
    return parsed?.success ? parsed.data.action : undefined;
  };
  return {
    summary,
    pageText: page.text ?? "",
    previousMoment: i > 0 ? moment(all[i - 1]) : undefined,
    nextMoment: i >= 0 ? moment(all[i + 1]) : undefined,
    characters,
  };
}

/** Pictures drawn by earlier tries of this job (recorded when a try fails). */
export function priorDraws(job: GenerationJob) {
  return Number((job.usage as { imageCalls?: number } | null)?.imageCalls ?? 0);
}

async function loadPage(job: GenerationJob) {
  const pageId = (job.payload as { pageId?: string }).pageId;
  const page = pageId
    ? await db.page.findUnique({
        where: { id: pageId },
        include: { book: true },
      })
    : null;
  if (!page) throw new PermanentProviderError("Page no longer exists");
  return page;
}

/** The book's full character guide (plan + theme characters + pet), each with a stated kind. */
export function bookGuide(book: Book, outline?: ReturnType<typeof outlineFor>) {
  let o = outline;
  if (o === undefined) {
    try {
      o = outlineFor(book);
    } catch {
      o = null;
    }
  }
  try {
    return completeGuide(o?.characters ?? [], storyContextFor(book));
  } catch {
    return o?.characters ?? [];
  }
}

/** Picture settings for a story page. */
export async function pageArtArgs(page: Page & { book: Book }, note?: string): Promise<ArtArgs> {
  return {
    book: page.book,
    // Each character in the scene carries their kind: "Old Willa (a tall grey goose)". The page's plan
    // is kept only while its words are the ones the plans were made for (lib/books/state.ts freshScene).
    scene: withSpecies(freshScene(page, page.book), bookGuide(page.book)),
    layout: page.layout as Layout,
    textZone: pictureTextZone(page),
    label: `Page ${page.storyNumber ?? page.index}`,
    note,
    story: await storyFor(page.book, page),
    pageNumber: page.storyNumber,
  };
}

/** The cover picture fills the page below the title band. */
export function coverTargetPx(book: Pick<Book, "trimSize">) {
  const full = illustrationTargetPx("fullBleed", getTrim(book.trimSize));
  return { widthPx: full.widthPx, heightPx: Math.round(full.heightPx * (1 - COVER_TITLE_BAND)) };
}

/** Picture settings for the cover. */
export async function coverArtArgs(book: Book, note?: string): Promise<ArtArgs> {
  const scene = withSpecies(SceneSchema.parse((book.outline as { coverScene?: unknown } | null)?.coverScene), bookGuide(book));
  return {
    book,
    scene: {
      ...scene,
      framing: `${scene.framing}. Whole figures, every head and face fully inside the picture with open space above the tallest head`,
      mustShow: [...(scene.mustShow ?? []).slice(0, 5), "every character's whole head and face inside the picture, nothing cut off at the top edge"],
    },
    layout: "fullBleed",
    // The title has its own band above the picture now, so no space is reserved inside it.
    textZone: null,
    label: "Cover",
    note,
    story: await storyFor(book, null),
    targetOverride: coverTargetPx(book),
    pageNumber: null,
  };
}

/** A picture an overnight batch already drew (stored by the batch job), if this job has one. */
async function predrawnFor(job: GenerationJob): Promise<WithUsage<ImageData> | undefined> {
  const p = job.payload as { predrawnKey?: string; predrawnUsage?: Usage };
  if (!p.predrawnKey || priorDraws(job) > 0) return undefined;
  const stored = await getStorage().get(p.predrawnKey);
  if (!stored) return undefined;
  const image = await loadImage(p.predrawnKey);
  // The batch job charges the picture when it collects it, so predrawnUsage costs 0 here and only
  // counts the draw (MAX_DRAWS_PER_PICTURE). Jobs queued before that change still carry the price.
  return { value: image, usage: p.predrawnUsage ?? { provider: getImageProvider().name, costUsd: 0, imageCalls: 1 } };
}

async function dropPredrawn(job: GenerationJob) {
  const key = (job.payload as { predrawnKey?: string }).predrawnKey;
  if (key) await getStorage().delete(key).catch(() => undefined);
}

/** First illustration for a story page, or a fresh redraw with an optional note. */
export async function illustrateHandler(
  job: GenerationJob,
): Promise<JobOutcome> {
  const page = await loadPage(job);
  // fix: a whole-book check's correction (lib/jobs/handlers/bookCheck.ts). It is drawn once, and the
  // parent's note stays empty, so the picture's own check still holds it to the page's plan.
  // whole: an admin's whole-book redraw (lib/books/redraw.ts), named as such in the page's history.
  // history: what the page's history calls this redraw, when the note is not the parent's own words
  // (a switch to someone's current drawing, lib/books/currentDrawing.ts).
  const { note, redraw, fix, whole, history } = job.payload as { note?: string; redraw?: boolean; fix?: string; whole?: boolean; history?: string };
  const version = redraw
    ? await snapshotPage(page.id, fix ? `Continuity fix: ${fix.slice(0, 120)}` : history ? history : note ? `Redraw: ${note}` : whole ? "Whole book redraw" : "Redraw")
    : page.version;
  const r = await renderArt({
    ...(await pageArtArgs(page, note)),
    ...(fix ? { fix, oneDraw: true } : {}),
    priorDraws: priorDraws(job),
    predrawn: await predrawnFor(job),
  });
  // From here a failure still carries the picture's cost, so it is charged.
  return afterPaid(r.usage, async () => {
    await dropPredrawn(job);
    if (fix && (r.flagged || r.qaScore == null) && page.imageKey) {
      // A fix that fails its own check, or could not be checked, never replaces the page: the old picture
      // stays, flagged, with the continuity notes the book check already wrote. The redraw is still charged.
      const kept = await db.page.updateMany({ where: { id: page.id }, data: { imageStatus: "flagged" } });
      if (kept.count === 0) return { usage: r.usage, result: { gone: true } };
      await maybeFinalizeBook(page.book.id);
      return { usage: r.usage, result: { kept: true, qaScore: r.qaScore, flagged: true } };
    }
    const stored = await storeRender(page.book, page, version, r);
    if (!(await savePicture(page.id, r, stored))) return { usage: r.usage, result: { gone: true } };
    await maybeFinalizeBook(page.book.id);
    return {
      usage: r.usage,
      result: { key: stored.printKey, qaScore: r.qaScore, flagged: r.flagged },
    };
  });
}

/**
 * Saves a finished picture on its page. False when the page is gone (its book or child was
 * deleted while the picture was drawn): the files just stored are removed, and the picture is
 * still charged by the caller.
 */
async function savePicture(pageId: string, r: RenderResult, stored: { printKey: string; workingKey: string }) {
  const saved = await db.page.updateMany({ where: { id: pageId }, data: pageUpdate(r, stored) });
  if (saved.count > 0) return true;
  await removeStored([stored.printKey, stored.workingKey]);
  return false;
}

/** Best effort: removes files a job stored for something that no longer exists. */
async function removeStored(keysToRemove: string[]) {
  for (const key of new Set(keysToRemove)) await deleteWithScreenCopy(key);
}

/** Edit the current picture with a note ("make him smile"), keeping the composition. */
export async function editHandler(job: GenerationJob): Promise<JobOutcome> {
  const page = await loadPage(job);
  const { note } = job.payload as { note?: string };
  if (!note) throw new PermanentProviderError("No edit note");
  const sourceKey = page.workingImageKey ?? page.imageKey;
  if (!sourceKey)
    throw new PermanentProviderError("This page has no picture to edit yet");
  const source = await loadImage(sourceKey);
  const version = await snapshotPage(page.id, `Edit: ${note}`);
  const r = await renderArt({
    book: page.book,
    // The edit itself gets no plan text (it would fight the picture being edited), but its check
    // holds the result to the page's plan while the page's words are still the plan's.
    scene: freshScene(page, page.book),
    layout: page.layout as Layout,
    textZone: pictureTextZone(page),
    label: `Page ${page.storyNumber ?? page.index}`,
    note,
    editFrom: source,
    story: await storyFor(page.book, page),
    priorDraws: priorDraws(job),
    pageNumber: page.storyNumber,
  });
  // From here a failure still carries the picture's cost, so it is charged.
  return afterPaid(r.usage, async () => {
    const stored = await storeRender(page.book, page, version, r);
    if (!(await savePicture(page.id, r, stored))) return { usage: r.usage, result: { gone: true } };
    // The last picture of a book that is being worked on: the cover is redrawn too, or this edit was tried again.
    await maybeFinalizeBook(page.book.id);
    return {
      usage: r.usage,
      result: { key: stored.printKey, qaScore: r.qaScore, flagged: r.flagged },
    };
  });
}

export async function coverHandler(job: GenerationJob): Promise<JobOutcome> {
  const book = job.bookId
    ? await db.book.findUnique({ where: { id: job.bookId } })
    : null;
  if (!book) throw new PermanentProviderError("Book no longer exists");
  const { note, redraw } = job.payload as { note?: string; redraw?: boolean };
  const r = await renderArt({
    ...(await coverArtArgs(book, note)),
    priorDraws: priorDraws(job),
    predrawn: await predrawnFor(job),
  });
  // From here a failure still carries the picture's cost, so it is charged.
  return afterPaid(r.usage, async () => {
    await dropPredrawn(job);
    const ext = extFor(r.print.mimeType);
    const outline = (book.outline ?? {}) as { coverVersion?: number };
    // A redraw gets a new file name, so browsers and the print files pick up the new cover.
    const coverVersion = (outline.coverVersion ?? book.version) + (redraw ? 1 : 0);
    const key = keys.coverImage(book.userId, book.childId, book.id, coverVersion, ext);
    await getStorage().put(key, r.print.data, r.print.mimeType);
    await storeScreenCopy(key, r.print.data);
    const fresh = await db.book.findUnique({ where: { id: book.id }, select: { outline: true, coverImageKey: true } });
    const saved = fresh
      ? await db.book.updateMany({
          where: { id: book.id },
          data: {
            coverImageKey: key,
            outline: { ...((fresh.outline ?? {}) as object), coverFit: "below-title", coverVersion } as unknown as Prisma.InputJsonValue,
          },
        })
      : { count: 0 };
    if (!fresh || saved.count === 0) {
      // The book (or its child) was deleted while the cover was drawn: remove the file, still charge the picture.
      await removeStored([key]);
      return { usage: r.usage, result: { gone: true } };
    }
    if (fresh.coverImageKey && fresh.coverImageKey !== key && !(await isWrittenAbout(book.id))) await deleteWithScreenCopy(fresh.coverImageKey);
    // This job is still "running" here: it tells the book not to wait for itself.
    await maybeFinalizeBook(book.id, { coverJobId: job.id });
    return { usage: r.usage, result: { key, qaScore: r.qaScore } };
  });
}

/**
 * The book's set picture: the place most pages happen in, drawn once with nobody in it before any
 * page, so every page there copies it and every other page matches its land (lib/books/set.ts).
 * Once it is saved the pages are queued. It is checked like a page and always redrawn once if the
 * check fails, never enlarged, and stored small (it is only ever a reference).
 */
export async function setHandler(job: GenerationJob): Promise<JobOutcome> {
  const book = job.bookId ? await db.book.findUnique({ where: { id: job.bookId } }) : null;
  if (!book) throw new PermanentProviderError("Book no longer exists");
  const set = setOf(book);
  // Nothing to draw, or already drawn: the pages were (or will be) queued by whoever saved it. "Try again"
  // after a give-up runs this on a book whose pages were drawn without it: that book is finished here.
  if (!set || plateOf(book)) {
    await maybeFinalizeBook(book.id);
    return { result: { skipped: true } };
  }
  // Switched off since it was queued, or its place isn't listed: the pages go ahead with the set's words
  // only. setGaveUp records that, so a second run of this job can't queue the pages and the cover again.
  const place = set.places.find((p) => p.id === set.platePlace);
  if (!getConfig().SET_PICTURE || !place) {
    await setGaveUp(job);
    return { result: { skipped: true } };
  }
  const ctx = storyContextFor(book);
  const props = set.props.filter((p) => p.place === place.id);
  // A place people move through is drawn side-on with its spots open, in the light of its first page.
  const spots = (place.spots ?? []).map((sp) => sp.at);
  const sky = set.states.length ? skyOn(set, await firstPageIn(book.id, place.id)) : "";
  const seen = await paintedIn(book.id, place.id);
  const r = await renderArt({
    book,
    kind: "set",
    scene: {
      action: "the place with nobody in it",
      characters: [],
      setting: place.layout,
      mood: ctx.theme.artDirection.mood,
      framing: "the whole place from its viewpoint",
      mustShow: [place.layout.slice(0, 200), ...props.map((p) => `${p.name}: ${p.look}`), "nobody in the picture"],
      continuity: set.world,
      place: place.id,
    },
    layout: "fullBleed",
    textZone: null,
    label: "Set picture",
    pageNumber: null,
    set: {
      world: set.world,
      indoor: false,
      place: { name: place.name, layout: place.layout, ...(spots.length ? { spots } : {}) },
      props: props.map((p) => ({ name: p.name, look: p.look, here: true })),
      ...(sky ? { sky } : {}),
      ...(seen ? { painted: seen } : {}),
    },
    priorDraws: priorDraws(job),
  });
  // From here a failure still carries the picture's cost, so it is charged.
  return afterPaid(r.usage, async () => {
    // A reference only: 1024 pixels on the long edge is plenty (the mock's SVG is kept as it is).
    const small =
      r.working.mimeType === "image/svg+xml"
        ? r.working
        : { ...r.working, data: await sharp(r.working.data).resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer(), mimeType: "image/jpeg" };
    const key = `${keys.bookPrefix(book.userId, book.childId, book.id)}set/plate-${job.id}.${extFor(small.mimeType)}`;
    await getStorage().put(key, small.data, small.mimeType);
    const outcome = await db.$transaction(async (tx) => {
      const fresh = await tx.book.findUnique({ where: { id: book.id } });
      if (!fresh) return "gone" as const;
      if (plateOf(fresh)) return "taken" as const;
      const saved = await tx.book.updateMany({
        where: { id: book.id },
        data: { outline: { ...((fresh.outline ?? {}) as object), setPlate: { key, placeId: place.id } } as unknown as Prisma.InputJsonValue },
      });
      if (saved.count === 0) return "gone" as const;
      await queuePictures(fresh, tx);
      return "saved" as const;
    });
    // The book was deleted meanwhile, or another try already saved one: remove this file, still charge it.
    if (outcome !== "saved") {
      await removeStored([key]);
      return { usage: r.usage, result: { [outcome]: true } };
    }
    return { usage: r.usage, result: { key, qaScore: r.qaScore, flagged: r.flagged } };
  });
}

/** The first story page set in a place (1 when none is). */
async function firstPageIn(bookId: string, placeId: string): Promise<number> {
  const pages = await db.page.findMany({ where: { bookId, kind: "story", storyNumber: { not: null } }, orderBy: { index: "asc" }, select: { storyNumber: true, scene: true } });
  const first = pages.find((p) => (p.scene as { place?: unknown } | null)?.place === placeId);
  return first?.storyNumber ?? 1;
}

/** A page painted before the book was bought (lib/books/preview.ts) that happens in a place, as a reference picture. */
async function paintedIn(bookId: string, placeId: string): Promise<ImageData | null> {
  const pages = await db.page.findMany({ where: { bookId, kind: "story", imageStatus: "ready", imageKey: { not: null } }, orderBy: { index: "asc" }, take: OPENING_PAGES, select: { storyNumber: true, scene: true, imageKey: true, workingImageKey: true } });
  const seen = pages.length ? await pagesFromPreview(bookId, pages) : new Set<number>();
  const page = pages.find((p) => p.storyNumber != null && seen.has(p.storyNumber) && (p.scene as { place?: unknown } | null)?.place === placeId);
  // Worth having, not worth stopping for.
  return page ? loadImage(page.workingImageKey ?? page.imageKey!).then(toReference).catch(() => null) : null;
}

/** No set picture after every try: the pages are drawn as before, with the set's words but nothing to copy. */
export async function setGaveUp(job: GenerationJob) {
  if (!job.bookId) return;
  const bookId = job.bookId;
  await db.$transaction(async (tx) => {
    const book = await tx.book.findUnique({ where: { id: bookId } });
    if (!book || plateOf(book)) return;
    await tx.book.update({ where: { id: book.id }, data: { outline: { ...((book.outline ?? {}) as object), setPlate: { failed: true } } as unknown as Prisma.InputJsonValue } });
    await queuePictures(book, tx);
  });
}
