/**
 * How the site writes a time, shared by the server and the browser, so a page drawn by the server
 * and then by the browser says exactly the same words (no hydration mismatch, nothing flickers).
 *
 * - A moment (an order placed, a credit used, a version saved, a server start) is shown in the
 *   viewer's own time zone. The browser says its zone in the ss-tz cookie (TIME_ZONE_SCRIPT, run in
 *   app/layout.tsx's <head> on every page), lib/time reads it on the server, and
 *   components/LocalTime keeps the words in step with the browser's own zone. On the very first
 *   page of a first visit there is no cookie yet: the server writes the moment in UTC, labelled
 *   UTC, and the browser converts it as soon as the page's code runs.
 *   A credit expiry is a moment too (a lot runs out months after it came, at the same time of day),
 *   so it is the viewer's own last day, on the same clock as the day the credits came.
 * - A calendar date (Lulu's estimated arrival, a shipping option's arrival dates, the days of the
 *   server's clock on the admin spend page) is a day, not a moment, stored as "2026-12-28":
 *   formatCalendarDate writes it as that day in every time zone, so Monday, December 28 never
 *   becomes the 27th or the 29th.
 * Always US English ("Dec 13, 2026, 1:00 PM"), like the rest of the site.
 */

/** The cookie that carries the browser's time zone, like "America/Phoenix". */
export const TZ_COOKIE = "ss-tz";

/**
 * What a time zone name may look like before Intl is even asked: an IANA name, which starts with a
 * letter ("America/Argentina/Buenos_Aires", "Etc/GMT+7", "UTC"). Never an offset such as "+0530":
 * Intl takes those too, as one zone for every minute of the day, so a cookie could make the server
 * keep thousands of formatters.
 */
const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/;

/**
 * Writes the browser's time zone into the ss-tz cookie on every page load, for a year from then,
 * so the next page the server draws already knows the zone (and a traveller's phone that changed
 * zone is caught up). It writes even when the cookie already holds that zone: Safari and every
 * iPhone browser keep a cookie a script wrote for at most 7 days, so writing it again on each visit
 * keeps it for anyone who comes back within the week. Runs in <head> before anything else and,
 * like the other head scripts, never throws.
 */
export const TIME_ZONE_SCRIPT = `(function(){try{var z=Intl.DateTimeFormat().resolvedOptions().timeZone;if(!z||!/${ZONE_NAME.source.replace(/(?<!\\)\//g, "\\/")}/.test(z))return;document.cookie="${TZ_COOKIE}="+z+"; path=/; max-age=31536000; samesite=lax"+(location.protocol==="https:"?"; secure":"")}catch(e){}})();`;

/** The zone, as Intl names it, if Intl accepts it as a time zone; otherwise null. */
export function validTimeZone(zone: unknown): string | null {
  if (typeof zone !== "string" || !ZONE_NAME.test(zone)) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** The browser's own time zone (or the server's, which runs in UTC), always one Intl accepts. */
export function browserTimeZone(): string {
  try {
    return validTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? "UTC";
  } catch {
    return "UTC";
  }
}

/** The ways the site writes a moment. Each place keeps the one it always had. */
export const MOMENT_STYLES = {
  /** "Dec 13, 2026, 1:00 PM" */
  dateTime: { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" },
  /** "Dec 13, 1:00 PM" */
  dayTime: { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
  /** "Dec 13, 2026" */
  date: { month: "short", day: "numeric", year: "numeric" },
  /** "1:00 PM" */
  time: { hour: "numeric", minute: "2-digit" },
  /** "Dec 13, 1:00 PM MST": for an email, which can't say "your time zone" the way a page can. */
  zoned: { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;
export type MomentStyle = keyof typeof MOMENT_STYLES;

/** The ways the site writes a calendar date. */
export const CALENDAR_STYLES = {
  /** "Monday, December 28" */
  long: { weekday: "long", month: "long", day: "numeric" },
  /** "Dec 28" */
  short: { month: "short", day: "numeric" },
  /** "Dec 28, 2027" */
  date: { month: "short", day: "numeric", year: "numeric" },
  /** "Mon, Dec 28" */
  weekday: { weekday: "short", month: "short", day: "numeric" },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;
export type CalendarStyle = keyof typeof CALENDAR_STYLES;

/**
 * The formatters made so far, by style and zone, the most recently used last. Making one costs far
 * more than using it, so they are kept, but only the FORMATTER_LIMIT used most recently: a zone
 * comes from the viewer's cookie, and the server must not keep one for every zone anyone sends.
 */
export const FORMATTER_LIMIT = 256;
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(key: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  let f = formatters.get(key);
  if (f) {
    formatters.delete(key);
  } else {
    f = new Intl.DateTimeFormat("en-US", options);
    if (formatters.size >= FORMATTER_LIMIT) formatters.delete(formatters.keys().next().value!);
  }
  formatters.set(key, f);
  return f;
}

/** How many formatters are kept right now (for the tests). */
export const formatterCount = () => formatters.size;

/**
 * Plain spaces only. Some versions of Intl put a narrow no-break space before "PM" (or a thin one
 * in a range) and others a plain space: the server and the browser must write the same words.
 */
const plainSpaces = (s: string) => s.replace(/[\u00a0\u2009\u202f]/g, " ");

const asDate = (when: Date | string | number) => (when instanceof Date ? when : new Date(when));

/** A moment in the given time zone (one validTimeZone accepted), like "Dec 13, 2026, 1:00 PM". "" for a date that isn't one. */
export function formatMoment(when: Date | string | number, zone: string, style: MomentStyle = "dateTime"): string {
  const d = asDate(when);
  if (!Number.isFinite(d.getTime())) return "";
  return plainSpaces(formatter(`${style}|${zone}`, { ...MOMENT_STYLES[style], timeZone: zone }).format(d));
}

/** A moment in UTC, labelled so: what the server writes before the browser has said its zone. */
export function formatMomentUtc(when: Date | string | number, style: MomentStyle = "dateTime"): string {
  const text = formatMoment(when, "UTC", style === "zoned" ? "dayTime" : style);
  return text && `${text} UTC`;
}

/** What the server writes for a moment: in the viewer's zone when it knows it, else in UTC labelled UTC. */
export function formatMomentFor(when: Date | string | number, zone: string | null, style: MomentStyle = "dateTime"): string {
  return zone ? formatMoment(when, zone, style) : formatMomentUtc(when, style);
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})/;

/**
 * The calendar day a stored day stands for, as "2026-12-28", or null. It is the day as it was
 * stored ("2026-12-28", as Lulu and the test printer send arrival dates; anything after the day is
 * ignored). Only a string: a Date is a moment, which falls on a different day in different places,
 * so it is written with formatMoment in the viewer's zone, never as a calendar date.
 */
export function calendarDay(day: string): string | null {
  const m = DAY.exec(day.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  // Not a real day ("2026-02-31"): Date would quietly roll it into March.
  return d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]) ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/**
 * A calendar date, the same day for everyone wherever they are, like "Monday, December 28".
 * A string that isn't a day comes back as it was given, so nothing disappears.
 */
export function formatCalendarDate(day: string, style: CalendarStyle = "date"): string {
  const ymd = calendarDay(day);
  if (!ymd) return day;
  return plainSpaces(formatter(`calendar|${style}`, { ...CALENDAR_STYLES[style], timeZone: "UTC" }).format(new Date(`${ymd}T00:00:00Z`)));
}
