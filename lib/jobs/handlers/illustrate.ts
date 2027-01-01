import type { Book, GenerationJob, Page, Prisma } from "@prisma/client";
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
import { completeGuide, guideFor, guideLines, mentions, withSpecies } from "../../books/appearance";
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
import { snapshotPage } from "../../books/pages";
import { parentAsked } from "../../books/pictureNotes";
import type { JobOutcome } from "../types";
import { olderSheetCheck } from "../../providers/image/prompt";
import { VIGNETTE_STYLES, babyGrows, babyRides, playsBaby, type ArtStyle } from "../../schemas/theme";
import { newSteps } from "../../books/newSteps";
import { withCarAsk } from "../../books/car";
import type { CastLineup, CastRef, EditCastRef, EditRequest, IllustrationRequest, SceneSet, StoryContextForArt } from "../../providers/image/types";
import { failedAsks, type PersonProblem } from "../../providers/vision/types";
import { hardPagesOf } from "../../providers/anthropic/storyPrompts";
import { buildLineup, MAX_LINEUP } from "../../images/lineup";
import type { WithUsage } from "../../providers/types";
import { hairLengthText, heroIsGrownUp, heroSpecies, isGrandparent, type CastMemberSnapshot } from "../../schemas/child";
import { keepText, referenceDrawing, sceneSet, setCheckText, setOf } from "../../books/set";
import { MAX_DRAWN_PEOPLE, dressedBible, madeUpIn, outfitOn, referencesOf, type OutfitRef } from "../../books/references";
import { blockedWaySketch } from "../../books/sketch";
import { freshScene, spotOrderText } from "../../books/state";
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
  extra: { words?: string; asked?: string; page?: number; retired?: Record<string, string>; wears?: (who: string, sheetId: string) => OutfitRef | undefined; /** Bring their usual clothes too (CastRef.usual). */ usual?: boolean } = {},
): Promise<CastRef[]> {
  const people = ctx.cast ?? [];
  if (!people.length) return [];
  const grand = heroIsGrownUp(ctx.child);
  const coStar = (m: (typeof people)[number]) => grand && m.kind === "grownup" && isGrandparent(m);
  const found = castInScene(ctx, scene, heroName, extra);
  // Each person's approved drawing and notes, or those of them in what this page has them wear (lib/books/references.ts).
  const drawings = new Map<number, { key: string | null; bible: CharacterBible | null; worn?: ImageData; usualOutfit?: string }>();
  for (const { m, order } of found) {
    if (!m.characterSheetId) continue;
    const sheet = await db.characterSheet.findUnique({ where: { id: m.characterSheetId } });
    const key = sheet && sheet.selectedIndex != null ? ((sheet.imageKeys as string[])[sheet.selectedIndex] ?? null) : null;
    const parsed = sheet?.bible ? CharacterBibleSchema.safeParse(sheet.bible) : null;
    const bible = parsed?.success ? parsed.data : null;
    const outfit = key ? extra.wears?.(m.id, m.characterSheetId) : undefined;
    const worn = outfit && (await referenceDrawing(outfit.key));
    drawings.set(order, worn ? { key, bible: dressedBible(bible, outfit.outfit), worn, usualOutfit: bible?.signatureOutfit } : { key, bible });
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
    const image = key && own.has(order) ? (drawing?.worn ?? (await toReference(await loadImage(key)))) : null;
    const usual = extra.usual && drawing?.worn ? await referenceDrawing(key!) : undefined;
    const slot = key ? slots.get(order) : undefined;
    const name = m.nickname || m.name;
    // A grown-up the words may call by their role ("Mom") is labeled with both.
    const called = m.relationship?.split("(")[0].trim();
    const role = m.kind === "grownup" && called && !name.toLowerCase().includes(called.toLowerCase()) ? ` (${called})` : "";
    const sheetImage = slot
      ? drawing?.worn ?? await loadImage(key!).catch((err) => {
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
      ...(usual ? { usual, usualOutfit: drawing?.usualOutfit } : {}),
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
      others.push({ name: p.name, label: c?.label ?? "", image: await toReference(o.drawings.get(p.name)!), ...(c?.usual ? { usual: c.usual } : {}), ...(c?.kind ? { kind: c.kind } : {}), ...(c?.newborn ? { newborn: true } : {}), ...(c?.species ? { species: c.species } : {}) });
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
  /** The page's own questions it still fails, as its notes say them. */
  failed: string[];
  /** The picture kept should have been checked, and no check of it came back. */
  unchecked: boolean;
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
  /** When editing, what the parent asked for in the changes before this one: no check may undo it. */
  askedBefore?: string[];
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
  /** The story's own yes or no questions for this picture (asksFor): always checked, and one it fails is painted once more. */
  ask?: string[];
  /** How the story's maker says to draw it so that it passes them. */
  show?: string;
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

/**
 * The made-up characters this picture shows, each with the one drawing of them the whole book copies
 * (lib/books/references.ts). The image service keeps the likeness of only so many characters in a picture, so
 * they get the places the family leaves free, and none on a crowded page with a family lineup.
 */
async function madeUpRefs(book: Book, scene: Scene, hero: boolean, cast: CastRef[], asked = ""): Promise<CastRef[]> {
  const drawn = referencesOf(book).people;
  const room = MAX_DRAWN_PEOPLE - (hero ? 1 : 0) - cast.filter((c) => c.image).length;
  if (!drawn.length || room <= 0 || cast.some((c) => c.lineupSlot)) return [];
  const guide = bookGuide(book);
  const refs: CastRef[] = [];
  const here = madeUpIn(drawn.map((d) => d.name), { ...scene, action: `${scene.action} ${asked}` }, guide.map((c) => c.name));
  for (const name of here.slice(0, room)) {
    const image = await referenceDrawing(drawn.find((d) => d.name === name)!.key);
    if (image) refs.push({ name, label: guide.find((c) => c.name === name)?.species ?? "someone in the story", madeUp: true, image, bible: null });
  }
  return refs;
}

/** Everything the image model needs for one new picture. Shared by single pictures and overnight batches. */
export async function prepareIllustration(args: ArtArgs) {
  const { book } = args;
  const ctx = storyContextFor(book);
  const target = artTargetPx(args);
  const aspect = args.aspectOverride ?? target.aspect;
  // The set picture is drawn from words only: no character sheet and nobody from the cast.
  const approved = args.kind === "set" ? null : await characterFor(book);
  // Someone this page's plan has in other clothes is copied from the drawing of them in those clothes, so they match on every page.
  const refs = referencesOf(book);
  const wears = (who: string, sheetId: string) => outfitOn(refs, setOf(book), args.scene.plan, who, sheetId);
  const outfit = approved && book.characterSheetId ? wears("hero", book.characterSheetId) : undefined;
  const worn = outfit && (await referenceDrawing(outfit.key));
  const character = approved && worn ? { image: worn, bible: dressedBible(approved.bible, outfit.outfit) } : approved;
  const childName = heroCallName(ctx.child);
  // The parent's note may ask for the usual clothes, so everyone's own drawing goes too (lib/providers/image/prompt.ts usualLines).
  const heroUsual = args.note && approved && worn ? approved.image : undefined;
  // Someone drawn again since the book was made: what their earlier drawing had is left out (lib/books/realLooks.ts).
  const looks = args.kind === "set" ? null : await bookLooks(book);
  const asked = [args.note, args.fix].filter(Boolean).join(" ");
  const family = args.kind === "set" ? [] : await castRefsFor(ctx, args.scene, childName, { words: args.story?.pageText, asked, page: args.pageNumber ?? undefined, retired: looks?.retired, wears, usual: !!args.note });
  const madeUp = args.kind === "set" ? [] : await madeUpRefs(book, args.scene, !!character, family, asked);
  const { cast, lineup, drawings } = await withLineup([...family, ...madeUp], { book: book.id, label: args.label });
  // An edit ("Change this picture") sends the drawings of the people its note names, at most 3 beside the
  // hero's sheet (the image model keeps at most 4 people's likeness), so "add Anthony" has him to copy.
  const askedFor =
    args.editFrom && args.note && args.kind !== "set"
      ? [
          ...castInScene(ctx, args.scene, childName, { asked: args.note }).filter((f) => f.rank >= 3).map((f) => f.m.nickname || f.m.name),
          ...madeUp.filter((c) => mentions(args.note!, c.name, bookGuide(book).map((g) => g.name))).map((c) => c.name),
        ]
      : [];
  // "No raincoats, they're indoors" names nobody: whoever is in other clothes than usual goes along too, in the
  // places left, and past those in words.
  const dressed = args.editFrom ? cast.filter((c) => c.usual && !c.away) : [];
  const editCast: EditCastRef[] = [];
  for (const name of new Set([...askedFor, ...dressed.map((c) => c.name)])) {
    const d = drawings.get(name);
    const c = cast.find((x) => x.name === name);
    if (!d || !c || editCast.length >= 3) continue;
    editCast.push({ name, label: c.label, image: await toReference(d), ...(c.usual ? { usual: c.usual } : {}), ...(c.kind ? { kind: c.kind } : {}), ...(c.newborn ? { newborn: true } : {}), ...(c.species ? { species: c.species } : {}) });
  }
  const editOthers = dressed.flatMap((c) => (c.usualOutfit && !editCast.some((e) => e.name === c.name) ? [{ name: c.name, usualOutfit: c.usualOutfit }] : []));
  const found = args.set ?? (await sceneSet(book, ctx, args.scene, args.pageNumber ?? null));
  // A set picture whose way a prop blocks gets a layout sketch of where the way, the prop and its gap go (a way
  // through the land: a room with a blocked door goes by its words). It goes alone: a page painted before the
  // thing arrived shows the way clear.
  const sketch = args.kind === "set" && !found.sketch && !found.indoor ? await blockedWaySketch(found, aspect) : null;
  const set = sketch ? { ...found, painted: undefined, sketch: { image: sketch.image, ...sketch.info } } : found;
  const ask = babyRides(ctx) ? withCarAsk(args.ask ?? [], args.scene, set?.plate?.same ? set.place?.name : undefined) : (args.ask ?? []);
  const request = (note?: string): IllustrationRequest => ({
    characterRef: character?.image ?? null,
    ...(heroUsual ? { heroUsual } : {}),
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
    ...(ask.length ? { ask } : {}),
    ...(ask.length && args.show ? { show: args.show } : {}),
    story: args.story,
    cast,
    ...(lineup ? { lineup } : {}),
    heroNewborn: ctx.child.newborn || playsBaby(ctx) || undefined,
    heroGrows: babyGrows(ctx) || playsBaby(ctx) || undefined,
    heroOlderNow: playsBaby(ctx) || undefined,
    heroRides: babyRides(ctx) || undefined,
    heroSpecies: heroSpecies(ctx.child),
    heroGrownUp: heroIsGrownUp(ctx.child) || undefined,
    ...(lineup && !heroCounted(ctx, args.scene, childName) ? { heroInPicture: false } : {}),
    kind: args.kind,
    set,
    fix: args.fix,
  });
  return { ctx, target, character, heroUsual, childName, ask, request, set, cast, lineup, drawings, editCast, editOthers };
}

export async function renderArt(args: ArtArgs): Promise<RenderResult> {
  const { book } = args;
  const { ctx, target, character, heroUsual, childName, ask, request, set, cast, lineup, drawings, editCast, editOthers } = await prepareIllustration(args);
  const image = getImageProvider();
  const usages: Usage[] = [];
  let draws = 0;
  const maxDraws = getConfig().MAX_DRAWS_PER_PICTURE;
  /** All the parent asked for in this picture, one change after another. */
  const wishes = args.askedBefore?.length ? `(one after another; where two disagree only the last one counts) ${[...args.askedBefore, args.note].filter(Boolean).join(" ")}` : args.note;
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
  /** One edit of `src`: the hero's sheet, then `others`' drawings. inWords: what more people usually wear. */
  const editOf = async (src: ImageData, instruction: string, others: EditCastRef[], inWords: EditRequest["others"] = []) => {
    stopIfDrawnOut();
    const r = await image.editIllustration({
      image: await toReference(src),
      instruction,
      characterRef: character?.image ?? null,
      ...(heroUsual ? { heroUsual } : {}),
      ...(others.length ? { cast: others } : {}),
      ...(inWords.length ? { others: inWords } : {}),
      style: book.style as ArtStyle,
      childName,
      textZone: args.textZone,
      targetPx: target,
      heroNewborn: ctx.child.newborn || playsBaby(ctx) || undefined,
      heroGrows: babyGrows(ctx) || playsBaby(ctx) || undefined,
      heroOlderNow: playsBaby(ctx) || undefined,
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
    if (args.editFrom) return editOf(args.editFrom, note ?? "Improve the picture.", editCast, editOthers);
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
    let failed: string[] = [];
    let unchecked = false;
    /** False: only the page's own questions count (a book's first pages, before it is bought). */
    const checkAll = args.check !== false || !!lineup;

    const heroInScene = heroInPicture(ctx, args.scene, childName);
    const canCheck =
      getConfig().CONSISTENCY_QA && working.mimeType !== "image/svg+xml" && (checkAll || ask.length > 0);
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
      // check reads every drawing too, so it has twice the room, and the page's own questions are a look of their own.
      const checkCap = checkCeilingUsd(vision.model, (VISION_CHECK_USD[vision.name] ?? 0.03) * ((people ? 2 : 1) + (ask.length ? 1 : 0)));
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
          // A star who is older now than in the story is told apart from their sheet first.
          continuity: [sheet && playsBaby(ctx) ? olderSheetCheck(childName) : "", args.scene.continuity ?? "", ...(args.story?.characters ?? []), setCheckText(set)].filter(Boolean).join(" "),
          // A newborn hero drawn older (standing, walking, sitting up alone) is drift.
          heroNewborn: ctx.child.newborn || playsBaby(ctx) || undefined,
          heroGrows: babyGrows(ctx) || playsBaby(ctx) || undefined,
          heroRides: babyRides(ctx) || undefined,
          heroSpecies: heroSpecies(ctx.child),
          heroGrownUp: heroIsGrownUp(ctx.child) || undefined,
          // What the parent asked for on this picture is never counted as a mistake.
          parentNote: wishes,
          subject: args.kind,
          ...(planCheck.length ? { plan: planCheck, changed: plan?.changed ?? [], spotOrder: spotOrderText(set.place) } : {}),
          ...(people ? { people } : {}),
          ...(ask.length ? { ask } : {}),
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
      const wrongAsks = (c: Awaited<ReturnType<typeof check>>) => failedAsks(c).length;
      const bad = (c: Awaited<ReturnType<typeof check>>) => (checkAll ? !c.ok : wrongAsks(c) > 0);
      let result = await safeCheck(working);
      if (!result) {
        // Nobody has looked at it, so the parent is asked to: it never stops the book.
        qaIssues = ["Not checked: the picture check was unavailable"];
        unchecked = flagged = newSteps(ctx.theme);
      } else if (bad(result)) {
        // One automatic redraw, telling the model exactly what was wrong.
        const fixes: string[] = [];
        // Someone missing or drawn like someone else, and nothing else: the fix passes below mend just them.
        const peopleOnly =
          !!result.people?.length && (!result.likeness || result.likeness.score >= CONSISTENCY_THRESHOLD) && result.story.score >= STORY_MATCH_THRESHOLD && !result.plan?.length && !wrongAsks(result);
        // What the story's own questions found comes first: this is the picture's hard part.
        if (wrongAsks(result))
          fixes.push(`Every one of these must be a clear yes, seen in the picture itself: ${failedAsks(result).map((a) => `${a.question}${a.how ? ` (the last picture: ${a.how.replace(/\.$/, "")})` : ""}`).join(" ")}`);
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
                : playsBaby(ctx)
                  ? `${childName} must be the baby of this story, with the hair color, eye color and skin tone of the character sheet.`
                  : `${childName} must match the character sheet (face, hair and skin tone).`,
          );
        if (result.story.missing.length)
          fixes.push(
            `${args.kind === "set" ? "The picture must match the place's description" : "The picture must match the words on the page"}. Fix: ${result.story.missing.join("; ")}.`,
          );
        if (result.plan?.length) fixes.push(`The picture must follow this page's plan: ${result.plan.join("; ")}.`);
        // In "flag" mode (the default) the parent decides whether to redraw. The set picture is always
        // redrawn once: every page copies it, and the parent never sees it. So is a picture that fails one of its
        // story's own questions, or the car's (lib/books/car.ts). A continuity fix draws once, and a parent's change is never changed again for one.
        const again = wrongAsks(result) > 0 && !args.editFrom;
        if ((again || (checkAll && (getConfig().PICTURE_CHECK === "redraw" || args.kind === "set"))) && !peopleOnly && !args.oneDraw && (args.priorDraws ?? 0) + draws < maxDraws) {
          const second = await draw(
            `Important corrections: ${fixes.join(" ")}`,
          );
          const secondResult = await safeCheck(second);
          // A redraw that passes always beats the first picture (which failed). Otherwise the higher score
          // wins, and on a tie the redraw is kept unless it breaks more of the page's plan. With no plan this
          // is exactly as before: there a passing redraw always scores higher than a failing first picture.
          // Before all of that, the one that fails fewer of its story's own questions wins.
          const better = (b: NonNullable<typeof secondResult>, a: NonNullable<typeof secondResult>) =>
            wrongAsks(b) !== wrongAsks(a) ? wrongAsks(b) < wrongAsks(a) : (b.ok && !a.ok) || scoreOf(b) > scoreOf(a) || (scoreOf(b) === scoreOf(a) && (b.plan?.length ?? 0) <= (a.plan?.length ?? 0));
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
          // Adding someone mustn't undo what the parent asked for, such as the raincoats off.
          edit: (src, instruction, others) => editOf(src, wishes ? `${instruction} Keep what the parent asked for in this picture: ${wishes}` : instruction, others),
          check: safeCheck,
          noWorse: (a, b) =>
            wrongAsks(a) <= wrongAsks(b) &&
            (a.likeness?.score ?? 1) >= Math.min(b.likeness?.score ?? 1, CONSISTENCY_THRESHOLD) &&
            a.story.score >= Math.min(b.story.score, STORY_MATCH_THRESHOLD) &&
            (a.plan?.length ?? 0) <= (b.plan?.length ?? 0),
          // What the parent's note asked about someone wins over the head count (it may take them out).
          // Someone an earlier change took out is not reported missing: the check is told of every change.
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
        failed = failedAsks(result).map((a) => `Question: ${a.question}${a.how ? ` (the picture shows: ${a.how.replace(/\.$/, "")})` : ""}`);
        qaIssues = [
          ...failed,
          ...(result.likeness?.issues ?? []).map((i) => `Likeness: ${i}`),
          ...result.story.missing.map((m) => `Story: ${m}`),
          ...(result.plan ?? []).map((l) => `Plan: ${l}`),
          ...(result.people ?? []).map((p) => `People: ${p.name} ${p.status === "missing" ? "is missing" : p.status === "twice" ? "is drawn twice" : "looks like someone else"}${p.seen ? ` (${p.seen.replace(/\.$/, "")})` : ""}`),
        ];
        flagged = bad(result);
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
      failed,
      unchecked,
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

/**
 * The story's own yes or no questions for a picture (starter.hardPages; null is the cover). A page whose words
 * were changed or that moved since the plans were made holds another moment, so it has none.
 */
function asksFor(book: Book, page: Pick<Page, "storyNumber" | "text"> | null): { ask?: string[]; show?: string } {
  const artText = (book.outline as { artText?: Record<string, string> } | null)?.artText;
  if (page && (page.storyNumber == null || (artText && artText[String(page.storyNumber)] !== page.text))) return {};
  const hard = hardPagesOf(storyContextFor(book)).find((h) => h.page === (page?.storyNumber ?? 0));
  return hard ? { ask: hard.ask, ...(hard.show ? { show: hard.show } : {}) } : {};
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
    ...asksFor(page.book, page),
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
    ...asksFor(book, null),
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
  const askedBefore = await parentAsked(page);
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
    askedBefore,
    story: await storyFor(page.book, page),
    priorDraws: priorDraws(job),
    pageNumber: page.storyNumber,
    ...asksFor(page.book, page),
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
    // The cover has no row of its own to flag, so what its check found is kept beside the plans.
    if (r.flagged) log.warn("A cover didn't pass its picture check", { book: book.id, issues: r.qaIssues.length, unchecked: r.unchecked });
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
            outline: { ...((fresh.outline ?? {}) as object), coverFit: "below-title", coverVersion, coverCheck: r.flagged ? { issues: r.qaIssues, score: r.qaScore } : null } as unknown as Prisma.InputJsonValue,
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
    return { usage: r.usage, result: { key, qaScore: r.qaScore, flagged: r.flagged } };
  });
}
