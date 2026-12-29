import { describe, expect, it } from "vitest";
import { arrivalLine, SHIPPING_ABOUT, SHIPPING_LABELS, travelLine } from "@/lib/orders/delivery";
import { businessDaysUntil } from "@/lib/providers/print/days";
import { SHIPPING_LEVELS } from "@/lib/providers/print/types";

describe("what a shipping option says", () => {
  it("gives the days it takes when there is no date to count from", () => {
    expect(arrivalLine({ daysMin: 8, daysMax: 12 })).toBe("Arrives 8 to 12 business days after it goes to the printer");
    expect(arrivalLine({ daysMin: 6, daysMax: 6 })).toBe("Arrives 6 business days after it goes to the printer");
    expect(arrivalLine({ daysMin: 1, daysMax: 1 })).toBe("Arrives 1 business day after it goes to the printer");
    expect(arrivalLine({ daysMax: 12 })).toBe("Arrives within 12 business days of going to the printer");
    // Dates win, and nothing is made up when the printer gives neither.
    expect(arrivalLine({ daysMin: 8, daysMax: 12, arrivalMin: "2026-12-28", arrivalMax: "2027-01-02" })).toBe("Arrives Dec 28 to Jan 2");
    expect(arrivalLine({})).toBe("");
  });

  it("says how each one travels, and what it means when it can't be followed", () => {
    for (const l of SHIPPING_LEVELS) expect(travelLine(l)).toBe(SHIPPING_ABOUT[l]);
    expect(Object.keys(SHIPPING_LABELS)).toEqual([...SHIPPING_LEVELS]);
    expect(travelLine("GROUND", true)).toBe("A courier by road. Can't go to a PO box. Comes with tracking.");
    expect(travelLine("MAIL", false)).toBe("Postal mail, the slowest way. No tracking, so it can take up to 28 days once it ships.");
    expect(travelLine("EXPRESS", false)).toMatch(/ No tracking\.$/);
  });

  it("counts Monday to Friday, for a printer that sends dates alone", () => {
    const friday = new Date("2027-01-08T23:30:00Z");
    expect(businessDaysUntil("2027-01-11", friday)).toBe(1);
    expect(businessDaysUntil("2027-01-15", friday)).toBe(5);
    expect(businessDaysUntil("2027-01-25", friday)).toBe(11);
    // Today, a weekend away, long ago or no date at all: nothing to say.
    for (const d of ["2027-01-08", "2027-01-10", "2026-01-01", undefined, "soon"]) expect(businessDaysUntil(d, friday)).toBeUndefined();
  });
});
