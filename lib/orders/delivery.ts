import type { ShippingLevel } from "../providers/print/types";
import { formatCalendarDate } from "../time/format";

/** What each shipping option is called, wherever it is named. No server code in here: the order form reads it too. */
export const SHIPPING_LABELS: Record<ShippingLevel, string> = {
  MAIL: "Standard mail",
  PRIORITY_MAIL: "Priority mail",
  GROUND_HD: "Ground (home delivery)",
  GROUND_BUS: "Ground (business)",
  GROUND: "Ground",
  EXPEDITED: "Expedited (2-day)",
  EXPRESS: "Express (overnight)",
};

/** What each one gives you, from Lulu's API docs and shipping help (checked December 2026), like the table on the Shipping page. */
export const SHIPPING_ABOUT: Record<ShippingLevel, string> = {
  MAIL: "Postal mail, the slowest way.",
  PRIORITY_MAIL: "Priority postal mail, quicker than Standard mail.",
  GROUND_HD: "A courier by road, to a home. Can't go to a PO box.",
  GROUND_BUS: "A courier by road, to a business. Can't go to a PO box.",
  GROUND: "A courier by road. Can't go to a PO box.",
  EXPEDITED: "About 2 days on its way once it's printed, Monday to Friday. Can't go to a PO box.",
  EXPRESS: "Overnight once it's printed, Monday to Friday. The fastest way. Can't go to a PO box.",
};

/** When an option gets there, from the printer, for one address. */
export interface Delivery {
  /** Calendar dates, counted from today ("2026-12-28"). Left out for a book still to be made. */
  arrivalMin?: string;
  arrivalMax?: string;
  /** Business days from the printer to the door, printing included. */
  daysMin?: number;
  daysMax?: number;
  /** Whether it can be followed on its way, when the printer says. */
  tracked?: boolean;
}

const range = (a: string | number, b: string | number) => (a === b ? `${a}` : `${a} to ${b}`);
const businessDays = (days: string, last: number) => `${days} business ${last === 1 ? "day" : "days"}`;

/** "Arrives Dec 28 to Jan 2", or the days it takes when there is no date to count from yet. */
export function arrivalLine(d: Delivery): string {
  const f = (day: string) => formatCalendarDate(day, "short");
  if (d.arrivalMax) return d.arrivalMin ? `Arrives ${range(f(d.arrivalMin), f(d.arrivalMax))}` : `Arrives by ${f(d.arrivalMax)}`;
  if (!d.daysMax) return "";
  return d.daysMin ? `Arrives ${businessDays(range(d.daysMin, d.daysMax), d.daysMax)} after it goes to the printer` : `Arrives within ${businessDays(`${d.daysMax}`, d.daysMax)} of going to the printer`;
}

/** How it travels and whether it can be followed. Mail without tracking can take up to 28 days (Lulu's shipping help). */
export function travelLine(level: ShippingLevel, tracked?: boolean): string {
  const mail = level === "MAIL" || level === "PRIORITY_MAIL";
  const tracking = tracked === undefined ? "" : tracked ? "Comes with tracking." : mail ? "No tracking, so it can take up to 28 days once it ships." : "No tracking.";
  return [SHIPPING_ABOUT[level], tracking].filter(Boolean).join(" ");
}
