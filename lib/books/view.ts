import type { Book, Page } from "@prisma/client";
import { screenUrl } from "../images/screen";
import { getStorage } from "../storage";
import { getPrintRouter } from "../providers/registry";
import { paginate } from "./paginate";
import { getTrim } from "../print/geometry";
import { storyContextFor } from "./context";
import type { Layout, TextZone } from "../schemas/story";
import type { BookView, PageView } from "./viewTypes";
import type { PageCountRules } from "../print/padding";
import { PAPER_COLORS } from "../schemas/theme";
import { voiceFor } from "../schemas/voices";
import { printedSiteAddress } from "../brand/siteAddress";
import { coStarNames, coStarsOf, heroCallName, starsOf } from "./familyNames";
import { readingSpeed } from "./readingSpeed";

/**
 * The design of the printed brand pages: the back cover, the "Our story" page that closes
 * every book, the title page and how the words in the story's own color are colored. Part of
 * every book's content key, so changing any of them (or the printed web address) makes fresh print
 * files for books ordered after it.
 */
export const BACK_COVER_DESIGN = "keepsake-frame-6";

/**
 * How printed pictures blend into cream paper (lib/print/render.tsx featherToWhite and joinPaper). Part of
 * the content key of books on colored paper only, so books ordered after a change to it get fresh print
 * files (the first one: a white box showed around every picture). An order already placed keeps the files
 * it was placed with. White paper never showed the box, so those books keep their files.
 */
export const PAPER_FADE = "faded-to-paper-2";

export interface BookViewOptions {
  /** Page-count rules of the product being printed (defaults to the hardcover for this size). */
  pageRules?: PageCountRules;
  /** How image keys become URLs (defaults to short-lived signed URLs). */
  resolveUrl?: (key: string) => string | Promise<string>;
  /**
   * The web address for the back cover (defaults to this process's setting). The print job
   * passes the one its export was keyed with, so the file always matches its key even when
   * the web service and the worker are set up differently.
   */
  siteAddress?: string;
  /**
   * For a browser: pictures link to their light screen copies (lib/images/screen.ts) instead of the
   * print files. Print files, PDFs and the print layout never set this.
   */
  screen?: boolean;
}

/** Builds the flipbook / print view: paginated, padded, with short-lived image URLs. */
export async function buildBookView(book: Book & { pages: Page[] }, opts: BookViewOptions = {}): Promise<BookView> {
  const ctx = storyContextFor(book);
  const trim = getTrim(book.trimSize);
  const storage = getStorage();
  const pageRules = opts.pageRules ?? (await getPrintRouter().defaultProduct(book.trimSize)).pageRules;
  const pages = [...book.pages].sort((a, b) => a.index - b.index);
  const { pages: physical, warnings } = paginate(
    pages.map((p) => ({ id: p.id, kind: p.kind, layout: p.layout as Layout })),
    pageRules,
  );
  const byId = new Map(pages.map((p) => [p.id, p]));
  const urlCache = new Map<string, string>();
  const urlFor = async (key: string | null) => {
    if (!key) return null;
    if (!urlCache.has(key)) urlCache.set(key, opts.resolveUrl ? await opts.resolveUrl(key) : opts.screen ? await screenUrl(key) : await storage.signedUrl(key));
    return urlCache.get(key)!;
  };

  // Every picture's link at once: a screen copy lookup can be a storage round trip.
  await Promise.all([...new Set([...pages.map((p) => p.imageKey), book.coverImageKey].filter((k): k is string => !!k))].map((k) => urlFor(k)));
  const views: PageView[] = [];
  for (const pp of physical) {
    const p = pp.pageId ? byId.get(pp.pageId) : undefined;
    views.push({
      number: pp.number,
      side: pp.side,
      layout: pp.layout,
      half: pp.half,
      degradedFrom: pp.degradedFrom,
      pageId: pp.pageId,
      kind: p?.kind ?? pp.layout,
      text: p?.text ?? "",
      textZone: (p?.textZone as TextZone) ?? "bottom",
      imageUrl: await urlFor(p?.imageKey ?? null),
      imageStatus: p?.imageStatus ?? "none",
      storyNumber: p?.storyNumber ?? null,
    });
  }

  const childName = heroCallName(ctx.child);
  // A grandparent's book names the grandparents who star first, as the words call them ("Grandpa Joe").
  const coStars = coStarsOf(ctx);
  const names = [childName, ...coStarNames(ctx), ...(ctx.cast ?? []).filter((c) => !coStars.includes(c)).map((c) => c.nickname || c.name)];
  // A whole family (a grandparent's book with every grandkid) would not fit on the cover: the stars and "the whole family".
  const starring = names.length > 4 ? `${starsOf(ctx)} and the whole family` : names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : childName;
  const siteAddress = opts.siteAddress ?? printedSiteAddress();
  const contentKey = [book.id, book.version, book.title, book.coverImageKey, BACK_COVER_DESIGN, siteAddress, ...(PAPER_COLORS[book.style] ? [PAPER_FADE] : []), ...pages.map((p) => `${p.id}:${p.version}:${p.imageStatus}:${p.imageKey ?? ""}:${p.text.length}`)].join("|");
  return {
    id: book.id,
    title: book.title ?? "Your story",
    childName,
    starring,
    // The line under the title on the front cover: the parent's own, or "starring ..." (lib/books/cover.ts).
    coverLine: book.coverLine?.trim() || `starring ${starring}`,
    themeName: ctx.theme.name,
    voiceLabel: voiceFor(ctx.options).label,
    style: book.style,
    status: book.status,
    trim: { id: trim.id, widthIn: trim.widthIn, heightIn: trim.heightIn },
    palette: ctx.theme.artDirection.palette,
    readingLevel: ctx.options.readingLevel,
    cover: {
      imageUrl: await urlFor(book.coverImageKey),
      // A book that is ready without a cover gave up on it: nothing is being painted.
      imageStatus: book.coverImageKey ? "ready" : book.status === "ready" ? "failed" : "pending",
      fit: (book.outline as { coverFit?: string } | null)?.coverFit === "below-title" ? "below-title" : "full",
    },
    backBlurb: book.backBlurb ?? "",
    siteAddress,
    pages: views,
    warnings,
    contentKey: hash(contentKey),
    ...(opts.screen ? { voiceSpeed: await readingSpeed() } : {}),
  };
}

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}
