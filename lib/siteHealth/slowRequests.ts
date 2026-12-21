/**
 * A line in the website's log for every request that took longer than SLOW_REQUEST_MS to answer
 * (fix 9 in the slow-pages report): a slow page leaves no error behind, so without this a visitor's
 * 30 second wait left no trace at all. Only the method, the path (never the query, which can carry
 * a sign-in code or a search), the status and the time are logged. Started by instrumentation.ts.
 *
 * It wraps the emit of Node's HTTP server, which Next's own server is, and times each "request"
 * from then until its answer is closed (finished or given up by the browser).
 */
import http from "node:http";
import { log } from "../log";

export const SLOW_REQUEST_MS = 5000;

const WATCHED = Symbol.for("storystar.slowRequests");

export function watchSlowRequests(opts: { server?: { prototype: { emit: (...args: never[]) => boolean } }; slowMs?: number } = {}) {
  const proto = (opts.server ?? http.Server).prototype as unknown as { emit: (event: string | symbol, ...args: unknown[]) => boolean; [WATCHED]?: boolean };
  // Once per process, even if the module is loaded twice.
  if (proto[WATCHED]) return;
  proto[WATCHED] = true;
  const slowMs = opts.slowMs ?? SLOW_REQUEST_MS;
  const emit = proto.emit;
  proto.emit = function (this: unknown, event: string | symbol, ...args: unknown[]) {
    if (event === "request") {
      const [req, res] = args as [http.IncomingMessage, http.ServerResponse];
      const started = Date.now();
      res.once("close", () => {
        const ms = Date.now() - started;
        if (ms <= slowMs) return;
        log.warn("Slow request", { method: req.method, path: (req.url ?? "").split("?")[0], status: res.statusCode, ms, answered: res.writableFinished });
      });
    }
    return emit.call(this, event, ...args);
  };
}
