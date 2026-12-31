/** Photos travel as text (lib/images/photoText.ts), so the live site's firewall never takes one for an attack. */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { MAX_SEND_BYTES, PHOTO_TEXT_MARK, photoAsText, photosAsText } from "@/lib/images/photoText";
import { sentPhotoBytes } from "@/lib/images/sentPhoto";

const every = (size: number) => Uint8Array.from({ length: size }, (_, i) => (i * 31 + (i >> 8)) & 255);

describe("a photo sent as text", () => {
  it("arrives as it was, whatever its size, with nothing in it but letters, digits, + / and =", async () => {
    for (const size of [1, 2, 3, 256, 24 * 1024 - 1, 24 * 1024, 24 * 1024 + 1, 200_003]) {
      const photo = new File([every(size)], "IMG_5664.jpeg", { type: "image/jpeg" });
      const sent = await photoAsText(photo);
      expect(sent.name).toBe("IMG_5664.jpeg");
      const text = await sent.text();
      expect(text.startsWith(PHOTO_TEXT_MARK)).toBe(true);
      expect(text.slice(PHOTO_TEXT_MARK.length)).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
      expect((await sentPhotoBytes(sent)).equals(Buffer.from(every(size))), String(size)).toBe(true);
    }
  });

  it("is taken as it is from a form sent before the page's code loaded", async () => {
    expect((await sentPhotoBytes(new File([every(5000)], "a.jpg"))).equals(Buffer.from(every(5000)))).toBe(true);
    expect(await sentPhotoBytes(new File(["story"], "a.jpg"))).toEqual(Buffer.from("story"));
  });

  it("goes as it is when the phone can't read it for us", async () => {
    const photo = new File([every(10)], "a.jpg");
    vi.spyOn(photo, "arrayBuffer").mockRejectedValue(new Error("gone"));
    expect(await photoAsText(photo)).toBe(photo);
  });

  it("goes as text too when a form's photos couldn't be shrunk first", async () => {
    const fd = new FormData();
    fd.set("message", "Hello");
    for (const n of ["a.jpg", "b.jpg"]) fd.append("photos", new File([every(5000)], n));
    fd.append("photos", new File([], ""));
    expect(await photosAsText(fd)).toBeNull();
    const sent = fd.getAll("photos") as File[];
    expect(sent.map((f) => f.name)).toEqual(["a.jpg", "b.jpg"]);
    for (const f of sent) expect((await f.text()).startsWith(PHOTO_TEXT_MARK)).toBe(true);
    expect(fd.get("message")).toBe("Hello");
    // Too much for one request: said, and nothing is changed.
    fd.set("photos", new File([new Uint8Array(MAX_SEND_BYTES + 1024 * 1024)], "big.jpg"));
    expect(await photosAsText(fd)).toBe("These photos add up to 19 MB, more than we can take at once (18 MB). Please send fewer or smaller photos.");
    expect((fd.get("photos") as File).size).toBe(MAX_SEND_BYTES + 1024 * 1024);
  });

  it("fits in one request at its biggest", () => {
    const limit = /bodySizeLimit: "(\d+)mb"/.exec(readFileSync("next.config.ts", "utf8"))![1];
    expect(Math.ceil(MAX_SEND_BYTES / 3) * 4 + 64 * 1024).toBeLessThan(Number(limit) * 1024 * 1024);
  });

  it("is unpacked by everything on the server that reads one", () => {
    const files = ["app", "lib"].flatMap((d) => readdirSync(d, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => path.join(d, f)));
    const own = files.filter((f) => /\bBuffer\.from\((?:await )?\w+\.arrayBuffer\(\)\)|instanceof File/.test(readFileSync(f, "utf8")) && !/(sentPhoto|photoText)\.ts$/.test(f));
    const reads = own.filter((f) => /\w+\.arrayBuffer\(\)/.test(readFileSync(f, "utf8")));
    expect(reads.filter((f) => /instanceof File/.test(readFileSync(f, "utf8")))).toEqual([]);
  });
});
