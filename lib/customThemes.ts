import { spendProblem } from "./spending";
import { LOCK_BUSY, withMoneyLock } from "./spending/lock";
import { moderate } from "./safety/moderate";
import { failedCallMessage, recordFailedInlineSpend, recordInlineSpend } from "./spending/spend";
import { addCost, afterPaid, type Usage } from "./providers/types";
import { ceilingFor, storyTryUsd, withCostCeiling } from "./cost/ceiling";
import { INPUT_TOKENS, MAX_TOKENS } from "./providers/anthropic/limits";
import { MAX_CHARS } from "./providers/anthropic/moderation";
import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import { db } from "./db";
import { ThemeConfigSchema, type ThemeConfig } from "./schemas/theme";
import { cleanHeading } from "./schemas/storyText";
import { blockedWordMessage } from "./safety/blockedWords";
import { findProtectedNames, matchedWordsMessage } from "./safety/protectedNames";
import { getStoryProvider } from "./providers/registry";
import { dailyUsage, heldToDailyLimit } from "./cost/usage";
import { BUSY_MESSAGE, inlineCallProblem, oneAtATime } from "./cost/inlineGuard";
import { CHECK_USD, moderateReserved } from "./safety/moderate";
import { getConfig } from "./config";
import { listThemesForUser, loadBuiltInThemeFiles } from "./themes";
import { onlyStory, planProblems, storyPages, type Starter, type StoryEdit } from "./storyEdit";
// The story maker's service uses this file too: each only calls the other's functions, never while loading.
import { configHash } from "./configHash";
import { becauseTurned, boxCount, boxErrors, braceProblems, firstProblem, ownWords, storyTexts, themeTexts, turnedBack, type BoxProblem } from "./themeBoxes";
import { isAdminEmail } from "./admin";
import { ALL_OPTIONS_LABEL } from "./adminPages";
import { whileVisitorWaits } from "./visitorWait";

/**
 * Custom Theme Builder (admins only, at /themes): an admin describes what a child loves, Claude
 * drafts a complete original theme, and the admin edits and saves it, or duplicates a theme to
 * start from. A custom theme can be picked in the admin's "All options" form when making a book;
 * it never joins the parents' story list (houseStories skips custom themes). A copy of a story made
 * for pets or grandparents can be edited but not used for a book yet: those heroes only get the
 * parents' story list, and the book service never puts a child in one (see themeSavedMessage).
 */

export type ThemeResult = { ok: true; themeId: string } | { ok: false; message: string; errors?: Record<string, string>; suggestedThemeIds?: string[] };

/** Why anyone but an admin is refused (the pages and actions answer "not found" before this is reached). */
export const THEMES_ADMIN_ONLY = "Only admins can make or change custom themes.";

/** What saving a theme says: where it can be picked, and that parents don't get it. */
export const THEME_SAVED = `Theme saved. You can pick it in "${ALL_OPTIONS_LABEL}" when you make a book for a child. It doesn't appear in the parents' story list.`;

/**
 * What saving a story made for a pet to star in says. A pet only gets the parents' story list
 * (never "All options"), which skips custom themes, and the book service refuses a child in it.
 */
export const THEME_SAVED_FOR_PETS = "Theme saved as a draft you can keep editing. It's a story made for a pet to star in, and pets only get the parents' story list, so it can't be used for a book yet.";

/** The same for a story made for grandparents to star in. */
export const THEME_SAVED_FOR_GRANDPARENTS =
  "Theme saved as a draft you can keep editing. It's a story made for grandparents to star in, and grandparents only get the parents' story list, so it can't be used for a book yet.";

/** What saving this theme says: only what is true of where it can be used. */
export function themeSavedMessage(config: Pick<ThemeConfig, "forPets" | "forGrandparents">): string {
  if (config.forPets) return THEME_SAVED_FOR_PETS;
  if (config.forGrandparents) return THEME_SAVED_FOR_GRANDPARENTS;
  return THEME_SAVED;
}

/** Admins only, checked before anything is read, checked or spent. */
export async function isThemeAdmin(userId: string): Promise<boolean> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
  return !!user && isAdminEmail(user.email);
}

/**
 * What a custom theme (a draft, a copy or a saved edit) never carries: `houseOrder`, its place in the
 * parents' story list, and `hidden`, which would keep it out of the admin's own list of themes.
 */
const NEVER_ON_A_CUSTOM_THEME = ["houseOrder", "hidden"] as const;

/**
 * What a save keeps from the theme as it was, unless the form says otherwise: the ready-made story ideas
 * (starters) and the parts family members play, which the editor has boxes for only when the theme has
 * exactly one story (StoryEdit), and the rules of who the story is written for and how it is drawn, which
 * never have one (the book service holds every account to these, admins too).
 */
const KEPT_ON_SAVE = ["starters", "fixedPictures", "familyParts", "journey", "maxCast", "forNewborns", "newbornGrows", "familyDog", "needsGrownUp", "carRide", "forPets", "forGrandparents"] as const;

/** A config as a custom theme keeps it: under its own id and name, never licensed, and never in the parents' story list. */
export function asCustomTheme(config: ThemeConfig, { id, name }: { id: string; name: string }): ThemeConfig {
  const out: ThemeConfig = { ...config, id, name, licensed: false };
  for (const k of NEVER_ON_A_CUSTOM_THEME) delete out[k];
  // Approved words belong to their own story (ApprovedWordsSchema): a copy that is about to be changed is written from its idea.
  if (out.starters?.some((s) => s.words)) out.starters = out.starters.map((s) => ({ ...s, words: undefined }));
  return out;
}

function slugify(s: string) {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 50) || "theme"
  );
}

/** A short name no built-in theme and none of this admin's own themes has yet. */
export async function uniqueSlug(base: string, ownerId: string): Promise<string> {
  const root = slugify(base);
  for (let i = 0; i < 50; i++) {
    const slug = i === 0 ? root : `${root}-${i + 1}`;
    const clash = await db.theme.findFirst({ where: { slug, OR: [{ ownerId }, { isBuiltIn: true }] } });
    if (!clash) return slug;
  }
  return `${root}-${Date.now().toString(36)}`;
}

/** Every text field of a theme but its story's own (storyCheckTexts), joined into the one text the word checks read. */
export function themeCheckText(config: ThemeConfig): string {
  return themeTexts(config)
    .map((t) => t.text)
    .join(". ");
}

/** The most text in one piece of a story: comfortably under what one word check reads. */
const PIECE_CHARS = MAX_CHARS - 500;

/**
 * The story's own words, for the word checks: every ready-made story (its card, idea and page plan) and
 * every family part. In pieces, because one check refuses more than MAX_CHARS. A line is never cut in two,
 * so no word or name can hide in a cut. Empty for a theme with no story, such as a new draft.
 */
export function storyCheckTexts(config: ThemeConfig): string[] {
  const lines = storyTexts(config)
    .map((t) => t.text)
    .filter((l) => l.trim());
  const pieces: string[] = [];
  for (const line of lines) {
    const last = pieces.at(-1);
    if (last !== undefined && last.length + 1 + line.length <= PIECE_CHARS) pieces[pieces.length - 1] = `${last}\n${line}`;
    else pieces.push(line);
  }
  return pieces;
}

let builtInPieces: Set<string> | undefined;
/**
 * True for a piece that is word for word a built-in story's own. Those were reviewed before they shipped,
 * so an untouched copy isn't paid for on every save. Nothing else is skipped: a stored theme doesn't say
 * whether its words were ever checked, so any other story is sent again (moderate remembers recent answers).
 */
function isBuiltInPiece(piece: string): boolean {
  builtInPieces ??= new Set(loadBuiltInThemeFiles().flatMap(storyCheckTexts));
  return builtInPieces.has(piece);
}

/** A high-side figure for one theme draft (the daily cap check and its cost ceiling). */
const THEME_DRAFT_USD = 0.1;

/** The word or name no book can have in a text, and what to do about it, or null: the free checks. */
function wordProblem(text: string): string | null {
  const [name] = findProtectedNames(text);
  return blockedWordMessage(text) ?? (name ? matchedWordsMessage(name) : null);
}

/** Why a theme's words were refused. `problems`: the places they are in, when code can tell. */
interface TextRefusal {
  message: string;
  problems?: BoxProblem[];
  suggestedThemeIds?: string[];
  couldntCheck?: boolean;
}

/**
 * Protected-name and moderation checks over every text field of a theme and its story: the free checks
 * over all of it first, each trouble named with the box and the line it is in, then a paid check of each
 * piece in turn, stopping at the first problem.
 * `reserved`: the caller took one check's place in the limits and holds oneAtATime. A draft has no story,
 * so it makes just that one. `couldntCheck`: the word check failed for a moment (no judgement on the words).
 */
export async function checkThemeText(config: ThemeConfig, userId?: string, opts: { reserved?: boolean } = {}): Promise<TextRefusal | null> {
  const text = themeCheckText(config);
  const story = storyCheckTexts(config);
  const [hit] = findProtectedNames([text, ...story].join("\n"));
  const problems = [...themeTexts(config), ...storyTexts(config)].flatMap((t) => {
    const said = wordProblem(t.text);
    return said ? [{ at: t.at, text: said }] : [];
  });
  if (problems.length) return { message: firstProblem(problems, config), problems, suggestedThemeIds: hit?.suggestedThemeIds };
  // A name that is only there when two boxes are read one after the other.
  if (hit) return { message: matchedWordsMessage(hit), suggestedThemeIds: hit.suggestedThemeIds };
  for (const piece of [text, ...story.filter((p) => !isBuiltInPiece(p))]) {
    const mod = userId && opts.reserved ? await moderateReserved(piece, { userId }) : await moderate(piece, userId ? { userId } : undefined);
    if (!mod.ok) return { message: mod.message ?? "Please keep the theme gentle and G-rated.", couldntCheck: mod.limited };
  }
  return null;
}

export async function draftCustomTheme(userId: string, input: { description: string; childAge?: number }): Promise<ThemeResult> {
  // Refused before anything else happens, the money lock included.
  if (!(await isThemeAdmin(userId))) return { ok: false, message: THEMES_ADMIN_ONLY };
  // One money decision at a time for this account (lib/spending/lock.ts).
  return withMoneyLock(userId, { ok: false, message: LOCK_BUSY } as ThemeResult, () => draftCustomThemeLocked(userId, input));
}

async function draftCustomThemeLocked(userId: string, input: { description: string; childAge?: number }): Promise<ThemeResult> {
  const description = input.description.trim();
  if (description.length < 10) return { ok: false, message: "Tell us a little more: a sentence or two about what the child loves." };
  if (description.length > 1000) return { ok: false, message: "Please keep it under 1,000 characters." };
  const named = wordProblem(description);
  if (named) return { ok: false, message: named, suggestedThemeIds: findProtectedNames(description)[0]?.suggestedThemeIds };
  // The free checks first, then the (paid) word check and the draft.
  const overLimit = await spendProblem(userId, 0.05);
  if (overLimit) return { ok: false, message: overLimit };
  const cap = getConfig().DAILY_COST_CAP_USD;
  // Admins are charged but never held to the daily limit.
  if ((await dailyUsage(userId)).costUsd + THEME_DRAFT_USD > cap && (await heldToDailyLimit(userId))) return { ok: false, message: `That would go over today's generation budget of $${cap.toFixed(2)}.` };
  const mod = await moderate(description, { userId });
  if (!mod.ok) return { ok: false, message: mod.message ?? "Please rephrase." };

  // The check of the finished draft takes its place in the limits now, before money is spent on
  // the draft, so nothing after the paid call can fail for a limit reason.
  const reserve = await inlineCallProblem(userId, "moderation.check", CHECK_USD);
  if (reserve) return { ok: false, message: reserve };
  // A draft of these same words already paid for, but not kept because our word check of it failed
  // for a moment (or saving it failed): its words are checked again instead of paying for a new draft.
  const earlier = await unfinishedDraft(userId, description, input.childAge);
  let drafted: { value: ThemeConfig; usage?: Usage; problem: Awaited<ReturnType<typeof checkThemeText>> } | null;
  try {
    // The admin waits for the draft: the shorter time limits (lib/visitorWait.ts).
    drafted = await whileVisitorWaits(() => oneAtATime(userId, async () => {
      if (earlier) return { value: earlier.config, problem: await checkThemeText(earlier.config, userId, { reserved: true }) };
      // At most COST_CEILING_FACTOR times a draft's usual cost, and room for one full try more, before a new try (lib/cost/ceiling.ts).
      const d = await withCostCeiling("theme.draft", ceilingFor(THEME_DRAFT_USD, storyTryUsd(MAX_TOKENS.draftTheme, INPUT_TOKENS.draftTheme)), () => getStoryProvider().draftTheme({ description, childAge: input.childAge }));
      // A check that fails after a good draft still owes the draft.
      const problem = await afterPaid(d.usage, () => checkThemeText(d.value, userId, { reserved: true }));
      return { ...d, problem };
    }));
  } catch (err) {
    // A failed draft still cost money: charged, but it doesn't use up a theme (recorded as failed).
    await recordFailedInlineSpend(userId, "theme.draft", err, { payload: { rejected: true } });
    return { ok: false, message: failedCallMessage(err, "We couldn't draft that theme just now. Try describing it a little differently.") };
  }
  if (!drafted) return { ok: false, message: BUSY_MESSAGE };
  const { value, usage, problem } = drafted;
  const keep = { description, childAge: input.childAge ?? null, config: value };
  if (problem?.couldntCheck) {
    // Our check failed, not the draft: the draft is charged, doesn't use up a theme, and is kept so
    // the next try only checks its words again.
    if (usage) await recordInlineSpend(userId, "theme.draft", usage, { payload: { rejected: true, failed: "The word check of the draft failed for a moment", draft: keep } });
    return { ok: false, message: problem.message };
  }
  if (problem) {
    // The draft still cost money: charge it, so failed drafts can't be repeated for free. A draft
    // our checks refused counts as a draft.
    if (earlier) await db.generationJob.updateMany({ where: { id: earlier.rowId }, data: { payload: { rejected: true } } });
    else if (usage) await recordInlineSpend(userId, "theme.draft", usage, { payload: { rejected: true } });
    return { ok: false, message: "The draft didn't pass our checks. Try describing it differently.", suggestedThemeIds: problem.suggestedThemeIds };
  }

  const slug = await uniqueSlug(value.id || value.name, userId);
  // The name is shown as a page heading and a card title: no commas or dashes, and a capital first letter.
  // A name that cleans down to almost nothing falls back to a clean name, never to the raw one.
  const cleaned = cleanHeading(value.name);
  const fromSlug = cleanHeading(slug.replace(/-/g, " "));
  const name = cleaned.length >= 2 ? cleaned : fromSlug.length >= 2 ? fromSlug : "My theme";
  const config = asCustomTheme(value, { id: slug, name });
  try {
    const theme = await db.$transaction(async (tx) => {
      const t = await tx.theme.create({ data: { slug, name: config.name, config: config as unknown as Prisma.InputJsonValue, ownerId: userId, isBuiltIn: false } });
      // A draft paid for earlier now counts as this theme's draft (it was charged then).
      if (earlier) await tx.generationJob.update({ where: { id: earlier.rowId }, data: { payload: { themeId: t.id } } });
      else if (usage) await recordInlineSpend(userId, "theme.draft", usage, { payload: { themeId: t.id } }, tx);
      return t;
    });
    return { ok: true, themeId: theme.id };
  } catch (err) {
    // The save failed after the paid draft: the draft is still charged, doesn't use up a theme, and
    // is kept for the next try.
    if (!earlier) await recordFailedInlineSpend(userId, "theme.draft", addCost(err, usage), { payload: { rejected: true, draft: keep } });
    return { ok: false, message: "We couldn't save that theme just now. Please try again." };
  }
}

/** How long a paid draft that wasn't kept (see unfinishedDraft) waits for its next try. */
const UNFINISHED_DRAFT_MS = 24 * 3600_000;

/**
 * The latest draft of these same words (and age) from the last day that was paid for but not kept
 * because our word check of it failed for a moment, or saving it failed. Null if there is none.
 */
async function unfinishedDraft(userId: string, description: string, childAge?: number): Promise<{ rowId: string; config: ThemeConfig } | null> {
  const rows = await db.generationJob.findMany({
    where: { userId, type: "theme.draft", createdAt: { gte: new Date(Date.now() - UNFINISHED_DRAFT_MS) } },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { id: true, payload: true },
  });
  for (const r of rows) {
    const d = (r.payload as { draft?: { description?: unknown; childAge?: unknown; config?: unknown } } | null)?.draft;
    if (!d || d.description !== description || (d.childAge ?? null) !== (childAge ?? null)) continue;
    const parsed = ThemeConfigSchema.safeParse(d.config);
    if (parsed.success) return { rowId: r.id, config: parsed.data };
  }
  return null;
}

/**
 * A save that worked also says what to tell the admin, and the fingerprint (configHash) of what is stored
 * now, which the next save from the same page starts from. `changed`: refused because the theme isn't the one
 * the page was filled from any more.
 */
export type SaveThemeResult = { ok: true; themeId: string; message: string; hash: string } | { ok: false; message: string; errors?: Record<string, string>; suggestedThemeIds?: string[]; changed?: true };

/** An editor left open while the theme was saved from another window, or from the story maker. */
export const THEME_CHANGED = "This theme changed after you opened it here, so nothing was saved. Everything you typed is still on this page. Open the theme as it is now, then copy over the words you want to keep.";

/** What an editor's save changes on an object: an empty box takes its field off, and a field with no box stays. */
function changed<T extends object>(was: T | undefined, boxes: object): T {
  return Object.fromEntries(Object.entries({ ...was, ...boxes }).filter(([, v]) => v !== undefined)) as T;
}

/**
 * The stored theme with the editor's story sections put onto it. Only what a section has a box for changes
 * (never the story's id or length), a section the form didn't send changes nothing, and a theme without
 * exactly one story has no such boxes, so it is left as it is.
 */
function withStoryEdit(stored: ThemeConfig, { story, familyParts, plan }: StoryEdit): ThemeConfig {
  const starter = onlyStory(stored);
  if (!starter) return stored;
  const planned = plan && (plan.pages.length || plan.samples.length || plan.notes.length);
  // A page's questions, and the words it must say, are about its plan line: once that changes they would fail a right page.
  const sameLine = ({ page }: { page: number }) => page === 0 || (!!planned && plan.pages[page - 1] === starter.plan?.pages[page - 1]);
  const hardPages = plan && starter.hardPages?.filter(sameLine);
  const mustSay = starter.plan?.mustSay?.filter(sameLine);
  const next = changed<Starter>(starter, {
    // A title is a heading: cleaned like a theme's name.
    ...(story && { ...story, title: cleanHeading(story.title) }),
    ...(plan && { plan: planned ? changed<NonNullable<Starter["plan"]>>(starter.plan, { ...plan, mustSay: mustSay?.length ? mustSay : undefined }) : undefined }),
    ...(hardPages && { hardPages: hardPages.length ? hardPages : undefined }),
  });
  const parts = changed<NonNullable<ThemeConfig["familyParts"]>>(stored.familyParts, familyParts ?? {});
  return { ...stored, starters: [next], familyParts: Object.keys(parts).length ? parts : undefined };
}

/** What a box that holds a list has too many or too few of. */
const LIST_OF: Record<string, string> = { palette: "colors", supportingCast: "characters" };

/** What the theme schema found wrong, in plain words. `value`: what was in the box. `names`: the stand-in names turned back in it. */
function plainIssue(i: z.core.$ZodIssue, value: unknown, names?: string[]): BoxProblem {
  const at = i.path.join(".");
  const many = LIST_OF[String(i.path.at(-1))] ?? "lines";
  const say = (text: string): BoxProblem => ({ at, text });
  if (i.code === "too_big") {
    if (i.origin === "string") return say(`This is too long${becauseTurned(names)}. It can have up to ${i.maximum} characters.`);
    if (i.origin === "array") return say(`This has too many ${many}. It can have up to ${i.maximum}.`);
    return say(`This can be ${i.maximum} at most.`);
  }
  if (i.code === "too_small") {
    if (i.origin === "string") return say(value ? `This is too short. It needs at least ${i.minimum} characters.` : "This can't be empty.");
    if (i.origin === "array") return say(`This has too few ${many}. It needs at least ${i.minimum}.`);
    return say(`This must be at least ${i.minimum}.`);
  }
  if (at === "ageRange" && i.code === "custom") return say("This needs the younger age first.");
  return say("This isn't something we can use. Please choose it again.");
}

/** What was sent at a place the schema names. */
const sentAt = (input: unknown, path: PropertyKey[]) => path.reduce<unknown>((o, key) => (o as Record<PropertyKey, unknown> | undefined)?.[key], input);

/** A save refused for what is in its boxes: the first problem on the page by name, and each one for its own box. */
function refusedFor(problems: BoxProblem[], theme: Parameters<typeof boxErrors>[1]): Extract<SaveThemeResult, { ok: false }> {
  const more = boxCount(problems) - 1;
  const others = more > 0 ? ` ${more} more ${more === 1 ? "box is" : "boxes are"} outlined too.` : "";
  return { ok: false, message: `${firstProblem(problems, theme)}${others} Nothing was saved yet.`, errors: boxErrors(problems, theme) };
}

/**
 * Saves the editor's form: `raw` holds the theme's own fields, and `edit` the story sections it showed, if any.
 * `filledFrom` is the fingerprint (configHash) of the theme the form was filled from. When the theme is another
 * one by now, nothing is saved: the form holds all of it, so it would undo whatever was changed since. The
 * fingerprint is of the words and not of the time, so only a theme that really changed is refused. The save
 * itself also only goes over the theme as it was read here, so nothing saved during the word check is lost.
 */
export async function saveCustomTheme(userId: string, themeId: string, raw: unknown, edit: StoryEdit = {}, filledFrom?: string): Promise<SaveThemeResult> {
  if (!(await isThemeAdmin(userId))) return { ok: false, message: THEMES_ADMIN_ONLY };
  const theme = await db.theme.findFirst({ where: { id: themeId, ownerId: userId, isBuiltIn: false } });
  if (!theme) return { ok: false, message: "You can only edit your own themes. Duplicate a built-in theme to customize it." };
  // The editor sends only the fields it shows: the rest (KEPT_ON_SAVE) stay as the theme had them.
  const parsedBefore = ThemeConfigSchema.safeParse(theme.config);
  const stored = parsedBefore.success ? withStoryEdit(parsedBefore.data, edit) : null;
  const kept = stored ? Object.fromEntries(KEPT_ON_SAVE.filter((k) => stored[k] !== undefined).map((k) => [k, stored[k]])) : {};
  const input = { ...kept, ...(raw as object), id: theme.slug, licensed: false } as Record<string, unknown>;
  for (const k of NEVER_ON_A_CUSTOM_THEME) delete input[k];
  // The admin's own name is a heading too: cleaned the same way as a drafted one.
  if (typeof input.name === "string") input.name = cleanHeading(input.name);
  const typed = ThemeConfigSchema.safeParse(input);
  // Words copied from the outline page: its stand-in names go back to "the child" and "a grown-up".
  const own = typed.success ? ownWords(typed.data) : null;
  const parsed = own?.turned.size ? ThemeConfigSchema.safeParse(own.config) : typed;
  const config = own?.config;

  const now = configHash(theme.config);
  const message = config && themeSavedMessage(config) + turnedBack(own.turned);
  if (filledFrom !== undefined && filledFrom !== now) {
    // The same words as this form's: its own save, which finished after the page was told it was taking longer.
    if (parsed.success && message && configHash(config) === now) return { ok: true, themeId: theme.id, message, hash: now };
    return { ok: false, message: THEME_CHANGED, changed: true };
  }

  const story = stored && onlyStory(stored);
  const problems = [...(story && edit.plan ? planProblems(edit.plan, storyPages(story)) : []), ...(config ? braceProblems(config) : [])];
  for (const i of parsed.error?.issues ?? []) {
    const at = i.path.join(".");
    // One sentence for each box: the page plan's own says more than the schema's.
    if (!problems.some((p) => p.at === at)) problems.push(plainIssue(i, sentAt(input, i.path), own?.turned.get(at)));
  }
  if (!parsed.success || !config || !message || problems.length) return refusedFor(problems, config ?? input);
  const problem = await checkThemeText(config, userId);
  if (problem) return { ...(problem.problems ? refusedFor(problem.problems, config) : { ok: false, message: problem.message }), suggestedThemeIds: problem.suggestedThemeIds };
  const saved = await db.theme.updateMany({
    where: { id: theme.id, ownerId: userId, isBuiltIn: false, updatedAt: theme.updatedAt },
    data: { name: config.name, config: config as unknown as Prisma.InputJsonValue },
  });
  if (saved.count !== 1) return { ok: false, message: THEME_CHANGED, changed: true };
  return { ok: true, themeId: theme.id, message, hash: configHash(config) };
}

/**
 * A copy to start a new theme from. It keeps the story: the world, its characters, beats, rules and
 * colors, the ready-made story ideas (starters), the family parts, and who the story is written for
 * and how it is drawn (forNewborns, newbornGrows, familyDog, forPets, forGrandparents, journey, maxCast). It
 * drops its place in the parents' story list (houseOrder) and `hidden` (asCustomTheme), so a copy of
 * a base story never shows to parents as a second card, and always shows in the admin's own list.
 */
export async function duplicateTheme(userId: string, themeId: string): Promise<ThemeResult> {
  if (!(await isThemeAdmin(userId))) return { ok: false, message: THEMES_ADMIN_ONLY };
  const source = (await listThemesForUser(userId)).find((t) => t.id === themeId);
  if (!source || source.config.licensed) return { ok: false, message: "That theme can't be duplicated." };
  const name = `${source.config.name} (my version)`.slice(0, 60);
  const slug = await uniqueSlug(`${source.slug}-copy`, userId);
  const config = asCustomTheme(source.config, { id: slug, name });
  const t = await db.theme.create({ data: { slug, name, config: config as unknown as Prisma.InputJsonValue, ownerId: userId, isBuiltIn: false } });
  return { ok: true, themeId: t.id };
}

export async function deleteCustomTheme(userId: string, themeId: string): Promise<{ ok: boolean; message?: string }> {
  if (!(await isThemeAdmin(userId))) return { ok: false, message: THEMES_ADMIN_ONLY };
  const theme = await db.theme.findFirst({ where: { id: themeId, ownerId: userId, isBuiltIn: false }, include: { _count: { select: { books: true } } } });
  if (!theme) return { ok: false, message: "Theme not found." };
  if (theme._count.books > 0) return { ok: false, message: "Books use this theme, so it can't be deleted. Books keep their own copy, so editing it is safe." };
  await db.theme.delete({ where: { id: theme.id } });
  return { ok: true };
}

/** One of the user's own themes, with the fingerprint (configHash) of it as it is stored. */
export async function getOwnTheme(userId: string, themeId: string) {
  const t = await db.theme.findFirst({ where: { id: themeId, ownerId: userId, isBuiltIn: false } });
  if (!t) return null;
  const parsed = ThemeConfigSchema.safeParse(t.config);
  return parsed.success ? { ...t, config: parsed.data, hash: configHash(t.config) } : null;
}
