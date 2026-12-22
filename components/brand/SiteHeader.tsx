"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { CreditBadge } from "@/components/CreditBadge";
import { EmailText } from "@/components/EmailText";
import { preferredTheme, THEME_KEY } from "./theme";
import { StarBand } from "./StarBand";

export interface NavLink {
  href: string;
  label: string;
  /** In the nav beside the wordmark only: the open menu panel leaves it out (the admin's Admin link, whose pages the panel lists in its Admin group). */
  inlineOnly?: boolean;
}

function subscribeTheme(cb: () => void) {
  const obs = new MutationObserver(cb);
  obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => obs.disconnect();
}
const readTheme = () => (document.documentElement.getAttribute("data-theme") === "bedtime" ? "bedtime" : "daytime");

/** The moon button (a sun in Bedtime). Flips the theme and remembers the choice. */
function ThemeToggle() {
  const theme = useSyncExternalStore(subscribeTheme, readTheme, () => "daytime");
  // If React ever redraws <html> (it can after a "not found" in the middle of a page), the
  // attribute the head script set is gone: put the reader's theme back.
  useEffect(() => {
    const root = document.documentElement;
    const restore = () => {
      if (!root.hasAttribute("data-theme")) root.setAttribute("data-theme", preferredTheme());
    };
    restore();
    const obs = new MutationObserver(restore);
    obs.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);
  const next = theme === "bedtime" ? "daytime" : "bedtime";
  return (
    <button
      type="button"
      className="ss-iconbtn ss-theme-toggle"
      aria-label={theme === "bedtime" ? "Switch to daytime theme" : "Switch to bedtime theme"}
      data-testid="theme-toggle"
      onClick={() => {
        document.documentElement.setAttribute("data-theme", next);
        try {
          localStorage.setItem(THEME_KEY, next);
        } catch {
          /* private mode: the choice just isn't remembered */
        }
      }}
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="ss-icon-moon">
        <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />
      </svg>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true" className="ss-icon-sun">
        <circle cx="12" cy="12" r="4.5" />
        <path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" />
      </svg>
    </button>
  );
}

/**
 * The site header (BRAND.md sections 9 and 10): ceiling bar with the cream wordmark,
 * nav, theme toggle and (for visitors) one small "Start a book" button; then the star
 * band and a scallop hem. On phones the nav opens as a panel from the menu button. Admins get
 * one Admin link in the nav and, in the panel, a labelled Admin group with every admin page.
 */
export function SiteHeader({
  links,
  adminLinks,
  credits,
  signOut,
  signInHref,
  email,
  showCta,
  longNav = false,
}: {
  links: NavLink[];
  /** Admins only: the menu panel's Admin group, every admin page (lib/adminPages.ts). */
  adminLinks?: readonly NavLink[];
  credits: number | null;
  /** Server action that signs out (email sign-in only). */
  signOut?: () => Promise<void>;
  signInHref?: string;
  email?: string;
  showCta: boolean;
  /** A nav too long for tablet widths (the admin's, or with the Cart) opens from the menu button there; "longer" up to a wider screen. */
  longNav?: boolean | "longer";
}) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  // Close the phone menu after navigating.
  const [lastPath, setLastPath] = useState(path);
  if (path !== lastPath) {
    setLastPath(path);
    setOpen(false);
  }
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <header className={`ss-header ss-scallop-hem${longNav ? " ss-header--long-nav" : ""}${longNav === "longer" ? " ss-header--longer-nav" : ""}${open ? " is-open" : ""}`} id="top">
      <div className="ss-container ss-header__bar">
        <Link className="ss-header__logo" href="/" aria-label="StoryStar home">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/logos/storystar-wordmark-cream.svg" alt="storystar" width={158} height={42} />
        </Link>
        <nav className="ss-nav" id="main-nav" aria-label="Main">
          {links.map((l) => (
            <Link key={l.href + l.label} className={l.inlineOnly ? "ss-wavy ss-nav__inline-only" : "ss-wavy"} href={l.href} aria-current={path === l.href ? "page" : undefined}>
              {l.label}
            </Link>
          ))}
          {credits !== null && <CreditBadge initial={credits} />}
          {signInHref && (
            <Link className="ss-wavy" href={signInHref}>
              Sign in
            </Link>
          )}
          {signOut && (
            <form action={signOut} className="contents">
              {email && (
                <span className="ss-visually-hidden" data-testid="signed-in-as">
                  <EmailText email={email} />
                </span>
              )}
              <button className="ss-wavy cursor-pointer text-left font-semibold" data-testid="sign-out" title={email ? `Signed in as ${email}` : undefined}>
                Sign out
              </button>
            </form>
          )}
          {/* Shown only in the open menu panel (storystar.css): every admin page one tap away. */}
          {adminLinks && adminLinks.length > 0 && (
            <div className="ss-nav__group" role="group" aria-labelledby="admin-menu-label" data-testid="admin-menu">
              <p className="ss-nav__group-label" id="admin-menu-label">
                Admin
              </p>
              {adminLinks.map((l) => (
                <Link key={l.href} className="ss-wavy" href={l.href} aria-current={path === l.href ? "page" : undefined}>
                  {l.label}
                </Link>
              ))}
            </div>
          )}
        </nav>
        <ThemeToggle />
        <button
          type="button"
          className="ss-iconbtn ss-iconbtn--bare ss-menu-btn"
          aria-label={open ? "Close menu" : "Open menu"}
          aria-expanded={open}
          aria-controls="main-nav"
          onClick={() => setOpen((o) => !o)}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
            {open ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h10" />}
          </svg>
        </button>
        {showCta && (
          <Link className="ss-btn ss-btn--primary ss-btn--sm ss-header__cta" href="/books/new">
            Start a book
          </Link>
        )}
      </div>
      <StarBand />
    </header>
  );
}
