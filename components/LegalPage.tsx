import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import type { LegalPage as Page, LegalSection } from "@/lib/legal/types";
import { CONTACT_EMAIL_PLACEHOLDER, ContactEmail } from "./ContactEmail";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Plain text with [words](/path) links (site paths only), and [CONTACT EMAIL] filled in when it is set. */
function Rich({ text, email }: { text: string; email: string | null }) {
  const parts: ReactNode[] = [];
  const re = new RegExp(`\\[([^\\]]+)\\]\\((\\/[a-z0-9/#?=&-]*)\\)|${escape(CONTACT_EMAIL_PLACEHOLDER)}`, "g");
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) parts.push(text.slice(last, m.index));
    parts.push(
      m[0] === CONTACT_EMAIL_PLACEHOLDER ? (
        <ContactEmail key={m.index} email={email} />
      ) : (
        <Link key={m.index} href={m[2]} className="ss-link">
          {m[1]}
        </Link>
      ),
    );
    last = m.index! + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

function Body({ s, email }: { s: LegalSection; email: string | null }) {
  return (
    <>
      {s.paragraphs.map((p, i) => (
        <p key={i}>
          <Rich text={p} email={email} />
        </p>
      ))}
      {s.bullets.length > 0 && (
        <ul className="list-disc space-y-1 pl-5">
          {s.bullets.map((b, i) => (
            <li key={i}>
              <Rich text={b} email={email} />
            </li>
          ))}
        </ul>
      )}
      {s.table && (
        // Phones: one small card per row, every column labeled, so nothing hides off-screen.
        <ul className="m-0 list-none space-y-3 p-0 sm:hidden" data-testid="legal-table-cards">
          {s.table.rows.map((r, i) => (
            <li key={i} className="ss-card ss-card--sunk body-s space-y-1 p-4">
              <p className="m-0 font-semibold">{r[0]}</p>
              {r.slice(1).map((cell, j) => (
                <p key={j} className="m-0">
                  <span className="text-ink-muted">{s.table!.columns[j + 1]}: </span>
                  <Rich text={cell} email={email} />
                </p>
              ))}
            </li>
          ))}
        </ul>
      )}
      {s.table && (
        <div className="ss-card ss-card--sunk hidden overflow-x-auto p-0 sm:block">
          <table className="body-s w-full min-w-[560px] border-collapse text-left">
            <thead>
              <tr>
                {s.table.columns.map((c) => (
                  <th key={c} scope="col" className="border-b border-line px-4 py-3 font-semibold">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.table.rows.map((r, i) => (
                <tr key={i} className="align-top">
                  {r.map((cell, j) =>
                    j === 0 ? (
                      <th key={j} scope="row" className="border-b border-line px-4 py-3 font-semibold">
                        {cell}
                      </th>
                    ) : (
                      <td key={j} className="border-b border-line px-4 py-3">
                        <Rich text={cell} email={email} />
                      </td>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/**
 * A long help or legal page: header, "The short version", a contents list and numbered sections.
 * `contactEmail` (the SUPPORT_EMAIL setting) fills every [CONTACT EMAIL] as an email link; without it
 * the placeholder stays, and the page's data file always keeps the placeholder.
 */
export function LegalPage({ page, eyebrow, contactEmail = null }: { page: Page; eyebrow: string; contactEmail?: string | null }) {
  const email = contactEmail;
  return (
    <article className="mx-auto max-w-3xl space-y-10 text-[17px] leading-[26px]" data-testid="legal-page">
      <header className="space-y-3">
        <p className="eyebrow">{eyebrow}</p>
        <h1 className="display-l break-words">{page.title}</h1>
        <p className="text-ink-muted">
          <Rich text={page.lede} email={email} />
        </p>
      </header>

      {page.short.length > 0 && (
        <section className="ss-card ss-card--piped space-y-3" aria-labelledby="short-version">
          <h2 id="short-version" className="title">
            The short version
          </h2>
          <ul className="list-disc space-y-2 pl-5">
            {page.short.map((b, i) => (
              <li key={i}>
                <Rich text={b} email={email} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {page.sections.length > 6 && (
        <nav aria-label="On this page" className="body-s">
          <p className="label">On this page</p>
          <ol className="mt-2 grid list-none gap-x-6 gap-y-1 p-0 sm:grid-cols-2">
            {page.sections.map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`} className="ss-link">
                  {s.heading}
                </a>
              </li>
            ))}
          </ol>
        </nav>
      )}

      {page.sections.map((s) => (
        <section key={s.id} id={s.id} className="scroll-mt-6 space-y-3">
          <h2 className="title">{s.heading}</h2>
          <Body s={s} email={email} />
          {s.sub?.map((x) => (
            <Fragment key={x.id}>
              <h3 id={x.id} className="mt-5 scroll-mt-6 font-semibold">
                {x.heading}
              </h3>
              <Body s={x} email={email} />
            </Fragment>
          ))}
        </section>
      ))}
    </article>
  );
}
