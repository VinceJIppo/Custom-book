import type { ShippingLevel } from "../providers/print/types";
import { calendarDay, formatCalendarDate } from "../time/format";

/** What each shipping option is called, wherever it is named: no speeds, since the printer says how long each takes for one address. No server code in here: the order form reads it too. */
export const SHIPPING_LABELS: Record<ShippingLevel, string> = {
  MAIL: "Standard mail",
  PRIORITY_MAIL: "Priority mail",
  GROUND_HD: "Ground (home delivery)",
  GROUND_BUS: "Ground (business)",
  GROUND: "Ground",
  EXPEDITED: "Expedited",
  EXPRESS: "Express",
};

/** What each one is, from Lulu's API docs and shipping help (checked December 2026), like the table on the Shipping page. */
export const SHIPPING_ABOUT: Record<ShippingLevel, string> = {
  MAIL: "Postal mail, the slowest way.",
  PRIORITY_MAIL: "Priority postal mail, quicker than Standard mail.",
  GROUND_HD: "A courier by road, to a home.",
  GROUND_BUS: "A courier by road, to a business.",
  GROUND: "A courier by road.",
  EXPEDITED: "A faster courier, by air or similar.",
  EXPRESS: "The fastest way.",
};

/** When an option gets there, from the printer, for one address. */
export interface Delivery {
  /** Calendar dates, counted from today ("2026-12-28"). Left out for a book still to be made. */
  arrivalMin?: string;
  arrivalMax?: string;
  /** Business days from the printer to the door, printing included. */
  daysMin?: number;
  daysMax?: number;
  /** Days on the way once it is printed, on average. */
  transitDays?: number;
  /** Whether it can be followed on its way, when the printer says. */
  tracked?: boolean;
}

const range = (a: string | number, b: string | number) => (a === b ? `${a}` : `${a} to ${b}`);
const days = (n: number) => (n === 1 ? "day" : "days");

/** "Arrives Dec 28 to Jan 2", or the days it takes from the printer when there is no date to count from yet. */
export function arrivalLine(d: Delivery): string {
  const f = (day: string) => formatCalendarDate(day, "short");
  if (d.arrivalMax) return d.arrivalMin ? `Arrives ${range(f(d.arrivalMin), f(d.arrivalMax))}` : `Arrives by ${f(d.arrivalMax)}`;
  if (!d.daysMax) return "";
  return `Arrives ${d.daysMin ? `in ${range(d.daysMin, d.daysMax)}` : `within ${d.daysMax}`} business ${days(d.daysMax)}`;
}

/** How it travels, for how long, and whether it can be followed. Mail without tracking can take up to 28 days (Lulu's shipping help). */
export function travelLine(level: ShippingLevel, d: Delivery = {}): string {
  const mail = level === "MAIL" || level === "PRIORITY_MAIL";
  return [
    SHIPPING_ABOUT[level],
    d.transitDays && `About ${d.transitDays} ${days(d.transitDays)} on the way once it's printed.`,
    d.tracked && "Comes with tracking.",
    d.tracked === false && (mail ? "No tracking, and now and then it takes longer: up to 28 days after it ships." : "No tracking."),
  ]
    .filter(Boolean)
    .join(" ");
}

/** Whether a calendar date is over everywhere on earth (noon UTC the day after), so no order is called late on its last day. */
export function dayIsOver(day: string, now = new Date()): boolean {
  const ymd = calendarDay(day);
  return !!ymd && now.getTime() >= Date.parse(`${ymd}T12:00:00Z`) + 86400_000;
}
