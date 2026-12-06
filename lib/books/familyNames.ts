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
 * Pure: no database and no provider imports.
 */
import type { StoryContext } from "../providers/story/types";
import type { CastMemberSnapshot } from "../schemas/child";
import type { CharacterGuide, EditorIssue } from "../schemas/story";

const MOTHER = new Set(["mom", "mommy", "momma", "mama", "mamma", "mum", "mummy", "mam", "ma", "mother"]);
const FATHER = new Set(["dad", "daddy", "dada", "papa", "pa", "father"]);
const TITLED = new Set([
  "grandma", "grandpa", "granny", "gran", "grandad", "granddad", "grandmother", "grandfather", "nana", "nanna", "nan",
  "nonna", "nonno", "oma", "opa", "abuela", "abuelo", "aunt", "auntie", "aunty", "uncle",
]);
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
const NEGATION = /\b(no|not|never|don'?t|do not|stop|instead of|rather than|without|remove|drop)\b/;

export interface FamilyWord {
  /** How the word is written in the story: "Mom", "Mommy", "Grandma", "Great-Grandma". */
  word: string;
  kind: "parent" | "titled";
  family?: "mother" | "father";
}

type Who = Pick<StoryContext, "child"> & Partial<Pick<StoryContext, "cast">>;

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
 * 4. a name that already starts with the family word is kept ("Grandpa");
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

/** What the words call the hero. */
export function heroCallName(child: Pick<StoryContext["child"], "firstName" | "nickname">): string {
  return child.nickname || child.firstName;
}

/** Everything the parent wrote that may ask for other words for someone (blanks left out). */
export function parentNotes(ctx: Pick<StoryContext, "options"> & Partial<Pick<StoryContext, "cast">>, extra?: string): string[] {
  const o = ctx.options;
  return [o.instructions, o.storyAbout, o.dedication, o.storyFeedback?.note, ...(ctx.cast ?? []).flatMap((m) => [m.part, m.about]), extra].filter(filled);
}

/**
 * True when the parent's notes use this phrase themselves, in a clause that doesn't say no to it:
 * "We call her Mom Jess, not Mommy" keeps "Mom Jess"; "Please don't say Mom Jess" does not.
 */
export function protectedBy(phrase: string, notes: string[]): boolean {
  const p = squash(phrase);
  if (!p) return false;
  for (const note of notes) {
    for (const clause of squash(note).split(/[,;.!?\n]+/)) {
      const at = clause.indexOf(p);
      if (at >= 0 && !NEGATION.test(clause.slice(0, at))) return true;
    }
  }
  return false;
}

/**
 * The net: "<parent word> <that same parent's first name>" on one line, with the name capitalized,
 * becomes the parent's callThem ("Mom Jess" and "Mom (Jess)" become "Mom", "Dad Sam's" becomes
 * "Dad's", "'Night, Mom Rita'" becomes "'Night, Mom'"). A lowercase word stays lowercase ("her mom
 * Jess" becomes "her mom"). It only removes a name: titles with a name ("Grandma Rose"), people with
 * no callThem, two people who share a parent word, a word that belongs to someone else, bare first
 * names and the hero are never touched, nor a phrase the parent's notes use. Idempotent.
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
    if (!name || familyWord(name.split(/\s+/)[0])) continue;
    if (opts.title && COMMON_WORD_NAMES.has(name.toLowerCase())) continue;
    // Another grown-up with a word of the same family ("Mama" when this one is "Mommy"): only this one's own word is theirs.
    const rival = grownUps.some((o) => o.id !== m.id && [o.relationship, o.nickname].some((x) => familyWord(x)?.family === f.family));
    const words = rival ? [c.toLowerCase()] : [...(f.family === "mother" ? MOTHER : FATHER)];
    const N = asName(name);
    const re = new RegExp(
      `(?<![\\p{L}\\p{M}'’-])(${words.map(anyCase).join("|")})[ \\t\\u00a0]+(?:\\([ \\t]*${N}[ \\t]*\\)|${N}(?:(['’])s|(['’])(?=[\\s.,!?;:)"”]|$))?)(?![\\p{L}\\p{M}'’-])`,
      "gu",
    );
    const endsInS = /s$/i.test(name);
    out = out.replace(re, (all: string, word: string, poss?: string, bare?: string) => {
      // "Dad Jules' hat": a possessive or a closing quote, so it is left for the writer.
      if (bare && endsInS) return all;
      const phrase = squash(all.replace(/[()]/g, " ").replace(/['’]s?$/, ""));
      if (own.some((n) => n === phrase || n.includes(phrase)) || protectedBy(phrase, notes)) return all;
      const w = /^\p{Lu}\p{Ll}*$/u.test(word) ? c : word;
      return poss ? `${w}${poss}s` : bare ? `${w}${bare}` : w;
    });
  }
  return out;
}

/** The words a reader hears as telling: quoted speech and thoughts are taken out. */
function narration(text: string): string {
  return text
    .replace(/"[^"\n]*"|“[^”]*”|‘[^’]*’/g, " ")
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
    const name = m.name.trim();
    if (!c || !name || hasName(c, name) || COMMON_WORD_NAMES.has(name.toLowerCase())) continue;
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

const tokens = (s: string | null | undefined) => (s ?? "").toLowerCase().split(/[^\p{L}\p{M}']+/u).filter(Boolean);

/**
 * The plan's character guide with each real grown-up's entry named by their callThem, keeping its
 * kind and look: "Mom Jess", "Dad (Sam)" or "Jess" become "Mom" and "Dad". An entry is theirs when
 * every word of it is their name, nickname, callThem, relationship or a family word, and at least
 * one is their name, nickname or callThem. A theme character ("Mama Goose") is never renamed.
 */
export function realPeopleInGuide<G extends Pick<CharacterGuide, "name">>(characters: G[], ctx: Partial<Pick<StoryContext, "cast" | "theme">>): G[] {
  const cast = ctx.cast ?? [];
  if (!cast.length || !characters.length) return characters;
  const themeNames = new Set((ctx.theme?.supportingCast ?? []).map((c) => c.name.trim().toLowerCase()));
  const out = [...characters];
  const taken = new Set<number>();
  for (const m of cast) {
    if (m.kind !== "grownup") continue;
    const c = callThemFor(m, cast);
    if (!c) continue;
    const own = new Set([...tokens(m.name), ...tokens(m.nickname), ...tokens(c)]);
    const allowed = new Set([...own, ...tokens(m.relationship), ...MOTHER, ...FATHER, ...TITLED, "great"]);
    const i = out.findIndex((g, idx) => {
      if (taken.has(idx) || themeNames.has(g.name.trim().toLowerCase())) return false;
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
    return c && !hasName(c, m.name) ? [{ m, c, name: m.name.trim() }] : [];
  });
  if (only.length) {
    const theirs = [...new Set(only.flatMap(({ c }) => {
      const f = familyWord(c);
      return f?.kind === "parent" ? [`${hero}'s ${f.family === "mother" ? "mom" : "dad"}`] : [];
    }))];
    const narrator = theirs.length ? ` (the narrator may also say ${listed(quoted(theirs), "or")})` : "";
    const never = only.flatMap(({ c, name }) => [`${c} ${name}`, name]);
    sentences.push(`In every word a reader sees, ${listed(only.map(({ c, name }) => `${name} is only "${c}"`))}${narrator}: never ${listed(quoted(never), "or")}.`);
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
      sentences.push(`${hero} has ${count} ${plural} here, so each goes by their first name (${members.map((m) => m.name.trim()).join(", ")}); together they are "${hero}'s ${plural}".`);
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
    const shared = cast.some((o) => o.id !== m.id && [o.relationship, o.nickname].some((x) => familyWord(x)?.word.toLowerCase() === f.word.toLowerCase()));
    if (!shared) sentences.push(`"${c}" may be just "${f.word}" after the first time.`);
  }

  if (!sentences.length) return null;
  return [...sentences, "Follow the parent's notes if they ask for other words for someone."].join(" ");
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
  const glued = named.filter(({ m, c }) => m.kind === "grownup" && familyWord(c)?.kind === "parent" && !/\s/.test(c.trim()) && !hasName(c, m.name)).map(({ m, c }) => `${c} ${m.name.trim()}`);
  const never = glued.length ? ` (never ${listed(quoted(glued), "or")})` : "";
  return `- Call everyone by these names only: ${names.join(", ")}${never}, unless the parent's notes ask for other words for someone.`;
}

/** The real grown-ups for the editor, by the only names the words may use: "Mom (Nell's mom)", "Jess (one of Nell's two moms)". */
export function realPeopleForEditor(ctx: Who): string[] {
  const cast = ctx.cast ?? [];
  const hero = heroCallName(ctx.child);
  const grownUps = cast.filter((m) => m.kind === "grownup");
  return grownUps.map((m) => {
    const c = callThemFor(m, cast);
    const clash = clashOf(m, cast);
    if (clash && familyWord(clash)?.kind === "parent") {
      const count = grownUps.filter((o) => clashOf(o, cast)?.toLowerCase() === clash.toLowerCase()).length;
      return `${c ?? m.name.trim()} (one of ${hero}'s ${NUMBER_WORDS[count] ?? count} ${clash.toLowerCase()}s)`;
    }
    const rel = (m.relationship ?? "").split("(")[0].trim().toLowerCase() || "grown-up";
    return `${c ?? m.name.trim()} (${hero}'s ${rel})`;
  });
}
