/**
 * What the words call each real person, in plain code. The family screen asks for a first name and
 * "who they are to the children" but rarely for a nickname, so the writer used to get "Jess" and
 * "Mom" with no rule on how to join them, and printed "Mom Jess". Here:
 * - callThemFor works out the one name the words use for each person ("Mom", "Grandma Rose", a
 *   nickname, or null when the relationship is not a family word we know);
 * - namingRule and namesReminder say it to the writer;
 * - fixFamilyNames is the net: it removes a first name glued to that same parent's own parent word
 *   ("Mom Jess" becomes "Mom") and nothing else;
 * - familyNameIssues reports a parent called by first name alone in the telling, for a polish or
 *   one soft retry (it never rewrites);
 * - realPeopleInGuide renames the plan's character-guide entry for a real person to what they are called.
 * The family screen's Name field may hold a full name ("Jess Smith"): its first word is the first name.
 * A first name someone else in the book also goes by (a hero named after Dad, a dog called Max) is
 * never treated as that grown-up being called by first name.
 * Pure: no database and no provider imports.
 */
import type { StoryContext } from "../providers/story/types";
import { heroIsGrownUp, isGrandparent, isGrandparentWord, type CastMemberSnapshot, type ChildSnapshot } from "../schemas/child";
import type { CharacterGuide, EditorIssue } from "../schemas/story";

const MOTHER = new Set(["mom", "mommy", "momma", "mama", "mamma", "mum", "mummy", "mam", "ma", "mother"]);
const FATHER = new Set(["dad", "daddy", "dada", "papa", "pa", "father"]);
const TITLED = new Set([
  "grandma", "grandpa", "granny", "gran", "grandad", "granddad", "grandmother", "grandfather", "nana", "nanna", "nan",
  "nonna", "nonno", "oma", "opa", "abuela", "abuelo", "aunt", "auntie", "aunty", "uncle",
]);
/** Grandparent names a child uses that are not relationship words here ("Pop" may be a step-dad): kept only as a grandparent's Name. */
const GRAND_NAMES = new Set(["pop", "pops", "gramps", "grammy", "gram", "grandmom", "granddaddy", "meemaw", "pawpaw", "bubbe", "zayde", "yiayia", "papou"]);
const AUNT = new Set(["aunt", "auntie", "aunty"]);
const UNCLE = new Set(["uncle"]);
/** Formal words said the way a child says them. */
const SAY: Record<string, string> = { mother: "Mom", father: "Dad", grandmother: "Grandma", grandfather: "Grandpa" };
/** Titles that read badly on their own ("Aunt laughed"), so they always keep the name. */
const NEEDS_NAME = new Set(["aunt", "uncle"]);
/** First names that are also everyday words: a title is never trimmed for them, and they are never reported. */
export const COMMON_WORD_NAMES = new Set([
  "will", "may", "rose", "hope", "joy", "grace", "faith", "art", "bill", "mark", "pat", "sue", "dawn", "june", "april",
  "summer", "ray", "sky", "lily", "daisy", "ivy", "holly", "iris", "violet", "ruby", "pearl", "amber", "robin", "wren",
  "jay", "sandy", "sunny", "star", "autumn", "river", "rob", "bob", "drew",
]);
/** Words that say no to the name after them in a clause ("Please don't say Mom Jess"). */
const NEGATION = /\b(no|not|never|don'?t|do not|stop|instead of|rather than|without|remove|drop)\b/g;
/** After a no, these turn it round: "never anything but Mom Jess" asks for Mom Jess. */
const EXCEPT = /\b(but|except|other than|apart from)\b/;
/**
 * A sentence with one of these is about changing what the text says, so a name in it is the
 * text being quoted, never the parent asking for it: "Change Mom Jess to Mom", "Page 3 says Dad
 * Sam", "Mom Jess sounds wrong", "Replace Dad Sam with Dad", "Why does it say Mom Jess?". "Nell
 * says Mom Jess" is how the family talks, so "says" counts only after the text or a page.
 */
const ABOUT_THE_TEXT = [
  /\b(change[sd]?|changing|replace[sd]?|replacing|fix|fixed|wrong|incorrect|mistake|typo|wrote|written|delete|why)\b/,
  /\b(page|pages|it|story|book|text|line|lines|draft|title|words?)(\s+\d+)?(\s+(still|keeps?|always))?\s+(says|said|saying|reads)\b/,
];
/**
 * In a title, a word after "<parent word> <name>" that makes the name a verb ("Nell and Dad Chase
 * the Moon", "Mom Grant a Wish", "Dad Wade Into the Sea"), so the name is left in place.
 */
const VERB_OBJECT = /^[ \t\u00a0]+(?:the|a|an|my|your|his|her|its|our|their|this|that|these|those|me|him|us|them|it|you|up|down|out|off|away|after|over|around|back|through|into|onto|across|past)(?![\p{L}\p{M}'’-])/iu;

export interface FamilyWord {
  /** How the word is written in the story: "Mom", "Mommy", "Grandma", "Great-Grandma". */
  word: string;
  kind: "parent" | "titled";
  family?: "mother" | "father";
}

type Who = Pick<StoryContext, "child"> & Partial<Pick<StoryContext, "cast" | "theme">>;

const filled = (x: string | null | undefined): x is string => !!x && !!x.trim();
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A pattern for the text in any letter case. */
const anyCase = (s: string) => [...s].map((c) => (c.toLowerCase() !== c.toUpperCase() ? `[${c.toLowerCase()}${c.toUpperCase()}]` : escapeRe(c))).join("");
/** A pattern for a name as the words write it: each word starts with a capital, the rest in any case. */
const asName = (s: string) =>
  s
    .trim()
    .split(/\s+/)
    .map((w) => escapeRe(w.charAt(0).toUpperCase()) + anyCase(w.slice(1)))
    .join("[ \\t\\u00a0]+");
const squash = (s: string) => s.toLowerCase().replace(/’/g, "'").replace(/\s+/g, " ").trim();
const familyOf = (w: string) => (MOTHER.has(w) ? "mother" : FATHER.has(w) ? "father" : undefined);
const listed = (xs: string[], last = "and") => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} ${last} ${xs[xs.length - 1]}` : (xs[0] ?? ""));
const quoted = (xs: string[]) => xs.map((x) => `"${x}"`);
const NUMBER_WORDS = ["", "one", "two", "three", "four", "five", "six"];
/** The first name in a Name field: "Jess" from "Jess Smith" (the bulk family screen asks only for a "Name"). */
const firstOf = (name: string) => name.trim().split(/\s+/)[0] ?? "";
/** A pattern for a name or, for a full name, its first word too ("Jess Smith" or "Jess"). */
const asNameOrFirst = (name: string) => {
  const n = name.trim();
  const first = firstOf(n);
  return first === n ? asName(n) : `(?:${asName(n)}|${asName(first)})`;
};
/** A grandparent's relationship written as a parent's parent: "Papa (Mom's dad)", "Ma (Dad's mum)". */
const PARENT_OF_PARENT = /\b(?:mom|mommy|mum|mummy|mother|mama|ma|dad|daddy|father|papa|pa)['’]s\s+(?:mom|mum|mother|mama|ma|dad|father|papa|pa|parents?)\b/i;

/** True when the text holds the name as a whole word, in any letter case. */
export function hasName(text: string, name: string): boolean {
  const n = name.trim();
  if (!n) return false;
  return new RegExp(`(?<![\\p{L}\\p{M}])${anyCase(n).replace(/ +/g, "\\s+")}(?![\\p{L}\\p{M}])`, "u").test(text);
}

/**
 * The family word a relationship starts with, or null for anything else ("Step-dad", "Godmother",
 * "Pop", "Brother", "Mom's partner"). "Grandma (Dad's mom)" gives Grandma; "Great grandma" gives
 * Great-Grandma.
 */
export function familyWord(rel?: string | null): FamilyWord | null {
  let tokens = (rel ?? "").trim().toLowerCase().split(/[\s(,/]+/).filter(Boolean);
  if (tokens[0] === "great" && tokens[1]) tokens = [`great-${tokens[1]}`, ...tokens.slice(2)];
  const token = tokens[0];
  if (!token) return null;
  if (token.startsWith("great-")) {
    const base = token.slice("great-".length);
    return TITLED.has(base) ? { word: `Great-${SAY[base] ?? cap(base)}`, kind: "titled" } : null;
  }
  const family = familyOf(token);
  if (family) return { word: SAY[token] ?? cap(token), kind: "parent", family };
  if (TITLED.has(token)) return { word: SAY[token] ?? cap(token), kind: "titled" };
  return null;
}

/**
 * True when a one-word Name is itself a word for this relationship, so it is what the child calls
 * them: "Mama" for a mom, "Nana", "Granny", "Pop" or "Papa" for a grandparent, "Auntie" for an aunt. A
 * mom typed as "Nana" keeps "Mom" (Nana may be her first name): a parent keeps only their own
 * parent words.
 */
function kinName(word: string, f: FamilyWord): boolean {
  const w = word.toLowerCase();
  if (f.kind === "parent") return familyOf(w) === f.family;
  const base = f.word.toLowerCase().replace(/^great-/, "");
  if (AUNT.has(base)) return AUNT.has(w);
  if (UNCLE.has(base)) return UNCLE.has(w);
  return (TITLED.has(w) && !AUNT.has(w) && !UNCLE.has(w)) || GRAND_NAMES.has(w) || !!familyOf(w);
}

/** What someone is called before two people are told apart (see callThemFor). */
function baseCall(m: CastMemberSnapshot): string | null {
  const nick = m.nickname?.trim();
  if (nick) return nick;
  const name = m.name.trim();
  if (m.kind !== "grownup") return name;
  const f = familyWord(m.relationship);
  if (!f) return null;
  const words = name.split(/\s+/);
  // A name that already starts with the word ("Grandpa", or "Grandma Rose" typed as the first name).
  if (words[0].toLowerCase() === f.word.toLowerCase() || (words.length > 1 && familyWord(name))) return name;
  // A Name that is itself what the child calls them ("Nana" for Grandma): never "Grandma Nana".
  if (words.length === 1 && kinName(name, f)) return cap(name);
  return f.kind === "parent" ? f.word : `${f.word} ${name}`;
}

/** The base call when another person in the cast has the very same one, or null. */
function clashOf(m: CastMemberSnapshot, cast: CastMemberSnapshot[]): string | null {
  const b = baseCall(m);
  if (!b || hasName(b, m.name)) return null;
  return cast.some((o) => o.id !== m.id && (baseCall(o) ?? "").toLowerCase() === b.toLowerCase()) ? b : null;
}

/**
 * The one name every printed word uses for this person:
 * 1. a nickname wins ("Mama", "Nana Jo");
 * 2. pets and children go by their name;
 * 3. a grown-up whose relationship is not a family word we know gets null (the writer picks one);
 * 4. a name that already starts with the family word is kept ("Grandpa"), and so is a name that is
 *    itself a word for that relationship ("Nana" for Grandma, "Mama" for Mom);
 * 5. a parent word on its own ("Mom"), a title with the name ("Grandma Rose", "Aunt Lily");
 * 6. two people with the same result are told apart: two moms go by their first names, two
 *    people nicknamed Nana become "Nana Jo" and "Nana Rose".
 */
export function callThemFor(m: CastMemberSnapshot, cast: CastMemberSnapshot[]): string | null {
  const b = baseCall(m);
  if (!b) return null;
  if (!clashOf(m, cast)) return b;
  return familyWord(b)?.kind === "parent" ? m.name.trim() : `${b} ${m.name.trim()}`;
}

type Hero = Pick<StoryContext["child"], "firstName" | "nickname"> & { kind?: string | null; relationship?: string | null; pronouns?: string | null };

/**
 * What the words call the hero: a child or pet by their nickname or name; a grandparent who stars
 * by what the grandkids call them ("Grandma Linda", "Nana", "Papa", "Gramps").
 */
export function heroCallName(child: Hero): string {
  if (child.kind !== "grownup") return child.nickname || child.firstName;
  const nick = child.nickname?.trim();
  const me = { id: "hero", kind: "grownup", name: child.firstName, nickname: nick || undefined, relationship: child.relationship ?? undefined, pronouns: child.pronouns ?? "they" } as CastMemberSnapshot;
  return baseCall(me) ?? grandCall(me) ?? child.firstName;
}

/**
 * What the grandkids call a grandparent whose relationship the family table doesn't hold: the
 * grandparent word itself ("Gramps", "Meemaw", "Pop"), or for a parent's parent ("Mom's mom")
 * "Grandma Linda" or "Grandpa Joe". Null for anyone else.
 */
function grandCall(m: Pick<CastMemberSnapshot, "name" | "relationship" | "pronouns">): string | null {
  const rel = (m.relationship ?? "").trim();
  if (!isGrandparentWord(rel)) return null;
  const word = rel.split(/[\s(,/]+/)[0] ?? "";
  if (isGrandparentWord(word)) return cap(word);
  const title = m.pronouns === "she" ? "Grandma" : m.pronouns === "he" ? "Grandpa" : null;
  return title ? `${title} ${firstOf(m.name)}` : null;
}

/**
 * The other grandparents who star with a grandparent hero: the cast grown-ups the grandkids call by
 * a grandparent word. Empty when the hero is a child or a pet.
 */
export function coStarsOf(ctx: { child: { kind?: string | null }; cast?: CastMemberSnapshot[] }): CastMemberSnapshot[] {
  if (!heroIsGrownUp(ctx.child)) return [];
  return (ctx.cast ?? []).filter((m) => m.kind === "grownup" && isGrandparent(m));
}

/** What the words call a grandparent who stars with the hero: their callThem, else the grandparent word the grandkids use ("Pop"). */
export function coStarCall(m: CastMemberSnapshot, cast: CastMemberSnapshot[]): string {
  return callThemFor(m, cast) ?? grandCall(m) ?? m.name;
}

/**
 * What the words call any grown-up in a child's book: a grandparent by what the grandkids call them ("Pop"), and
 * anyone we have no family word for ("Godmother") by first name. They are still a real person in the book.
 */
export function grownUpCall(m: CastMemberSnapshot, cast: CastMemberSnapshot[]): string {
  return isGrandparent(m) ? coStarCall(m, cast) : (callThemFor(m, cast) ?? m.name.trim().split(/\s+/)[0]);
}

/** What the words call the other grandparents who star with a grandparent hero (none for any other book). */
export function coStarNames(ctx: { child: { kind?: string | null }; cast?: CastMemberSnapshot[] }): string[] {
  const cast = ctx.cast ?? [];
  return coStarsOf(ctx).map((m) => coStarCall(m, cast));
}

/** "Nana", or "Nana and Pop" (joined with "and" only, so a title can use it): the hero and anyone who stars with them. */
export function starsOf(ctx: { child: Hero; cast?: CastMemberSnapshot[] }): string {
  return [heroCallName(ctx.child), ...coStarNames(ctx)].join(" and ");
}

/** Whose family the grown-ups belong to in the words: "Nell's" (mom), or "the grandkids'" in a grandparent's book. */
const whoseFamily = (child: Hero) => (heroIsGrownUp(child) ? "the grandkids'" : `${heroCallName(child)}'s`);

type Others = { child?: Pick<ChildSnapshot, "firstName" | "nickname">; cast?: CastMemberSnapshot[]; theme?: Pick<StoryContext["theme"], "supportingCast"> };

/**
 * Every name the words may use for someone other than this grown-up: the hero's first name and
 * nickname, the other children's and pets' names, the other grown-ups' callThem (their first name
 * when they have none) and the theme's characters.
 */
function namesOfOthers(m: CastMemberSnapshot, ctx: Others): string[] {
  const cast = ctx.cast ?? [];
  return [
    ctx.child?.firstName,
    ctx.child?.nickname,
    ...cast.filter((o) => o.id !== m.id).flatMap((o) => [o.nickname, o.kind === "grownup" ? (callThemFor(o, cast) ?? o.name) : o.name]),
    ...(ctx.theme?.supportingCast ?? []).map((c) => c.name),
  ].filter(filled);
}

/**
 * True when the words may use this grown-up's first name alone for someone else too: a hero named
 * after Dad, a dog called Max, a theme character called Pip. A name that comes after a family word
 * ("Grandma Jess") is never said alone, so it doesn't count.
 */
function nameIsShared(m: CastMemberSnapshot, ctx: Others): boolean {
  const first = firstOf(m.name);
  return !!first && namesOfOthers(m, ctx).some((n) => !familyWord(n) && hasName(n, first));
}

/** Everything the parent wrote that may ask for other words for someone (blanks left out). */
export function parentNotes(ctx: Pick<StoryContext, "options"> & Partial<Pick<StoryContext, "cast">>, extra?: string): string[] {
  const o = ctx.options;
  return [o.instructions, o.storyAbout, ...(o.dreams ?? []), o.dedication, o.storyFeedback?.note, ...(ctx.cast ?? []).flatMap((m) => [m.part, m.about]), extra].filter(filled);
}

/**
 * True when the parent's notes use this phrase themselves (as whole words), in a clause that
 * doesn't say no to it and a sentence that isn't about changing the text: "We call her Mom Jess,
 * not Mommy" and "Nell never calls her anything but Mom Jess" keep "Mom Jess"; "Please don't say
 * Mom Jess", "Change Mom Jess to Mom" and "Page 3 says Mom Jess" do not.
 */
export function protectedBy(phrase: string, notes: string[]): boolean {
  const p = squash(phrase);
  if (!p) return false;
  const re = new RegExp(`(?<![\\p{L}\\p{M}])${escapeRe(p).replace(/ /g, "\\s+")}(?![\\p{L}\\p{M}])`, "u");
  for (const note of notes) {
    for (const sentence of squash(note).split(/[.!?\n]+/)) {
      if (!re.test(sentence) || ABOUT_THE_TEXT.some((x) => x.test(sentence))) continue;
      for (const clause of sentence.split(/[,;]+/)) {
        const hit = re.exec(clause);
        if (hit && !saysNo(clause.slice(0, hit.index))) return true;
      }
    }
  }
  return false;
}

/** True when the words before a name say no to it: a no, with no "but" or "except" after it. */
function saysNo(before: string): boolean {
  const nos = [...before.matchAll(NEGATION)];
  const last = nos.at(-1);
  return !!last && !EXCEPT.test(before.slice((last.index ?? 0) + last[0].length));
}

/**
 * The net: "<parent word> <that same parent's first name>" on one line, with the name capitalized,
 * becomes the parent's callThem ("Mom Jess" and "Mom (Jess)" become "Mom", "Dad Sam's" becomes
 * "Dad's", "'Night, Mom Rita'" becomes "'Night, Mom'"). A lowercase word stays lowercase ("her mom
 * Jess" becomes "her mom"). It only removes a name: titles with a name ("Grandma Rose"), people with
 * no callThem, two people who share a parent word, a word that belongs to someone else, bare first
 * names, the hero and a first name someone else in the book goes by too are never touched, nor a
 * phrase the parent's notes use. In a title it never takes a name that reads as a verb ("Nell and
 * Dad Chase the Moon"). Idempotent.
 */
export function fixFamilyNames(text: string, ctx: Who, notes: string[] = [], opts: { title?: boolean } = {}): string {
  const cast = ctx.cast ?? [];
  if (!text || !cast.length) return text;
  const own = [ctx.child.firstName, ctx.child.nickname, ...cast.flatMap((m) => [m.name, m.nickname])].filter(filled).map(squash);
  const grownUps = cast.filter((m) => m.kind === "grownup");
  let out = text;
  for (const m of grownUps) {
    const c = callThemFor(m, cast);
    const f = c ? familyWord(c) : null;
    if (!c || !f || f.kind !== "parent" || /\s/.test(c.trim())) continue;
    const name = m.name.trim();
    const first = firstOf(name);
    if (!name || familyWord(first)) continue;
    if (opts.title && COMMON_WORD_NAMES.has(first.toLowerCase())) continue;
    // A first name the hero or a pet goes by too: "Mom told Dad Sam was asleep" is about Sam the hero.
    if (nameIsShared(m, ctx)) continue;
    // Another grown-up with a word of the same family ("Mama" when this one is "Mommy"): only this one's own word is theirs.
    const rival = grownUps.some((o) => o.id !== m.id && [o.relationship, o.nickname].some((x) => familyWord(x)?.family === f.family));
    const words = rival ? [c.toLowerCase()] : [...(f.family === "mother" ? MOTHER : FATHER)];
    const N = asNameOrFirst(name);
    const re = new RegExp(
      `(?<![\\p{L}\\p{M}'’-])(${words.map(anyCase).join("|")})[ \\t\\u00a0]+(?:\\([ \\t]*${N}[ \\t]*\\)|${N}(?:(['’])s|(['’])(?=[\\s.,!?;:)"”]|$))?)(?![\\p{L}\\p{M}'’-])`,
      "gu",
    );
    out = out.replace(re, (all: string, word: string, poss: string | undefined, bare: string | undefined, at: number, whole: string) => {
      // "Dad Jules' hat": a possessive or a closing quote, so it is left for the writer.
      if (bare && /s$/i.test(all.slice(0, -1))) return all;
      // A title in title case: "Nell and Dad Chase the Moon" is Dad chasing, so the name stays.
      if (opts.title && !poss && !bare && !all.endsWith(")") && VERB_OBJECT.test(whole.slice(at + all.length))) return all;
      const phrase = squash(all.replace(/[()]/g, " ").replace(/['’]s?$/, ""));
      if (own.some((n) => n === phrase || n.includes(phrase)) || protectedBy(phrase, notes)) return all;
      const w = /^\p{Lu}\p{Ll}*$/u.test(word) ? c : word;
      return poss ? `${w}${poss}s` : bare ? `${w}${bare}` : w;
    });
  }
  return out;
}

/**
 * The words a reader hears as telling: quoted speech and thoughts are taken out, even when they
 * run over a verse line break, and an apostrophe inside curly single quotes ("‘Look, it’s Rita!’")
 * never ends them.
 */
function narration(text: string): string {
  return text
    .replace(/"[^"]*"|“[^”]*”|‘(?:[^’]|’(?=\p{L}))*’/gu, " ")
    .replace(/(^|[\s(\[])'(?:[^'\n]|'(?=\p{L}))*?'(?=[\s.,!?;:)\]]|$)/gmu, "$1 ");
}

const pronounOf = (m: CastMemberSnapshot) => (m.pronouns === "he" ? "him" : m.pronouns === "she" ? "her" : "them");

/**
 * Pages whose telling calls a real person by a first name the words should not use (a parent's
 * first name alone, or a glued "Mom Jess" the net had to leave). Quoted speech doesn't count, nor a
 * name that is also an everyday word, nor a name the parent's notes use. One minor issue per person.
 */
export function familyNameIssues(pages: Array<{ pageNumber: number; text: string }>, ctx: Who & Partial<Pick<StoryContext, "options">>, notes: string[] = []): EditorIssue[] {
  const cast = ctx.cast ?? [];
  if (!cast.length) return [];
  // Notes that steer the story; what the parent wrote about someone naturally names them.
  const background = new Set([ctx.options?.dedication, ...cast.flatMap((m) => [m.part, m.about])].filter(filled).map((x) => x.trim()));
  const steering = notes.filter((n) => !background.has(n.trim()));
  const familyWords = [...MOTHER, ...FATHER, ...TITLED];
  const issues: EditorIssue[] = [];
  for (const m of cast) {
    if (m.kind !== "grownup") continue;
    const c = callThemFor(m, cast);
    const name = firstOf(m.name);
    // A name someone else goes by too (the hero, a pet, a theme character) may be theirs on any page.
    if (!c || !name || hasName(c, name) || COMMON_WORD_NAMES.has(name.toLowerCase()) || nameIsShared(m, ctx)) continue;
    if (protectedBy(name, steering)) continue;
    if ([c, ...familyWords].some((w) => protectedBy(`${w} ${name}`, notes))) continue;
    const re = new RegExp(`(?<![\\p{L}\\p{M}'’-])${asName(name)}(?![\\p{L}\\p{M}-])`, "u");
    const hits = pages.filter((p) => re.test(narration(p.text))).map((p) => p.pageNumber);
    if (!hits.length) continue;
    const where = hits[0] === 0 ? "The new text calls" : hits.length === 1 ? `Page ${hits[0]} calls` : `Pages ${hits.join(", ")} call`;
    issues.push({
      page: hits[0],
      problem: `${where} ${c} "${name}" in the telling.`,
      fix: `Call ${pronounOf(m)} only "${c}" there, never "${name}" or "${c} ${name}".`,
      severity: "minor",
    });
  }
  return issues;
}

/** familyNameIssues as one line each, for a soft retry. */
export function familyNameNotes(pages: Array<{ pageNumber: number; text: string }>, ctx: Who & Partial<Pick<StoryContext, "options">>, notes: string[] = []): string[] {
  return familyNameIssues(pages, ctx, notes).map((i) => `${i.problem} ${i.fix}`);
}

/** A name's words, in small letters. */
export const tokens = (s: string | null | undefined) => (s ?? "").toLowerCase().split(/[^\p{L}\p{M}']+/u).filter(Boolean);

/**
 * The plan's character guide with each real grown-up's entry named by their callThem, keeping its
 * kind and look: "Mom Jess", "Dad (Sam)" or "Jess" become "Mom" and "Dad". An entry is theirs when
 * every word of it is their name, nickname, callThem, relationship or a family word, and at least
 * one is their name, nickname or callThem. An entry named exactly as someone else goes by is never
 * theirs: a theme character ("Mama Goose"), or the hero, a pet or a child who shares their first
 * name (a junior "Sam" stays "Sam" when Dad is Sam too).
 */
export function realPeopleInGuide<G extends Pick<CharacterGuide, "name">>(characters: G[], ctx: Partial<Pick<StoryContext, "cast" | "theme" | "child">>): G[] {
  const cast = ctx.cast ?? [];
  if (!cast.length || !characters.length) return characters;
  const out = [...characters];
  const taken = new Set<number>();
  for (const m of cast) {
    if (m.kind !== "grownup") continue;
    const c = callThemFor(m, cast);
    if (!c) continue;
    const own = new Set([...tokens(m.name), ...tokens(m.nickname), ...tokens(c)]);
    const allowed = new Set([...own, ...tokens(m.relationship), ...MOTHER, ...FATHER, ...TITLED, "great"]);
    const others = new Set(namesOfOthers(m, ctx).map(squash));
    const i = out.findIndex((g, idx) => {
      if (taken.has(idx) || others.has(squash(g.name))) return false;
      const t = tokens(g.name);
      return t.length > 0 && t.every((w) => allowed.has(w)) && t.some((w) => own.has(w));
    });
    if (i < 0) continue;
    taken.add(i);
    out[i] = { ...out[i], name: c };
  }
  return out;
}

/**
 * The naming rule for the writer, or null when there is nothing to say. For Jess (Mom) and Sam
 * (Dad): In every word a reader sees, Jess is only "Mom" and Sam is only "Dad" (the narrator may
 * also say "Nell's mom" or "Nell's dad"): never "Mom Jess", "Jess", "Dad Sam" or "Sam".
 */
export function namingRule(ctx: Who): string | null {
  const cast = ctx.cast ?? [];
  const hero = heroCallName(ctx.child);
  const grownUps = cast.filter((m) => m.kind === "grownup");
  const sentences: string[] = [];

  const only = grownUps.flatMap((m) => {
    const c = callThemFor(m, cast);
    const first = firstOf(m.name);
    return c && !hasName(c, first) ? [{ m, c, name: m.name.trim(), first, shared: nameIsShared(m, ctx) }] : [];
  });
  if (only.length) {
    // "Nell's mom" only for a real parent: never for a grandpa called Papa. In a grandparent's book
    // a parent is the grandkids' mom or dad, never the hero's.
    const theirs = [...new Set(only.flatMap(({ m }) => {
      const k = parentOf(m);
      return k ? [`${whoseFamily(ctx.child)} ${k}`] : [];
    }))];
    const narrator = theirs.length ? ` (the narrator may also say ${listed(quoted(theirs), "or")})` : "";
    // A first name someone else goes by too (the hero, a pet) is theirs to keep, so it is never forbidden.
    const never = only.flatMap(({ c, first, shared }) => (shared ? [`${c} ${first}`] : [`${c} ${first}`, first]));
    sentences.push(`In every word a reader sees, ${listed(only.map(({ c, name, shared }) => `${shared ? "the grown-up " : ""}${name} is only "${c}"`))}${narrator}: never ${listed(quoted(never), "or")}.`);
    for (const { c, first, shared } of only) if (shared) sentences.push(`"${first}" on its own is always the other ${first} in this book, never ${c}.`);
  }

  // Two people with the same word: a parent word goes to first names, anything else keeps both.
  const groups = new Map<string, { word: string; members: CastMemberSnapshot[] }>();
  for (const m of grownUps) {
    const b = clashOf(m, cast);
    if (!b) continue;
    const g = groups.get(b.toLowerCase()) ?? { word: b, members: [] };
    g.members.push(m);
    groups.set(b.toLowerCase(), g);
  }
  for (const { word, members } of groups.values()) {
    if (familyWord(word)?.kind === "parent") {
      const plural = `${word.toLowerCase()}s`;
      const count = NUMBER_WORDS[members.length] ?? String(members.length);
      const has = heroIsGrownUp(ctx.child) ? `The grandkids have` : `${hero} has`;
      sentences.push(`${has} ${count} ${plural} here, so each goes by their first name (${members.map((m) => m.name.trim()).join(", ")}); together they are "${whoseFamily(ctx.child)} ${plural}".`);
    } else {
      sentences.push(`${listed(quoted(members.map((m) => callThemFor(m, cast) ?? m.name)))} always keep their first names so the reader can tell them apart.`);
    }
  }

  // A title only one person has may be said alone once they are known.
  for (const m of grownUps) {
    if (m.nickname?.trim()) continue;
    const c = callThemFor(m, cast);
    const f = familyWord(m.relationship);
    if (!c || !f || f.kind !== "titled" || NEEDS_NAME.has(f.word.toLowerCase()) || c !== `${f.word} ${m.name.trim()}`) continue;
    const sameWord = (x: string | null | undefined) => familyWord(x)?.word.toLowerCase() === f.word.toLowerCase();
    // In a grandparent's book the hero is a grown-up too: a title the hero also has is never said alone.
    const shared =
      cast.some((o) => o.id !== m.id && [o.relationship, o.nickname].some(sameWord)) ||
      (heroIsGrownUp(ctx.child) && ([ctx.child.relationship, ctx.child.nickname].some(sameWord) || hasName(heroCallName(ctx.child), f.word)));
    if (!shared) sentences.push(`"${c}" may be just "${f.word}" after the first time.`);
  }

  if (!sentences.length) return null;
  return [...sentences, "Follow the parent's notes if they ask for other words for someone."].join(" ");
}

/** "mom" or "dad" when this grown-up is the hero's own parent ("Mom", "Daddy"; never "Papa (Mom's dad)"), or null. */
function parentOf(m: CastMemberSnapshot): "mom" | "dad" | null {
  const f = familyWord(m.relationship);
  if (f?.kind !== "parent" || PARENT_OF_PARENT.test(m.relationship ?? "")) return null;
  return f.family === "mother" ? "mom" : "dad";
}

/**
 * A last line for the writer: "- Call everyone by these names only: Nell, Mom, Dad (never "Mom
 * Jess" or "Dad Sam"), unless the parent's notes ask for other words for someone." "" with no cast.
 */
export function namesReminder(ctx: Who): string {
  const cast = ctx.cast ?? [];
  if (!cast.length) return "";
  const named = cast.flatMap((m) => {
    const c = callThemFor(m, cast);
    return c ? [{ m, c }] : [];
  });
  if (!named.length) return "";
  const names = [...new Set([heroCallName(ctx.child), ...named.map(({ c }) => c)])];
  const glued = named.filter(({ m, c }) => m.kind === "grownup" && familyWord(c)?.kind === "parent" && !/\s/.test(c.trim()) && !hasName(c, firstOf(m.name))).map(({ m, c }) => `${c} ${firstOf(m.name)}`);
  const never = glued.length ? ` (never ${listed(quoted(glued), "or")})` : "";
  return `- Call everyone by these names only: ${names.join(", ")}${never}, unless the parent's notes ask for other words for someone.`;
}

/** The real grown-ups for the editor, by the only names the words may use: "Mom (Nell's mom)", "Jess (one of Nell's two moms)". */
export function realPeopleForEditor(ctx: Who): string[] {
  const cast = ctx.cast ?? [];
  const whose = whoseFamily(ctx.child);
  const grownUps = cast.filter((m) => m.kind === "grownup");
  const coStars = new Set(coStarsOf(ctx).map((m) => m.id));
  return grownUps.map((m) => {
    const c = callThemFor(m, cast);
    const clash = clashOf(m, cast);
    if (clash && familyWord(clash)?.kind === "parent") {
      const count = grownUps.filter((o) => clashOf(o, cast)?.toLowerCase() === clash.toLowerCase()).length;
      return `${c ?? m.name.trim()} (one of ${whose} ${NUMBER_WORDS[count] ?? count} ${clash.toLowerCase()}s)`;
    }
    const rel = (m.relationship ?? "").split("(")[0].trim().toLowerCase() || "grown-up";
    if (coStars.has(m.id)) return `${coStarCall(m, cast)} (the grandkids' ${rel}, who stars with ${heroCallName(ctx.child)})`;
    return `${c ?? m.name.trim()} (${whose} ${rel})`;
  });
}
