import type { MetadataRoute } from "next";
import { getConfig } from "@/lib/config";
import { sampleStories } from "@/lib/samples";
import { PUBLIC_PAGES } from "@/lib/shareMeta";

/** Read when asked for, so it has the address the site runs at, not the one it was built with. */
export const dynamic = "force-dynamic";

/** The public pages and every sample book, for search engines. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return [...PUBLIC_PAGES, ...(await sampleStories()).map((s) => s.href)].map((path) => ({ url: new URL(path, getConfig().APP_URL).href }));
}
