import type { Metadata } from "next";
import { getConfig } from "./config";

/** The pages anyone can read, for the sitemap: the homepage first. */
export const PUBLIC_PAGES = ["/", "/how-it-works", "/examples", "/our-story", "/shipping", "/contact", "/privacy", "/terms"] as const;

/**
 * What search engines and messaging apps show for a public page: its own title and words, and the
 * share picture (scripts/make-share-image.mjs). Gifts have their own (lib/books/giftMeta.ts).
 */
export function publicMetadata(path: (typeof PUBLIC_PAGES)[number] | `/examples/${string}`, title: string, description: string): Metadata {
  const image = { url: "/brand/share-preview.jpg", width: 1200, height: 630, alt: "A StoryStar picture book under a ceiling of stars" };
  return {
    metadataBase: new URL(getConfig().APP_URL),
    title,
    description,
    alternates: { canonical: path },
    openGraph: { title, description, url: path, siteName: "StoryStar", type: "website", images: [image] },
    twitter: { card: "summary_large_image", title, description, images: [image.url] },
  };
}
