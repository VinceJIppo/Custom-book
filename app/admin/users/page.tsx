import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { db } from "@/lib/db";
import { isAdminEmail } from "@/lib/admin";
import { paidCountsFor } from "@/lib/payments/payer";
import { randomUUID } from "node:crypto";
import { creditsEnabled } from "@/lib/credits";
import { addCreditsAction, resetDailyLimitAction } from "./actions";
import { decideAccountAction } from "../accounts/actions";
import { ConfirmButton } from "@/components/ConfirmButton";
import { EmailText } from "@/components/EmailText";
import { startOfToday } from "@/lib/cost/siteBudget";
import { getConfig } from "@/lib/config";
import { BackToAdmin } from "@/app/admin/BackToAdmin";
import { viewerTimes } from "@/lib/time";

export const dynamic = "force-dynamic";

/** Customers: what they've paid and spent, and credits you can add (gifts, apologies). */
export default async function AdminUsers({ searchParams }: { searchParams: Promise<{ credited?: string; error?: string; blocked?: string; done?: string; sort?: string; reset?: string }> }) {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const sp = await searchParams;
  // AI spend per account, from the spend log: today's top spenders can be listed first.
  const today = await db.spendLog.groupBy({ by: ["userId"], where: { createdAt: { gte: startOfToday() } }, _sum: { costUsd: true }, orderBy: { _sum: { costUsd: "desc" } }, take: 200 });
  const spentToday = new Map(today.map((r) => [r.userId, r._sum.costUsd ?? 0]));
  const bySpend = sp.sort === "spend";
  const topIds = today.map((r) => r.userId).filter((id): id is string => !!id);
  const users = bySpend
    ? (await db.user.findMany({ where: { id: { in: topIds }, deletedAt: null } })).sort((x, y) => (spentToday.get(y.id) ?? 0) - (spentToday.get(x.id) ?? 0))
    : await db.user.findMany({ where: { deletedAt: null }, orderBy: { createdAt: "desc" }, take: 200 });
  const ids = users.map((u) => u.id);
  // Accounts whose daily limits an admin reset today: what still counts toward the limit is what they spent since the reset.
  const midnight = startOfToday();
  const cap = getConfig().DAILY_COST_CAP_USD;
  const resets = users.flatMap((u) => (u.dailyLimitFrom && u.dailyLimitFrom > midnight ? [{ userId: u.id, from: u.dailyLimitFrom }] : []));
  const credits = creditsEnabled();
  const times = await viewerTimes();
  // A few grouped queries for every account listed (never a query or more per account, which for 200
  // accounts would hold up every visitor's page behind them).
  const [total, paid, sinceReset, lots] = await Promise.all([
    // All-time spend only for the accounts shown (the whole log grows forever).
    db.spendLog.groupBy({ by: ["userId"], where: { userId: { in: ids } }, _sum: { costUsd: true } }),
    paidCountsFor(ids),
    resets.length ? db.spendLog.groupBy({ by: ["userId"], where: { OR: resets.map((r) => ({ userId: r.userId, createdAt: { gte: r.from } })) }, _sum: { costUsd: true } }) : Promise.resolve([]),
    // Current balances, read directly (looking doesn't change anything).
    credits ? db.creditLot.groupBy({ by: ["userId"], where: { userId: { in: ids }, expiresAt: { gt: new Date() } }, _sum: { remainingUsd: true } }) : Promise.resolve([]),
  ]);
  const spentTotal = new Map(total.map((r) => [r.userId, r._sum.costUsd ?? 0]));
  const spentSinceReset = new Map(sinceReset.map((r) => [r.userId, r._sum.costUsd ?? 0]));
  const resetAt = new Map(resets.map((r) => [r.userId, r.from]));
  const rows = users.map((u) => {
    const from = resetAt.get(u.id);
    return {
      u,
      paid: paid.get(u.id) ?? { payer: false, orders: 0 },
      reset: from ? { at: times.moment(from, "time"), usd: spentSinceReset.get(u.id) ?? 0 } : null,
    };
  });
  const balance = new Map(lots.map((l) => [l.userId, l._sum.remainingUsd ?? 0]));
  return (
    <div className="space-y-6">
      <BackToAdmin />
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="heading">Customers</h1>
        <span className="flex flex-wrap gap-x-4 gap-y-2">
          <Link href="/admin/accounts" className="ss-link body-s inline-flex min-h-11 items-center">
            New accounts to approve
          </Link>
          <Link href="/admin/orders" className="ss-link body-s inline-flex min-h-11 items-center">
            All orders
          </Link>
          <Link href="/admin/spend" className="ss-link body-s inline-flex min-h-11 items-center">
            AI spend
          </Link>
          <Link href="/admin/health" className="ss-link body-s inline-flex min-h-11 items-center">
            Site health
          </Link>
          <Link href={bySpend ? "/admin/users" : "/admin/users?sort=spend"} className="ss-link body-s inline-flex min-h-11 items-center">
            {bySpend ? "Newest first" : "Top spenders today"}
          </Link>
        </span>
      </div>
      {sp.credited && (
        <p className="ss-note ss-note--success" role="status">
          Added {sp.credited}.
        </p>
      )}
      {sp.error && <p className="ss-note ss-note--warn" role="alert">{sp.error === "amount" ? "Enter an amount from $0.01 to $500." : "That customer wasn't found."}</p>}
      {sp.blocked && (
        <p className="ss-note ss-note--success" role="status">
          Blocked. The account is signed out, its waiting work is stopped, and it can&apos;t start anything new.
        </p>
      )}
      {sp.reset && (
        <p className="ss-note ss-note--success" role="status">
          Reset today&apos;s limit for {sp.reset}. Their AI spend and books started now count from zero for the rest of the day (UTC). Nothing was deleted.
        </p>
      )}
      {sp.done && (
        <p className="ss-note ss-note--success" role="status">
          Unblocked.
        </p>
      )}
      <p className="body-s text-ink-muted sm:hidden">Scroll the table sideways to see every column.</p>
      <div className="overflow-x-auto rounded-[var(--radius-md)] border border-line bg-paper-raised">
        <table className="w-full min-w-[36rem] text-left text-sm" data-testid="admin-users">
          <thead className="bg-paper-sunk">
            <tr>
              <th className="p-3">Customer</th>
              <th className="p-3">Paid</th>
              {credits && <th className="p-3">Credits</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ u, paid, reset }) => (
              <tr key={u.id} className="border-t border-line align-top">
                <td className="p-3">
                  <EmailText email={u.email} />
                  <div className="text-ink-muted">joined {times.moment(u.createdAt, "date")}</div>
                  <div className="text-ink-muted tabular-nums" data-testid={`spend-${u.email}`}>
                    AI spend ${(spentToday.get(u.id) ?? 0).toFixed(2)} today, ${(spentTotal.get(u.id) ?? 0).toFixed(2)} in all
                  </div>
                  {reset && (
                    <div className="text-ink-muted tabular-nums" data-testid={`limit-reset-${u.email}`}>
                      Daily limit reset at {reset.at}: ${reset.usd.toFixed(2)} of ${cap.toFixed(2)} used since
                    </div>
                  )}
                  {/* Anyone who spent today can have it reset: admins too, who are still held to the daily book
                      limit and, on purpose, to the spend limit for redrawing a whole book. */}
                  {(spentToday.get(u.id) ?? 0) > 0 && (
                    <form action={resetDailyLimitAction} className="mt-2">
                      <input type="hidden" name="userId" value={u.id} />
                      <ConfirmButton
                        confirmText={`Reset today's limit for ${u.email}? Their AI spend and books started today count from zero again. Nothing is deleted and their credits don't change.`}
                        className="ss-btn ss-btn--secondary ss-btn--sm"
                        data-testid={`reset-limit-${u.email}`}
                      >
                        Reset today&apos;s limit
                      </ConfirmButton>
                    </form>
                  )}
                  {!isAdminEmail(u.email) && (
                    <form action={decideAccountAction} className="mt-2">
                      <input type="hidden" name="userId" value={u.id} />
                      <input type="hidden" name="back" value="users" />
                      {u.approval === "rejected" ? (
                        <>
                          <span className="mr-2 font-semibold text-ink">Blocked</span>
                          <button name="decision" value="unblock" className="ss-btn ss-btn--secondary ss-btn--sm">
                            Unblock
                          </button>
                        </>
                      ) : (
                        <ConfirmButton name="decision" value="block" confirmText={`Block ${u.email}? They are signed out, and anything still being made stops.`} className="ss-btn ss-btn--danger ss-btn--sm" data-testid={`block-${u.email}`}>
                          Block
                        </ConfirmButton>
                      )}
                    </form>
                  )}
                </td>
                <td className="p-3">
                  {isAdminEmail(u.email) ? "Admin" : paid.payer ? "Paying customer" : "Not yet"}
                  <div className="text-ink-muted">{paid.orders} printed order(s)</div>
                </td>
                {credits && (
                  <td className="p-3">
                    <div className="font-semibold tabular-nums" data-testid={`balance-${u.email}`}>${(balance.get(u.id) ?? 0).toFixed(2)}</div>
                    <form action={addCreditsAction} className="mt-1 flex flex-wrap items-end gap-2">
                      <input type="hidden" name="userId" value={u.id} />
                      <input type="hidden" name="key" value={randomUUID()} />
                      <label className="text-sm font-semibold">
                        Add $
                        <input name="amount" type="number" min={0.01} max={500} step={0.01} required className="ss-input mt-1 w-24 px-3 font-normal" />
                      </label>
                      <label className="text-sm font-semibold">
                        Note
                        <input name="note" maxLength={120} placeholder="Gift" className="ss-input mt-1 w-32 px-3 font-normal" />
                      </label>
                      <button className="ss-btn ss-btn--secondary ss-btn--sm" data-testid={`add-credits-${u.email}`}>
                        Add
                      </button>
                    </form>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
