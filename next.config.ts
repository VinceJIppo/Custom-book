import { readFileSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";
import { PHASE_PRODUCTION_SERVER } from "next/constants";

/** The id this build was made with (the deploymentId in the config Next.js saves with every build), or undefined when it has none. */
function idOfThisBuild(): string | undefined {
  try {
    const saved = JSON.parse(readFileSync(path.join(process.cwd(), ".next", "required-server-files.json"), "utf8")) as { config?: { deploymentId?: string } };
    return saved.config?.deploymentId || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Each Render deploy has its own id, the commit (RENDER_GIT_COMMIT). A page opened before a deploy then
 * knows it's out of date: Next.js reloads it on the next navigation instead of calling code that no
 * longer exists.
 *
 * The website always runs with the id it was BUILT with, whatever RENDER_GIT_COMMIT says by then. The
 * build writes the addresses of a page's code files into the page's data, and the server writes the
 * same addresses, with ?dpl=<id>, into its script tags. In December 2026 the Dockerfile built without
 * the id and the server ran with it: the two no longer matched, so on nearly every signed-in page the
 * browser waited for ever for code it already had, and its buttons never worked. Now the Dockerfile
 * passes the id to the build, and if that ever stops working the site runs without an id and says so in
 * the log and on /admin/health: pages work, only "this page is out of date" isn't noticed.
 */
export function deploymentIdFor(phase: string, commit = process.env.RENDER_GIT_COMMIT || undefined, builtWith = idOfThisBuild): string | undefined {
  if (phase !== PHASE_PRODUCTION_SERVER) return commit;
  const built = builtWith();
  const g = globalThis as { __storystarBuildIdChecked?: boolean };
  if (commit && built !== commit && !g.__storystarBuildIdChecked) {
    g.__storystarBuildIdChecked = true;
    console.error(`[error] This build was made ${built ? `with the id ${built}` : "without its id"}, not with RENDER_GIT_COMMIT (${commit}). The site runs ${built ? "with the build's id" : "without one"}. The Dockerfile must declare ARG RENDER_GIT_COMMIT before it builds.`);
  }
  return built;
}

const nextConfig = (phase: string): NextConfig => ({
  // Sharp and Prisma are server-only native deps.
  serverExternalPackages: ["sharp", "@prisma/client"],
  deploymentId: deploymentIdFor(phase),
  experimental: {
    serverActions: { bodySizeLimit: "25mb" },
    // proxy.ts runs on every request and buffers bodies only up to this size (10 MB by
    // default). Photo uploads (up to 3 phone photos) are bigger, and a cut-off body
    // breaks the upload, so match the Server Action limit.
    proxyClientMaxBodySize: "25mb",
  },
  // The Photo privacy page grew into the privacy policy. The destination has no #fragment, so a link to
  // /photo-privacy#deleting keeps its #deleting and lands on the same section (the section ids were kept).
  async redirects() {
    return [
      { source: "/photo-privacy", destination: "/privacy", permanent: true },
      // Credits are gone (December 2026): a saved link or an open tab still lands somewhere useful.
      { source: "/credits", destination: "/account", permanent: false },
    ];
  },
  // The family photo finder's model and WASM files (scripts/family-photo-assets.mjs). They never
  // change under a version folder (a change means a new folder), so browsers keep them for a year.
  async headers() {
    return [
      {
        source: "/family-finder/v1/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      // A digital gift's address is its key (lib/books/giftLink.ts): never in a search engine, and never
      // passed on to another site when its reader follows a link.
      {
        source: "/gift/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      // The brand fonts are also loaded by our emails (lib/email/layout.ts), from inside mail apps, which
      // count as another site: fonts from another site need this header to be used.
      {
        source: "/brand/fonts/:path*",
        headers: [{ key: "Access-Control-Allow-Origin", value: "*" }],
      },
    ];
  },
});

export default nextConfig;
