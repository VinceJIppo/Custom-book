import type { Fact } from "@/lib/feedback/making";

/** Names and what they say. Side by side where there is room, under each other on a phone. */
export function Facts({ rows }: { rows: ReadonlyArray<Fact | [string, React.ReactNode]> }) {
  return (
    <dl className="m-0 grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-2 sm:grid-cols-[11rem_minmax(0,1fr)]">
      {rows.map(([name, says]) => (
        <div key={name} className="sm:contents">
          <dt className="body-s text-ink-muted">{name}</dt>
          <dd className="m-0 min-w-0 wrap-anywhere">{says}</dd>
        </div>
      ))}
    </dl>
  );
}
