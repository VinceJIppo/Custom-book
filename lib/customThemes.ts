import { creditProblem } from "./credits";
import { LOCK_BUSY, withMoneyLock } from "./credits/lock";
import { moderate } from "./safety/moderate";
import { failedCallMessage, recordFailedInlineSpend, recordInlineSpend } from "./credits/spend";
import { addCost, afterPaid, type Usage } from "./providers/types";
import { ceilingFor, storyTryUsd, withCostCeiling } from "./cost/ceiling";
import { INPUT_TOKENS, MAX_TOKENS } from "./providers/anthropic/limits";
import type { Prisma } from "@prisma/client";
import { db } from "./db";
import { ThemeConfigSchema, type ThemeConfig } from "./schemas/theme";
import { cleanHeading } from "./schemas/storyText";
import { findProtectedNames } from "./safety/protectedNames";
import { getStoryProvider } from "./providers/registry";
import { dailyUsage, heldToDailyLimit } from "./cost/usage";
import { BUSY_MESSAGE, inlineCallProblem, oneAtATime } from "./cost/inlineGuard";
import { CHECK_USD, moderateReserved } from "./safety/moderate";
import { getConfig } from "./config";
import { listThemesForUser } from "./themes";

/**
 * Custom Theme Builder: a parent describes what their child loves, Claude
 * drafts a complete original theme, and the parent edits and saves it.
 * Themes are reusable across books and children, and can be duplicated.
 */

export type ThemeResult = { ok: true; themeId: string } | { ok: false; message: string; errors?: Record<string, string>; suggestedThemeIds?: string[] };

function slugify(s: string) {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 50) || "theme"
  );
}

async function uniqueSlug(base: string, ownerId: string) {
  const root = slugify(base);
  for (let i = 0; i < 50; i++) {
    const slug = i === 0 ? root : `${root}-${i + 1}`;
    const clash = await db.theme.findFirst({ where: { slug, OR: [{ ownerId }, { isBuiltIn: true }] } });
    if (!clash) return slug;
  }
  return `${root}-${Date.now().toString(36)}`;
}

/** Every text field of a theme, joined into the one text the word checks read. */
export function themeCheckText(config: ThemeConfig): string {
  return [
    config.name,
    config.pitch,
    config.setting,
    config.powerIdeas ?? "",
    config.artDirection.mood,
    ...config.supportingCast.flatMap((c) => [c.name, c.role, c.look]),
    ...config.storyBeats,
    ...config.contentRules,
  ].join(". ");
}

/** A high-side figure for one theme draft (the daily cap check and its cost ceiling). */
const THEME_DRAFT_USD = 0.1;

/**
 * Protected-name and moderation checks over every text field of a theme. `couldntCheck`: the word
 * check failed for a moment (no judgement on the words).
 */
async function checkThemeText(
  config: ThemeConfig,
  userId?: string,
  opts: { reserved?: boolean } = {},
): Promise<{ message: string; suggestedThemeIds?: string[]; couldntCheck?: boolean } | null> {
  const text = themeCheckText(config);
  const hits = findProtectedNames(text);
  if (hits.length) return { message: hits[0].message, suggestedThemeIds: hits[0].suggestedThemeIds };
  const mod = userId && opts.reserved ? await moderateReserved(text, { userId }) : await moderate(text, userId ? { userId } : undefined);
  return mod.ok ? null : { message: mod.message ?? "Please keep the theme gentle and G-rated.", couldntCheck: mod.limited };
}

export async function draftCustomTheme(userId: string, input: { description: string; childAge?: number }): Promise<ThemeResult> {
  // One money decision at a time for this account (lib/credits/lock.ts).
  return withMoneyLock(userId, { ok: false, message: LOCK_BUSY } as ThemeResult, () => draftCustomThemeLocked(userId, input));
}

async function draftCustomThemeLocked(userId: string, input: { description: string; childAge?: number }): Promise<ThemeResult> {
  const description = input.description.trim();
  if (description.length < 10) return { ok: false, message: "Tell us a little more: a sentence or two about what the child loves." };
  if (description.length > 1000) return { ok: false, message: "Please keep it under 1,000 characters." };
  const hits = findProtectedNames(description);
  if (hits.length) return { ok: false, message: hits[0].message, suggestedThemeIds: hits[0].suggestedThemeIds };
  // The free checks first, then the (paid) word check and the draft.
  const overLimit = await creditProblem(userId, 0.05);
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
    drafted = await oneAtATime(userId, async () => {
      if (earlier) return { value: earlier.config, problem: await checkThemeText(earlier.config, userId, { reserved: true }) };
      // At most COST_CEILING_FACTOR times a draft's usual cost, and room for one full try more, before a new try (lib/cost/ceiling.ts).
      const d = await withCostCeiling("theme.draft", ceilingFor(THEME_DRAFT_USD, storyTryUsd(MAX_TOKENS.draftTheme, INPUT_TOKENS.draftTheme)), () => getStoryProvider().draftTheme({ description, childAge: input.childAge }));
      // A check that fails after a good draft still owes the draft.
      const problem = await afterPaid(d.usage, () => checkThemeText(d.value, userId, { reserved: true }));
      return { ...d, problem };
    });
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
  const config: ThemeConfig = { ...value, name, id: slug, licensed: false };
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

export async function saveCustomTheme(userId: string, themeId: string, raw: unknown): Promise<ThemeResult> {
  const theme = await db.theme.findFirst({ where: { id: themeId, ownerId: userId, isBuiltIn: false } });
  if (!theme) return { ok: false, message: "You can only edit your own themes. Duplicate a built-in theme to customize it." };
  // The parent's own name is a heading too: cleaned the same way as a drafted one.
  const input = { ...(raw as object), id: theme.slug, licensed: false } as Record<string, unknown>;
  if (typeof input.name === "string") input.name = cleanHeading(input.name);
  const parsed = ThemeConfigSchema.safeParse(input);
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    for (const i of parsed.error.issues) errors[i.path.join(".")] ??= i.message;
    return { ok: false, message: "Please fix the highlighted fields.", errors };
  }
  const problem = await checkThemeText(parsed.data, userId);
  if (problem) return { ok: false, message: problem.message, suggestedThemeIds: problem.suggestedThemeIds };
  await db.theme.update({ where: { id: theme.id }, data: { name: parsed.data.name, config: parsed.data as unknown as Prisma.InputJsonValue } });
  return { ok: true, themeId: theme.id };
}

export async function duplicateTheme(userId: string, themeId: string): Promise<ThemeResult> {
  const source = (await listThemesForUser(userId)).find((t) => t.id === themeId);
  if (!source || source.config.licensed) return { ok: false, message: "That theme can't be duplicated." };
  const name = `${source.config.name} (my version)`.slice(0, 60);
  const slug = await uniqueSlug(`${source.slug}-copy`, userId);
  const config: ThemeConfig = { ...source.config, id: slug, name, licensed: false };
  const t = await db.theme.create({ data: { slug, name, config: config as unknown as Prisma.InputJsonValue, ownerId: userId, isBuiltIn: false } });
  return { ok: true, themeId: t.id };
}

export async function deleteCustomTheme(userId: string, themeId: string): Promise<{ ok: boolean; message?: string }> {
  const theme = await db.theme.findFirst({ where: { id: themeId, ownerId: userId, isBuiltIn: false }, include: { _count: { select: { books: true } } } });
  if (!theme) return { ok: false, message: "Theme not found." };
  if (theme._count.books > 0) return { ok: false, message: "Books use this theme, so it can't be deleted. Books keep their own copy, so editing it is safe." };
  await db.theme.delete({ where: { id: theme.id } });
  return { ok: true };
}

export async function getOwnTheme(userId: string, themeId: string) {
  const t = await db.theme.findFirst({ where: { id: themeId, ownerId: userId, isBuiltIn: false } });
  if (!t) return null;
  const parsed = ThemeConfigSchema.safeParse(t.config);
  return parsed.success ? { ...t, config: parsed.data } : null;
}
