import Link from "next/link";
import { notFound } from "next/navigation";
import { BackToAdmin } from "@/app/admin/BackToAdmin";
import { ConfirmButton } from "@/components/ConfirmButton";
import { Disclosure } from "@/components/Disclosure";
import { EmailText } from "@/components/EmailText";
import { isAdminEmail } from "@/lib/admin";
import { ABOUT_LABELS, aboutOf, FEEDBACK_ABOUT, FEEDBACK_STATUSES, gist, isAbout, isStatus, STATUS_LABELS, whereOf, type FeedbackAbout, type FeedbackStatus } from "@/lib/feedback/rules";
import { feedbackBoard, peopleWho } from "@/lib/feedback/service";
import { listTesters } from "@/lib/feedback/testers";
import { requireOnboardedUser } from "@/lib/session";
import { viewerTimes } from "@/lib/time";
import { stopTestingAction, addTesterAction } from "./actions";
import { AddForm } from "./AddForm";
import { KindPill, shotsOf, Who } from "./Said";

export const dynamic = "force-dynamic";
export const metadata = { title: "Feedback | StoryStar" };

const LIST = "mt-3 divide-y divide-line overflow-hidden rounded-[var(--radius-md)] border border-line bg-paper-raised";
const NOTHING: Record<FeedbackStatus | "all", string> = {
  new: "Nothing new. What your testers send shows up here.",
  planned: "Nothing planned yet. Open something under New and choose Planned.",
  fixed: "Nothing marked as fixed yet.",
  not_now: "Nothing set aside.",
  all: "Nothing yet. What your testers send shows up here.",
};

/** What testers told us, each thing once, and who is testing. */
export default async function AdminFeedback({ searchParams }: { searchParams: Promise<{ status?: string; about?: string; tester?: string; testerError?: string; deleted?: string }> }) {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const sp = await searchParams;
  const status = isStatus(sp.status) ? sp.status : sp.status === "all" ? "all" : "new";
  const about = isAbout(sp.about) ? sp.about : undefined;
  const [{ rows, counts, total }, testers, times] = await Promise.all([feedbackBoard(status, about), listTesters(), viewerTimes()]);
  const listAt = (s: FeedbackStatus | "all", a: FeedbackAbout | undefined) => {
    const q = new URLSearchParams({ ...(s === "new" ? {} : { status: s }), ...(a ? { about: a } : {}) }).toString();
    return `/admin/feedback${q ? `?${q}` : ""}`;
  };
  const tabs: Array<[FeedbackStatus | "all", string]> = [...FEEDBACK_STATUSES.map((s) => [s, `${STATUS_LABELS[s]} (${counts[s]})`] as [FeedbackStatus, string]), ["all", "All"]];
  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <BackToAdmin />
      <div>
        <h1 className="heading">Feedback</h1>
        <p className="mt-2 text-ink-muted">What your testers tell you. Each problem is emailed to you too. Whatever most of them raised comes first. When two say the same thing, open one and pick the other under Same as.</p>
      </div>
      {sp.deleted && (
        <p className="ss-note ss-note--success" role="status">
          Deleted, with its screenshots.
        </p>
      )}
      {testers.length === 0 && (
        <p className="ss-note" role="status" data-testid="no-testers">
          Nobody is testing yet, so nobody sees the Send feedback button.{" "}
          <a href="#testers" className="ss-link">
            Add a tester
          </a>
        </p>
      )}

      <section aria-label="What they said">
        <nav className="flex flex-wrap gap-2" aria-label="Filter by status">
          {tabs.map(([key, label]) => (
            <Link
              key={key}
              href={listAt(key, about)}
              aria-current={key === status ? "page" : undefined}
              className={`ss-btn ss-btn--sm ss-btn--secondary ${key === status ? "border-2 border-delft bg-delft-wash" : ""}`}
            >
              {label}
            </Link>
          ))}
        </nav>
        <nav className="mt-2 flex flex-wrap gap-x-4" aria-label="Filter by what it is about">
          {[undefined, ...FEEDBACK_ABOUT].map((a) => (
            <Link key={a ?? "all"} href={listAt(status, a)} aria-current={a === about ? "page" : undefined} className={`inline-flex min-h-11 items-center ${a === about ? "font-semibold text-ink no-underline" : "ss-link"}`}>
              {a ? ABOUT_LABELS[a] : "Everything"}
            </Link>
          ))}
        </nav>
        {total > rows.length && (
          <p className="body-s mt-3 text-ink-muted">
            Showing the newest {rows.length} of {total}.
          </p>
        )}
        {rows.length === 0 ? (
          <p className="mt-4 text-ink-muted" data-testid="feedback-none">
            {about ? `Nothing here about ${ABOUT_LABELS[about].toLowerCase()}.` : NOTHING[status]}
          </p>
        ) : (
          <ul className={LIST} data-testid="feedback-list">
            {rows.map((f) => {
              const people = peopleWho(f);
              const shots = [f, ...f.repeats].reduce((n, r) => n + shotsOf(r), 0);
              return (
                <li key={f.id}>
                  <Link href={`/admin/feedback/${f.id}`} className="block min-w-0 px-4 py-3 no-underline hover:bg-paper-sunk">
                    <span className="flex flex-wrap items-center gap-2">
                      <KindPill kind={f.kind} />
                      <span className="body-s text-ink-muted">{aboutOf(f)}</span>
                      {people > 1 && <span className="font-semibold text-ink">{people} people</span>}
                      {status === "all" && <span className="body-s text-ink-muted">{STATUS_LABELS[f.status as FeedbackStatus] ?? f.status}</span>}
                    </span>
                    <span className="mt-1 block break-words text-ink">{gist(f.message, 160)}</span>
                    <span className="body-s block break-words text-ink-muted">
                      <Who f={f} /> · {times.moment(f.createdAt, "date")}
                      {whereOf(f) && ` · ${whereOf(f)}`}
                      {shots > 0 && ` · ${shots === 1 ? "1 screenshot" : `${shots} screenshots`}`}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="ss-card">
        <Disclosure summary="Add something you were told" summaryClassName="ss-summary" testId="add-feedback-section">
          <AddForm />
        </Disclosure>
      </section>

      <section id="testers" className="ss-card scroll-mt-24 space-y-4" data-testid="testers">
        <div>
          <h2 className="title">Testers</h2>
          <p className="body-s mt-1 text-ink-muted">
            They see a Send feedback button on every page, and four short questions: after reading their story, once its pictures are done, after ordering and once the book arrives. Saving a test coupon makes someone a tester by itself.
          </p>
        </div>
        {sp.tester && (
          <p className="ss-note ss-note--success" role="status">
            {sp.tester === "added" ? "Added. They see the button on the next page they open." : "Stopped. What they told you stays."}
          </p>
        )}
        {testers.length > 0 && (
          <ul className="divide-y divide-line">
            {testers.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
                <span className="min-w-0 break-words">
                  <EmailText email={t.email} />
                  <span className="body-s block text-ink-muted">
                    Since {times.moment(t.testerAt!, "date")} · {t._count.feedback === 0 ? "nothing sent yet" : t._count.feedback === 1 ? "1 comment" : `${t._count.feedback} comments`}
                  </span>
                </span>
                <form action={stopTestingAction}>
                  <input type="hidden" name="userId" value={t.id} />
                  <ConfirmButton confirmText={`Stop ${t.email} testing? They no longer see the button or the questions. What they told you stays.`} className="ss-btn ss-btn--secondary ss-btn--sm" aria-label={`Stop ${t.email} testing`}>
                    Stop testing
                  </ConfirmButton>
                </form>
              </li>
            ))}
          </ul>
        )}
        <form action={addTesterAction} className="space-y-2">
          <label className="label block" htmlFor="tester-email">
            Add a tester
          </label>
          <div className="flex flex-wrap gap-3">
            <input
              id="tester-email"
              name="email"
              type="email"
              required
              maxLength={254}
              autoComplete="off"
              placeholder="The email they sign in with"
              aria-describedby={sp.testerError ? "tester-problem" : undefined}
              className="ss-input min-w-0 flex-[1_1_240px]"
            />
            <button className="ss-btn ss-btn--secondary">Add tester</button>
          </div>
          {sp.testerError && (
            <p id="tester-problem" className="body-s text-persimmon" role="alert">
              {sp.testerError.slice(0, 200)}
            </p>
          )}
        </form>
      </section>
    </div>
  );
}
