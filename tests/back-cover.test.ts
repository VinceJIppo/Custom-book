import fs from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { getConfig, resetConfigCache } from "@/lib/config";
import { printedSiteAddress } from "@/lib/brand/siteAddress";
import { WORDMARK_SVG_INNER, WORDMARK_VIEWBOX } from "@/lib/brand/wordmark";
import { BRAND_TAGLINE, backBlurbLook } from "@/components/book/BackCover";
import { BUILT_IN_THEME_FILES } from "@/themes";
import { CoverSpread } from "@/components/book/CoverSpread";
import { BookPage, CoverBack, storyWorld } from "@/components/book/BookPage";
import { OUR_STORY, ourStoryAddress } from "@/components/book/OurStory";
import { coverLayout } from "@/lib/print/cover";
import { getTrim } from "@/lib/print/geometry";
import type { BookView } from "@/lib/books/viewTypes";

const view = (over: Partial<BookView> = {}): BookView => ({
  id: "b",
  title: "Luma's Lost Glow",
  childName: "Isla",
  starring: "Isla",
  coverLine: "starring Isla",
  themeName: "The Wishing Garden",
  voiceLabel: "Quiet wisdom",
  style: "painted-whimsy",
  status: "ready",
  trim: { id: "square-8.5", widthIn: 8.5, heightIn: 8.5 },
  palette: ["#f3c6cd", "#f6e3a1"],
  readingLevel: "4-6",
  cover: { imageUrl: null, imageStatus: "pending", fit: "below-title" },
  backBlurb: "A bedtime adventure about the little lights we carry for each other.",
  siteAddress: "storystar.com",
  pages: [],
  warnings: [],
  contentKey: "k",
  ...over,
});

describe("the back cover", () => {
  afterEach(() => {
    delete process.env.BOOK_SITE_ADDRESS;
    delete process.env.APP_URL;
    resetConfigCache();
  });

  it("carries StoryStar's wordmark, the tagline and the web address, in print and on screen", () => {
    const layout = coverLayout({ trim: getTrim("square-8.5"), widthIn: 18.75, heightIn: 10, spineIn: 0.25, binding: "hardcover", spineText: false });
    const printed = renderToStaticMarkup(createElement(CoverSpread, { book: view(), layout, mode: "print" }));
    const onScreen = renderToStaticMarkup(createElement(CoverBack, { book: view(), mode: "screen" }));
    for (const html of [printed, onScreen]) {
      expect(html).toContain('data-testid="back-brand"');
      expect(html).toContain('aria-label="storystar"');
      expect(html).toContain(WORDMARK_SVG_INNER);
      expect(html).toContain(BRAND_TAGLINE);
      expect(html).toContain(">storystar.com<");
      expect(html).toContain("the little lights we carry");
    }
  });

  it("uses the brand's own wordmark file, unchanged", () => {
    const svg = fs.readFileSync("storystar-brand/assets/logos/storystar-wordmark.svg", "utf8").trim();
    expect(svg).toContain(`viewBox="${WORDMARK_VIEWBOX}"`);
    expect(svg).toMatch(new RegExp(`>${WORDMARK_SVG_INNER.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</svg>$`));
    // The site serves the same file.
    expect(fs.readFileSync("public/brand/logos/storystar-wordmark.svg", "utf8").trim()).toBe(svg);
  });

  it("paints the plate in the brand's Daytime colors (a printed book doesn't change with the site's theme)", () => {
    const tokens = JSON.parse(fs.readFileSync("storystar-brand/tokens/tokens.json", "utf8")) as { color: { tokens: Array<{ name: string; value: { daytime: string } }> } };
    const daytime = (name: string) => tokens.color.tokens.find((t) => t.name === name)!.value.daytime.toLowerCase();
    const css = fs.readFileSync("components/book/book.css", "utf8");
    const plate = (name: string) => css.match(new RegExp(`--bk-brand-${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1].toLowerCase();
    expect(plate("paper")).toBe(daytime("paper-raised"));
    expect(plate("delft")).toBe(daytime("delft"));
    expect(plate("ink")).toBe(daytime("ink"));
    expect(plate("ballet")).toBe(daytime("ballet"));
    // The Our story page shares these, plus the paper it sits on and the sign-off's deep pink.
    expect(plate("ground")).toBe(daytime("paper"));
    expect(plate("ballet-deep")).toBe(daytime("ballet-deep"));
  });

  it("keeps the blurb readable: dark words on light colors, white on dark ones, a cream panel when neither reads well", () => {
    expect(backBlurbLook(["#f3c6cd", "#f6e3a1"])).toEqual({ color: "#2b2140", panel: false });
    expect(backBlurbLook(["#1e2a4f", "#2e4c9e"])).toEqual({ color: "#ffffff", panel: false });
    expect(backBlurbLook(["#ffffff"])).toEqual({ color: "#2b2140", panel: false });
    expect(backBlurbLook([])).toEqual({ color: "#ffffff", panel: false });
    // Red to blue: the middle of the wash, where the words sit, is a muted red-violet.
    expect(backBlurbLook(["#E63946", "#3DA5D9"]).panel).toBe(true);
  });

  it("reads at 4.5:1 or better on every built-in story's colors, or uses the panel", () => {
    const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const lum = (c: number[]) => {
      const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    for (const theme of Object.values(BUILT_IN_THEME_FILES) as Array<{ id: string; artDirection: { palette: string[] } }>) {
      const [c1, c2 = c1] = theme.artDirection.palette;
      const look = backBlurbLook(theme.artDirection.palette);
      if (look.panel) continue;
      for (let t = 0.15; t <= 0.751; t += 0.05) {
        const under = hex(c1).map((v, k) => v * (1 - t) + hex(c2)[k] * t);
        const [hi, lo] = [lum(hex(look.color)), lum(under)].sort((x, y) => y - x);
        expect((hi + 0.05) / (lo + 0.05), `${theme.id} at ${t.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("shows the panel only when there are words to put on it", () => {
    const layout = coverLayout({ trim: getTrim("square-8.5"), widthIn: 18.75, heightIn: 10, spineIn: 0.25, binding: "hardcover", spineText: false });
    const red = view({ palette: ["#E63946", "#3DA5D9"] });
    expect(renderToStaticMarkup(createElement(CoverSpread, { book: red, layout, mode: "print" }))).toContain("bk-back-panel");
    expect(renderToStaticMarkup(createElement(CoverSpread, { book: { ...red, backBlurb: "" }, layout, mode: "print" }))).not.toContain("bk-back-panel");
  });

  it("prints the site's own address: APP_URL's without www, or BOOK_SITE_ADDRESS when set", () => {
    process.env.APP_URL = "https://www.storystar.example";
    resetConfigCache();
    expect(printedSiteAddress()).toBe("storystar.example");
    process.env.BOOK_SITE_ADDRESS = "StoryStar.com";
    resetConfigCache();
    expect(printedSiteAddress()).toBe("storystar.com");
    process.env.BOOK_SITE_ADDRESS = "https://storystar.com";
    resetConfigCache();
    expect(() => getConfig()).toThrow(/without https/);
  });
});

describe("the Our story page that closes every book", () => {
  const ourStoryPage = { number: 26, side: "verso", layout: "ourStory", pageId: null, kind: "ourStory", text: "", textZone: "bottom", imageUrl: null, imageStatus: "none", storyNumber: null } as const;

  it("tells StoryStar's story in a few lines, with a sign-off, the wordmark and where to read more", () => {
    const html = renderToStaticMarkup(createElement(BookPage, { page: ourStoryPage, book: view({ siteAddress: "storystar-books.com" }), mode: "print" }));
    expect(html).toContain('data-testid="our-story"');
    expect(html).toContain(">Our story</h2>");
    for (const p of OUR_STORY.paragraphs) expect(html).toContain(p);
    expect(html).toContain(OUR_STORY.signOff);
    expect(html).toContain(`viewBox="${WORDMARK_VIEWBOX}"`);
    expect(html).toContain("storystar-books.com/our-story");
  });

  it("keeps to the brand's words: a short page, no dashes, no comma in the heading, nothing invented", () => {
    const words = [OUR_STORY.heading, ...OUR_STORY.paragraphs, OUR_STORY.signOff].join(" ");
    expect(words).not.toMatch(/[–—]/);
    expect(OUR_STORY.heading).not.toMatch(/,/);
    expect(OUR_STORY.heading[0]).toBe(OUR_STORY.heading[0].toUpperCase());
    expect(words.split(/\s+/).length).toBeLessThan(120);
    // The same story the website tells.
    const site = fs.readFileSync("app/our-story/page.tsx", "utf8");
    expect(site).toMatch(/three kids who would not go to sleep without a story/);
    expect(site).toMatch(/heroes worth growing into|Heroes worth growing into/);
  });

  it("gives the web address without a doubled slash, and none when there is no address", () => {
    expect(ourStoryAddress("storystar-books.com/")).toBe("storystar-books.com/our-story");
    expect(ourStoryAddress("  ")).toBe("");
  });
});

describe("the title page", () => {
  it("never prints \"A The ... story\", whatever the story world is called", () => {
    expect(storyWorld("The Wishing Garden")).toBe("Wishing Garden");
    expect(storyWorld("Board Game Valley")).toBe("Board Game Valley");
    const titlePage = { number: 3, side: "recto", layout: "title", pageId: "t", kind: "title", text: "", textZone: "top", imageUrl: null, imageStatus: "none", storyNumber: null } as const;
    for (const raw of Object.values(BUILT_IN_THEME_FILES)) {
      const name = (raw as { name: string }).name;
      const html = renderToStaticMarkup(createElement(BookPage, { page: titlePage, book: view({ themeName: name }), mode: "print" }));
      expect(html, name).not.toMatch(/A The /);
      expect(html, name).toContain(`A ${storyWorld(name)} story starring`);
    }
  });
});
