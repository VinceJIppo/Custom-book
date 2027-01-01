/**
 * Every page for running the site, in one place: the Admin hub (/admin) lists them with their
 * purpose, and the header's menu shows them as its Admin group for admins (components/brand).
 * Each page checks for an admin itself (lib/admin.ts), and anyone else gets "not found". Themes is
 * the one that isn't under /admin: the theme builder (/themes, /themes/new, /themes/[id]), the story
 * maker (/themes/stories) and their actions are for admins only, like the rest.
 */
export interface AdminPage {
  href: string;
  /** Short: it's a menu link and the card's title (no comma, starts with a capital). */
  label: string;
  /** One line on what the page is for. */
  purpose: string;
}

/**
 * The admin's link on /books/new to the full book form, where any theme (an admin's own custom
 * themes too) can be picked. The theme builder's words name it, so they say the same.
 */
export const ALL_OPTIONS_LABEL = "All options (admin)";

/** The Admin hub itself. */
export const ADMIN_HOME = { href: "/admin", label: "Admin" } as const;

export const ADMIN_PAGES: readonly AdminPage[] = [
  {
    href: "/admin/users",
    label: "Users",
    purpose: "Every customer with what they've paid and spent on AI. Reset a daily limit, or block an account.",
  },
  {
    href: "/admin/stories",
    label: "Story counts",
    purpose: "How many stories each customer has had written, the most first. Open one to see which stories.",
  },
  {
    href: "/admin/accounts",
    label: "New accounts",
    purpose: "Sign-ups waiting for approval, with why each was held. Approve or decline them.",
  },
  {
    href: "/admin/orders",
    label: "All orders",
    purpose: "Every print order with its printer status. Refund, resend, check with the printer or close a dispute.",
  },
  {
    href: "/admin/coupons",
    label: "Coupons",
    purpose: "Free books and discounts for friends and family. Make a coupon, send its link and see who used it.",
  },
  {
    href: "/admin/booklets",
    label: "FedEx booklets",
    purpose: "Every finished book in your own account, with one file to print at FedEx Office and what to tell the counter.",
  },
  {
    href: "/admin/home-printing",
    label: "Home printing",
    purpose: "Every finished book in your own account, laid out for letter paper on a printer at home, with how to staple it.",
  },
  {
    href: "/admin/samples",
    label: "Sample books",
    purpose: "The sample book for every story. Make one, look it over, then publish it for everyone to read.",
  },
  {
    href: "/admin/voices",
    label: "Reading voices",
    purpose: "Choose how fast every book is read aloud, compare AI voices and add your own.",
  },
  {
    href: "/admin/support",
    label: "Support",
    purpose: "Requests from the contact page, most urgent and oldest first, with their status.",
  },
  {
    href: "/admin/feedback",
    label: "Feedback",
    purpose: "What your testers tell you, with how many of them raised each thing. Sort it, add comments you were told, and choose who tests.",
  },
  {
    href: "/admin/spend",
    label: "AI spend",
    purpose: "Today's AI spend against the free accounts' daily budget, the last week, sign-ups and top spenders.",
  },
  {
    href: "/admin/health",
    label: "Site health",
    purpose: "Checks the background worker, storage and AI keys, and lists pages that didn't finish loading, deploys and restarts.",
  },
  {
    href: "/themes",
    label: "Themes",
    purpose: "The story themes: create one, edit your own, or duplicate any of them.",
  },
];

/** The header menu's Admin group (admins only): the hub first, then every admin page. */
export const ADMIN_MENU_LINKS: ReadonlyArray<{ href: string; label: string }> = [{ href: ADMIN_HOME.href, label: "All admin pages" }, ...ADMIN_PAGES.map(({ href, label }) => ({ href, label }))];
