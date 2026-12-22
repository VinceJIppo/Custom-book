import Link from "next/link";
import type { ReactNode } from "react";

/**
 * The small "← Back to ..." link at the top of a page, like the site's other back links (the book
 * page's, the order page's, BackToAdmin): a real link that names where it goes and is 44px tall to
 * tap. StoryStar on a phone's home screen has no browser back button, so every page that is a step
 * away from somewhere has one.
 */
export function BackLink({ href, children, className = "" }: { href: string; children: ReactNode; className?: string }) {
  return (
    <Link href={href} className={`ss-link body-s inline-flex min-h-11 items-center ${className}`.trim()} data-testid="back-link">
      ← {children}
    </Link>
  );
}
