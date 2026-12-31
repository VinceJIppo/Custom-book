/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { isAdminEmail } from "@/lib/admin";
import { isTestOrder } from "@/lib/orders/status";
import { getSupportRequest, luluClaimText, supportPhotoUrls } from "@/lib/support/service";
import { CATEGORIES, isCategory, PRIORITY_LABELS, STATUS_LABELS, SUPPORT_STATUSES, type SupportPriority, type SupportStatus } from "@/lib/support/categories";
import { resendSupportEmailAction, updateSupportAction } from "../actions";
import { viewerTimes } from "@/lib/time";
import { EmailText } from "@/components/EmailText";

export const dynamic = "force-dynamic";

/** One support request: what the parent sent, their order, photos, the Lulu claim details and the status. */
export default async function AdminSupportRequest({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const r = await getSupportRequest((await params).id);
  if (!r) notFound();
  const sp = await searchParams;
  const info = isCategory(r.category) ? CATEGORIES[r.category] : null;
  const details = (r.details ?? {}) as Record<string, string>;
  const kind = info?.asks.kind?.options.find((o) => o.value === details.kind)?.label;
  const photos = await supportPhotoUrls(r);
  const claim = r.category === "damaged" ? await luluClaimText(r) : null;
  const times = await viewerTimes();
  return (
    <div className="space-y-6">
      <Link href="/admin/support" className="ss-link body-s inline-flex min-h-11 items-center">
        ← All requests
      </Link>
      <div>
        <p className="eyebrow">
          {r.reference} · {PRIORITY_LABELS[r.priority as SupportPriority] ?? r.priority}
        </p>
        <h1 className="heading break-words">{info?.label ?? r.category}</h1>
        <p className="body-s mt-1 text-ink-muted">
          {times.moment(r.createdAt)} · {r.name ? `${r.name} ` : ""}
          <a href={`mailto:${encodeURIComponent(r.email)}?subject=${encodeURIComponent(`Re: your message (${r.reference})`)}`} className="ss-link">
            <EmailText email={r.email} />
          </a>
          {r.userId ? "" : " (not signed in, address not checked)"}
          {r.user?.deletedAt ? " (account deleted)" : ""}
        </p>
      </div>
      {sp.saved && (
        <p className="ss-note ss-note--success" role="status">
          Saved.
        </p>
      )}
      {!r.emailedAt && (
        <form action={resendSupportEmailAction} className="ss-note ss-note--warn flex flex-wrap items-center gap-3">
          <input type="hidden" name="id" value={r.id} />
          <span className="min-w-0 flex-1">The support email for this request didn&apos;t go out (no support address set, or sending failed).</span>
          <button className="ss-btn ss-btn--secondary ss-btn--sm">Send it again</button>
        </form>
      )}

      <section className="ss-card space-y-3">
        <h2 className="title">What they sent</h2>
        <dl className="body-s grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
          {kind && (
            <>
              <dt className="text-ink-muted">Answer</dt>
              <dd className="m-0">{kind}</dd>
            </>
          )}
          {r.order && (
            <>
              <dt className="text-ink-muted">Order</dt>
              <dd className="m-0 break-words">
                <Link href={`/orders/${r.order.id}`} className="ss-link">
                  {r.order.bookTitle || "Book"} · {r.order.id.slice(-8).toUpperCase()}
                </Link>{" "}
                ({r.order.status}
                {isTestOrder(r.order) ? ", a test order: nothing was printed or sent" : r.order.providerOrderId ? `, Lulu job ${r.order.providerOrderId}` : ""})
              </dd>
            </>
          )}
          {!r.order && details.orderNumber && (
            <>
              <dt className="text-ink-muted">Order number typed</dt>
              <dd className="m-0 break-words">{details.orderNumber}</dd>
            </>
          )}
          {r.book && (
            <>
              <dt className="text-ink-muted">Book</dt>
              <dd className="m-0 break-words">
                <Link href={`/books/${r.book.id}`} className="ss-link">
                  {r.book.title || "Untitled book"}
                </Link>
              </dd>
            </>
          )}
          {details.pages && (
            <>
              <dt className="text-ink-muted">Pages</dt>
              <dd className="m-0 break-words">{details.pages}</dd>
            </>
          )}
          {r.fromPath && (
            <>
              <dt className="text-ink-muted">Came from</dt>
              <dd className="m-0 break-words">{r.fromPath}</dd>
            </>
          )}
          {details.photosMissing && (
            <>
              <dt className="text-ink-muted">Photos</dt>
              <dd className="m-0 break-words">{details.photosMissing} could not be saved. Ask the parent to send them again.</dd>
            </>
          )}
          {r.errorRef && (
            <>
              <dt className="text-ink-muted">Error reference</dt>
              <dd className="m-0 break-words">{r.errorRef}</dd>
            </>
          )}
        </dl>
        <p className="whitespace-pre-wrap break-words">{r.message}</p>
        {photos.length > 0 && (
          <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-4" data-testid="support-photos">
            {photos.map((u, i) => (
              <li key={u}>
                <a href={u} target="_blank" rel="noreferrer">
                  <img src={u} alt={`Photo ${i + 1} from the parent`} className="aspect-square w-full rounded-[var(--radius-sm)] bg-paper-sunk object-cover" />
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      {claim && (
        <section className="ss-card space-y-3">
          <h2 className="title">Claim details for Lulu</h2>
          <p className="body-s text-ink-muted">Copy this into Lulu&apos;s support form only: anyone with a photo link can open it for 7 days. Then set the status to Waiting on Lulu, and reprint or refund from the order page once Lulu decides.</p>
          <pre className="body-s m-0 overflow-x-auto whitespace-pre-wrap break-words rounded-[var(--radius-sm)] bg-paper-sunk p-3" data-testid="lulu-claim">
            {claim}
          </pre>
        </section>
      )}

      <form action={updateSupportAction} className="ss-card space-y-4">
        <h2 className="title">Status and notes</h2>
        <input type="hidden" name="id" value={r.id} />
        <label className="block">
          <span className="label">Status</span>
          <select name="status" defaultValue={r.status} className="ss-input mt-1">
            {SUPPORT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s as SupportStatus]}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="label">Private note</span>
          <textarea name="adminNote" defaultValue={r.adminNote ?? ""} rows={3} maxLength={2000} className="ss-input mt-1" />
        </label>
        <button className="ss-btn ss-btn--primary">Save</button>
      </form>
    </div>
  );
}
