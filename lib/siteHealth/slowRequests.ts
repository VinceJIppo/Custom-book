/**
 * Lines in the website's log for requests that would otherwise leave no trace. Started by instrumentation.ts.
 * - "Slow request": one that took longer than SLOW_REQUEST_MS to answer (fix 9 in the slow-pages
 *   report): a slow page leaves no error behind, so without this a visitor's 30 second wait left no
 *   trace at all.
 * - "Rejected form post": a form post answered 400, 404, 405 or 409. The visitor then sees a bare white
 *   page such as "Invalid Server Action request.". Whether it came from one of the site's own pages and
 *   whether that page's code sent it (Next's action header) tell a real person's form from a bot's.
 * Only the method, the path (never the query, which can carry a sign-in code or a search, nor a gift
 * link's key), the status and the time are logged, and never anything a form held.
 *
 * It also lets the website stop promptly at a deploy. The server then answers the requests it has and
 * waits for its connections to close, which some never would by themselves:
 * - one that was busy at that moment would stay open, unused, for the 2 minutes connections are kept
 *   (--keepAliveTimeout), so each is closed as soon as its answer has been sent;
 * - one that never sent a whole request would stay open for good (a stopping server no longer checks how
 *   long they take), so once no request is waiting for its answer the rest is closed too, and a request
 *   whose contents stopped arriving (a phone that lost its signal in the middle of an upload) is given
 *   up after STALLED_MS.
 *
 * It wraps the emit of Node's HTTP server, which Next's own server is, and times each "request"
 * from then until its answer is closed (finished or given up by the browser). It wraps the server's
 * close too, which Next calls when the website is asked to stop.
 */
import http from "node:http";
import { hideGiftKey } from "../books/giftLink";
import { log } from "../log";

export const SLOW_REQUEST_MS = 5000;
/** While stopping: how often the connections still open are looked at, and how long a request may send nothing of its contents. */
export const STOP_CHECK_MS = 1000;
export const STALLED_MS = 30_000;

const REJECTED = new Set([400, 404, 405, 409]);

const WATCHED = Symbol.for("storystar.slowRequests");

/** What a rejected form post's line says about where it came from, or null for a request that isn't a form post. */
function formPost(req: http.IncomingMessage): { fromOurPages: boolean | null; actionHeader: boolean } | null {
  if (req.method !== "POST") return null;
  const h = req.headers;
  const actionHeader = h["next-action"] !== undefined;
  if (!actionHeader && !/^(multipart\/form-data|application\/x-www-form-urlencoded)/i.test(h["content-type"] ?? "")) return null;
  // The page's address, as the browser gives it. Null when the request names none (few browsers, many bots).
  const page = h.origin ?? h.referer;
  const from = page && URL.canParse(page) ? new URL(page).host : page ? "" : null;
  const ours = [h.host, h["x-forwarded-host"]];
  return { fromOurPages: from === null ? null : ours.includes(from), actionHeader };
}

type Wrapped = { emit: (event: string | symbol, ...args: unknown[]) => boolean; close: (...args: unknown[]) => unknown; [WATCHED]?: boolean };

export function watchSlowRequests(opts: { server?: { prototype: Pick<http.Server, "emit" | "close"> }; slowMs?: number; stalledMs?: number } = {}) {
  const proto = (opts.server ?? http.Server).prototype as unknown as Wrapped;
  // Once per process, even if the module is loaded twice.
  if (proto[WATCHED]) return;
  proto[WATCHED] = true;
  const slowMs = opts.slowMs ?? SLOW_REQUEST_MS;
  const stalledMs = opts.stalledMs ?? STALLED_MS;
  /** The requests each server hasn't answered yet. */
  const waiting = new WeakMap<object, Set<http.IncomingMessage>>();
  const emit = proto.emit;
  proto.emit = function (this: http.Server, event, ...args) {
    if (event === "request") {
      const [req, res] = args as [http.IncomingMessage, http.ServerResponse];
      const started = Date.now();
      const path = hideGiftKey((req.url ?? "").split("?")[0]);
      const form = formPost(req);
      const open = waiting.get(this) ?? new Set();
      waiting.set(this, open.add(req));
      res.once("close", () => {
        open.delete(req);
        const ms = Date.now() - started;
        if (form && REJECTED.has(res.statusCode)) log.warn("Rejected form post", { path, status: res.statusCode, ...form });
        if (ms > slowMs) log.warn("Slow request", { method: req.method, path, status: res.statusCode, ms, answered: res.writableFinished });
        // No longer taking connections: the website was asked to stop.
        if (!this.listening) setImmediate(() => this.closeIdleConnections());
      });
    }
    return emit.call(this, event, ...args);
  };
  const close = proto.close;
  proto.close = function (this: http.Server, ...args) {
    if (this.listening) {
      const arrived = new Map<http.IncomingMessage, { bytes: number; at: number }>();
      const check = setInterval(() => {
        const open = waiting.get(this);
        if (!open?.size) return this.closeAllConnections();
        for (const req of open) {
          if (req.complete) continue;
          const last = arrived.get(req);
          if (last?.bytes !== req.socket.bytesRead) arrived.set(req, { bytes: req.socket.bytesRead, at: Date.now() });
          else if (Date.now() - last.at >= stalledMs) req.socket.destroy();
        }
      }, STOP_CHECK_MS);
      check.unref();
      this.once("close", () => clearInterval(check));
    }
    return close.apply(this, args);
  };
}
