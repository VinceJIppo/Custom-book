import { db } from "../db";

/**
 * "How did you hear about us?", asked once on a paid order's page. Optional, one choice from this list and
 * never free text, so an answer can't hold anyone's name. It is the only record of where an order came
 * from: the site has no analytics or trackers (app/privacy/page.tsx).
 */
export const HEARD_FROM = [
  { id: "friend", label: "A friend or family" },
  { id: "gift", label: "Someone gave us a book" },
  { id: "creator", label: "A parent I follow online" },
  { id: "instagram", label: "Instagram" },
  { id: "facebook", label: "Facebook" },
  { id: "pinterest", label: "Pinterest" },
  { id: "tiktok", label: "TikTok" },
  { id: "search", label: "A web search" },
  { id: "local", label: "A local shop or library or event" },
  { id: "news", label: "An article or newsletter" },
  { id: "other", label: "Somewhere else" },
] as const;

export function heardFromLabel(id: string | null | undefined): string | null {
  return HEARD_FROM.find((h) => h.id === id)?.label ?? null;
}

/** Saves the answer on the buyer's own paid order, the first time only. False when nothing was saved. */
export async function saveHeardFrom(userId: string, orderId: string, answer: string): Promise<boolean> {
  if (!heardFromLabel(answer)) return false;
  const saved = await db.order.updateMany({ where: { id: orderId, userId, paidAt: { not: null }, heardFrom: null }, data: { heardFrom: answer } });
  return saved.count === 1;
}

/** How many orders gave each answer, most first, for the admin orders page. */
export function heardFromCounts(orders: Array<{ heardFrom: string | null }>): Array<{ label: string; count: number }> {
  return HEARD_FROM.map((h) => ({ label: h.label, count: orders.filter((o) => o.heardFrom === h.id).length }))
    .filter((h) => h.count > 0)
    .sort((a, b) => b.count - a.count);
}
