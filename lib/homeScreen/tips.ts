import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import type { User } from "@prisma/client";
import { getConfig } from "@/lib/config";
import type { OrderStatus } from "@/lib/orders/status";

/**
 * The quiet "put StoryStar on your home screen" tips (components/HomeScreenTip.tsx), and when they
 * show. Read on the server, so a tip the parent hid never flashes onto the page.
 *
 * Where they may show (TIP_PLACES), each a moment the parent is pleased with StoryStar:
 * - the book page while the pictures are painted (no hide link: it goes away when the book is done);
 * - under a finished book;
 * - the order page once the order is paid and on its way as it should be, below its status
 *   (TIP_ORDER_STATUSES: never under a problem the page is showing);
 * - the home page for a returning parent with at least one ready book, below the shelves.
 * The footer link is always there, and the account page's "StoryStar on your phone" card is there in
 * every browser, so a parent who hid the tips can still find the help. Inside the installed app the
 * card is hidden like the tips (class ss-home-tip): it is about adding the app, which is done there.
 *
 * Never on (NO_TIP_PLACES): a first visit or the visitor landing page, sign-in pages, the cart and
 * checkout, the photo sorter, editing pages, print and admin pages, error pages, or inside the
 * installed app itself (class ss-home-tip, app/brand/storystar.css).
 *
 * They stop for good when the parent taps "Hide this tip" (the ss-tips cookie, set by our server so
 * Safari's tracking prevention can't clear it after 7 days the way it can clear storage written by a
 * page's scripts) or once the account has opened the installed app (User.homeScreenAppAt), which
 * Safari can't see from its own tab since the two keep separate storage.
 */
export const TIPS_COOKIE = "ss-tips";
export const TIPS_HIDDEN = "hidden";
/** About a year. */
export const TIPS_COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

/** The pages that show a tip, by their file, and when. */
export const TIP_PLACES = {
  "components/BookLive.tsx": "the book page: while the pictures are painted (no hide link), and under the finished book",
  "app/orders/[id]/page.tsx": "the order page once the order is paid and on its way as it should be, below its status",
  "app/page.tsx": "the home page for a returning parent with at least one ready book, below the shelves",
} as const;

/**
 * Folders and files that never show a tip: sign-in and the first visit, the cart and checkout, the
 * photo sorter, editing and making pages, print and admin pages, error pages, and the visitor landing
 * page. The help page (/home-screen) has the steps themselves, not a tip.
 */
export const NO_TIP_PLACES = [
  "app/signin",
  "app/welcome",
  "app/pending",
  "app/goodbye",
  "components/Landing.tsx",
  "app/cart",
  "app/checkout",
  "app/books/[id]/order",
  "app/family/photos",
  "app/books/new",
  "app/books/[id]/edit",
  "app/books/[id]/pages",
  "app/children/new",
  "app/children/[id]/edit",
  "app/people/new",
  "app/people/[id]/edit",
  "app/pets/[id]/edit",
  "app/themes/new",
  "app/books/[id]/print",
  "app/print",
  "app/admin",
  "app/error.tsx",
  "app/global-error.tsx",
  "app/not-found.tsx",
  "app/home-screen/page.tsx",
] as const;

/**
 * The order statuses whose page has a tip: paid and on its way as it should be, or delivered. Never an
 * order that went wrong (failed, rejected or cancelled by the printer, refunded or disputed): its page
 * shows the problem, and a cheerful tip doesn't belong under it.
 */
export const TIP_ORDER_STATUSES: readonly OrderStatus[] = ["paid", "created", "in_production", "shipped", "delivered"];

/** True for an order whose page may show the tip: paid, and moving normally (TIP_ORDER_STATUSES). */
export function orderShowsTip(order: { status: string; paidAt: Date | null }): boolean {
  return !!order.paidAt && (TIP_ORDER_STATUSES as readonly string[]).includes(order.status);
}

/** Only our server writes it and the page's scripts can't read it; Secure on the live https site. */
export function tipsCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: getConfig().APP_URL.startsWith("https://"),
    path: "/",
    maxAge: TIPS_COOKIE_MAX_AGE,
  };
}

/** Whether tips may show at all, from the ss-tips cookie's value and the signed-in account. */
export function tipsWanted(cookie: string | undefined, user: Pick<User, "homeScreenAppAt"> | null | undefined): boolean {
  if (cookie === TIPS_HIDDEN) return false;
  if (user?.homeScreenAppAt) return false;
  return true;
}

/** tipsWanted for this request. Outside a request (no cookies to read) it says no. */
export async function homeScreenTipsWanted(user: Pick<User, "homeScreenAppAt"> | null | undefined): Promise<boolean> {
  try {
    return tipsWanted((await cookies()).get(TIPS_COOKIE)?.value, user);
  } catch (err) {
    unstable_rethrow(err);
    return false;
  }
}
