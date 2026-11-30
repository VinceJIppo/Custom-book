/**
 * Usage allowances and rewards. Making books and characters costs real money
 * (AI calls), so how much someone can make depends on how much they've bought:
 *
 *   Starter (no printed orders yet): one complete try of the whole flow, for life.
 *   Member  (1+ printed orders):     a monthly allowance (rolling 30 days).
 *   Star    (3+ printed orders):     a bigger monthly allowance.
 *
 * Admins are unlimited. Admins can also set a tier for someone (family, friends)
 * or grant bonus books, characters and redraws. Failed generations never count.
 * The daily cost cap (DAILY_COST_CAP_USD) still applies on top as a safety net.
 */
import { db } from "../db";
import { getConfig } from "../config";
import { isAdminEmail } from "../admin";
import { priorUsage } from "../accounts/deleted";
import { ordersRaiseLevels } from "../payments/realMoney";
import { paidCounts } from "../payments/payer";

export const ALLOWANCE_ACTIONS = ["book", "character", "redraw", "rewrite", "theme"] as const;
export type AllowanceAction = (typeof ALLOWANCE_ACTIONS)[number];
export const TIER_IDS = ["starter", "member", "star"] as const;
export type TierId = (typeof TIER_IDS)[number];

export interface Tier {
  id: TierId;
  label: string;
  /** Printed orders needed to reach this tier. */
  minPaidOrders: number;
  /** "lifetime" counts everything ever made; "30d" is a rolling 30 days. */
  window: "lifetime" | "30d";
  limits: Record<AllowanceAction, number>;
  pitch: string;
}

export const TIERS: Record<TierId, Tier> = {
  starter: {
    id: "starter",
    label: "Starter",
    minPaidOrders: 0,
    window: "lifetime",
    limits: { book: 1, character: 4, redraw: 8, rewrite: 15, theme: 1 },
    pitch: "Your first book is on us to try: one book, a few character tries, and some edits.",
  },
  member: {
    id: "member",
    label: "Member",
    minPaidOrders: 1,
    window: "30d",
    limits: { book: 3, character: 8, redraw: 40, rewrite: 60, theme: 5 },
    pitch: "3 new books, 8 character tries and 40 picture redraws every month.",
  },
  star: {
    id: "star",
    label: "Star",
    minPaidOrders: 3,
    window: "30d",
    limits: { book: 8, character: 20, redraw: 120, rewrite: 200, theme: 15 },
    pitch: "8 new books, 20 character tries and 120 picture redraws every month.",
  },
};

/** Shown while a printed book can't move anyone up a level (checkout takes test payments only). */
export const LEVELS_NOT_OPEN = "Levels start once StoryStar takes real payments. Then ordering printed books moves you up a level.";

export const ACTION_LABELS: Record<AllowanceAction, { one: string; many: string }> = {
  book: { one: "new book", many: "new books" },
  character: { one: "character try", many: "character tries" },
  redraw: { one: "picture redraw", many: "picture redraws" },
  rewrite: { one: "AI text rewrite", many: "AI text rewrites" },
  theme: { one: "custom theme", many: "custom themes" },
};

export interface Allowance {
  unlimited: boolean;
  tier: Tier;
  paidOrders: number;
  limits: Record<AllowanceAction, number>;
  used: Record<AllowanceAction, number>;
  remaining: Record<AllowanceAction, number>;
  /** The next tier and how many more printed orders reach it. */
  next: { tier: Tier; ordersNeeded: number } | null;
  /**
   * Whether ordering a printed book now counts toward the next level. False on the live site
   * while checkout takes test payments only: those orders never count, so the pages say levels
   * start once StoryStar takes real payments instead of promising one.
   */
  ordersCount: boolean;
  /** When a rolling-window allowance frees up its oldest use (30d tiers only). */
  windowDays: number | null;
  /** When an admin last reset the character count (null = never). */
  characterResetAt: Date | null;
}

export function tierFor(paidOrders: number, override?: string | null): Tier {
  if (override && (TIER_IDS as readonly string[]).includes(override)) return TIERS[override as TierId];
  return [...TIER_IDS].reverse().map((id) => TIERS[id]).find((t) => paidOrders >= t.minPaidOrders) ?? TIERS.starter;
}

export function allowancesEnabled() {
  return getConfig().ALLOWANCES_ENABLED;
}

/** The later of two optional dates (a window start and an admin reset). */
function latest(a: Date | null | undefined, b: Date | null | undefined) {
  if (!a) return b ?? null;
  if (!b) return a;
  return a > b ? a : b;
}

async function countUsage(userId: string, since: Date | null, characterResetAt?: Date | null): Promise<Record<AllowanceAction, number>> {
  const created = since ? { gte: since } : undefined;
  // An admin reset starts the character count again from that moment.
  const charactersFrom = latest(since, characterResetAt);
  const [book, character, edits, illustrateJobs, rewrite, theme] = await Promise.all([
    db.book.count({ where: { userId, status: { not: "failed" }, createdAt: created } }),
    db.characterSheet.count({ where: { child: { userId }, status: { not: "failed" }, createdAt: charactersFrom ? { gte: charactersFrom } : undefined } }),
    db.generationJob.count({ where: { userId, type: "page.edit", status: { not: "failed" }, createdAt: created } }),
    db.generationJob.findMany({ where: { userId, type: { in: ["page.illustrate", "book.cover"] }, status: { not: "failed" }, createdAt: created }, select: { payload: true } }),
    db.generationJob.findMany({ where: { userId, type: "page.revise", createdAt: created }, select: { payload: true } }),
    db.generationJob.findMany({ where: { userId, type: "theme.draft", createdAt: created }, select: { payload: true } }),
  ]);
  const redraws = illustrateJobs.filter((j) => (j.payload as { redraw?: boolean }).redraw).length;
  // An AI rewrite or theme draft that failed (the AI call, our word check of it, or saving it) is
  // charged for what it cost, but doesn't use up a rewrite or a theme (lib/credits/spend.ts). A
  // finished draft our checks refused (its words not allowed) still counts, as it always has.
  const done = (j: { payload: unknown }) => !(j.payload as { failed?: unknown } | null)?.failed;
  return { book, character, redraw: edits + redraws, rewrite: rewrite.filter(done).length, theme: theme.filter(done).length };
}

/** Everything an account has used, ever (saved when an account is deleted). */
export async function lifetimeUsage(userId: string) {
  const u = await db.user.findUnique({ where: { id: userId }, select: { characterResetAt: true } });
  return countUsage(userId, null, u?.characterResetAt);
}

export async function getAllowance(userId: string): Promise<Allowance> {
  const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
  // Only printed books paid with real money that still stands count (see paidCounts).
  const paidOrders = (await paidCounts(userId)).orders;
  const tier = tierFor(paidOrders, user.tierOverride);
  const since = tier.window === "30d" ? new Date(Date.now() - 30 * 86400_000) : null;
  const used = await countUsage(userId, since, user.characterResetAt);
  // The lifetime "try it" allowance counts what an earlier, deleted account with this email used
  // (characters only until an admin resets them).
  if (!since) {
    const prior = await priorUsage(user.email);
    for (const a of ALLOWANCE_ACTIONS) if (a !== "character" || !user.characterResetAt) used[a] += prior[a] ?? 0;
  }
  const limits = {
    ...tier.limits,
    book: tier.limits.book + user.bonusBooks,
    character: tier.limits.character + user.bonusCharacters,
    redraw: tier.limits.redraw + user.bonusRedraws,
  };
  const remaining = Object.fromEntries(ALLOWANCE_ACTIONS.map((a) => [a, Math.max(0, limits[a] - used[a])])) as Record<AllowanceAction, number>;
  const nextTier = TIER_IDS.map((id) => TIERS[id]).find((t) => t.minPaidOrders > tier.minPaidOrders) ?? null;
  return {
    unlimited: !allowancesEnabled() || isAdminEmail(user.email),
    tier,
    paidOrders,
    limits,
    used,
    remaining,
    next: nextTier && !user.tierOverride ? { tier: nextTier, ordersNeeded: Math.max(1, nextTier.minPaidOrders - paidOrders) } : null,
    ordersCount: ordersRaiseLevels(),
    windowDays: since ? 30 : null,
    characterResetAt: user.characterResetAt,
  };
}

/** Friendly "how to get more" line for a blocked action. */
export function unlockMessage(a: Allowance, action: AllowanceAction): string {
  const label = ACTION_LABELS[action];
  const limit = a.limits[action];
  const used = a.tier.window === "lifetime" ? `You've used the ${limit === 1 ? label.one : `${limit} ${label.many}`} included with your first try.` : `You've used this month's ${limit} ${label.many}.`;
  if (a.next && !a.ordersCount) return `${used} ${LEVELS_NOT_OPEN}`;
  if (a.next) {
    const n = a.next.ordersNeeded;
    return `${used} Order ${n === 1 ? "a printed copy of one of your books" : `${n} more printed books`} to become a ${a.next.tier.label}: ${a.next.tier.pitch}`;
  }
  return `${used} More become available as the month goes on (your allowance counts the last 30 days).`;
}

/** Returns null when allowed, or a friendly message saying how to get more. */
export async function checkAllowance(userId: string, action: AllowanceAction, count = 1): Promise<string | null> {
  if (!allowancesEnabled()) return null;
  // With usage credits on, books, redraws and rewrites are limited by the credit balance instead;
  // tiers still unlock more character tries and custom themes.
  if (getConfig().CREDITS_ENABLED && (action === "book" || action === "redraw" || action === "rewrite")) return null;
  const a = await getAllowance(userId);
  if (a.unlimited || a.remaining[action] >= count) return null;
  return unlockMessage(a, action);
}
