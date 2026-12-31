import fs from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { getConfig, resetConfigCache } from "@/lib/config";
import { printedSiteAddress } from "@/lib/brand/siteAddress";
import { WORDMARK_SVG_INNER, WORDMARK_VIEWBOX } from "@/lib/brand/wordmark";
import { frameInks } from "@/components/book/BackCover";
import { backWords, evenLines } from "@/components/book/backWords";
import { BUILT_IN_THEME_FILES } from "@/themes";
import { CoverSpread } from "@/components/book/CoverSpread";
import { BookPage, CoverBack, CoverFront, paperOf } from "@/components/book/BookPage";
import { titlePicture, worldLine } from "@/components/book/TitlePage";
import { OUR_STORY, ourStoryAddress } from "@/components/book/OurStory";
import { coverLayout } from "@/lib/print/cover";
import { getTrim, safeBox } from "@/lib/print/geometry";
import { contrast, readableOn, rgb } from "@/components/book/wordColor";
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

  const layout = coverLayout({ trim: getTrim("square-8.5"), widthIn: 18.75, heightIn: 10, spineIn: 0.25, binding: "hardcover", spineText: false });
  const both = (book: BookView) => [renderToStaticMarkup(createElement(CoverSpread, { book, layout, mode: "print" })), renderToStaticMarkup(createElement(CoverBack, { book, mode: "screen" }))];
  const css = fs.readFileSync("components/book/book.css", "utf8");
  const themes = Object.values(BUILT_IN_THEME_FILES) as Array<{ id: string; artDirection: { palette: string[] } }>;

  it("frames the book's title and words, with StoryStar's wordmark and web address at the foot, in print and on screen", () => {
    for (const html of both(view())) {
      const back = html.slice(html.indexOf('class="bk-back"'));
      expect(back).toContain("bk-back-frame");
      expect(back).toContain("Luma&#x27;s Lost Glow</h2>");
      expect(back.replace(/\n/g, " ")).toContain("A bedtime adventure about the little lights we carry for each other.");
      expect(back).toContain('data-testid="back-brand"');
      expect(back).toContain('aria-label="storystar"');
      expect(back).toContain(WORDMARK_SVG_INNER);
      expect(back).toContain(">storystar.com<");
    }
  });

  it("is one sheet of the book's own paper from the back over the spine, with nothing see-through", () => {
    for (const [style, paper] of [["painted-whimsy", "#fbf6ee"], ["gentle-ink-wash", "#ffffff"], ["watercolor-storybook", "#ffffff"]]) {
      const [printed, onScreen] = both(view({ style }));
      expect(printed).toContain(`left:calc(var(--in) * 0.0000);top:calc(var(--in) * 0.0000);width:calc(var(--in) * ${layout.front.x.toFixed(4)});height:calc(var(--in) * 10.0000);background:${paper}`);
      for (const html of [printed, onScreen]) expect(html).not.toMatch(/gradient|opacity|rgba/);
      expect(onScreen).toContain(`data-look="${style === "painted-whimsy" ? "painted" : style === "gentle-ink-wash" ? "vignette" : "classic"}"`);
    }
  });

  it("puts a moon where the star goes on a story about the moon, and only stars on the older bright looks", () => {
    const arcs = (over: Partial<BookView>) => both(view(over)).map((html) => /<path d="M[^"]*A[^"]*"[^>]*rotate\(-24\)/.test(html));
    expect(arcs({ title: "Telling the Moon" })).toEqual([true, true]);
    expect(arcs({ title: "The Honeymoon Hens" })).toEqual([false, false]);
    expect(arcs({ title: "Telling the Moon", style: "bold-comic" })).toEqual([false, false]);
  });

  it("draws the frame in the story's own colors, dark enough to see on its paper", () => {
    for (const { id, artDirection } of themes) {
      for (const paper of ["#fbf6ee", "#ffffff"]) {
        const inks = frameInks(artDirection.palette, paper);
        expect(contrast(rgb(inks.frame)!, rgb(paper)!), `${id} frame`).toBeGreaterThanOrEqual(3);
        expect(contrast(rgb(inks.leaves)!, rgb(paper)!), `${id} leaves`).toBeGreaterThanOrEqual(2.6);
      }
    }
    // The story's first color for the frame and its green for the leaves; a pale sand is passed over.
    expect(frameInks(["#C4733D", "#F1E3C2", "#8DB6D9", "#6F9B5E"], "#fbf6ee")).toEqual({ frame: "#C4733D", leaves: "#6F9B5E" });
    expect(frameInks(["#F1E3C2", "#C4733D"], "#fbf6ee")).toEqual({ frame: "#C4733D", leaves: "#C4733D" });
    expect(frameInks([], "#fbf6ee").frame).toMatch(/^#[0-9a-f]{6}$/);
    expect(frameInks(["#F1E3C2"], "#fbf6ee").frame).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("uses the brand's own wordmark file, unchanged", () => {
    const svg = fs.readFileSync("storystar-brand/assets/logos/storystar-wordmark.svg", "utf8").trim();
    expect(svg).toContain(`viewBox="${WORDMARK_VIEWBOX}"`);
    expect(svg).toMatch(new RegExp(`>${WORDMARK_SVG_INNER.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</svg>$`));
    // The site serves the same file.
    expect(fs.readFileSync("public/brand/logos/storystar-wordmark.svg", "utf8").trim()).toBe(svg);
  });

  it("keeps StoryStar's own colors in books at the brand's Daytime values (a printed book doesn't change with the site's theme)", () => {
    const tokens = JSON.parse(fs.readFileSync("storystar-brand/tokens/tokens.json", "utf8")) as { color: { tokens: Array<{ name: string; value: { daytime: string } }> } };
    const daytime = (name: string) => tokens.color.tokens.find((t) => t.name === name)!.value.daytime.toLowerCase();
    const plate = (name: string) => css.match(new RegExp(`--bk-brand-${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1].toLowerCase();
    expect(plate("paper")).toBe(daytime("paper-raised"));
    expect(plate("delft")).toBe(daytime("delft"));
    expect(plate("ink")).toBe(daytime("ink"));
    expect(plate("ballet")).toBe(daytime("ballet"));
    // The Our story page shares these, plus the paper it sits on and the sign-off's deep pink.
    expect(plate("ground")).toBe(daytime("paper"));
    expect(plate("ballet-deep")).toBe(daytime("ballet-deep"));
  });

  it("sets few words large and many small, in a frame that fits them and the safe area", () => {
    const few = backWords("The Long Way Home", "One golden dog. One long, snowy road. One light left on.", false);
    expect(few.lines).toEqual(["One golden dog.", "One long, snowy road.", "One light left on."]);
    const sentence = "Every night Theodora has something to tell the moon, and it always leans in close to hear. ";
    const many = backWords("Telling the Moon", sentence.repeat(6).slice(0, 500), false);
    expect(few.size).toBeGreaterThan(many.size);
    expect(few.frame).toBeLessThan(many.frame);
    // The smallest the words are ever set by design: about 15 points in the classic look.
    expect(backWords("T", sentence.repeat(6).slice(0, 500), true).size).toBeGreaterThan(0.2);
    // The frame's loops stand 0.33 in outside it, and the wordmark and address hang 0.6 in below it.
    for (const w of [few, many, backWords("A very long title ".repeat(4).trim(), "word ".repeat(200), false)]) {
      const top = layout.backSafe.height / 2 - 0.2 - w.frame / 2;
      expect(top - 0.33).toBeGreaterThanOrEqual(0);
      expect(top + w.frame + 0.6).toBeLessThanOrEqual(layout.backSafe.height);
    }
    expect(backWords("The Extraordinary Night Wilhelmina and Bartholomew Rowed All the Way to the Moon", "Hello there.", false).title).toBeLessThan(0.36);
  });

  it("really draws the frame, and keeps it, the words and the wordmark inside the safe area on every trim", () => {
    // The tallest line height any of the looks gives its words.
    const leading = Math.max(...["painted", "vignette"].map((look) => Number(css.match(new RegExp(`\\.bk-cover-spread\\[data-look="${look}"\\] \\{[^}]*?line-height: ([\\d.]+)`))![1])), 1.35);
    const long = `${"Every night Theodora has something to tell the moon, and it always leans in. ".repeat(7).slice(0, 499)}.`;
    for (const id of ["square-8.5", "portrait-8.5x11", "portrait-8x10"]) {
      const trim = getTrim(id);
      const cover = coverLayout({ trim, widthIn: 2 * trim.widthIn + 1.75, heightIn: trim.heightIn + 1.5, spineIn: 0.25, binding: "hardcover", spineText: false });
      for (const style of ["painted-whimsy", "gentle-ink-wash", "bold-comic"]) {
        for (const backBlurb of ["A short one here.", view().backBlurb, long]) {
          const html = renderToStaticMarkup(createElement(CoverSpread, { book: view({ style, backBlurb }), layout: cover, mode: "print" }));
          const back = html.slice(html.indexOf('class="bk-back"'), html.indexOf('data-testid="back-brand"') + 2000);
          const name = `${id} ${style} ${backBlurb.length}`;
          /** The place of the box whose tag starts at `tag`: left, top, width and height in inches. */
          const boxAt = (tag: number) => back.slice(tag).match(/left:calc\(var\(--in\) \* ([-\d.]+)\);top:calc\(var\(--in\) \* ([-\d.]+)\);width:calc\(var\(--in\) \* ([-\d.]+)\);height:calc\(var\(--in\) \* ([-\d.]+)\)/)!.slice(1).map(Number);
          const inside = (from: number, to: number, room: number, what: string) => {
            expect(from, `${name}: ${what}`).toBeGreaterThanOrEqual(0);
            expect(to, `${name}: ${what}`).toBeLessThanOrEqual(room);
          };
          const { width, height } = cover.backSafe;
          const svg = back.indexOf('class="bk-back-frame"');
          // The frame's lines are drawn from the corner of the box the drawing sits in.
          const [x, y] = boxAt(back.lastIndexOf("<div", svg));
          const lines = [...back.slice(svg, back.indexOf("</svg>", svg)).matchAll(/<path d="(M[^"]*)" fill/g)].map((m) => m[1]);
          expect(lines.length, name).toBeGreaterThanOrEqual(4);
          for (const d of lines) {
            expect(d, name).not.toMatch(/NaN|undefined|Infinity/);
            const n = [...d.matchAll(/-?[\d.]+/g)].map((m) => Number(m[0]));
            expect(n.length, name).toBeGreaterThan(20);
            const [xs, ys] = [n.filter((_, i) => i % 2 === 0), n.filter((_, i) => i % 2 === 1)];
            inside(x + Math.min(...xs), x + Math.max(...xs), width, "frame across");
            inside(y + Math.min(...ys), y + Math.max(...ys), height, "frame down");
          }
          const [fx, fy, fw, fh] = boxAt(back.indexOf('class="bk-back-foot"'));
          inside(fx, fx + fw, width, "wordmark across");
          inside(fy, fy + fh, height, "wordmark down");
          // The words fit the frame as they are set (bk-text: the fitter only steps in when they don't).
          const words = back.match(/<p class="bk-text bk-back-blurb" style="font-size:calc\(var\(--in\) \* ([\d.]+)\)">([^<]*)</)!;
          const title = Number(back.match(/<h2[^>]*font-size:calc\(var\(--in\) \* ([\d.]+)\)/)![1]);
          expect(title * 1.1 + 0.45 + 0.12 + words[2].split("\n").length * Number(words[1]) * leading, name).toBeLessThanOrEqual(boxAt(back.indexOf('class="bk-back-words"'))[3]);
        }
      }
    }
  });

  it("keeps a rhyme's own lines when they fit, and sets anything else itself", () => {
    const rhyme = ["Down the lane and up the hill,", "Pip is looking, looking still.", "Who has taken all the light?", "Come and find it, just tonight."];
    for (const sans of [false, true]) expect(backWords("Pip", rhyme.join("\n"), sans).lines).toEqual(rhyme);
    const wide = "One written line that is much too long to stand on a single line of the back cover.\nAnd a short one.";
    expect(backWords("Pip", wide, false).lines.join(" ")).toBe(wide.replace("\n", " "));
    expect(backWords("Pip", "a\n".repeat(60), false).lines.length).toBeLessThan(6);
  });

  it("sets the longest words quickly (the reader draws the back again on every page turn)", () => {
    const start = performance.now();
    for (let i = 0; i < 20; i++) evenLines("Every night Theodora has something to tell the moon, and it leans in. ".repeat(7), 20, false);
    expect((performance.now() - start) / 20).toBeLessThan(15);
  });

  it("breaks the lines where a reader breathes, and never loses or adds a word", () => {
    const blurb = "Clover the pony will cross a brook, a bridge and a very muddy gate. But she will not cross one puddle. Wren has all morning, two apples and an idea.";
    const lines = evenLines(blurb, 17.3, false);
    expect(lines.join(" ")).toBe(blurb);
    expect(lines.length).toBeGreaterThan(2);
    for (const l of [...lines, ...evenLines("Rosie has a kite, a hill and a very windy Tuesday morning.", 15, false)]) expect(l).not.toMatch(/\s(an?|the)$/i);
    expect(evenLines("", 17, false)).toEqual([]);
    expect(evenLines("W".repeat(400), 17, false)).toEqual(["W".repeat(400)]);
    expect(evenLines("  one\n two  ", 17, false).join(" ")).toBe("one two");
    // No words yet (the story is still being written): the frame and the title stand on their own.
    for (const html of both(view({ backBlurb: "" }))) expect(html).toContain("bk-back-frame");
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
  const titlePage = { number: 3, side: "recto", layout: "title", pageId: "t", kind: "title", text: "", textZone: "top", imageUrl: null, imageStatus: "none", storyNumber: null } as const;
  const story = (n: number, over: Partial<BookView["pages"][number]> = {}): BookView["pages"][number] => ({ number: 3 + n, side: "recto", layout: "fullBleed", pageId: `s${n}`, kind: "story", text: "Once", textZone: "bottom", imageUrl: `/p/${n}.jpg`, imageStatus: "ready", storyNumber: n, ...over });
  const sixteen = Array.from({ length: 16 }, (_, i) => story(i + 1));
  const html = (over: Partial<BookView> = {}, mode: "print" | "screen" = "print") => renderToStaticMarkup(createElement(BookPage, { page: titlePage, book: view(over), mode }));

  it("shows one painting from inside the book, in the back cover's frame, on the book's own paper", () => {
    for (const mode of ["print", "screen"] as const) {
      const page = html({ pages: sixteen }, mode);
      expect(page).toContain("bk-back-frame");
      expect([...page.matchAll(/<img /g)]).toHaveLength(1);
      expect(page).toContain('src="/p/6.jpg"');
      // The print file blends a floating picture into the paper by this class (lib/print/render.tsx).
      expect(page).toMatch(/class="bk-vignette"><img class="bk-art"/);
      expect(page).toContain("Luma&#x27;s Lost Glow</h1>");
      expect(page).not.toMatch(/gradient|bk-tint/);
    }
  });

  it("takes the painting from the pictures that are ready and float on the paper, and does without until one is", () => {
    expect(titlePicture(sixteen)).toBe("/p/6.jpg");
    expect(titlePicture([story(1, { layout: "spread", half: "left" }), story(1, { layout: "spread", half: "right" }), story(2)])).toBe("/p/2.jpg");
    expect(titlePicture([story(1, { imageUrl: null, imageStatus: "pending" }), story(2)])).toBe("/p/2.jpg");
    expect(titlePicture([story(1, { imageUrl: null, imageStatus: "pending" })])).toBeNull();
    const waiting = html({ pages: sixteen.map((p) => ({ ...p, imageUrl: null, imageStatus: "pending" })) });
    expect(waiting).toContain("bk-back-frame");
    expect(waiting).not.toMatch(/<img|Painting this page/);
    // Full page pictures can't float on the paper: the bright older looks have the words alone.
    expect(html({ style: "watercolor-storybook", pages: sixteen })).not.toContain("<img");
  });

  it("keeps its frame inside the safe area at every book size", () => {
    for (const id of ["square-8.5", "portrait-8.5x11", "portrait-8x10"]) {
      const trim = getTrim(id);
      const safe = safeBox(trim, 3);
      const page = html({ trim, pages: sixteen });
      const [left, top, width, height] = page.match(/<div style="position:absolute;left:calc\(var\(--in\) \* ([\d.]+)\);top:calc\(var\(--in\) \* ([\d.]+)\);width:calc\(var\(--in\) \* ([\d.]+)\);height:calc\(var\(--in\) \* ([\d.]+)\)/)!.slice(1).map(Number);
      // The corner loops reach 0.2 in past the frame's box.
      expect(left, id).toBeGreaterThanOrEqual(0.2);
      expect(top, id).toBeGreaterThanOrEqual(0.2);
      expect(left + width + 0.2, id).toBeLessThanOrEqual(safe.width);
      expect(top + height + 0.2, id).toBeLessThanOrEqual(safe.height);
    }
  });

  it("never prints \"A The ... story\" or \"A Ocean ... story\", whatever the story world is called", () => {
    expect(worldLine("The Wishing Garden")).toBe("A Wishing Garden story");
    expect(worldLine("Board Game Valley")).toBe("A Board Game Valley story");
    expect(worldLine("Ocean Deep")).toBe("An Ocean Deep story");
    expect(worldLine("Unicorn Picnic")).toBe("A Unicorn Picnic story");
    expect(worldLine("The Uninvited Dragon")).toBe("An Uninvited Dragon story");
    expect(worldLine("Once Upon a Pond")).toBe("A Once Upon a Pond story");
    expect(worldLine("The Oncoming Storm")).toBe("An Oncoming Storm story");
    for (const raw of Object.values(BUILT_IN_THEME_FILES)) {
      const name = (raw as { name: string }).name;
      const page = html({ themeName: name });
      expect(page, name).not.toMatch(/A The /);
      expect(page, name).toContain(`${worldLine(name)} <span>starring <strong>Isla</strong>`);
    }
  });
});

describe("words in the story's own color", () => {
  const page = (layout: "title" | "theEnd" | "drawYourOwn" | "dedication") => ({ number: 3, side: "recto", layout, pageId: "p", kind: layout, text: "For Isla", textZone: "top", imageUrl: null, imageStatus: "none", storyNumber: null }) as const;
  /** The color set right on the element that holds `words`, or on the nearest one around it. */
  const colorOf = (html: string, words: string) => {
    const before = html.slice(0, html.indexOf(`>${words}`) + 1);
    return [...before.matchAll(/[";]color:(#[0-9a-fA-F]{6})/g)].at(-1)![1];
  };
  const reads = (color: string, ground: string) => contrast(rgb(color)!, rgb(ground)!);
  const themes = Object.values(BUILT_IN_THEME_FILES) as Array<{ id: string; artDirection: { palette: string[] } }>;

  it("keeps a color that already reads well, and darkens a pale one without changing its hue", () => {
    expect(readableOn("#2F3B5C", ["#fbf6ee"])).toBe("#2F3B5C");
    const rose = rgb(readableOn("#F2C6CF", ["#fbf6ee"]))!;
    expect(contrast(rose, rgb("#fbf6ee")!)).toBeGreaterThanOrEqual(4.5);
    // Still a pink: red leads, and blue stays above green.
    expect(rose[0]).toBeGreaterThan(rose[2]);
    expect(rose[2]).toBeGreaterThan(rose[1]);
    expect(readableOn("#ffffff", ["#ffffff"])).toMatch(/^#([0-9a-f]{2})\1\1$/);
    expect(readableOn("not a color", ["#ffffff"])).toBe("not a color");
  });

  it("prints the front cover's line, the title page's title, The End and the drawing page readably for every built-in story", () => {
    const layout = coverLayout({ trim: getTrim("square-8.5"), widthIn: 18.75, heightIn: 10, spineIn: 0.25, binding: "hardcover", spineText: false });
    for (const style of ["painted-whimsy", "watercolor-storybook"]) {
      const paper = paperOf(style);
      for (const theme of themes) {
        const book = view({ style, palette: theme.artDirection.palette });
        const html = (layoutName: Parameters<typeof page>[0]) => renderToStaticMarkup(createElement(BookPage, { page: page(layoutName), book, mode: "print" }));
        const lines = [renderToStaticMarkup(createElement(CoverSpread, { book, layout, mode: "print" })), renderToStaticMarkup(createElement(CoverFront, { book, mode: "screen" }))];
        for (const cover of lines) expect(reads(colorOf(cover, "starring Isla"), paper), `${theme.id} cover line`).toBeGreaterThanOrEqual(4.5);
        expect(reads(colorOf(html("theEnd"), "The End"), paper), `${theme.id} The End`).toBeGreaterThanOrEqual(4.5);
        expect(reads(colorOf(html("theEnd"), "★"), paper), `${theme.id} stars`).toBeGreaterThanOrEqual(2);
        expect(reads(colorOf(html("drawYourOwn"), "Draw your favorite"), paper), `${theme.id} drawing page`).toBeGreaterThanOrEqual(4.5);
        expect(reads(html("drawYourOwn").match(/border-color:(#[0-9a-fA-F]{6})/)![1], paper), `${theme.id} drawing frame`).toBeGreaterThanOrEqual(3);
        expect(reads(colorOf(html("title"), book.title.replace("'", "&#x27;")), paper), `${theme.id} title page`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("writes on the spine in the story's own color, readable on the paper it shares with the covers", () => {
    const layout = coverLayout({ trim: getTrim("square-8.5"), widthIn: 19, heightIn: 10, spineIn: 0.5, binding: "hardcover", spineText: true });
    for (const theme of themes) {
      const book = view({ palette: theme.artDirection.palette });
      const spine = renderToStaticMarkup(createElement(CoverSpread, { book, layout, mode: "print" })).match(/bk-spine-text" style="[^"]*?;color:(#[0-9a-fA-F]{6})/)![1];
      expect(reads(spine, paperOf(book.style)), theme.id).toBeGreaterThanOrEqual(4.5);
    }
  });
});
