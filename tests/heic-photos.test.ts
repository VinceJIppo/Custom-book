import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

// Notes each HEIC reader thread: when it starts, when it answers and when it has ended.
const threads = vi.hoisted(() => ({ events: [] as string[] }));
vi.mock("node:worker_threads", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:worker_threads")>();
  class Noted extends real.Worker {
    constructor(...args: ConstructorParameters<typeof real.Worker>) {
      super(...args);
      threads.events.push("start");
      this.once("message", () => threads.events.push("answer"));
      this.once("exit", () => threads.events.push("exit"));
    }
  }
  return { ...real, Worker: Noted, default: { ...real, Worker: Noted } };
});

import { hasMetadata, MAX_HEIC_PIXELS, normalizeEvidencePhoto, normalizePhoto, PhotoProblem } from "@/lib/images/process";
import { heicSize, isHeic } from "@/lib/images/heicSize";

/** A real HEIC photo, 800 x 600 (made with libheif, as phones do). */
const HEIC = fs.readFileSync(path.join(__dirname, "fixtures", "photo-800x600.heic"));

// A HEIC header with nothing to decode: the size boxes (ispe) say how big it claims to be.
const box = (type: string, ...body: Buffer[]) => {
  const b = Buffer.concat(body);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + b.length);
  head.write(type, 4, "ascii");
  return Buffer.concat([head, b]);
};
const fullBox = (type: string, ...body: Buffer[]) => box(type, Buffer.alloc(4), ...body);
const ispe = (w: number, h: number) => {
  const b = Buffer.alloc(8);
  b.writeUInt32BE(w);
  b.writeUInt32BE(h, 4);
  return fullBox("ispe", b);
};
const header = (sizes: Array<[number, number]>) =>
  Buffer.concat([
    box("ftyp", Buffer.from("heic"), Buffer.alloc(4), Buffer.from("mif1heic")),
    fullBox("meta", fullBox("hdlr", Buffer.alloc(20)), box("iprp", box("ipco", ...sizes.map(([w, h]) => ispe(w, h))), fullBox("ipma", Buffer.alloc(4)))),
    box("mdat", Buffer.alloc(64)),
  ]);

afterEach(() => {
  threads.events = [];
  vi.restoreAllMocks();
});

describe("reading a HEIC photo's size from its header", () => {
  it("finds the photo's own size among the thumbnail, the tiles and the photo", () => {
    // Like a 48 MP iPhone photo: a thumbnail, 512-pixel tiles, then the whole picture.
    const tiles = Array.from({ length: 6 }, () => [512, 512] as [number, number]);
    expect(heicSize(header([[320, 240], ...tiles, [8064, 6048]]))).toEqual({ width: 8064, height: 6048 });
    expect(heicSize(HEIC)).toEqual({ width: 800, height: 600 });
  });

  it("says nothing (and never throws) for other files and broken headers", async () => {
    const jpeg = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#fff" } }).jpeg().toBuffer();
    expect(heicSize(jpeg)).toBeNull();
    expect(heicSize(box("ftyp", Buffer.from("heic"), Buffer.alloc(4)))).toBeNull();
    const broken = header([[800, 600]]);
    broken.writeUInt32BE(0xfffffff0, 24); // the meta box claims to run far past the end
    expect(heicSize(broken)).toBeNull();
    expect(heicSize(header([[800, 600]]).subarray(0, 40))).toBeNull();
  });

  it("knows HEIC brands and nothing else", () => {
    expect(isHeic(box("ftyp", Buffer.from("mif1"), Buffer.alloc(4)))).toBe(true);
    expect(isHeic(box("ftyp", Buffer.from("avif"), Buffer.alloc(4)))).toBe(false);
  });
});

describe("HEIC photos on the server", () => {
  it("are decoded in a worker thread that ends after the photo, into an upright JPEG with no metadata", async () => {
    const out = await normalizePhoto(HEIC);
    expect(out).toMatchObject({ mimeType: "image/jpeg", width: 800, height: 600 });
    expect(out.data.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    expect(await hasMetadata(out.data)).toBe(false);
    expect(threads.events.slice(0, 2)).toEqual(["start", "answer"]);
    await vi.waitFor(() => expect(threads.events).toContain("exit"));
  });

  it("over about 24 MP are refused from the header, before any decoding", async () => {
    const err = await normalizePhoto(header([[8064, 6048]])).catch((e) => e);
    expect(err).toBeInstanceOf(PhotoProblem);
    expect(err.message).toMatch(/too large/);
    expect(threads.events).toEqual([]);
    // A 24 MP phone photo (5712 x 4284) is not too large: this one is read, and fails only because it has no picture.
    expect(5712 * 4284).toBeLessThanOrEqual(MAX_HEIC_PIXELS);
    const fake = await normalizePhoto(header([[5712, 4284]])).catch((e) => e);
    expect(fake).toBeInstanceOf(PhotoProblem);
    expect(fake.message).toMatch(/couldn't read this HEIC photo/);
    expect(threads.events[0]).toBe("start");
  });

  it("support photos are decoded the same way and held to the same size", async () => {
    const out = await normalizeEvidencePhoto(HEIC);
    expect(out).toMatchObject({ mimeType: "image/jpeg", width: 800, height: 600 });
    expect(threads.events[0]).toBe("start");
    await expect(normalizeEvidencePhoto(header([[8064, 6048]]))).rejects.toThrow(/too large to read/);
  });

  it("each read says its type, megapixels and milliseconds in one log line", async () => {
    const said = vi.spyOn(console, "log").mockImplementation(() => {});
    await normalizePhoto(HEIC);
    const lines = said.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("Photo read"));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0].slice(lines[0].indexOf("{")))).toMatchObject({ type: "image/heic", megapixels: 0.5, ms: expect.any(Number) });
  });
});

describe("the website's photo work", () => {
  it("reads photos one at a time: the second starts once the first is done", async () => {
    const [a, b] = await Promise.all([normalizePhoto(HEIC), normalizePhoto(HEIC)]);
    expect([a.width, b.width]).toEqual([800, 800]);
    expect(threads.events.filter((e) => e !== "exit")).toEqual(["start", "answer", "start", "answer"]);
  });

  it("makes plain JPEGs (no mozjpeg: it cost about 6 times the CPU)", async () => {
    const jpeg = vi.spyOn(sharp.prototype, "jpeg");
    const photo = await sharp({ create: { width: 900, height: 1200, channels: 3, background: "#c0a080" } }).jpeg().toBuffer();
    jpeg.mockClear();
    await normalizePhoto(photo);
    await normalizePhoto(HEIC);
    await normalizeEvidencePhoto(photo);
    expect(jpeg).toHaveBeenCalledTimes(3);
    for (const [opts] of jpeg.mock.calls) expect(opts).not.toHaveProperty("mozjpeg");
  });
});
