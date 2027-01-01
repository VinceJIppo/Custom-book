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
import { familyWord, grownUpCall, hasName, tokens } from "./familyNames";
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

/** key: where it is stored. usd: what it cost to draw and check. */
const Drawn = { key: z.string().min(1), usd: z.number().min(0).default(0) };
const ReferencesSchema = z.object({
  places: z.array(z.object({ id: z.string().min(1), ...Drawn })).default([]),
  /** who: "hero" or the cast member's id. value: what their plan says they wear. from: the drawing of them it was made from. */
  outfits: z.array(z.object({ who: z.string().min(1), subject: z.string().min(1), value: z.string().min(1), outfit: z.string().min(1), from: z.string().min(1), ...Drawn })).default([]),
  people: z.array(z.object({ name: z.string().min(1), ...Drawn })).default([]),
  /** Those that couldn't be drawn, or came out wrong twice: not tried again. */
  skipped: z.array(z.object({ id: z.string().min(1) })).default([]),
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

const SHEET_CLOTHES = "the same clothes as in the attached character drawing";
const USUAL = /^wears\s+(?:(?:his|her|their|its|the)\s+)?(?:usual\s+(?:outfit|clothes)(?:\s+(?:from|on)\s+(?:the|his|her|their|its)\s+(?:character\s+)?sheet)?|(?:outfit|clothes)\s+(?:from|on)\s+(?:the|his|her|their|its)\s+(?:character\s+)?sheet)/i;
const LEFT_OUT = /\b(?:no|not|without)\b(?:(?!\b(?:but|plus)\b)[^,;])*/gi;
const TAKEN_OFF = /(?<!-)\b(?:off(?!-|\s+white)|removed|put away|hung up)\b/i;

/** The clothes in what a plan says someone wears, to draw them in, or "" when they are the ones on their own drawing. */
export function outfitIn(value: string): string {
  const usual = USUAL.exec(value);
  const extra = usual ? value.slice(usual[0].length) : value.replace(/^wears\s+/i, "");
  const added = extra
    .replace(LEFT_OUT, "")
    .split(/[,;]|\b(?:and|but|plus|with)\b/i)
    .filter((part) => !TAKEN_OFF.test(part))
    .join(" ")
    .replace(/\b(?:just|only|now|again|still)\b/gi, "");
  if (!/\p{L}/u.test(added)) return "";
  return usual ? `${SHEET_CLOTHES}${extra}` : extra.trim();
}

/** The same clothes in words, for the notes sent beside the drawing: what their sheet says they usually wear, and what is added. */
export function dressedBible(bible: CharacterBible | null, outfit: string): CharacterBible | null {
  return bible && { ...bible, signatureOutfit: outfit.replace(SHEET_CLOTHES, bible.signatureOutfit.trim().replace(/\.+$/, "")) };
}

const beforeNote = (s: string) => s.split("(")[0].trim();
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Everyone in the book who has (or may have) an approved drawing. names: theirs, the one the words use first.
 * called: what they are to the star and what the words call them ("Pop", "Godmother", "Grandma Linda").
 */
function realPeople(ctx: StoryContext) {
  const cast = ctx.cast ?? [];
  const called = (rel: string | null | undefined, call = "") => [beforeNote(rel ?? ""), familyWord(rel)?.word ?? "", call].filter(Boolean);
  return [
    { who: "hero", names: guideNames({ star: true, member: null }, ctx), called: called(ctx.child.relationship), dressed: !heroIsPet(ctx.child) && !ctx.child.newborn },
    ...cast.map((m) => ({
      who: m.id,
      names: guideNames({ star: false, member: m }, ctx),
      called: called(m.relationship, m.kind === "grownup" ? grownUpCall(m, cast) : ""),
      dressed: m.kind !== "pet" && !m.newborn,
    })),
  ];
}
type RealPerson = ReturnType<typeof realPeople>[number];

/**
 * Whose clothes the plan means: the one called exactly that, else the only one whose own names hold every
 * word of it ("Grandma" for Grandma Rose). Never someone whose name is only part of it: "Theo's teddy bear"
 * and "Rosie Rumble" are not Theo and Rosie.
 */
function wearerOf(subject: string, people: RealPerson[]): RealPerson | undefined {
  const name = beforeNote(subject);
  const note = subject.slice(subject.indexOf("(") + 1);
  const exact = people.filter((p) => [...p.names, ...p.called].some((n) => same(n, name)));
  // A son and his dad are both Sam: "Sam (Dad)" says which, and "Sam" alone is whoever the words call that.
  if (exact.length > 1 && subject.includes("(") && !/\b(?:hero|star|child|kid|boy|girl|son|daughter)\b|\d/i.test(note)) {
    const said = familyWord(note);
    const meant = exact.filter((p) =>
      [...p.names, ...p.called].some((n) => {
        const f = said && familyWord(n);
        return !same(n, name) && (hasName(note, n) || (!!f && (same(f.word, said.word) || (!!f.family && f.family === said.family))));
      }),
    );
    return meant.length === 1 ? meant[0] : undefined;
  }
  const first = people.filter((p) => p.names[0] && same(p.names[0], name));
  if (first.length === 1) return first[0];
  if (exact.length) return exact.length === 1 ? exact[0] : undefined;
  const all = tokens(name);
  const holds = people.filter((p) => {
    const own = new Set([...p.names, ...p.called.filter((c) => !/['’]s\b/.test(c))].flatMap(tokens));
    return all.length > 0 && all.every((w) => own.has(w));
  });
  return holds.length === 1 ? holds[0] : undefined;
}

/** Could this name from the book's character guide be someone in the family? Then it is never drawn as made up. */
function isReal(name: string, people: RealPerson[]): boolean {
  const all = people.flatMap((p) => p.names);
  const bare = beforeNote(name);
  return people.some((p) => p.called.some((c) => same(c, bare)) || p.names.some((n) => same(n, bare) || mentions(name, n, all) || mentions(n, name, all)));
}

const NO_NAME = /^(?:(?:the|an?)\s+)?(?:grown[- ]?up|adult)s?(?:['’]s?\s+.+|\s+(?:[\p{L}-]+\s+)*(?:hands?|arms?|legs?|lap|sleeves?|voice)(?:\s.*)?)?$/iu;
const FACE_HIDDEN =
  /\bface\s+(?:is\s+|are\s+)?(?:never|not|out\s+of)\b|\bnever\s+(?:show(?:s|n)?\s+)?(?:an?|the|his|her|their)\s+(?:clear\s+)?face\b|\bonly\s+(?:ever\s+)?(?:seen|shown)\s+from\s+behind\b|\b(?:seen|shown)\s+only\s+from\s+behind\b|\bonly\s+(?:(?:the|his|her|their)\s+)?(?:hands?|arms?)\b/i;
/** The same said of a grown-up ("only a hand in a blue sleeve"): a robot with only one arm still has a face. */
const PART_SHOWN = /\bonly\s+(?:(?:an?|the|his|her|their)\s+)?(?:(?!(?:one|two|three|four|six|eight)\s)[\p{L}-]+\s+){0,2}(?:hands?|arms?)\b|\bface\s+(?:is\s+)?(?:always\s+)?hidden\b|\b(?:seen|shown)\s+from\s+behind\b/iu;
/** A grown-up nobody added, whom the story keeps faceless (from behind, a hand, a voice): a drawing would give them a face. */
const faceless = (c: CharacterGuide) =>
  NO_NAME.test(beforeNote(c.name)) || FACE_HIDDEN.test(`${c.species}; ${c.look}`) || (/\b(?:grown[- ]?up|adult)\b/i.test(`${c.name} ${c.species}`) && PART_SHOWN.test(c.look));

/** The made-up characters a picture shows, those its words and action name first. */
export function madeUpIn(names: string[], scene: Pick<Scene, "characters" | "action" | "mustShow" | "plan">, everyone: string[]): string[] {
  // "Pip (a small yellow duck)" is Pip, never Mother Duck too; "Old Willa's lantern" being away leaves Old Willa here.
  const isHere = (n: string) => scene.characters.some((c) => mentions(beforeNote(c), n, everyone) || hasName(c, n));
  const isAway = (n: string) => (scene.plan?.away ?? []).some((a) => mentions(beforeNote(a).replace(/(?:\p{Lu}[\p{L}\p{M}.-]*\s+)*[\p{L}\p{M}-]+['’]s(?![\p{L}\p{M}])/gu, " "), n, everyone));
  const busy = [scene.action, ...(scene.mustShow ?? [])].join(" ");
  return names
    .filter((n) => isHere(n) && !isAway(n))
    .map((n) => ({ n, rank: mentions(busy, n, everyone) ? 0 : 1 }))
    .sort((a, b) => a.rank - b.rank)
    .map((x) => x.n);
}

/** The drawing of someone in what this page's plan has them wear, if one was made from the drawing they have now. */
export function outfitOn(refs: References, set: SetSheet | null, plan: PagePlan | undefined, who: string, from: string): OutfitRef | undefined {
  if (!set || !plan) return undefined;
  return refs.outfits.find((o) => o.who === who && o.from === from && wearsIn(set, plan, o.subject) === o.value);
}

const USUAL_CLOTHES = /\b(?:usual|normal|regular|own|everyday|ordinary)\s+(?:\p{L}+\s+)?(?:clothes|clothing|outfits?)\b/iu;
/** Where a parent's note turns to something else. */
const CLAUSES = /[.,;:!?\n]+|\bbut\b|\band\s+(?=(?:keep|leave|put|make|give|add|let|take|change|remove|have)\b)/i;
const words = (s: string) => new Set(s.split(" "));
/** What may stand between "no" or "off" and the clothes. */
const BETWEEN = words("of in on be wear wearing wears have having need want a an the his her their any that those this these");
/** Words in an outfit that name no piece of clothing. */
const PLAIN = words("with from same clothes as attached character drawing plus and over under up down hood light dark bright pale white black brown grey gray blue navy teal red green yellow gold orange pink purple silver cream beige stars dots spots stripes striped spotted little small big long short");
const SAYS_NO = words("no not never without shouldn't don't doesn't");
const ASKS_FOR = /\b(?:should|needs?|add|put|keep|leave|give|wears?|wearing|back|still)\b/i;

/** Does this part of a note say to leave out or take off something they wear? Saying it is missing ("he has no boots on") doesn't. */
function takesOff(clause: string[], worn: Set<string>): boolean {
  return clause.some((w, i) => {
    const before = clause[i - 1] ?? "";
    const next = clause[i + 1] ?? "";
    const kept = clause.slice(0, i).some((x) => SAYS_NO.has(x));
    if (w === "off" && worn.has(before)) return !kept;
    const asks =
      w === "no" || w === "not" ? !/^(?:is|are|was|were|has|have|had|do|does|did)$/.test(before)
      : w === "don't" || w === "doesn't" ? /^(?:need|want)$/.test(next)
      : SAYS_NO.has(w) || (!kept && (/^(?:off|remove)$/.test(w) || (/^(?:out|instead)$/.test(w) && next === "of")));
    if (!asks) return false;
    const rest = clause.slice(i + 1);
    return worn.has(rest.find((x) => !BETWEEN.has(x) && !PLAIN.has(x)) ?? "");
  });
}

/**
 * Does a parent's note ask for someone out of the clothes this page's plan has them in ("put him in his normal
 * clothes", "no raincoat", "take her hat off")? Then their own drawing is the one to copy, not the one in
 * those clothes. Read part by part: one that names nobody goes on about whoever the part before it named, or
 * everyone. others: the book's other characters. When in doubt it doesn't, and the clothes stay as on the other pages.
 */
export function notInThese(note: string | undefined, ctx: StoryContext, who: string, outfit: string, others: string[] = []): boolean {
  if (!note) return false;
  const people = realPeople(ctx);
  const worn = new Set(tokens(outfit).filter((w) => !BETWEEN.has(w) && !PLAIN.has(w)));
  let about = true;
  let asked = false;
  for (const part of note.replace(/’/g, "'").split(CLAUSES)) {
    const named = people.filter((p) => [...p.names, ...p.called].some((n) => hasName(part, n))).map((p) => p.who);
    if (named.length) about = named.includes(who);
    else if (others.some((n) => hasName(part, n))) about = false;
    if (!about) continue;
    const said = tokens(part);
    if (takesOff(said, worn)) asked = true;
    else if (said.some((w) => worn.has(w)) && ASKS_FOR.test(part)) return false;
    const usual = USUAL_CLOTHES.exec(part);
    if (usual && !/\b(?:no|not|never|instead of|rather than)\b|n't\b/i.test(part.slice(0, usual.index))) asked = true;
  }
  return asked;
}

export interface WantedReferences {
  places: SetPlace[];
  outfits: Array<Omit<OutfitRef, "key" | "usd">>;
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
    const person = wearerOf(subject, real);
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
    .filter((c) => !isReal(c.name, real) && !faceless(c))
    .map((c) => ({ c, n: roomy.filter((p) => madeUpIn([c.name], p.scene, everyone).length > 0).length }))
    .filter((x) => x.n >= 2)
    .sort((a, b) => b.n - a.n)
    .slice(0, MAX_MADE_UP)
    .map((x) => x.c);
  return { places, outfits, people };
}
