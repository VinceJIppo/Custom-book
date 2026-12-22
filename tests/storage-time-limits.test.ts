import { afterEach, describe, expect, it, vi } from "vitest";
import net from "node:net";
import { HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { putTimeoutMs, S3_LIMITS, s3ClientConfig, S3Storage } from "@/lib/storage/s3";
import { existsWithin, getStorage } from "@/lib/storage";
import { CHECK_LIMIT_MS, forgetScreenCopies, screenKeyFor, screenUrl } from "@/lib/images/screen";

const creds = { accessKeyId: "a".repeat(32), secretAccessKey: "b".repeat(64) };

afterEach(() => {
  vi.restoreAllMocks();
  forgetScreenCopies();
});

/** A stand-in for R2 that accepts connections and never answers. */
async function stalledStorage() {
  let connections = 0;
  const sockets: net.Socket[] = [];
  const server = net.createServer((s) => {
    connections++;
    sockets.push(s);
    s.on("data", () => {});
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const endpoint = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  const stop = () => {
    for (const s of sockets) s.destroy();
    return new Promise((r) => server.close(r));
  };
  return { endpoint, connections: () => connections, stop };
}

describe("the storage client's time limits", () => {
  it("are two tries, 3 seconds to connect and 8 seconds to an answer, and a late answer is an error", () => {
    expect(S3_LIMITS).toMatchObject({ maxAttempts: 2, connectionTimeout: 3000, requestTimeout: 8000 });
    const cfg = s3ClientConfig({ ...creds, endpoint: "https://example.r2.cloudflarestorage.com" });
    expect(cfg.maxAttempts).toBe(2);
    expect(cfg.requestHandler).toMatchObject({ connectionTimeout: 3000, requestTimeout: 8000, throwOnRequestTimeout: true });
  });

  it("give up on storage that never answers instead of waiting (it used to still be waiting after 135 seconds)", async () => {
    const r2 = await stalledStorage();
    try {
      // The same settings with shorter limits, so the test is quick.
      const client = new S3Client({ ...s3ClientConfig({ ...creds, endpoint: r2.endpoint }, { ...S3_LIMITS, requestTimeout: 300 }), forcePathStyle: true });
      const started = Date.now();
      const err = await client.send(new HeadObjectCommand({ Bucket: "b", Key: "k" })).catch((e: Error) => e);
      expect((err as Error).name).toBe("TimeoutError");
      expect(Date.now() - started).toBeLessThan(5000);
      expect(r2.connections()).toBe(2);
    } finally {
      await r2.stop();
    }
  });

  it("give an upload time to send its file: 8 seconds plus 1 a MB", async () => {
    const sent: Array<{ name: string; timeout?: number }> = [];
    const storage = new S3Storage({
      bucket: "b",
      ...creds,
      defaultTtlSeconds: 60,
      client: {
        send: (async (cmd: { constructor: { name: string } }, opts?: { requestTimeout?: number }) => {
          sent.push({ name: cmd.constructor.name, timeout: opts?.requestTimeout });
          return {};
        }) as unknown as S3Client["send"],
      },
    });
    await storage.put("users/u/photo.jpg", Buffer.alloc(5_000_000), "image/jpeg");
    await storage.put("users/u/small.jpg", Buffer.alloc(10), "image/jpeg");
    expect(sent).toEqual([
      { name: "PutObjectCommand", timeout: 13_000 },
      { name: "PutObjectCommand", timeout: 9_000 },
    ]);
    expect(putTimeoutMs(120_000_000)).toBe(128_000);
  });
});

describe("checks a page waits on", () => {
  it("existsWithin answers in time, or null when storage is slow or fails", async () => {
    const exists = vi.spyOn(getStorage(), "exists");
    exists.mockResolvedValueOnce(false);
    expect(await existsWithin("users/u/a.png", 100)).toBe(false);
    exists.mockRejectedValueOnce(new Error("down"));
    expect(await existsWithin("users/u/a.png", 100)).toBeNull();
    exists.mockReturnValueOnce(new Promise(() => {}));
    const started = Date.now();
    expect(await existsWithin("users/u/a.png", 100)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("a screen copy check gets 2 seconds, then the full-size link, and storage isn't asked again for a minute", async () => {
    expect(CHECK_LIMIT_MS).toBe(2000);
    const exists = vi.spyOn(getStorage(), "exists").mockReturnValue(new Promise(() => {}));
    const started = Date.now();
    const first = await screenUrl("users/u/pages/p1-v1.png", undefined, 100);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(first).toContain("p1-v1.png");
    expect(first).not.toContain(".screen.jpg");
    // The next picture doesn't wait: storage was slow a moment ago.
    const t = Date.now();
    expect(await screenUrl("users/u/pages/p2-v1.png", undefined, 100)).not.toContain(".screen.jpg");
    expect(Date.now() - t).toBeLessThan(50);
    expect(exists).toHaveBeenCalledTimes(1);
  });

  it("with storage answering, the copy is used as before", async () => {
    vi.spyOn(getStorage(), "exists").mockImplementation(async (key: string) => key === screenKeyFor("users/u/pages/p3-v1.png"));
    expect(await screenUrl("users/u/pages/p3-v1.png", undefined, 100)).toContain("p3-v1.screen.jpg");
    expect(await screenUrl("users/u/pages/p4-v1.png", undefined, 100)).not.toContain(".screen.jpg");
  });
});
