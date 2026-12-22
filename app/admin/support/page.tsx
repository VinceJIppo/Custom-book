import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { isAdminEmail } from "@/lib/admin";
import { listSupportRequests, SUPPORT_LIST_LIMIT } from "@/lib/support/service";
import { CATEGORIES, isCategory, STATUS_LABELS, SUPPORT_STATUSES, type SupportStatus } from "@/lib/support/categories";
import { BackToAdmin } from "@/app/admin/BackToAdmin";
import { EmailText } from "@/components/EmailText";

export const dynamic = "force-dynamic";

const LIST = "mt-3 divide-y divide-line overflow-hidden rounded-[var(--radius-md)] border border-line bg-paper-raised";
const ago = (d: Date) => {
  const h = Math.floor((Date.now() - d.getTime()) / 3_600_000);
  return h < 1 ? "just now" : h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} days ago`;
};

/** Contact page requests: most urgent and oldest first, next to the order actions you already have. */
export default async function AdminSupport({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const sp = await searchParams;
  const status = (SUPPORT_STATUSES as readonly string[]).includes(sp.status ?? "") ? (sp.status as SupportStatus) : "open";
  const { rows, total } = await listSupportRequests({ status });
  const tabs: Array<[string, string]> = [["open", "Open"], ...SUPPORT_STATUSES.map((s) => [s, STATUS_LABELS[s]] as [string, string])];
  return (
    <div className="space-y-6">
      <BackToAdmin />
      <div>
        <h1 className="heading">Support requests</h1>
        <p className="body-s mt-1 text-ink-muted">From the contact page. Every request is also emailed to the support inbox with the parent as the reply-to.</p>
      </div>
      <nav className="flex flex-wrap gap-2" aria-label="Filter by status">
        {tabs.map(([key, label]) => (
          <Link
            key={key}
            href={key === "open" ? "/admin/support" : `/admin/support?status=${key}`}
            aria-current={key === status ? "page" : undefined}
            className={`ss-btn ss-btn--sm ss-btn--secondary ${key === status ? "border-2 border-delft bg-delft-wash" : ""}`}
          >
            {label}
          </Link>
        ))}
      </nav>
      {total > rows.length && (
        <p className="body-s text-ink-muted" data-testid="support-cut-off">
          Showing the first {SUPPORT_LIST_LIMIT} of {total}. Resolve some to see the rest.
        </p>
      )}
      {rows.length === 0 ? (
        <p className="text-ink-muted">Nothing here.</p>
      ) : (
        <ul className={LIST} data-testid="support-list">
          {rows.map((r) => (
            <li key={r.id} className="px-4 py-3">
              <Link href={`/admin/support/${r.id}`} className="block min-w-0 no-underline">
                <span className="flex flex-wrap items-center gap-2">
                  <span className={`ss-pill ${r.priority === "P0" || r.priority === "P1" ? "ss-pill--working" : ""}`}>{r.priority}</span>
                  <span className="font-semibold text-ink">{isCategory(r.category) ? CATEGORIES[r.category].tag : r.category}</span>
                  <span className="text-sm text-ink-muted">
                    {r.reference} · {ago(r.createdAt)} · {STATUS_LABELS[r.status as SupportStatus] ?? r.status}
                    {!r.emailedAt && " · email not sent"}
                  </span>
                </span>
                <span className="mt-1 block break-words text-ink">{r.message.length > 140 ? `${r.message.slice(0, 137)}...` : r.message}</span>
                <span className="block break-words text-sm text-ink-muted">
                  <EmailText email={r.email} />
                  {r.order ? ` · order ${r.order.id.slice(-8).toUpperCase()} (${r.order.status})` : ""}
                  {(r.photoKeys as string[]).length ? ` · ${(r.photoKeys as string[]).length} photos` : ""}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
