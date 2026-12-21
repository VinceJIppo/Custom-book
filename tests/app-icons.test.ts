import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import sharp from "sharp";
import manifest from "@/app/manifest";
import { metadata } from "@/app/layout";

// The home screen icon: the header logo on delft (scripts/make-app-icons.mjs), on iPhone and Android.
describe("home screen icon", () => {
  it("iPhone gets a solid 180 px icon and the name StoryStar, and opens as an installed app", async () => {
    const meta = await sharp(readFileSync("app/apple-icon.png")).metadata();
    expect([meta.width, meta.height, meta.hasAlpha]).toEqual([180, 180, false]);
    // The app keeps its own sign-in; the emailed 6-digit code signs it in. A solid black status bar reads in both themes.
    expect(metadata.appleWebApp).toEqual({ title: "StoryStar", capable: true, statusBarStyle: "black" });
  });

  it("Android gets the same icons through the manifest, opening as an installed app with a stable id", async () => {
    const m = manifest();
    expect(m).toMatchObject({ id: "/", name: "StoryStar", short_name: "StoryStar", display: "standalone", start_url: "/", scope: "/" });
    expect(m.icons?.map((i) => i.purpose)).toEqual(["any", "any", "maskable"]);
    for (const icon of m.icons ?? []) {
      const file = `public${icon.src}`;
      expect(existsSync(file)).toBe(true);
      const size = await sharp(readFileSync(file)).metadata();
      expect(`${size.width}x${size.height}`).toBe(icon.sizes);
      expect(size.hasAlpha).toBe(false);
    }
  });

  it("says in the manifest's own notes how the installed app behaves", () => {
    const notes = readFileSync("app/manifest.ts", "utf8");
    expect(notes).toContain('display "standalone"');
    expect(notes).toContain("6-digit code");
    expect(notes).toContain("browser sheet");
    expect(notes).not.toMatch(/display "browser"|opens in Safari|[\u2013\u2014]/);
  });
});
