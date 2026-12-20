import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import sharp from "sharp";
import manifest from "@/app/manifest";
import { metadata } from "@/app/layout";

// The home screen icon: the header logo on delft (scripts/make-app-icons.mjs), on iPhone and Android.
describe("home screen icon", () => {
  it("iPhone gets a solid 180 px icon and the name StoryStar, and still opens in Safari", async () => {
    const meta = await sharp(readFileSync("app/apple-icon.png")).metadata();
    expect([meta.width, meta.height, meta.hasAlpha]).toEqual([180, 180, false]);
    // capable false: a full-screen home screen app keeps its own sign-in, which the emailed link can't reach.
    expect(metadata.appleWebApp).toEqual({ title: "StoryStar", capable: false });
  });

  it("Android gets the same icons through the manifest, opening in the browser", async () => {
    const m = manifest();
    expect(m).toMatchObject({ name: "StoryStar", short_name: "StoryStar", display: "browser", start_url: "/" });
    expect(m.icons?.map((i) => i.purpose)).toEqual(["any", "any", "maskable"]);
    for (const icon of m.icons ?? []) {
      const file = `public${icon.src}`;
      expect(existsSync(file)).toBe(true);
      const size = await sharp(readFileSync(file)).metadata();
      expect(`${size.width}x${size.height}`).toBe(icon.sizes);
      expect(size.hasAlpha).toBe(false);
    }
  });
});
