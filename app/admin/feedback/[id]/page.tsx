/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/BackLink";
import { ConfirmButton } from "@/components/ConfirmButton";
import { Disclosure } from "@/components/Disclosure";
import { isAdminEmail } from "@/lib/admin";
import { making } from "@/lib/feedback/making";
import { pictureOf, type FeedbackRecordData } from "@/lib/feedback/record";
import { waitingToHear } from "@/lib/feedback/notify";
import { ABOUT_LABELS, aboutOf, FEEDBACK_ABOUT, FEEDBACK_KINDS, gist, KIND_LABELS, NOTE_MAX, pageLabel, pageName, sourceLabel, STATUS_LABELS, type FeedbackStatus, type TrailStep } from "@/lib/feedback/rules";
import { booksToPick, couldBeSame, getFeedback, peopleWho, recordsOf, screenshotUrls } from "@/lib/feedback/service";
import { requireOnboardedUser } from "@/lib/session";
import { viewerTimes } from "@/lib/time";
import { deleteFeedbackAction, sortFeedbackAction } from "../actions";
import { Facts } from "../Facts";
import { RecordPicture } from "../RecordPicture";
import { SaveButton } from "../SaveButton";
import { KindPill, Who } from "../Said";
import { StatusField } from "../StatusField";

export const dynamic = "force-dynamic";
export const metadata = { title: "Feedback | StoryStar" };

/** What it was about as they saw it: the page they meant with its picture, or the cover or drawing, and the way to all of it. */
async function seen({ id, href, data, storyPage, at }: { id: string; href: string; data: FeedbackRecordData; storyPage: number | null; at: React.ReactNode }) {
  const book = data.kind === "book" ? making(data, String) : null;
  const page = book?.pages.find((p) => p.number === (storyPage ?? 0));
  const last = data.kind === "person" ? data.drawings.at(-1) : undefined;
  const key = page ? page.picture : (last?.pictures[last.chosen ?? 0] ?? null);
  const name = book ? book.title : data.kind === "person" ? data.person.nickname || data.person.name : "";
  return (
    <section key={id} className="ss-card space-y-4" data-testid="feedback-record">
      <div>
        <h2 className="title break-words">{name}</h2>
        <p className="body-s text-ink-muted">
          As it was on {at}
          {data.kind === "book" && data.picked && ", when it was picked here"}
          {data.kind === "book" && data.sample && ". One of our sample books"}
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
        <RecordPicture url={await pictureOf(key)} alt={page ? `The picture: ${page.label}` : `The drawing of ${name}`} />
        <div className="min-w-0 space-y-3">
          {page && storyPage !== null && (
            <div>
              <p className="body-s text-ink-muted">{pageLabel(storyPage)}</p>
              <p className="story whitespace-pre-line break-words">{page.words}</p>
            </div>
          )}
          {page && storyPage === null && <p className="break-words">{book?.plan.find(([n]) => n === "In one line")?.[1]}</p>}
          <Link href={`${href}${page && storyPage !== null ? `#page-${storyPage}` : ""}`} className="ss-btn ss-btn--secondary ss-btn--sm h-auto min-h-11 py-2" data-testid="see-made">
            See how it was made
          </Link>
        </div>
      </div>
    </section>
  );
}

/** One piece of feedback: all of it, what it was about, who else said the same, and what is done with it. */
export default async function AdminFeedbackItem({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string; added?: string; error?: string; told?: string; missed?: string; elsewhere?: string }> }) {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const f = await getFeedback((await params).id);
  if (!f) notFound();
  const [sp, shots, others, times, records, books] = await Promise.all([searchParams, screenshotUrls(f), couldBeSame(f.id), viewerTimes(), recordsOf(f.id), booksToPick(f)]);
  const copies = await Promise.all(records.map((r) => seen({ id: r.id, href: `/admin/feedback/${f.id}/made/${r.id}`, data: r.data as unknown as FeedbackRecordData, storyPage: f.storyPage, at: times.moment(r.createdAt) })));
  const people = peopleWho(f);
  const waiting = f.sameAsId ? [] : waitingToHear(f);
  const told = Number(sp.told) || 0;
  const trail = (f.trail as unknown as TrailStep[]) ?? [];
  const facts: Array<[string, React.ReactNode]> = [
    ["About", aboutOf(f)],
    ["How", sourceLabel(f.source)],
    ...(f.path ? [["Page", pageName(f.path)] as [string, string]] : []),
    ...(f.book ? [["Book", f.book.title || "Not named yet"] as [string, string]] : []),
    ...(f.order
      ? [
          [
            "Order",
            <Link key="order" href={`/orders/${f.order.id}`} className="ss-link">
              {f.order.bookTitle || "Book"} · {f.order.id.slice(-8).toUpperCase()}
            </Link>,
          ] as [string, React.ReactNode],
        ]
      : []),
    ...(f.device ? [["Using", f.device] as [string, string]] : []),
    ...(f.appVersion ? [["Site version", f.appVersion] as [string, string]] : []),
    ...(f.fixedToldAt ? [["Told it's fixed", times.moment(f.fixedToldAt)] as [string, React.ReactNode], ...(f.fixedNote ? [["You added", f.fixedNote] as [string, string]] : [])] : []),
  ];
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <BackLink href={f.status === "new" ? "/admin/feedback" : `/admin/feedback?status=${f.status}`}>All feedback</BackLink>
      <div>
        <h1 className="heading">{KIND_LABELS[f.kind as keyof typeof KIND_LABELS] ?? "Feedback"}</h1>
        <p className="body-s mt-1 break-words text-ink-muted">
          <Who f={f} /> · {times.moment(f.createdAt)}
        </p>
      </div>
      {(sp.saved || sp.added || told > 0) && (
        <p className="ss-note ss-note--success" role="status">
          {sp.added === "lost" ? "Added, but a screenshot couldn't be kept." : sp.added ? "Added." : sp.saved ? "Saved." : ""}
          {told > 0 && ` We emailed ${told === 1 ? "one person" : `${told} people`} that it's fixed.`}
        </p>
      )}
      {sp.missed && (
        <p className="ss-note ss-note--error" role="alert">
          The email that it&apos;s fixed didn&apos;t go to everyone. Tick the box by Status and save to try again.
        </p>
      )}
      {sp.error && (
        <p className="ss-note ss-note--error" role="alert">
          {sp.error.slice(0, 200)}
        </p>
      )}
      {f.sameAsId && (
        <p className="ss-note" data-testid="counted-with">
          This is counted with{" "}
          <Link href={`/admin/feedback/${f.sameAsId}`} className="ss-link">
            another one that says the same
          </Link>
          , and has its status.
          {sp.elsewhere && " Nobody was emailed. Once that one is fixed, you can tell everyone from its page."}
        </p>
      )}

      <section className="ss-card space-y-4" data-testid="feedback-item">
        <p className="whitespace-pre-wrap break-words">{f.message}</p>
        {shots.length > 0 && (
          <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-3" data-testid="feedback-shots">
            {shots.map((u, i) => (
              <li key={u}>
                <a href={u} target="_blank" rel="noreferrer">
                  <img src={u} alt={`Screenshot ${i + 1}, opens full size`} className="max-h-96 w-full rounded-[var(--radius-sm)] bg-paper-sunk object-contain" />
                </a>
              </li>
            ))}
          </ul>
        )}
        <Facts rows={facts} />
        {trail.length > 0 && (
          <Disclosure summary="What they did just before" summaryClassName="ss-summary" testId="feedback-trail">
            <ol className="body-s m-0 mt-3 list-none space-y-1 p-0">
              {trail.map((s, i) => (
                <li key={i} className="break-words">
                  {times.moment(new Date(s.at))}: {s.error ? <strong>Error: {s.error}</strong> : `${pageName(s.path ?? "")}${pageName(s.path ?? "") === s.path ? "" : ` (${s.path})`}`}
                </li>
              ))}
            </ol>
          </Disclosure>
        )}
      </section>

      {copies}

      {f.repeats.length > 0 && (
        <section className="ss-card" data-testid="feedback-repeats">
          <h2 className="title">Said {f.repeats.length + 1} times by {people === 1 ? "one person" : `${people} people`}</h2>
          <ul className="mt-2 divide-y divide-line">
            {f.repeats.map((r) => (
              <li key={r.id}>
                <Link href={`/admin/feedback/${r.id}`} className="block min-w-0 py-3 no-underline">
                  <KindPill kind={r.kind} />
                  <span className="mt-1 block break-words text-ink">{gist(r.message, 160)}</span>
                  <span className="body-s block break-words text-ink-muted">
                    <Who f={r} /> · {times.moment(r.createdAt, "date")}
                    {r.fixedToldAt && ` · told it's fixed ${times.moment(r.fixedToldAt, "date")}`}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="ss-card">
        <h2 className="title mb-4">What to do with it</h2>
        {/* A fresh form each time it is saved: React puts the choices back as they were first drawn. */}
        <form key={String(f.updatedAt)} action={sortFeedbackAction} className="space-y-5" data-testid="sort-feedback">
          <input type="hidden" name="id" value={f.id} />
          {!f.sameAsId && (
            <StatusField
              status={f.status as FeedbackStatus}
              people={waiting.map((w) => w.email)}
              wroteDown={waiting.some((w) => w.said.source === "admin")}
              tick={f.status !== "fixed" && f.kind !== "loved"}
              note={waiting.map((w) => w.said.fixedNote).find(Boolean) ?? ""}
            />
          )}
          <div className="grid gap-5 sm:grid-cols-2">
            <label className="block min-w-0">
              <span className="label">What is it?</span>
              <select name="kind" defaultValue={f.kind} className="ss-input mt-1">
                {FEEDBACK_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABELS[k]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block min-w-0">
              <span className="label">What is it about?</span>
              <select name="about" defaultValue={f.about} className="ss-input mt-1">
                {FEEDBACK_ABOUT.map((a) => (
                  <option key={a} value={a}>
                    {ABOUT_LABELS[a]}
                  </option>
                ))}
              </select>
            </label>
            {books.length > 0 && (
              <label className="block min-w-0">
                <span className="label">Which book?</span>
                <select name="bookId" defaultValue={f.bookId ?? ""} className="ss-input mt-1" aria-describedby="book-hint" data-testid="give-book">
                  <option value="">Not about one book</option>
                  {books.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.title || "Not named yet"}
                    </option>
                  ))}
                </select>
                <span id="book-hint" className="body-s mt-1 block text-ink-muted">
                  {f.bookId ? "Pick another, and a copy of that one is kept here instead." : "Pick one to keep a copy of it here and see how it was made."}
                </span>
              </label>
            )}
          </div>
          {others.length > 0 && (
            <label className="block min-w-0">
              <span className="label">Same as</span>
              <select name="sameAsId" defaultValue={f.sameAsId ?? ""} className="ss-input mt-1" aria-describedby="same-hint">
                <option value="">Nothing else. It stands on its own</option>
                {others.map((o) => (
                  <option key={o.id} value={o.id}>
                    {gist(o.message, 70)} ({STATUS_LABELS[o.status as FeedbackStatus] ?? o.status})
                  </option>
                ))}
              </select>
              <span id="same-hint" className="body-s mt-1 block text-ink-muted">
                Pick one that says the same thing. They are then listed once, with how many people raised it.
              </span>
            </label>
          )}
          <label className="block min-w-0">
            <span className="label">
              Private note <span className="font-normal text-ink-muted">(only admins see it)</span>
            </span>
            <textarea name="adminNote" defaultValue={f.adminNote} maxLength={NOTE_MAX} rows={3} className="ss-input mt-1" />
          </label>
          <SaveButton />
        </form>
      </section>

      <form action={deleteFeedbackAction}>
        <input type="hidden" name="id" value={f.id} />
        <ConfirmButton confirmText="Delete this feedback and its screenshots for good?" className="ss-btn ss-btn--danger ss-btn--sm" data-testid="delete-feedback">
          Delete feedback
        </ConfirmButton>
      </form>
    </div>
  );
}
