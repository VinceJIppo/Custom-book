/**
 * Reads a parent's note on a picture for one thing: does it ask for someone out of the clothes this page's
 * plan has them in ("put him in his normal clothes", "no raincoat", "take her hat off")? Then the drawing to
 * copy is their own, not the one in those clothes (lib/books/references.ts). Plain code, and careful: a note
 * that only says what is wrong ("he's not wearing his raincoat, please add it") asks for the opposite, and
 * when in doubt the clothes stay as they are on the other pages.
 */
import type { StoryContext } from "../providers/story/types";
import { nameKeys } from "./appearance";
import { hasName, tokens } from "./familyNames";
import { realPeople } from "./references";

const words = (s: string) => new Set(s.split(" "));
const USUAL_CLOTHES = /\b(?:usual|normal|regular|own|everyday|ordinary)\s+(?:\p{L}+\s+)?(?:clothes|clothing|outfits?)\b/iu;
/** Where a note turns to something else. */
const CLAUSES = /[.,;:!?\n]+|\b(?:but|so|because|while)\b|\band\s+(?=(?:keep|leave|put|make|give|add|let|take|change|remove|have)\b)/i;
/** What may stand between "no" or "off" and the clothes. */
const BETWEEN = words("of in on be wear wearing wears have having need want a an the his her their any that those this these");
/** Words in an outfit that name no piece of clothing. */
const PLAIN = words("with from same clothes as attached character drawing plus and over under up down hood light dark bright pale white black brown grey gray blue navy teal red green yellow gold orange pink purple silver cream beige stars dots spots stripes striped spotted little small big long short");
const SAYS_NO = words("no not never without shouldn't don't doesn't");
/** Words that ask for something, and words that only say how the picture is. */
const ASKS = words("should shouldn't must needs need want take remove draw redraw paint show put make dress change get let let's try leave keep");
const TELLS = words("is are was were has had got wears shows missing forgot he's she's they're there's it's that's here's");
const AFTER_IS = words("no not in without got missing wearing still also only now drawn shown");
/** "Keep the boots", "he should wear his boots". */
const WANTS_IT = /\b(?:should|needs?|add|put|keep|leave|give|wears?|wearing|back|still)\b/i;
const ADD_IT = /\badd\s+(?:it|them|those|one)\b|\b(?:put|bring|give|draw|paint)\s+(?:it|them|those)\s+(?:back|on(?!\s+(?:the|an?)\b))/i;
const TAKE_IT_OFF = /\b(?:take|get)\s+(?:it|them|that|those)\s+off\b|\b(?:remove|lose)\s+(?:it|them|that|those)\b/i;

/** Is this part of a note only saying how the picture is, up to here? The last word of either kind decides. */
function onlyTells(before: string[], worn: Set<string>): boolean {
  for (let i = before.length - 1; i >= 0; i--) {
    const w = before[i];
    if (ASKS.has(w)) return false;
    if (TELLS.has(w)) return true;
    // "They have no boots on" tells, "have him without boots" and "should have no boots" ask.
    if (w === "have" && i > 0 && !/^(?:to|should|must|shouldn't|please|you)$/.test(before[i - 1])) return true;
    // "Teddy's not wearing his boots" tells; in "take Teddy's boots off" the boots are Teddy's.
    if (w.endsWith("'s") && (AFTER_IS.has(before[i + 1] ?? "") || !before.slice(i + 1, i + 4).some((x) => worn.has(x)))) return true;
  }
  return false;
}

/** The pieces of what they wear that this part of a note asks to leave out or take off. */
function takenOff(clause: string[], worn: Set<string>): string[] {
  return clause.flatMap((w, i) => {
    const before = clause.slice(0, i);
    const next = clause[i + 1] ?? "";
    // "Don't take his boots off", "never without his boots".
    if (before.some((x) => SAYS_NO.has(x)) || onlyTells(before, worn)) return [];
    if (w === "off" && worn.has(clause[i - 1] ?? "")) return [clause[i - 1]];
    const asks = w === "don't" || w === "doesn't" ? /^(?:need|want)$/.test(next) : SAYS_NO.has(w) || /^(?:off|remove)$/.test(w) || (/^(?:out|instead)$/.test(w) && next === "of");
    const piece = asks ? clause.slice(i + 1).find((x) => !BETWEEN.has(x) && !PLAIN.has(x) && !x.endsWith("'s")) : undefined;
    return piece && worn.has(piece) ? [piece] : [];
  });
}

/** A note in parts, each about one thing: "Mom in her normal clothes and Teddy in his raincoat" is two. */
function partsOf(note: string, names: string[], worn: Set<string>): string[] {
  return note.split(CLAUSES).flatMap((part) => {
    const parts = [""];
    for (const bit of part.split(/(?=\band\s)/i)) {
      const last = parts[parts.length - 1];
      const dressed = /\b(?:clothes|clothing|outfits?)\b/i.test(last) || tokens(last).some((w) => worn.has(w));
      if (dressed && names.some((n) => hasName(bit.slice(0, n.length + 6), n))) parts.push(bit);
      else parts[parts.length - 1] += bit;
    }
    return parts;
  });
}

const noDots = (s: string) => s.replace(/’/g, "'").replace(/\b(mr|mrs|ms|mx|dr|st|prof|capt)\./gi, "$1");

/**
 * outfit: what this page's plan has `who` in. others: the book's other characters. Read part by part: one
 * that names nobody goes on about whoever the part before it named, or everyone.
 */
export function notInThese(note: string | undefined, ctx: StoryContext, who: string, outfit: string, others: string[] = []): boolean {
  if (!note) return false;
  const real = realPeople(ctx);
  const worn = new Set(tokens(outfit).filter((w) => !BETWEEN.has(w) && !PLAIN.has(w)));
  // "Grandma" in the book's guide is Grandma Linda herself, not someone else; "Mr. Hale" is not Ann Hale.
  const isOne = (name: string) => real.some((p) => [...p.names, ...p.called].some((n) => tokens(name).every((w) => tokens(n).includes(w))));
  const people = [
    ...real.map((p) => ({ who: p.who, names: [...p.names, ...p.called].map(noDots) })),
    ...others.filter((n) => !isOne(n)).map((n) => ({ who: `other:${n}`, names: [noDots(n)] })),
  ];
  /** Whom a part names: by a whole name, else by a word of one ("Bramble" for Captain Bramble). */
  const namedIn = (part: string) => {
    const whole = people.filter((p) => p.names.some((n) => hasName(part, n)));
    const said = new Set(tokens(part));
    return whole.length ? whole : people.filter((p) => p.names.some((n) => !n.includes("'s ") && nameKeys(n).some((k) => said.has(k) && !worn.has(k) && !PLAIN.has(k))));
  };
  const text = noDots(note).replace(/(?:'s|\bis|\bare|'re)(?:n't| not) supposed to\b|\b(?:isn't|aren't) supposed to\b/gi, " shouldn't");
  const gone = new Set<string>();
  let usual = false;
  let about = true;
  let lastWorn: string | undefined;
  for (const part of partsOf(text, people.flatMap((p) => p.names), worn)) {
    const named = namedIn(part);
    if (named.length) about = named.some((p) => p.who === who);
    if (!about) continue;
    const said = tokens(part);
    const off = takenOff(said, worn);
    const pieces = said.filter((w) => worn.has(w));
    for (const w of off) gone.add(w);
    // What is asked for stays on, whatever else comes off.
    if (!off.length && WANTS_IT.test(part) && !onlyTells(said, worn)) for (const w of pieces) gone.delete(w);
    if (ADD_IT.test(part)) gone.clear();
    if (lastWorn && TAKE_IT_OFF.test(part) && !said.some((w) => SAYS_NO.has(w))) gone.add(lastWorn);
    lastWorn = pieces[pieces.length - 1] ?? lastWorn;
    const clothes = USUAL_CLOTHES.exec(part);
    const before = clothes ? part.slice(0, clothes.index) : "";
    if (clothes && !/\b(?:no|not|never|instead of|rather than)\b|n't\b/i.test(before) && !onlyTells(tokens(before), worn)) usual = true;
  }
  return usual || gone.size > 0;
}
