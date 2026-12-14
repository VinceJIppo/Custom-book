import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PHOTO_KEY } from "@/lib/familyPhotos/contract";
import { PHOTO_KEY_BYTES, photoKey } from "@/lib/familyPhotos/photoKey";

/** `size` bytes of a fixed pattern, with `tail` written over the end. */
function bytes(size: number, tail?: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) out[i] = (i * 31 + 7) & 0xff;
  if (tail !== undefined) out[size - 1] = tail;
  return out;
}
const file = (data: Uint8Array<ArrayBuffer>, lastModified = 1_700_000_000_000) => new File([data], "IMG_0001.jpg", { type: "image/jpeg", lastModified });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the photo key", () => {
  it("is 64 lowercase hex characters", async () => {
    const key = await photoKey(file(bytes(1000)));
    expect(key).toMatch(PHOTO_KEY);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is SHA-256 over the first 262 144 bytes followed by |size", async () => {
    expect(PHOTO_KEY_BYTES).toBe(262_144);
    const data = bytes(300_000);
    const want = createHash("sha256")
      .update(Buffer.concat([Buffer.from(data).subarray(0, 262_144), Buffer.from("|300000")]))
      .digest("hex");
    expect(await photoKey(file(data))).toBe(want);
    // A photo smaller than that: all of it.
    const small = bytes(5000);
    expect(await photoKey(new Blob([small]))).toBe(createHash("sha256").update(Buffer.concat([Buffer.from(small), Buffer.from("|5000")])).digest("hex"));
  });

  it("gives the same key for the same bytes and size, whatever the name or lastModified", async () => {
    const data = bytes(300_000);
    const a = await photoKey(file(data, 1));
    expect(await photoKey(file(data, 1))).toBe(a);
    expect(await photoKey(file(data, 1_800_000_000_000))).toBe(a);
    expect(await photoKey(new File([data], "other-name.jpg", { lastModified: 5 }))).toBe(a);
  });

  it("reads only the first 256 KB: files that differ only after it, with the same size, share a key; another size doesn't", async () => {
    const a = await photoKey(file(bytes(300_000, 1)));
    expect(await photoKey(file(bytes(300_000, 2)))).toBe(a);
    expect(await photoKey(file(bytes(300_001, 1)))).not.toBe(a);
    // Within the first 256 KB every byte counts.
    expect(await photoKey(file(bytes(200_000, 1)))).not.toBe(await photoKey(file(bytes(200_000, 2))));
  });

  it("is empty when this browser has no crypto.subtle", async () => {
    vi.stubGlobal("crypto", {});
    expect(await photoKey(file(bytes(1000)))).toBe("");
    vi.stubGlobal("crypto", undefined);
    expect(await photoKey(file(bytes(1000)))).toBe("");
  });
});
