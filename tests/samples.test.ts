import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import sitemap from "@/app/sitemap";
import { allStories, placeholderBook, sampleOrPlaceholder } from "@/lib/samplePlaceholders";
import { hasSample, sampleBook, sampleHref, sampleStories } from "@/lib/samples";

const DIR = path.join(process.cwd(), "public", "samples");
const made = fs.existsSync(DIR) ? fs.readdirSync(DIR) : [];

describe("the sample books", () => {
  it("links a story only when its whole sample is there, and never reads outside the samples", () => {
    expect(sampleHref("no-such-story")).toBeNull();
    expect(sampleBook("../../package")).toBeNull();
    expect(hasSample("..")).toBe(false);
  });
  it("lists every sample made, and the sitemap names each", () => {
    expect(sampleStories().map((s) => s.id).sort()).toEqual([...made].sort());
    const urls = sitemap().map((u) => new URL(u.url).pathname);
    for (const id of made) expect(urls).toContain(`/examples/${id}`);
  });
  it.each(made)("%s is a finished book with every picture shipped beside it, and nothing private in it", (id) => {
    const b = sampleBook(id)!;
    expect(b.title).not.toContain(",");
    const pictures = [b.cover.imageUrl, ...b.pages.map((p) => p.imageUrl)].filter((u): u is string => !!u);
    expect(b.cover.imageUrl).toBeTruthy();
    for (const u of pictures) expect(fs.existsSync(path.join(process.cwd(), "public", u)), u).toBe(true);
    const story = b.pages.filter((p) => p.kind === "story");
    expect(story.length).toBeGreaterThanOrEqual(12);
    for (const p of story) expect(p.text.trim() && p.imageUrl, `page ${p.number}`).toBeTruthy();
    const raw = fs.readFileSync(path.join(DIR, id, "book.json"), "utf8");
    expect(raw).not.toMatch(/localhost|\/api\/files|storystar\.local/);
  });
});

describe("the placeholders for samples still to be made", () => {
  it("every story has one with its own cover picture, page count and a blank for each picture", () => {
    const stories = allStories();
    expect(stories.length).toBeGreaterThanOrEqual(19);
    for (const s of stories) {
      const b = placeholderBook(s);
      expect(b.warnings, b.title).toEqual([]);
      expect(fs.existsSync(path.join(process.cwd(), "public", b.cover.imageUrl!)), b.title).toBe(true);
      const pages = b.pages.filter((p) => p.kind === "story");
      expect(pages.map((p) => p.storyNumber)).toEqual(Array.from({ length: s.starter.length ?? 16 }, (_, i) => i + 1));
      expect(pages.every((p) => p.imageUrl?.startsWith("data:image/svg+xml,"))).toBe(true);
      expect(b.pages.length % 2).toBe(0);
    }
  });
  it("is never offered to customers", () => {
    const id = allStories().map((s) => s.starter.id).find((s) => !hasSample(s));
    if (!id) return;
    expect(sampleOrPlaceholder(id)!.ready).toBe(false);
    expect(sampleHref(id)).toBeNull();
    expect(sampleBook(id)).toBeNull();
  });
  it("a story that isn't offered has none", () => expect(sampleOrPlaceholder("no-such-story")).toBeNull());
});
