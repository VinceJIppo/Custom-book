import { calendarDay, formatCalendarDate, type CalendarStyle } from "@/lib/time/format";

/**
 * A calendar date stored as a day, like "2026-12-28" (an estimated arrival), the same day for
 * everyone wherever they are, like "Monday, December 28" (lib/time/format.ts). Not a moment, so the
 * viewer's time zone never moves it; a moment (a Date) goes through lib/time's viewerTimes instead.
 * Works on the server and in the browser alike.
 */
export function CalendarDate({ day, style = "date", className }: { day: string; style?: CalendarStyle; className?: string }) {
  const ymd = calendarDay(day);
  const text = formatCalendarDate(day, style);
  return ymd ? (
    <time dateTime={ymd} className={className}>
      {text}
    </time>
  ) : (
    <span className={className}>{text}</span>
  );
}
