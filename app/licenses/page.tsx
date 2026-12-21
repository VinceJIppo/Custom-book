import { LICENSE_TEXTS, NOTICES } from "@/lib/legal/notices";

export const metadata = { title: "Open source notices | StoryStar", description: "Open source software StoryStar sends to your browser, its licenses and where to find its source code." };

/** Notices for open source code sent to browsers whose license asks for one (lib/legal/notices.ts). No buttons: links only. */
export default function LicensesPage() {
  return (
    <article className="mx-auto max-w-3xl space-y-10 text-[17px] leading-[26px]" data-testid="licenses-page">
      <header className="space-y-3">
        <p className="eyebrow">Notices</p>
        <h1 className="display-l break-words">Open source notices</h1>
        <p className="text-ink-muted">StoryStar is built with open source software. These are the parts we send to your browser under a license that asks us to tell you, with where to find their source code.</p>
      </header>
      {NOTICES.map((n) => {
        const text = LICENSE_TEXTS[n.license];
        return (
          <section key={n.name} className="ss-card ss-card--piped min-w-0 space-y-3" aria-labelledby={`notice-${n.name}`} data-testid="notice">
            <h2 id={`notice-${n.name}`} className="title break-words">
              {n.title}
            </h2>
            <p>{n.use}</p>
            <p>
              It is {n.name} {n.version}, and its license is the{" "}
              <a href={text.url} className="ss-link">
                {text.label}
              </a>{" "}
              ({n.license}). It contains {n.contains.map((c) => c.name).join(" and ")}, under the same license.
            </p>
            <ul className="list-disc space-y-1 pl-5">
              {[{ name: n.name, source: n.source }, ...n.contains].map((c) => (
                <li key={c.name} className="min-w-0 wrap-anywhere">
                  Source code of {c.name}:{" "}
                  <a href={c.source} className="ss-link">
                    {c.source.replace(/^https:\/\//, "")}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </article>
  );
}
