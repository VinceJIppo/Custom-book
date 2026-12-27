import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import sitemap from "@/app/sitemap";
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
    expect(story.length).toBeGreaterThanOrEqual(20);
    for (const p of story) expect(p.text.trim() && p.imageUrl, `page ${p.number}`).toBeTruthy();
    const raw = fs.readFileSync(path.join(DIR, id, "book.json"), "utf8");
    expect(raw).not.toMatch(/localhost|\/api\/files|storystar\.local/);
  });
});
