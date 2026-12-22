import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { isAdminEmail } from "@/lib/admin";
import { approvalMode, pendingAccounts } from "@/lib/accounts/approval";
import { db } from "@/lib/db";
import { getConfig } from "@/lib/config";
import { decideAccountAction } from "./actions";
import { BackToAdmin } from "@/app/admin/BackToAdmin";
import { EmailText } from "@/components/EmailText";
import { viewerTimes } from "@/lib/time";

export const dynamic = "force-dynamic";

const LIST = "mt-3 divide-y divide-line overflow-hidden rounded-[var(--radius-md)] border border-line bg-paper-raised";
const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000);

/** New accounts waiting for approval (and ones you declined, in case you change your mind). */
export default async function AdminAccounts({ searchParams }: { searchParams: Promise<{ done?: string; error?: string }> }) {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const sp = await searchParams;
  const [accounts, times] = await Promise.all([pendingAccounts(), viewerTimes()]);
  const waiting = accounts.filter((a) => a.approval === "pending");
  const declined = accounts.filter((a) => a.approval === "rejected");
  // Why each account was held, and how many accounts came from the same network this week.
  const events = await db.signupEvent.findMany({ where: { userId: { in: accounts.map((a) => a.id) } } });
  const eventFor = new Map(events.map((e) => [e.userId, e]));
  const networks = [...new Set(events.map((e) => e.ipHash).filter((h): h is string => !!h))];
  const perNetwork = networks.length ? await db.signupEvent.groupBy({ by: ["ipHash"], where: { ipHash: { in: networks }, createdAt: { gte: daysAgo(7) } }, _count: { _all: true } }) : [];
  const networkCount = new Map(perNetwork.map((n) => [n.ipHash, n._count._all]));
  const mode = approvalMode();
  const cfg = getConfig();
  const Row = ({ a }: { a: (typeof accounts)[number] }) => {
    const e = eventFor.get(a.id);
    const reasons = Array.isArray(e?.reasons) ? (e.reasons as string[]) : [];
    const sameNetwork = e?.ipHash ? (networkCount.get(e.ipHash) ?? 1) - 1 : 0;
    return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <span className="min-w-0 break-words">
        <span className="font-semibold"><EmailText email={a.email} /></span>
        <span className="block text-sm text-ink-muted">signed up {times.moment(a.createdAt)}</span>
        {reasons.length > 0 && <span className="block text-sm text-ink">Held because: {reasons.join("; ")}</span>}
        {sameNetwork > 0 && (
          <span className="block text-sm text-ink-muted">
            {sameNetwork} other account{sameNetwork === 1 ? "" : "s"} from the same network this week
          </span>
        )}
      </span>
      <form action={decideAccountAction} className="flex flex-wrap gap-2">
        <input type="hidden" name="userId" value={a.id} />
        <button name="decision" value="approve" className="ss-btn ss-btn--secondary ss-btn--sm" data-testid={`approve-${a.email}`}>
          Approve
        </button>
        {a.approval === "pending" && (
          <button name="decision" value="decline" className="ss-btn ss-btn--danger ss-btn--sm">
            Decline
          </button>
        )}
      </form>
    </li>
    );
  };
  return (
    <div className="space-y-6">
      <BackToAdmin />
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="heading">New accounts</h1>
        <Link href="/admin/users" className="ss-link body-s inline-flex min-h-11 items-center">
          All customers
        </Link>
      </div>
      {mode === "off" && (
        <p className="ss-note ss-note--warn">
          Approval is off, so new accounts are approved straight away. Only ones whose bot check couldn&apos;t run wait here. To review the risky ones too, set <code className="break-all">NEW_ACCOUNT_APPROVAL</code> to auto.
        </p>
      )}
      {mode === "auto" && (
        <p className="ss-note">
          Automatic approval is on: up to {cfg.SIGNUP_AUTO_APPROVE_PER_DAY} new accounts a day are approved straight away. Accounts that look risky, or come after that, wait here.
        </p>
      )}
      {mode === "all" && (
        <p className="ss-note">
          Every new account waits here for you. To approve most automatically, set <code className="break-all">NEW_ACCOUNT_APPROVAL</code> to auto.
        </p>
      )}
      {sp.done && <p className="ss-note ss-note--success" role="status">Done. Approved accounts get their welcome credits and an email.</p>}
      {sp.error && (
        <p className="ss-note ss-note--error" role="alert">
          {sp.error}
        </p>
      )}
      <section>
        <h2 className="title">Waiting ({waiting.length})</h2>
        {waiting.length ? <ul className={LIST}>{waiting.map((a) => <Row key={a.id} a={a} />)}</ul> : <p className="mt-2 text-ink-muted">No one is waiting.</p>}
      </section>
      {declined.length > 0 && (
        <section>
          <h2 className="title">Declined</h2>
          <ul className={LIST}>{declined.map((a) => <Row key={a.id} a={a} />)}</ul>
        </section>
      )}
    </div>
  );
}
