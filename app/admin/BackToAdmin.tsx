import Link from "next/link";
import { ADMIN_HOME } from "@/lib/adminPages";

/** The small link at the top of each admin page back to the Admin hub, like the site's other back links. */
export function BackToAdmin() {
  return (
    <Link href={ADMIN_HOME.href} className="ss-link body-s inline-flex min-h-11 items-center" data-testid="back-to-admin">
      ← {ADMIN_HOME.label}
    </Link>
  );
}
