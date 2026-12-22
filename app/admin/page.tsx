import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { isAdminEmail } from "@/lib/admin";
import { ADMIN_PAGES } from "@/lib/adminPages";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin | StoryStar" };

/** The Admin hub: every page for running the site with what it's for (lib/adminPages.ts). Admins only. */
export default async function AdminHome() {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  return (
    <div className="space-y-6">
      <div>
        <h1 className="heading">Admin</h1>
        <p className="mt-1 text-ink-muted">Every page for running the site. Each one links back here.</p>
      </div>
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="admin-pages">
        {ADMIN_PAGES.map((p) => (
          <li key={p.href} className="min-w-0">
            <Link href={p.href} className="ss-card block h-full min-w-0 no-underline transition-shadow hover:border-delft hover:shadow-lift">
              <h2 className="title text-ink">{p.label}</h2>
              <p className="body-s mt-1 text-ink-muted">{p.purpose}</p>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
