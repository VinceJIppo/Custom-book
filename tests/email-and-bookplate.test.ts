import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { brandedHtml, EMAIL_COLORS } from "@/lib/email/layout";
import { BookplateContent, bookplateName, bookplateNameSize } from "@/components/book/Bookplate";

const tokens = JSON.parse(fs.readFileSync("storystar-brand/tokens/tokens.json", "utf8")) as { color: { tokens: Array<{ name: string; value: { daytime: string } }> } };
const daytime = (name: string) => tokens.color.tokens.find((t) => t.name === name)?.value.daytime.toLowerCase();

describe("emails in the website's look", () => {
  it("uses the brand's Daytime colors exactly (email apps can't read the CSS tokens)", () => {
    for (const [name, hex] of Object.entries(EMAIL_COLORS)) expect(hex.toLowerCase(), name).toBe(daytime(name));
  });

  it("has the site's header picture, a heading, the words, a pill button and the sign-off", () => {
    const html = brandedHtml({
      preheader: "Your books shipped",
      eyebrow: "Order R14Q5C19",
      heading: "Your books are on their way",
      lines: ['Good news: "Moon & Stars" shipped.', { text: "Track the parcel here: https://example.com/track/1", href: "https://example.com/track/1" }],
      button: { label: "View your order", href: "https://storystar.test/orders/abc" },
      after: ["Order number: R14Q5C19"],
      signoff: true,
    });
    expect(html).toMatch(/<img src="[^"]*\/brand\/email\/header\.png"[^>]*alt="StoryStar"/);
    expect(html).toContain(">Your books are on their way</h1>");
    // Words are escaped, never read as markup.
    expect(html).toContain("&quot;Moon &amp; Stars&quot; shipped.");
    expect(html).toContain('href="https://example.com/track/1"');
    expect(html).toContain('href="https://storystar.test/orders/abc"');
    expect(html).toContain(`background:${EMAIL_COLORS.persimmon}`);
    expect(html).toContain(`border:1.5px solid ${EMAIL_COLORS.ballet}`);
    expect(html).toMatch(/font-family:Sacramento[^"]*">StoryStar<\/p>/);
    expect(html).toContain('<meta name="color-scheme" content="light only">');
    // The brand fonts come from our own site, like the website's, never from a font service.
    expect(html).not.toMatch(/fonts\.googleapis|fonts\.gstatic/);
    for (const file of ["YoungSerif-Regular.woff2", "Figtree-Variable.woff2", "Sacramento-Regular.woff2"]) {
      expect(html).toMatch(new RegExp(`src: url\\('https?://[^']+/brand/fonts/${file}'\\)`));
      expect(fs.existsSync(path.join("public/brand/fonts", file)), file).toBe(true);
    }
    // The brand's script only for the sign-off; never an em dash.
    expect(html.match(/font-family:Sacramento/g)).toHaveLength(1);
    expect(html).not.toContain("—");
  });

  it("lets mail apps use the site's font files (fonts from another site need the cross-site header)", async () => {
    const { default: nextConfig } = await import("@/next.config");
    const { PHASE_PRODUCTION_SERVER } = await import("next/constants");
    const rule = (await nextConfig(PHASE_PRODUCTION_SERVER).headers!()).find((h) => h.source === "/brand/fonts/:path*");
    expect(rule?.headers).toContainEqual({ key: "Access-Control-Allow-Origin", value: "*" });
  });

  it("never makes a link of anything a support message's sender typed", async () => {
    const { MockEmailProvider } = await import("@/lib/providers/email/mock");
    const { resetProviders } = await import("@/lib/providers/registry");
    const { sendSupportInboxEmail } = await import("@/lib/support/service");
    const email = new MockEmailProvider();
    resetProviders({ email });
    process.env.SUPPORT_EMAIL = "help@storystar.test";
    const { resetConfigCache } = await import("@/lib/config");
    resetConfigCache();
    try {
      const request = {
        id: "req1", reference: "SS-ABC123", userId: null, email: "visitor@example.com", name: null, category: "damaged", priority: "P2",
        message: "The cover is torn, photo here: https://evil.example/x", details: { pages: "https://evil.example/phish" }, photoKeys: [], orderId: "ord12345678", bookId: null,
        fromPath: null, errorRef: null, status: "open", emailedAt: null, createdAt: new Date(), updatedAt: new Date(),
      };
      // Only the fields the email reads; the database update after sending is allowed to fail here.
      await sendSupportInboxEmail(request as never).catch(() => false);
      const sent = email.lastTo("help@storystar.test");
      expect(sent?.html).toBeDefined();
      expect(sent!.html).not.toContain('href="https://evil.example');
      expect(sent!.html).toContain("https://evil.example/x");
      expect(sent!.html).toMatch(/href="[^"]*\/orders\/ord12345678"/);
    } finally {
      delete process.env.SUPPORT_EMAIL;
      resetConfigCache();
      resetProviders();
    }
  });

  it("never makes a link of anything but a web address", () => {
    const html = brandedHtml({ heading: "Hello", lines: [{ text: "bad", href: "javascript:alert(1)" }], button: { label: "Open", href: "javascript:alert(1)" } });
    expect(html).not.toContain("javascript:");
  });

  it("every email the app sends has the branded html", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, f.name);
        if (f.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(f.name)) files.push(p);
      }
    };
    walk("lib");
    walk("app");
    // Every module that builds an email (a subject and an html part), outside the layout and the providers.
    const senders = files.filter((f) => {
      const src = fs.readFileSync(f, "utf8");
      return /\bsubject:\s/.test(src) && /\bhtml:\s/.test(src) && !f.startsWith(path.join("lib", "email")) && !f.includes(`${path.sep}providers${path.sep}`);
    });
    expect(senders.length).toBeGreaterThanOrEqual(8);
    for (const f of senders) {
      const src = fs.readFileSync(f, "utf8");
      const plain = [...src.matchAll(/\bhtml:\s*`/g)];
      expect(plain, `${f} still builds its own html`).toHaveLength(0);
      expect(src, f).toContain("brandedHtml(");
    }
  });
});

describe("the bookplate: the name written by hand", () => {
  it("writes the name in the brand's script, over a looping underline with a star", () => {
    const html = renderToStaticMarkup(BookplateContent({ name: "Teddy" }));
    expect(html).toContain("This book belongs to");
    expect(html).toMatch(/class="bk-plate-name"[^>]*>Teddy<\/p>/);
    expect(html).toContain("bk-plate-swash");
    const css = fs.readFileSync("components/book/book.css", "utf8");
    const rule = css.slice(css.indexOf(".bk-plate-name {"), css.indexOf("}", css.indexOf(".bk-plate-name {")));
    expect(rule).toContain('font-family: "Sacramento"');
    expect(rule).toContain("var(--bk-brand-ballet-deep)");
    expect(css).toMatch(/--bk-brand-buttercup:\s*#f2c64b/i);
    expect("#f2c64b").toBe(daytime("buttercup"));
  });

  it("writes a name typed in capitals as a name (the script is never set in capitals)", () => {
    expect(bookplateName("OLIVER")).toBe("Oliver");
    expect(bookplateName("MARY-JANE O'BRIEN")).toBe("Mary-Jane O'Brien");
    expect(bookplateName("  Grandma   Linda ")).toBe("Grandma Linda");
    expect(bookplateName("McKenzie")).toBe("McKenzie");
    expect(renderToStaticMarkup(BookplateContent({ name: "ZOË" }))).toContain(">Zoë</p>");
    // Capitals count wider, so a name with several fits as well.
    expect(bookplateNameSize("Mary-Jane O'Brien")).toBeLessThan(bookplateNameSize("mary-jane o'brien"));
  });

  it("leaves a line to write on when there's no name", () => {
    const html = renderToStaticMarkup(BookplateContent({ name: "  " }));
    expect(html).toContain("bk-plate-blank");
    expect(html).not.toContain("bk-plate-name");
  });

  it("writes short names big and long ones smaller, so they fit on the plate", () => {
    expect(bookplateNameSize("Teddy")).toBe(1.05);
    expect(bookplateNameSize("Grandma Linda")).toBeLessThan(0.8);
    expect(bookplateNameSize("Alexandria Rose and Charlotte")).toBe(0.42);
    // Never so small the script stops reading as handwriting.
    expect(bookplateNameSize("x".repeat(60))).toBe(0.42);
  });
});
