/**
 * How long a parent has to look over a finished book they paid for. If they haven't approved it by then
 * it goes to the printer as it is (lib/orders/lookOver.ts). No server code in here: pages and components read it too.
 */
export const LOOK_OVER_HOURS = 72;
/** The reminder goes out this long before the time is up, so nobody's book is printed with less notice. */
export const REMINDER_HOURS = 24;
/** Days after their story was written on which a parent who hasn't approved the words yet is reminded. Nothing happens on its own there. */
export const WORDS_REMINDER_DAYS = [1, 3, 7];

const HOUR = 3600_000;
export const lookOverUntil = (from: Date) => new Date(from.getTime() + LOOK_OVER_HOURS * HOUR);

/** Said wherever a book is bought or still being made. */
export const LOOK_OVER_LINE = `You'll have ${LOOK_OVER_HOURS} hours to look through the finished book before it's printed.`;

/** How much of the time is left, in words: "72 hours", "1 hour", "less than an hour". Null once it is up. */
export function timeLeft(approveBy: Date, now = new Date()): string | null {
  const ms = approveBy.getTime() - now.getTime();
  if (ms <= 0) return null;
  // Seconds lost between setting the time and saying it don't turn "72 hours" into 71.
  const hours = Math.floor((ms + 5 * 60_000) / HOUR);
  return hours < 1 ? "less than an hour" : hours === 1 ? "1 hour" : `${hours} hours`;
}
