/**
 * The next gift day and the last day to order a printed book for it, for the homepage's gift section.
 * `leadDays` is printing and delivery together (GIFT_LEAD_DAYS). While that is empty nothing is shown:
 * the site never guesses a date.
 */
export interface GiftDate {
  name: string;
  /** Calendar days, "2027-05-09". */
  day: string;
  orderBy: string;
}

/** How far ahead of an order-by day the homepage starts to mention it. */
export const GIFT_DATE_SHOWS_DAYS = 45;
const DAY_MS = 86_400_000;

/** The nth given weekday (0 is Sunday) of a month (0 is January). */
function nthWeekday(year: number, month: number, weekday: number, nth: number): number {
  const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
  return Date.UTC(year, month, 1 + ((weekday - first + 7) % 7) + (nth - 1) * 7);
}

/** The US gift days a picture book suits, in order. */
function giftDays(year: number): Array<{ name: string; at: number }> {
  return [
    { name: "Valentine's Day", at: Date.UTC(year, 1, 14) },
    { name: "Mother's Day", at: nthWeekday(year, 4, 0, 2) },
    { name: "Father's Day", at: nthWeekday(year, 5, 0, 3) },
    { name: "Christmas", at: Date.UTC(year, 11, 25) },
  ];
}

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The next gift day that can still be reached, once its order-by day is near. Null otherwise. */
export function nextGiftDate(now: Date, leadDays: number | undefined): GiftDate | null {
  if (!leadDays) return null;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const year = now.getUTCFullYear();
  for (const { name, at } of [...giftDays(year), ...giftDays(year + 1)]) {
    const orderBy = at - leadDays * DAY_MS;
    if (orderBy < today) continue;
    return orderBy - today <= GIFT_DATE_SHOWS_DAYS * DAY_MS ? { name, day: iso(at), orderBy: iso(orderBy) } : null;
  }
  return null;
}

/** "April 14" for "2027-04-14". */
export function giftDayText(day: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
}
