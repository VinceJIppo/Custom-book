import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { isAdminEmail } from "@/lib/admin";
import { db } from "@/lib/db";
import { getConfig } from "@/lib/config";
import { approvalMode } from "@/lib/accounts/approval";
import { freeReservedUsd, serverDay, startOfToday } from "@/lib/cost/siteBudget";
import { BackToAdmin } from "@/app/admin/BackToAdmin";
import { CalendarDate } from "@/components/CalendarDate";
import { EmailText } from "@/components/EmailText";
import { isSamplesEmail } from "@/lib/samples/account";

export const dynamic = "force-dynamic";

const LIST = "mt-3 divide-y divide-line overflow-hidden rounded-[var(--radius-md)] border border-line bg-paper-raised";
const money = (n: number) => `$${n.toFixed(2)}`;
const DECISIONS: Record<string, string> = { auto: "approved automatically", approved: "approved (approval off or an admin)", pending: "held for review", rejected: "declined before" };

/** AI spend across the site: today against the budget for free accounts, the last week, sign-ups and top spenders. */
export default async function AdminSpend() {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const cfg = getConfig();
  const today = startOfToday();
  const weekStart = new Date(today);
  weekStart.setDate(weekStart.getDate() - 6);
  // The 7 days by the server's clock, as startOfToday counts them (a day is 23 or 25 hours across a clock change).
  const starts = Array.from({ length: 7 }, (_, i) => {
    const start = new Date(weekStart);
    start.setDate(start.getDate() + i);
    return start;
  });
  // At most 5 queries at once, the website's whole pool (lib/db.ts DEFAULT_POOL_SIZE), so visitors'
  // pages never wait behind this one: freeReservedUsd runs up to 3 together, the others one each.
  // The week's spend is one query: today's totals, each day and today's top spenders all come from it.
  const [reserved, spend, signups] = await Promise.all([
    freeReservedUsd(),
    db.spendLog.findMany({ where: { createdAt: { gte: weekStart } }, select: { createdAt: true, payer: true, admin: true, costUsd: true, userId: true } }),
    db.signupEvent.groupBy({ by: ["decision"], where: { createdAt: { gte: today } }, _count: { _all: true } }),
  ]);
  const totals = (rows: typeof spend) => {
    const sum = (pick: (r: (typeof rows)[number]) => boolean) => rows.filter(pick).reduce((s, r) => s + r.costUsd, 0);
    return { free: sum((r) => !r.payer && !r.admin), paid: sum((r) => r.payer && !r.admin), admin: sum((r) => r.admin) };
  };
  const todays = spend.filter((r) => r.createdAt >= today);
  // As siteSpendToday (lib/cost/siteBudget.ts) counts it.
  const now = { ...totals(todays), total: todays.reduce((s, r) => s + r.costUsd, 0) };
  const byUser = new Map<string | null, number>();
  for (const r of todays) byUser.set(r.userId, (byUser.get(r.userId) ?? 0) + r.costUsd);
  const top = [...byUser].map(([userId, usd]) => ({ userId, usd })).sort((a, b) => b.usd - a.usd).slice(0, 10);
  const [waiting, people] = await Promise.all([
    db.user.count({ where: { approval: "pending", deletedAt: null } }),
    db.user.findMany({ where: { id: { in: top.map((t) => t.userId).filter((id): id is string => !!id) } }, select: { id: true, email: true, deletedAt: true, approval: true } }),
  ]);
  const who = new Map(people.map((p) => [p.id, p]));
  const days = starts
    .map((start, i) => {
      const end = starts[i + 1] ?? null;
      return { start, ...totals(spend.filter((r) => r.createdAt >= start && (!end || r.createdAt < end))) };
    })
    .reverse();
  const committed = now.free + reserved;
  const budgetUsed = cfg.FREE_DAILY_BUDGET_USD > 0 ? Math.min(100, Math.round((committed / cfg.FREE_DAILY_BUDGET_USD) * 100)) : 100;

  return (
    <div className="space-y-8">
      <BackToAdmin />
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="heading">AI spend</h1>
        <span className="flex flex-wrap gap-x-4 gap-y-2">
          <Link href="/admin/users?sort=spend" className="ss-link body-s inline-flex min-h-11 items-center">
            Top spenders and Block
          </Link>
          <Link href="/admin/accounts" className="ss-link body-s inline-flex min-h-11 items-center">
            New accounts ({waiting} waiting)
          </Link>
        </span>
      </div>

      <section className="ss-card space-y-2" data-testid="spend-today">
        <h2 className="title">Today</h2>
        <p className="text-2xl tabular-nums">{money(now.total)}</p>
        <p className="text-ink-muted">
          {money(now.free)} by accounts that haven&apos;t paid, plus {money(reserved)} set aside for their work under way ({budgetUsed}% of their daily budget of {money(cfg.FREE_DAILY_BUDGET_USD)}),{" "}
          {money(now.paid)} by paying customers{now.admin > 0 ? `, and ${money(now.admin)} by admins' own use` : ""}.
          {cfg.SITE_DAILY_ALERT_USD > 0 && ` You get an email when the day passes ${money(cfg.SITE_DAILY_ALERT_USD)}.`}
        </p>
        {committed >= cfg.FREE_DAILY_BUDGET_USD && (
          <p className="ss-note ss-note--warn" role="status">
            The free budget is used up: new free work waits until tomorrow{approvalMode() === "auto" ? ", and new sign-ups wait for review" : ""}.
          </p>
        )}
        <p className="body-s text-ink-muted">Days run from midnight server time (UTC). Costs are what the app recorded; check the Anthropic and Google billing pages for the bill itself.</p>
      </section>

      <section>
        <h2 className="title">The last 7 days</h2>
        <ul className={LIST}>
          {days.map((d) => (
            <li key={d.start.toISOString()} className="flex flex-wrap justify-between gap-2 px-4 py-2 tabular-nums">
              {/* Each row is a day of the server's clock (UTC on the hosting servers), labelled by that same clock: the same label for every admin. */}
              <CalendarDate day={serverDay(d.start)} style="weekday" />
              <span className="text-ink-muted">
                free {money(d.free)} · paying {money(d.paid)}
                {d.admin > 0 ? ` · admins ${money(d.admin)}` : ""} · <span className="text-ink">{money(d.free + d.paid + d.admin)}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2 className="title">New accounts today</h2>
        {signups.length ? (
          <ul className={LIST}>
            {signups.map((s) => (
              <li key={s.decision} className="px-4 py-2">
                {s._count._all} {DECISIONS[s.decision] ?? s.decision}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-ink-muted">None yet today.</p>
        )}
      </section>

      <section>
        <h2 className="title">Top spenders today</h2>
        {top.length ? (
          <ul className={LIST} data-testid="top-spenders">
            {top.map((t) => {
              const p = t.userId ? who.get(t.userId) : undefined;
              return (
                <li key={t.userId ?? "none"} className="flex flex-wrap justify-between gap-2 px-4 py-2">
                  <span className="min-w-0 break-words">
                    {p ? p.deletedAt ? "A deleted account" : isSamplesEmail(p.email) ? "Sample books" : <EmailText email={p.email} /> : "No account"}
                    {p?.approval === "rejected" && <span className="text-ink-muted"> (blocked)</span>}
                  </span>
                  <span className="tabular-nums">{money(t.usd)}</span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-2 text-ink-muted">No AI spend yet today.</p>
        )}
      </section>
    </div>
  );
}
