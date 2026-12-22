import { afterEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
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

  it("logs a refused form post with its path, status, where it came from and whether the page's code sent it, never what it held", async () => {
    class Server extends http.Server {}
    watchSlowRequests({ server: Server });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const server = new Server((req, res) => {
      req.resume();
      res.writeHead(Number(new URL(req.url!, "http://x").searchParams.get("answer")), { "content-type": "text/plain" }).end("no");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const post = (path: string, headers: Record<string, string>, method = "POST") =>
      new Promise<void>((done, failed) => {
        const req = http.request({ port, host: "127.0.0.1", path, method, headers: { host: "storystar.test", ...headers } }, (res) => {
          res.resume();
          res.on("end", done);
        });
        req.on("error", failed);
        req.end("email=parent@example.com&secret=words");
      });
    const form = { "content-type": "application/x-www-form-urlencoded" };
    try {
      await post("/signin?answer=400&code=123456", { ...form, origin: "https://storystar.test" });
      await post("/books/new?answer=404", { "content-type": "multipart/form-data; boundary=x", "next-action": "7f00", referer: "https://storystar.test/books/new?child=abc" });
      await post("/wp-login.php?answer=405", { ...form, origin: "https://elsewhere.example" });
      await post("/xmlrpc?answer=409", form);
      await post("/privacy?answer=400", { ...form, origin: "null" });
      // Called with the action header and a plain body, as Next sends an action without a form.
      await post("/cart?answer=400", { "content-type": "text/plain;charset=UTF-8", "next-action": "7f00", origin: "https://storystar.test" });
      // Not refused, not a form, or not a post: nothing is logged.
      await post("/ok?answer=200", { ...form, origin: "https://storystar.test" });
      await post("/moved?answer=303", form);
      await post("/api/webhooks/payment?answer=400", { "content-type": "application/json" });
      await post("/gone?answer=404", form, "PUT");
      await sleep(20);
      const lines = warn.mock.calls.map((c) => String(c[0]));
      expect(lines.every((l) => l.startsWith("[warn] Rejected form post "))).toBe(true);
      expect(lines.map((l) => JSON.parse(l.slice(l.indexOf("{"))))).toEqual([
        { path: "/signin", status: 400, fromOurPages: true, actionHeader: false },
        { path: "/books/new", status: 404, fromOurPages: true, actionHeader: true },
        { path: "/wp-login.php", status: 405, fromOurPages: false, actionHeader: false },
        { path: "/xmlrpc", status: 409, fromOurPages: null, actionHeader: false },
        { path: "/privacy", status: 400, fromOurPages: false, actionHeader: false },
        { path: "/cart", status: 400, fromOurPages: true, actionHeader: true },
      ]);
      expect(lines.join("\n")).not.toMatch(/123456|parent@example|secret|child=/);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it("lets the server stop as soon as its last answer is sent, not when the connection's 2 minutes are up", async () => {
    class Server extends http.Server {}
    watchSlowRequests({ server: Server });
    let answer: (() => void) | undefined;
    const server = new Server((_req, res) => {
      answer = () => res.writeHead(200).end("ok");
    });
    server.keepAliveTimeout = 120_000;
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const agent = new http.Agent({ keepAlive: true });
    const got = new Promise<string>((done, failed) => {
      http
        .get({ port: (server.address() as AddressInfo).port, host: "127.0.0.1", agent }, (res) => {
          let text = "";
          res.on("data", (d) => (text += d));
          res.on("end", () => done(text));
        })
        .on("error", failed);
    });
    await vi.waitFor(() => expect(answer).toBeDefined());
    const closed = new Promise<number>((r) => server.close(() => r(Date.now())));
    await sleep(50);
    const answered = Date.now();
    answer!();
    expect(await got).toBe("ok");
    expect((await closed) - answered).toBeLessThan(2000);
    agent.destroy();
  });

  it.each([
    ["sent nothing", "", 0],
    ["sent half of a request's headers", "GET /half HTTP/1.1\r\nHost: x\r\nX-Half: ", 0],
    ["stopped in the middle of an upload", "POST /upload HTTP/1.1\r\nHost: x\r\nContent-Length: 1000\r\n\r\nhalf", 1],
  ])("doesn't wait for a connection that %s, but answers the request it has", async (_what, half, uploads) => {
    class Server extends http.Server {}
    watchSlowRequests({ server: Server, stalledMs: 100 });
    let answer: (() => void) | undefined;
    let begun = 0;
    const server = new Server((req, res) => {
      if (req.url === "/upload") {
        begun++;
        req.resume();
        req.on("end", () => res.end("never"));
      } else answer = () => res.writeHead(200).end("ok");
    });
    server.keepAliveTimeout = 120_000;
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const stuck = net.connect(port, "127.0.0.1");
    const dropped = new Promise((r) => stuck.once("close", r));
    stuck.on("error", () => undefined);
    await new Promise<void>((r) => stuck.once("connect", () => stuck.write(half || Buffer.alloc(0), () => r())));
    const got = fetch(`http://127.0.0.1:${port}/slow`).then((r) => r.text());
    await vi.waitFor(() => expect([!!answer, begun]).toEqual([true, uploads]));
    const closed = new Promise<number>((r) => server.close(() => r(Date.now())));
    // Longer than it takes to give up on the stuck one: a request being answered is never cut off.
    await sleep(2500);
    const answered = Date.now();
    answer!();
    expect(await got).toBe("ok");
    await dropped;
    expect((await closed) - answered).toBeLessThan(2000);
  });
});
