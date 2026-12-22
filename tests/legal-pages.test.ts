import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { getConfig, resetConfigCache } from "@/lib/config";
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

  it("gives credits the expiry the app really uses (the CREDIT_EXPIRY_MONTHS default)", () => {
    const saved = process.env.CREDIT_EXPIRY_MONTHS;
    delete process.env.CREDIT_EXPIRY_MONTHS;
    resetConfigCache();
    try {
      const months = getConfig().CREDIT_EXPIRY_MONTHS;
      const credits = TERMS.sections.flatMap(all).find((s) => s.id === "credits")!;
      expect(credits.bullets.join(" ")).toContain(`Each batch of credits expires ${months} months after it is added`);
      // No other credit expiry anywhere in the Terms.
      expect(JSON.stringify(TERMS).match(/expires? \S+ (months?|years?|days?)/g)).toEqual([`expires ${months} months`]);
    } finally {
      if (saved === undefined) delete process.env.CREDIT_EXPIRY_MONTHS;
      else process.env.CREDIT_EXPIRY_MONTHS = saved;
      resetConfigCache();
    }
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

  it("promises credits from purchases only once real payments start", () => {
    const credits = TERMS.sections.flatMap(all).find((s) => s.id === "credits")!;
    expect(credits.bullets.join(" ")).toContain("Once StoryStar starts taking real payments, you also get credits with every printed book you buy");
    // The old promise with no condition: a sentence that starts with it, anywhere in the Terms.
    const sentences = TERMS.sections.flatMap(all).flatMap((s) => [...s.paragraphs, ...s.bullets]).flatMap((t) => t.split(/(?<=[.!?:])\s+/));
    for (const s of sentences) expect(s, s).not.toMatch(/^you also get credits with every printed book/i);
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

  it("say a paid order can't be cancelled or changed except a late one, and that Lulu may still fix a wrong address before it ships", () => {
    expect(terms).toContain("Once you pay, you can't cancel or change an order. The only exception to cancelling is an order that is running late, as section 10 explains.");
    expect(terms).toContain("Lulu can sometimes change the address before the book ships, but it can't promise to.");
    expect(shipping).toContain("Once you pay, your book goes to the printer right away, and the order can't be cancelled or changed. If you notice a mistake in the address, [contact us](/contact?topic=where#help) straight away.");
    expect(shipping).toContain("The printer can sometimes change the address before the book ships, but it can't promise to.");
    expect(shipping).toContain("If a book can't be delivered because the address was wrong, it isn't replaced or refunded.");
    // Once, in the billing answer, with the late order exception the Terms give (sections 10 and 12).
    expect(contact.match(/Once you pay, an order can't be cancelled or changed\./g)).toHaveLength(1);
    expect(contact).toContain(
      "Once you pay, an order can't be cancelled or changed. The only exception to cancelling is an order that is running late: if we tell you it won't ship in time, you can cancel it for a full refund before it ships.",
    );
    expect(terms).toContain("You can then choose to cancel it for a full refund.");
    expect(contact).toContain("Lulu can sometimes change the address before the book ships, but it can't promise to.");
    // Nothing offers to cancel within a window after paying any more.
    for (const t of [terms, shipping, contact]) {
      expect(t).not.toMatch(/of paying|try to stop it|cancel an order you just paid/i);
      expect(t).not.toMatch(/once printing starts/i);
    }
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
