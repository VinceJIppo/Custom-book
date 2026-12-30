import { notFound } from "next/navigation";
import { BackLink } from "@/components/BackLink";
import { Disclosure } from "@/components/Disclosure";
import { isAdminEmail } from "@/lib/admin";
import { db } from "@/lib/db";
import { asText, copyNote, drawingFacts, making, type MadePage } from "@/lib/feedback/making";
import { pictureOf, type BookRecord, type FeedbackRecordData, type PersonRecord } from "@/lib/feedback/record";
import { ABOUT_LABELS, KIND_LABELS, pageLabel, type FeedbackAbout, type FeedbackKind } from "@/lib/feedback/rules";
import { requireOnboardedUser } from "@/lib/session";
import { viewerTimes } from "@/lib/time";
import { formatMomentFor } from "@/lib/time/format";
import { CopyText } from "../../../CopyText";
import { Facts } from "../../../Facts";
import { RecordPicture } from "../../../RecordPicture";

export const dynamic = "force-dynamic";
export const metadata = { title: "How it was made | StoryStar" };

type When = (iso: string) => string;
const Lines = ({ lines }: { lines: string[] }) => (
  <ul className="m-0 list-disc space-y-1 pl-5">
    {lines.map((l, i) => (
      <li key={i} className="break-words">
        {l}
      </li>
    ))}
  </ul>
);

function PageCard({ page, url, earlier, meant }: { page: MadePage; url: string | null; earlier: Array<string | null>; meant: boolean }) {
  return (
    <li id={`page-${page.number}`} className="ss-card scroll-mt-24 space-y-3" data-testid={`made-page-${page.number}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="title">{page.label}</h3>
        {meant && <span className="ss-pill ss-pill--attention">They meant this one</span>}
      </div>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
        <RecordPicture url={url} alt={`The picture: ${page.label}`} />
        <div className="min-w-0 space-y-3">
          <p className="story m-0 whitespace-pre-line break-words">{page.words}</p>
          {page.firstWords && (
            <div>
              <p className="body-s m-0 text-ink-muted">First written as</p>
              <p className="m-0 whitespace-pre-line break-words">{page.firstWords}</p>
            </div>
          )}
          {page.issues.length > 0 && (
            <div>
              <p className="body-s m-0 text-ink-muted">Picture check</p>
              <Lines lines={page.issues} />
            </div>
          )}
        </div>
      </div>
      {(page.plan.length > 0 || page.history.length > 0) && (
        <Disclosure summary="How this page was made" summaryClassName="ss-summary" defaultOpen={meant}>
          <div className="mt-3 space-y-4">
            <Facts rows={page.plan} />
            {page.history.length > 0 && <Lines lines={page.history} />}
            {earlier.length > 0 && (
              <div>
                <p className="body-s m-0 text-ink-muted">Pictures it had before</p>
                <ul className="m-0 mt-2 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-4">
                  {earlier.map((u, i) => (
                    <li key={i} className="min-w-0">
                      <RecordPicture url={u} alt={`An earlier picture: ${page.label}`} />
                      <span className="body-s mt-1 block break-words">{page.earlier[i].name}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </Disclosure>
      )}
    </li>
  );
}

async function bookMade({ r, note, when }: { r: BookRecord; note: { kind: string; about: string; message: string; storyPage: number | null; device: string }; when: When }) {
  const m = making(r, when);
  const urls = await Promise.all(m.pages.map((p) => pictureOf(p.picture)));
  const earlier = await Promise.all(m.pages.map((p) => Promise.all(p.earlier.map((e) => pictureOf(e.picture)))));
  const drawings = await Promise.all(r.drawings.map(async (d) => ({ ...d, url: await pictureOf(d.picture) })));
  const about = copyNote(r);
  return (
    <>
      <section className="ss-card space-y-3">
        <CopyText text={asText(note, r, when)} />
        <p className="body-s text-ink-muted">All of this page as text, with what they said at the top. {r.sample ? "Everyone in a sample book is made up." : "It has the child's name, age and looks in it, so mind who you give it to."}</p>
        {about && (
          <p className="body-s" data-testid="copy-note">
            {about}
          </p>
        )}
      </section>

      <section className="ss-card space-y-3" data-testid="made-chosen">
        <h2 className="title">What was chosen</h2>
        <Facts rows={m.chosen} />
      </section>

      <section className="ss-card space-y-3">
        <h2 className="title">Who is in it</h2>
        <Facts rows={m.people} />
        {drawings.length > 0 && (
          <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-4">
            {drawings.map((d, i) => (
              <li key={i} className="min-w-0">
                <RecordPicture url={d.url} alt={`The drawing of ${d.name} the pictures were painted from`} />
                <span className="body-s mt-1 block break-words">{d.name}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {m.plan.length > 0 && (
        <section className="ss-card space-y-3" data-testid="made-plan">
          <h2 className="title">The plan</h2>
          <p className="body-s text-ink-muted">Made before a word was written.</p>
          <Facts rows={m.plan} />
        </section>
      )}

      {m.set.length > 0 && (
        <section className="ss-card space-y-3" data-testid="made-set">
          <h2 className="title">What the pictures share</h2>
          <p className="body-s text-ink-muted">Planned once, so every page shows the same places and things.</p>
          <Facts rows={m.set} />
        </section>
      )}

      {(m.checks.length > 0 || m.pictureCheck.length > 0) && (
        <section className="ss-card space-y-5" data-testid="made-checks">
          <h2 className="title">What our own checks said</h2>
          {m.checks.map((c, i) => (
            <div key={i} className="space-y-2">
              <h3 className="font-semibold">{c.name}</h3>
              {c.match && <p>{c.match}.</p>}
              {c.overall && <p className="break-words">{c.overall}</p>}
              {c.retelling && (
                <div>
                  <p className="body-s text-ink-muted">What a first-time listener understood</p>
                  <p className="whitespace-pre-line break-words">{c.retelling}</p>
                </div>
              )}
              {c.issues.length > 0 && <Lines lines={c.issues} />}
            </div>
          ))}
          {m.pictureCheck.length > 0 && (
            <div className="space-y-2">
              <h3 className="font-semibold">All the pictures together</h3>
              <Lines lines={m.pictureCheck} />
            </div>
          )}
        </section>
      )}

      <section className="space-y-3">
        <h2 className="title">Page by page</h2>
        <ol className="m-0 list-none space-y-3 p-0">
          {m.pages.map((p, i) => (
            <PageCard key={p.number} page={p} url={urls[i]} earlier={earlier[i]} meant={note.storyPage === p.number} />
          ))}
        </ol>
      </section>

      {m.around.length > 0 && (
        <section className="ss-card space-y-3" data-testid="made-around">
          <h2 className="title">Its other words</h2>
          <Facts rows={m.around} />
        </section>
      )}

      <section className="ss-card">
        <Disclosure summary="Every step of making it" summaryClassName="ss-summary">
          <div className="mt-3">
            <Lines lines={m.steps} />
          </div>
        </Disclosure>
      </section>
    </>
  );
}

async function personMade({ r, when }: { r: PersonRecord; when: When }) {
  const { who, drawings, steps } = drawingFacts(r, when);
  const urls = await Promise.all(drawings.map((d) => Promise.all(d.pictures.map((k) => pictureOf(k)))));
  return (
    <>
      <section className="ss-card space-y-3">
        <h2 className="title">Who it is</h2>
        <Facts rows={who} />
      </section>
      {drawings.map((d, i) => (
        <section key={i} className="ss-card space-y-3" data-testid="made-drawing">
          <h2 className="title">{d.name}</h2>
          <Facts rows={d.facts} />
          {urls[i].length > 0 && (
            <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-4">
              {urls[i].map((u, n) => (
                <li key={n} className="min-w-0">
                  <RecordPicture url={u} alt={`Drawing ${n + 1}`} />
                  {d.chosen === n && <span className="body-s mt-1 block font-semibold">The one they picked</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
      {steps.length > 0 && (
        <section className="ss-card space-y-3">
          <h2 className="title">Every step of making it</h2>
          <Lines lines={steps} />
        </section>
      )}
    </>
  );
}

/** What some feedback was about, as it was when it was sent, and how it was made (lib/feedback/record.ts). */
export default async function HowItWasMade({ params }: { params: Promise<{ id: string; record: string }> }) {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const { id, record } = await params;
  const [row, times] = await Promise.all([db.feedbackRecord.findFirst({ where: { id: record, feedbackId: id }, include: { feedback: true } }), viewerTimes()]);
  if (!row) notFound();
  const { feedback: f } = row;
  const r = row.data as unknown as FeedbackRecordData;
  const when: When = (iso) => formatMomentFor(iso, times.zone);
  const shown = r.kind === "book" ? await bookMade({ r, note: f, when }) : await personMade({ r, when });
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <BackLink href={`/admin/feedback/${id}`}>Back to the feedback</BackLink>
      <div>
        <h1 className="heading">How it was made</h1>
        <p className="mt-2 break-words text-ink-muted">
          {r.kind === "book" ? (r.title ? `${r.title}, just` : "Their book, just") : `${r.person.nickname || r.person.name}'s drawings, just`} as it was on {times.moment(new Date(r.at))}, {r.kind === "book" && r.picked ? "when it was picked here" : "when this was sent"}. Changes since then don&apos;t show here.
        </p>
      </div>
      <section className="ss-card ss-card--sunk space-y-2">
        <p className="body-s text-ink-muted">
          {KIND_LABELS[f.kind as FeedbackKind] ?? f.kind}, {(ABOUT_LABELS[f.about as FeedbackAbout] ?? f.about).toLowerCase()}
          {f.storyPage !== null && `, ${pageLabel(f.storyPage).toLowerCase()}`}
        </p>
        <p className="whitespace-pre-wrap break-words">{f.message}</p>
        {f.storyPage !== null && r.kind === "book" && (
          <a href={`#page-${f.storyPage}`} className="ss-link inline-flex min-h-11 items-center">
            Go to {pageLabel(f.storyPage).toLowerCase()}
          </a>
        )}
      </section>
      {shown}
    </div>
  );
}
