/**
 * Which of a book's drawings its chosen pages copy, so a test run (lib/samples/storyRun.ts) paints no others. It asks
 * the same questions as the code that paints a page (prepareIllustration and sceneSet), and when it can't be sure it
 * says yes: a drawing too many costs a little, and one too few would make the page unlike a real book's.
 */
import type { Book, Page } from "@prisma/client";
import { withSpecies } from "../books/appearance";
import { storyContextFor } from "../books/context";
import { heroCallName } from "../books/familyNames";
import { MAX_DRAWN_PEOPLE, madeUpIn, outfitId, wantedReferences } from "../books/references";
import { setOf } from "../books/set";
import { freshScene, wearsIn } from "../books/state";
import { bookGuide, castInScene } from "../jobs/handlers/illustrate";
import type { StoryContext } from "../providers/story/types";
import type { CastMemberSnapshot, ChildSnapshot } from "../schemas/child";
import { SceneSchema, type CharacterGuide, type Scene } from "../schemas/story";
import type { SamplePeople, SamplePerson } from "./people";

/** A picture to paint: a page's words and scene. The cover is page 0 and has no words. */
export interface Shown {
  page: number;
  text: string;
  scene: unknown;
}

/** Everyone in the family one of these pictures may show, by name, before there is a book. The star's drawing goes with every picture. */
export function familyShown(people: SamplePeople, pictures: Shown[], guide: CharacterGuide[]): Set<string> {
  const snapshot = (p: SamplePerson) => ({ kind: p.kind, nickname: p.nickname, relationship: p.relationship, pronouns: p.pronouns, age: p.age, newborn: !!p.baby, species: p.species });
  const ctx = {
    child: { ...snapshot(people.star), id: "hero", firstName: people.star.name } as unknown as ChildSnapshot,
    cast: (people.family ?? []).map((p, i) => ({ ...snapshot(p), id: String(i), name: p.name }) as unknown as CastMemberSnapshot),
  };
  return new Set([people.star.name, ...pictures.flatMap((p) => found(ctx, p.page, p.text, withSpecies(SceneSchema.parse(p.scene), guide)))]);
}

const found = (ctx: Pick<StoryContext, "child" | "cast">, page: number, words: string, scene: Scene) => castInScene(ctx, scene, heroCallName(ctx.child), { words, page: page || undefined }).map((f) => f.m.name);

/**
 * For the book itself: the family in these pages (0 is the cover), and the ids of the places, clothes and made-up
 * characters none of them copies, which the book is told it has given up on (References.skipped).
 */
export function shownIn(book: Book & { pages: Page[] }, chosen: number[]): { family: Set<string>; skip: string[] } {
  const ctx = storyContextFor(book);
  const set = setOf(book);
  const guide = bookGuide(book);
  const pages = book.pages.filter((p) => p.kind === "story" && p.storyNumber != null && SceneSchema.safeParse(p.scene).success).map((p) => ({ page: p.storyNumber!, text: p.text, scene: withSpecies(freshScene(p, book), guide) }));
  const cover = SceneSchema.safeParse((book.outline as { coverScene?: unknown } | null)?.coverScene);
  const pictures = [...pages.filter((p) => chosen.includes(p.page)), ...(chosen.includes(0) && cover.success ? [{ page: 0, text: "", scene: withSpecies(cover.data, guide) }] : [])];
  const here = new Map(pictures.map((p) => [p.page, new Set(found(ctx, p.page, p.text, p.scene))]));
  const family = new Set([ctx.child.firstName, ...[...here.values()].flatMap((names) => [...names])]);
  if (!set) return { family, skip: [] };

  const cast = ctx.cast ?? [];
  const wanted = wantedReferences({
    ctx,
    set,
    guide,
    pages,
    drawings: new Map([["hero", book.characterSheetId] as const, ...cast.map((m) => [m.id, m.characterSheetId] as const)].flatMap(([who, id]) => (id ? [[who, id] as const] : []))),
    room: (p) => MAX_DRAWN_PEOPLE - 1 - found(ctx, p.page, p.text, p.scene).length,
  });

  const own = new Set([...wanted.places.map((p) => p.id), ...(ctx.theme.fixedPictures ?? []).filter((f) => f.kind === "place").map((f) => f.id)]);
  const places = new Set<string>();
  for (const p of pictures) {
    const at = p.page ? (p.scene.place ?? "") : "";
    if (own.has(at)) places.add(at);
    // Any other picture outdoors matches the main place, except one far from home.
    else if (!set.places.find((x) => x.id === at)?.indoor && !(ctx.theme.journey && at !== set.platePlace)) places.add(set.platePlace);
  }
  const worn = (o: (typeof wanted.outfits)[number]) => {
    const name = cast.find((m) => m.id === o.who)?.name;
    return pictures.some((p) => wearsIn(set, p.scene.plan, o.subject) === o.value && (o.who === "hero" || !!here.get(p.page)?.has(name ?? "")));
  };
  const everyone = guide.map((c) => c.name);
  return {
    family,
    skip: [
      ...wanted.places.filter((p) => !places.has(p.id)).map((p) => `place:${p.id}`),
      ...wanted.outfits.filter((o) => !worn(o)).map(outfitId),
      ...wanted.people.filter((c) => !pictures.some((p) => madeUpIn([c.name], p.scene, everyone).length)).map((c) => `person:${c.name}`),
    ],
  };
}
