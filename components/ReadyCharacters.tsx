"use client";

import { useActionState, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { approveAllAction, type ApproveAllState } from "@/app/family/ready/actions";
import type { ReadyCard } from "@/lib/characters/ready";
import { StartSheetForm } from "./CharacterForms";
import { Disclosure } from "./Disclosure";
import { DrawingImage } from "./DrawingImage";

/** The card fields the page sends to the browser. */
export type ReadyCardView = Omit<ReadyCard, "createdAt">;

/**
 * "Your new characters": every family member's newest drawing on one page. Each drawing ready to
 * use is ticked (or, with several options, waits for one to be picked); one button uses them all.
 * Each card can also be drawn again with a change, or opened on its own page.
 */
export function ReadyCharacters({
  cards,
  style,
  returnTo,
  approvedBefore,
  people = [],
  base,
}: {
  cards: ReadyCardView[];
  style: string;
  returnTo: string;
  approvedBefore: string[];
  /** The people the page is showing, when it shows just some (from the family screen). */
  people?: string[];
  /** The page to come back to once the drawings are used (the family screen, or "Your new characters" by default). */
  base?: "/people/new";
}) {
  const [state, action, pending] = useActionState<ApproveAllState, FormData>(approveAllAction, null);
  const router = useRouter();
  // Everything ticked was used: on to the next view, keeping what was left unticked as it is.
  useEffect(() => {
    if (state?.done) router.replace(state.done);
  }, [state?.done, router]);
  // Only what the parent changed: a drawing that arrives later starts ticked (or unpicked with several options).
  const [changed, setChanged] = useState<Record<string, number | null>>({});
  const ready = cards.filter((c) => c.status === "draft");
  // A new character starts ticked; a redraw that would replace someone's character starts unticked.
  const pickOf = (c: ReadyCardView) => (c.sheetId in changed ? changed[c.sheetId] : c.urls.length === 1 && !c.replaces ? 0 : null);
  const picked = ready.filter((c) => pickOf(c) !== null);
  const count = picked.length;
  const names = picked.map((c) => c.name);
  const who = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? "");
  const failed = state?.failed ?? {};

  return (
    <div className="space-y-6">
      <ul className="grid gap-5 sm:grid-cols-2" data-testid="ready-cards">
        {cards.map((c) => {
          const pick = pickOf(c);
          const page = `/children/${c.childId}/character`;
          return (
            <li key={c.sheetId} className="ss-card min-w-0 space-y-3" data-testid={`ready-${c.status}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="title min-w-0 break-words">{c.name}</h2>
                {c.status === "generating" && <span className="ss-pill ss-pill--working">{c.started ? "Drawing now" : "Waiting its turn"}</span>}
                {c.status === "failed" && <span className="ss-pill ss-pill--attention">Didn&apos;t work</span>}
              </div>

              {c.status === "draft" &&
                (c.urls.length === 1 ? (
                  <>
                    <DrawingImage src={c.urls[0]} alt={`${c.name}'s new character`} className="aspect-[3/2] w-full rounded-[var(--radius-sm)] bg-paper-sunk object-cover ring-1 ring-line" />
                    <label className="ss-option min-h-11 items-center">
                      <input
                        type="checkbox"
                        form="approve-all"
                        name="use"
                        value={`${c.sheetId}:0`}
                        checked={pick === 0}
                        onChange={(e) => {
                          const on = e.currentTarget.checked;
                          setChanged((m) => ({ ...m, [c.sheetId]: on ? 0 : null }));
                        }}
                        className="ss-check"
                        data-testid={`use-${c.childId}`}
                      />
                      Use this one
                    </label>
                  </>
                ) : (
                  <fieldset className="grid gap-3">
                    <legend className="body-s text-ink-muted">Pick your favorite</legend>
                    {c.urls.map((u, i) => (
                      <label key={i} className="ss-option flex-col items-stretch gap-2">
                        <DrawingImage src={u} alt={`${c.name}: option ${i + 1}`} className="aspect-[3/2] w-full rounded-[var(--radius-sm)] bg-paper-sunk object-cover" />
                        <span className="flex min-h-11 items-center gap-2">
                          <input
                            type="radio"
                            form="approve-all"
                            name={`use_${c.sheetId}`}
                            value={`${c.sheetId}:${i}`}
                            checked={pick === i}
                            onChange={() => setChanged((m) => ({ ...m, [c.sheetId]: i }))}
                            className="ss-check"
                          />
                          Option {i + 1}
                        </span>
                      </label>
                    ))}
                    <label className="ss-option min-h-11 items-center">
                      <input type="radio" name={`skip_${c.sheetId}`} checked={pick === null} onChange={() => setChanged((m) => ({ ...m, [c.sheetId]: null }))} className="ss-check" />
                      Not this time
                    </label>
                  </fieldset>
                ))}

              {c.status === "generating" && (
                <div className="flex aspect-[3/2] w-full items-center justify-center rounded-[var(--radius-sm)] bg-paper-sunk p-4 text-center text-ink-muted">
                  {c.started ? `Drawing ${c.name} now.` : `${c.name} is next in line.`}
                </div>
              )}

              {c.status === "failed" && (
                <p className="body-s break-words">
                  This drawing didn&apos;t work{c.error ? `: ${c.error}` : "."}{" "}
                  <Link href={page} className="ss-link">
                    Try again on {c.name}&apos;s page
                  </Link>
                </p>
              )}

              {c.note && c.status !== "failed" && <p className="body-s break-words text-ink-muted">Drawn again with your changes: {c.note}</p>}
              {c.replaces && c.status === "draft" && <p className="body-s break-words text-ink-muted">{c.name} already has a character. Using this one replaces it.</p>}

              {failed[c.sheetId] && (
                <p className="ss-note ss-note--warn" role="alert">
                  {failed[c.sheetId]}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                <Link href={page} className="ss-link body-s inline-flex min-h-11 items-center">
                  Open {c.name}&apos;s page
                </Link>
              </div>

              {(c.status === "draft" || c.status === "failed") && c.canDraw && (
                <Disclosure summary="Draw again" summaryClassName="ss-summary body-s font-semibold" testId={`draw-again-${c.childId}`}>
                  <div className="mt-3">
                    <StartSheetForm
                      childId={c.childId}
                      style={style}
                      disabled={false}
                      again={c.status === "draft"}
                      primary={false}
                      {...(c.subject === "newborn"
                        ? { outfitLabel: "A sleepsuit or swaddle (optional)", outfitExample: "e.g. a pale yellow sleepsuit with little stars", noteExample: "e.g. less hair, chubbier cheeks" }
                        : c.subject === "pet"
                          ? { outfitLabel: "A collar or bandana (optional)", outfitExample: "e.g. a red collar with a little bell", noteExample: "e.g. fluffier fur, floppier ears, a darker nose" }
                          : {})}
                    />
                  </div>
                </Disclosure>
              )}
            </li>
          );
        })}
      </ul>

      {ready.length > 0 && (
        <form id="approve-all" action={action} className="space-y-3">
          <input type="hidden" name="returnTo" value={returnTo} />
          <input type="hidden" name="approvedBefore" value={(state?.approved ?? approvedBefore).join(",")} />
          {people.length > 0 && <input type="hidden" name="people" value={people.join(",")} />}
          {base && <input type="hidden" name="base" value={base} />}
          {state?.message && (
            <p className={Object.keys(failed).length ? "ss-note ss-note--warn" : "ss-note ss-note--error"} role="alert">
              {state.message}
            </p>
          )}
          <button disabled={pending || count === 0} className="ss-btn ss-btn--primary" data-testid="use-all">
            {pending ? "Saving..." : count === 0 ? "Tick a drawing to use it" : count === 1 ? "Use this drawing" : `Use these ${count}`}
          </button>
          {count > 0 && <p className="body-s break-words">Uses the drawing of {who}.</p>}
          <p className="body-s text-ink-muted">Each one becomes that person&apos;s character for every book. You can change any of them later on their own page.</p>
        </form>
      )}
    </div>
  );
}
