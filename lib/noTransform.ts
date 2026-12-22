/**
 * Every HTML page goes out with "no-transform" in its Cache-Control, which tells whatever stands between
 * the website and the browser (Cloudflare) to pass the page on as it is. Without it, Cloudflare's Email
 * Address Obfuscation replaced each visible address with "[email protected]" and a script that puts it
 * back; when that script was blocked or late, React found other words than it had written and drew the
 * whole page again, which loses anything typed until then.
 *
 * What Next.js itself says in the header stays (whether a browser may keep the page), and "no-transform"
 * is added after it. Everything that isn't an HTML page (code files, pictures, API answers, the data
 * of a click inside the site) is left alone.
 *
 * Why here, in the last step before the headers go out, and not in next.config.ts or proxy.ts: Next.js
 * overwrites the header of a page that isn't found and of a failed one after both have run, and its own
 * compression leaves every answer that already says "no-transform" uncompressed (a page is about 3 to 4
 * times the size then, and Cloudflare may not compress it either). By now Next.js has decided both.
 * Started by instrumentation.ts.
 */
import http from "node:http";

const DONE = Symbol.for("storystar.noTransform");

export function sendPagesUnchanged(server: { prototype: { writeHead: (...args: never[]) => unknown } } = http.ServerResponse) {
  const proto = server.prototype as unknown as { writeHead: (...args: unknown[]) => unknown; [DONE]?: boolean };
  // Once per process, even if the module is loaded twice.
  if (proto[DONE]) return;
  proto[DONE] = true;
  const writeHead = proto.writeHead;
  proto.writeHead = function (this: http.ServerResponse, ...args) {
    if (!this.headersSent && /^(text\/html|application\/xhtml\+xml)\b/i.test(String(this.getHeader("content-type") ?? ""))) {
      const now = [this.getHeader("cache-control") ?? []].flat().join(", ");
      if (!/\bno-transform\b/i.test(now)) this.setHeader("Cache-Control", now ? `${now}, no-transform` : "no-transform");
    }
    return writeHead.apply(this, args);
  };
}
