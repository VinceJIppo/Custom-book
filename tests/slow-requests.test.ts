import { afterEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { SLOW_REQUEST_MS, watchSlowRequests } from "@/lib/siteHealth/slowRequests";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("the website's slow request log", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs a request over the limit with its method, path (never the query), status and time, and nothing for a quick one", async () => {
    expect(SLOW_REQUEST_MS).toBe(5000);
    // A server class of its own, so the test leaves Node's own HTTP server alone.
    class Server extends http.Server {}
    watchSlowRequests({ server: Server, slowMs: 150 });
    // Watched once, however often it is started.
    watchSlowRequests({ server: Server, slowMs: 150 });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const server = new Server((req, res) => {
      setTimeout(() => res.writeHead(req.url?.startsWith("/books") ? 200 : 404).end("ok"), req.url?.startsWith("/books") ? 300 : 0);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      await (await fetch(`${base}/quick`)).text();
      await (await fetch(`${base}/books/abc?code=123456`)).text();
      await sleep(20);
      const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("Slow request"));
      expect(lines).toHaveLength(1);
      const meta = JSON.parse(lines[0].slice(lines[0].indexOf("{")));
      expect(meta).toMatchObject({ method: "GET", path: "/books/abc", status: 200, answered: true });
      expect(meta.ms).toBeGreaterThanOrEqual(150);
      expect(lines[0]).not.toContain("123456");
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
