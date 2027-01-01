/**
 * The drawings every page of a book copies, made once before the first page (lib/jobs/handlers/set.ts):
 * each place two or more pages happen in, with nobody in it; each person in clothes they wear for two or
 * more pages that aren't on their own drawing (a raincoat, pajamas); and each character the story made
 * up. The image service draws one page at a time and remembers none of them, so whatever it is only told
 * in words comes out a little different on every page.
 *
 * They are kept in Book.outline.references. Book.outline.setPlate (lib/books/set.ts) names the main place's
 * picture and says that they are all settled. Everything here is plain code.
 */
import type { Book } from "@prisma/client";
import { z } from "zod";
import type { StoryContext } from "../providers/story/types";
import { heroIsPet } from "../schemas/child";
import type { CharacterBible, CharacterGuide, PagePlan, Scene, SetPlace, SetSheet } from "../schemas/story";
import { mentions } from "./appearance";
import { guideNames } from "./realLooks";
import { wearsIn } from "./state";

/** At most this many of each are drawn for one book. */
export const MAX_PLACES = 4;
export const MAX_OUTFITS = 6;
export const MAX_MADE_UP = 3;
/**
 * At most this many drawn characters go with one picture, the hero among them: the family has the first four
 * places (castRefsFor in lib/jobs/handlers/illustrate.ts) and made-up characters the rest. Five still come out right.
 */
export const MAX_DRAWN_PEOPLE = 5;

/** key: where it is stored. draws: how many pictures it took (each one is paid for). */
const Drawn = { key: z.string().min(1), draws: z.number().int().min(0).default(1) };
const ReferencesSchema = z.object({
  places: z.array(z.object({ id: z.string().min(1), ...Drawn })).default([]),
  /** who: "hero" or the cast member's id. value: what their plan says they wear. from: the drawing of them it was made from. */
  outfits: z.array(z.object({ who: z.string().min(1), subject: z.string().min(1), value: z.string().min(1), outfit: z.string().min(1), from: z.string().min(1), ...Drawn })).default([]),
  people: z.array(z.object({ name: z.string().min(1), ...Drawn })).default([]),
  /** Those that couldn't be drawn, or came out wrong twice: not tried again. */
  skipped: z.array(z.object({ id: z.string().min(1), draws: z.number().int().min(0).default(0) })).default([]),
});
export type References = z.infer<typeof ReferencesSchema>;
export type OutfitRef = References["outfits"][number];

/** The book's reference drawings so far (none for books made before them). */
export function referencesOf(book: Pick<Book, "outline">): References {
  const parsed = ReferencesSchema.safeParse((book.outline as { references?: unknown } | null)?.references ?? {});
  return parsed.success ? parsed.data : { places: [], outfits: [], people: [], skipped: [] };
}

/** Which outfit it is: whose, what they wear, and the drawing of them it is made from. */
export const outfitId = (o: Pick<OutfitRef, "who" | "value" | "from">) => `outfit:${o.who}|${o.from}|${o.value}`;

/** How many pictures they took. */
export const drawsIn = (r: References) => [...r.places, ...r.outfits, ...r.people, ...r.skipped].reduce((n, x) => n + x.draws, 0);

const SHEET_CLOTHES = "the same clothes as in the attached character drawing";
const USUAL = /^wears\s+(?:(?:his|her|their|its|the)\s+)?(?:usual\s+(?:outfit|clothes)(?:\s+(?:from|on)\s+(?:the|his|her|their|its)\s+(?:character\s+)?sheet)?|(?:outfit|clothes)\s+(?:from|on)\s+(?:the|his|her|their|its)\s+(?:character\s+)?sheet)/i;
const LEFT_OUT = /\b(?:no|not|without)\b[^,;]*/gi;

/** The clothes in what a plan says someone wears, to draw them in, or "" when they are the ones on their own drawing. */
export function outfitIn(value: string): string {
  const usual = USUAL.exec(value);
  const extra = usual ? value.slice(usual[0].length) : value.replace(/^wears\s+/i, "");
  const added = extra.replace(LEFT_OUT, "").replace(/\b(?:and|but|plus|with|just|only|now|again|still)\b/gi, "");
  if (!/\p{L}/u.test(added)) return "";
  return usual ? `${SHEET_CLOTHES}${extra}` : extra.trim();
}

/** The same clothes in words, for the notes sent beside the drawing: what their sheet says they usually wear, and what is added. */
export function dressedBible(bible: CharacterBible | null, outfit: string): CharacterBible | null {
  return bible && { ...bible, signatureOutfit: outfit.replace(SHEET_CLOTHES, bible.signatureOutfit.trim().replace(/\.+$/, "")) };
}

/** Everyone in the book who has (or may have) an approved drawing, by all they are called. */
function realPeople(ctx: StoryContext) {
  return [
    { who: "hero", names: guideNames({ star: true, member: null }, ctx), dressed: !heroIsPet(ctx.child) && !ctx.child.newborn },
    ...(ctx.cast ?? []).map((m) => ({ who: m.id, names: guideNames({ star: false, member: m }, ctx), dressed: m.kind !== "pet" && !m.newborn })),
  ];
}

/** Which of them a name in the plan is: the one called exactly that, else the only one it can be. */
function whoIs(name: string, people: ReturnType<typeof realPeople>) {
  const all = people.flatMap((p) => p.names);
  const same = people.filter((p) => p.names.some((n) => n.toLowerCase() === name.trim().toLowerCase()));
  const found = same.length ? same : people.filter((p) => p.names.some((n) => mentions(name, n, all) || mentions(n, name, all)));
  return { one: found.length === 1 ? found[0] : undefined, any: found.length > 0 };
}

/** The made-up characters a picture shows, those its words and action name first. */
export function madeUpIn(names: string[], scene: Pick<Scene, "characters" | "action" | "mustShow" | "plan">, everyone: string[]): string[] {
  const here = scene.characters.join(" ");
  const busy = [scene.action, ...(scene.mustShow ?? [])].join(" ");
  return names
    .filter((n) => mentions(here, n, everyone) && !(scene.plan?.away ?? []).some((a) => mentions(a.split("(")[0], n, everyone)))
    .map((n) => ({ n, rank: mentions(busy, n, everyone) ? 0 : 1 }))
    .sort((a, b) => a.rank - b.rank)
    .map((x) => x.n);
}

/** The drawing of someone in what this page's plan has them wear, if one was made from the drawing they have now. */
export function outfitOn(refs: References, set: SetSheet | null, plan: PagePlan | undefined, who: string, from: string): OutfitRef | undefined {
  if (!set || !plan) return undefined;
  return refs.outfits.find((o) => o.who === who && o.from === from && wearsIn(set, plan, o.subject) === o.value);
}

export interface WantedReferences {
  places: SetPlace[];
  outfits: Array<Omit<OutfitRef, "key" | "draws">>;
  people: CharacterGuide[];
}

interface BookPage {
  page: number;
  scene: Scene;
  text: string;
}

/**
 * What to draw before the pages. drawings: each person's approved drawing by who they are ("hero" or the
 * cast member's id). room: how many more drawn people this page's picture has room for.
 */
export function wantedReferences(o: {
  ctx: StoryContext;
  set: SetSheet;
  guide: CharacterGuide[];
  pages: BookPage[];
  drawings: Map<string, string>;
  room: (page: BookPage) => number;
}): WantedReferences {
  const { set, pages } = o;
  // The main place always (the land on every other outdoor page matches it), then the busiest.
  const pagesAt = (id: string) => pages.filter((p) => p.scene.place === id).length;
  const places = set.places
    .map((place) => ({ place, main: place.id === set.platePlace, n: pagesAt(place.id) }))
    .filter((p) => p.main || p.n >= 2)
    .sort((a, b) => Number(b.main) - Number(a.main) || b.n - a.n)
    .slice(0, MAX_PLACES)
    .map((p) => p.place);

  const real = realPeople(o.ctx);
  const worn = new Map<string, WantedReferences["outfits"][number] & { n: number }>();
  for (const subject of new Set(set.states.filter((t) => t.aspect === "wears").map((t) => t.subject))) {
    const person = whoIs(subject, real).one;
    const from = person?.dressed ? o.drawings.get(person.who) : undefined;
    if (!person || !from) continue;
    for (const { scene } of pages) {
      const value = wearsIn(set, scene.plan, subject);
      const outfit = value && outfitIn(value);
      if (!outfit) continue;
      const id = `${person.who}|${value}`;
      worn.set(id, { who: person.who, subject, value, outfit, from, n: (worn.get(id)?.n ?? 0) + 1 });
    }
  }
  const outfits = [...worn.values()]
    .filter((x) => x.n >= 2)
    .sort((a, b) => b.n - a.n)
    .slice(0, MAX_OUTFITS)
    .map(({ n: _pages, ...x }) => x);

  const everyone = o.guide.map((c) => c.name);
  const roomy = pages.filter((p) => o.room(p) > 0);
  const people = o.guide
    .filter((c) => !whoIs(c.name, real).any)
    .map((c) => ({ c, n: roomy.filter((p) => madeUpIn([c.name], p.scene, everyone).length > 0).length }))
    .filter((x) => x.n >= 2)
    .sort((a, b) => b.n - a.n)
    .slice(0, MAX_MADE_UP)
    .map((x) => x.c);
  return { places, outfits, people };
}
