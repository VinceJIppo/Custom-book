import { LOOK_OVER_HOURS, LOOK_OVER_LINE, REMINDER_HOURS } from "@/lib/books/lookOver";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { getConfig } from "@/lib/config";
import { SHIPPING } from "@/lib/legal/shipping";
import { TERMS } from "@/lib/legal/terms";
import type { LegalPage, LegalSection } from "@/lib/legal/types";

const pages: Array<[string, LegalPage]> = [
  ["shipping", SHIPPING],
  ["terms", TERMS],
];
const all = (s: LegalSection): LegalSection[] => [s, ...(s.sub ?? []).flatMap(all)];

describe.each(pages)("the %s page", (_name, page) => {
  const sections = page.sections.flatMap(all);
  const text = JSON.stringify(page);

  it("never has a comma in a heading, and never an em or en dash anywhere", () => {
    for (const h of [page.title, ...sections.map((s) => s.heading)]) expect(h, h).not.toContain(",");
    expect(text).not.toMatch(/[–—]/);
  });

  it("links only to pages that exist", () => {
    const hrefs = [...text.matchAll(/\]\((\/[a-z0-9/#?=&-]*)\)/g)].map((m) => m[1].split(/[?#]/)[0]);
    expect(hrefs.length).toBeGreaterThan(0);
    for (const h of hrefs) expect(fs.existsSync(`app${h}/page.tsx`), h).toBe(true);
  });

  it("lists every bracketed placeholder it still shows", () => {
    const shown = new Set([...text.matchAll(/\[([A-Z][A-Z ]+)\](?!\()/g)].map((m) => `[${m[1]}]`));
    // "[Contact us](/contact)" is a link, not a placeholder.
    expect([...shown].sort()).toEqual([...page.placeholders].sort());
  });
});

describe("the shipping page", () => {
  it("gives a relative price for every delivery option, never a dollar amount", () => {
    const table = SHIPPING.sections.find((s) => s.table)!.table!;
    expect(table.columns.at(-1)).toBe("Relative price");
    for (const row of table.rows) expect(row.at(-1)).toMatch(/^\$+$/);
    expect(JSON.stringify(SHIPPING)).not.toMatch(/\$\d/);
  });
});

describe("the terms page", () => {
  it("makes the customer responsible for content and the printer responsible for print quality", () => {
    expect(TERMS.lede).toMatch(/you are responsible for the photos and words you give us/);
    expect(TERMS.lede).toMatch(/Lulu, our print partner, is responsible for the quality of the printing/);
  });

  it("promises the picture changes and rewrites the app really gives with a book", () => {
    const cfg = getConfig();
    const part = TERMS.sections.flatMap(all).find((s) => s.id === "changes-that-come-with-your-book")!;
    expect(part.bullets.join(" ")).toContain(`${cfg.PICTURE_CHANGES_PER_BOOK} picture changes: each page or cover`);
    expect(part.bullets.join(" ")).toContain(`${cfg.STORY_REWRITES_PER_BOOK} story rewrites: each time`);
  });

  it("sells no credits any more, on any page a customer reads", () => {
    for (const f of ["lib/legal/terms.ts", "lib/legal/shipping.ts", "app/privacy/page.tsx", "app/contact/page.tsx", "components/Landing.tsx", "app/page.tsx", "app/account/page.tsx"]) expect(fs.readFileSync(f, "utf8"), f).not.toMatch(/\bcredits?\b/i);
  });

  it("states the owner's dispute terms and liability cap", () => {
    const text = JSON.stringify(TERMS);
    for (const s of [
      "governed by the laws of Arizona and of the United States",
      "We will try to resolve it within 60 days.",
      "run by the American Arbitration Association under its Consumer Arbitration Rules, in Maricopa County, Arizona, or by video call.",
      "within 30 days of first agreeing to these terms.",
      "disputes go to the state or federal courts in Maricopa County, Arizona.",
      "at least 30 days before it takes effect.",
      "the claim is about and $100.",
      "If you think the decision is wrong, send us clearer photos and we will ask Lulu to look again once. If Lulu declines again, we can't replace or refund that book.",
    ]) {
      expect(text, s).toContain(s);
    }
    // The rules are named once, not "its consumer rules" as well.
    expect(text).not.toMatch(/consumer rules/);
  });
});

describe("the placeholders", () => {
  it("are all filled in except the contact email, which the SUPPORT_EMAIL setting fills", () => {
    expect(TERMS.placeholders).toEqual(["[CONTACT EMAIL]"]);
    expect(SHIPPING.placeholders).toEqual([]);
    expect(fs.readFileSync("app/contact/page.tsx", "utf8")).not.toMatch(/\[[A-Z][A-Z ]+\]/);
  });
});

describe("the claim windows and cancelling", () => {
  const terms = JSON.stringify(TERMS);
  const shipping = JSON.stringify(SHIPPING);
  const contact = fs.readFileSync("app/contact/page.tsx", "utf8").replace(/&apos;/g, "'").replace(/\s+/g, " ");

  it("give the same windows on the Terms, Shipping and Contact pages: 21 days for damage, 45 for a lost book", () => {
    expect(terms).toContain("tell us within 21 days of the date it shipped. If it never arrives, tell us within 45 days of that date.");
    expect(terms).toContain("damage or print claims made more than 21 days, or lost book claims made more than 45 days, after the order shipped");
    expect(shipping).toContain("send us photos within 21 days of the date it shipped");
    expect(shipping).toContain("Please tell us no later than 45 days after it shipped.");
    expect(contact).toContain("within 21 days of the date it shipped");
    expect(contact).toContain("no later than 45 days after it shipped");
    for (const [name, t] of [["terms", terms], ["shipping", shipping], ["contact", contact]]) {
      for (const days of t.matchAll(/(\d+) days (of the date|after it shipped|of that date)/g)) expect(["21", "45"], `${name}: ${days[0]}`).toContain(days[1]);
    }
  });

  it("say a book can be cancelled until its words are approved, and not once it goes to the printer except a late one", () => {
    expect(terms).toContain("You can cancel a book you bought for a full refund until you approve its words.");
    expect(terms).toContain("When you approve a finished book for printing, the time to look it over is up (see section 8), or you pay for another copy of one, it goes to Lulu right away");
    expect(terms).toContain("From then on you can't cancel or change the order. The only exception to cancelling is an order that is running late, as section 10 explains.");
    expect(terms).toContain("Lulu can sometimes change the address before the book ships, but it can't promise to.");
    expect(shipping).toContain("Once you approve your finished book, or the time to look it over is up, it goes to the printer right away, and the order can't be cancelled or changed. If you notice a mistake in the address, [contact us](/contact?topic=where#help) straight away.");
    expect(shipping).toContain("The printer can sometimes change the address before the book ships, but it can't promise to.");
    expect(shipping).toContain("If a book can't be delivered because the address was wrong, it isn't replaced or refunded.");
    expect(contact).toContain("You can cancel a book for a full refund until you approve its words.");
    // Once, in the billing answer, with the late order exception the Terms give (sections 10 and 12).
    expect(contact.match(/Once a book is with the printer, the order can't be cancelled or changed\./g)).toHaveLength(1);
    expect(contact).toContain(
      "Once a book is with the printer, the order can't be cancelled or changed. The only exception to cancelling is an order that is running late: if we tell you it won't ship in time, you can cancel it for a full refund before it ships.",
    );
    expect(terms).toContain("You can then choose to cancel it for a full refund.");
    expect(contact).toContain("Lulu can sometimes change the address before the book ships, but it can't promise to.");
    // How long there is to look a finished book over, what happens then, and that it counts as approving it: on every page the same.
    expect(terms).toContain(`you have ${LOOK_OVER_HOURS} hours to look it over, change it and approve it for printing. We remind you by email about ${REMINDER_HOURS} hours before the time is up.`);
    expect(terms).toContain("If you haven't approved it by then, we send it to Lulu as it is, and that counts as your approval.");
    expect(shipping).toContain(LOOK_OVER_LINE);
    for (const t of [terms, shipping, contact]) expect(t).not.toMatch(/nothing is printed until/i);
    // Paying no longer sends a book to the printer by itself, so nothing says it does.
    for (const t of [terms, shipping, contact]) expect(t).not.toMatch(/once you pay, (your|a|an) (book|order)/i);
  });
});

describe("the open source notices page", () => {
  it("names the version and license of each notice's package as installed, and links it from the footer", async () => {
    const { NOTICES, LICENSE_TEXTS } = await import("@/lib/legal/notices");
    const deps = JSON.parse(fs.readFileSync("package.json", "utf8")).dependencies as Record<string, string>;
    expect(NOTICES.map((n) => n.name)).toContain("libheif-js");
    for (const n of NOTICES) {
      const installed = JSON.parse(fs.readFileSync(`node_modules/${n.name}/package.json`, "utf8")) as { version: string; license: string };
      expect(deps[n.name], n.name).toBeTruthy();
      expect(n.version, n.name).toBe(installed.version);
      expect(n.license, n.name).toBe(installed.license);
      expect(LICENSE_TEXTS[n.license], n.license).toBeTruthy();
      expect(n.title).toMatch(/^[A-Z]/);
      expect(n.title).not.toContain(",");
      for (const url of [n.source, ...n.contains.map((c) => c.source)]) expect(url).toMatch(/^https:\/\//);
    }
    expect(JSON.stringify(NOTICES)).not.toMatch(/[–—]/);
    expect(fs.existsSync("app/licenses/page.tsx")).toBe(true);
    expect(fs.readFileSync("components/brand/SiteFooter.tsx", "utf8")).toContain('href: "/licenses"');
  });
});
