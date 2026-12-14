import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Sharp and Prisma are server-only native deps.
  serverExternalPackages: ["sharp", "@prisma/client"],
  // Each Render deploy has its own id (the commit). A page opened before a deploy then knows it's
  // out of date: Next.js reloads it on the next navigation instead of calling code that no longer exists.
  deploymentId: process.env.RENDER_GIT_COMMIT || undefined,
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
    return [{ source: "/photo-privacy", destination: "/privacy", permanent: true }];
  },
  // The family photo finder's model and WASM files (scripts/family-photo-assets.mjs). They never
  // change under a version folder (a change means a new folder), so browsers keep them for a year.
  async headers() {
    return [
      {
        source: "/family-finder/v1/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      // The brand fonts are also loaded by our emails (lib/email/layout.ts), from inside mail apps, which
      // count as another site: fonts from another site need this header to be used.
      {
        source: "/brand/fonts/:path*",
        headers: [{ key: "Access-Control-Allow-Origin", value: "*" }],
      },
    ];
  },
};

export default nextConfig;
