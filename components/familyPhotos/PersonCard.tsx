import { BabyLookFields } from "@/components/BabyLookFields";
import { asksForReload, RefreshButton } from "@/components/RefreshButton";
import { Star } from "@/components/brand/Star";
import { WHO, type FamilyRowProblem } from "@/lib/family";
import { PILL_TEXT, type CardCheck, type PersonWho } from "@/lib/familyPhotos/contract";
import { AGES, PERSON_WHO_GROUPS, whoLabel, type Card, type Pick, type PickerAction } from "@/lib/familyPhotos/picker";

export const quiet = "min-h-11 px-1 font-semibold text-ink-muted underline underline-offset-4";

export const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

export function FieldError({ text }: { text?: string }) {
  return text ? <span className="body-s mt-1 block text-persimmon">{text}</span> : null;
}

export interface PersonCardProps {
  cardKey: string;
  card: Card | null; // null: the phantom next card (phase 1 trick, unchanged)
  open: boolean;
  target: number;
  thumb: (p: Pick) => string | undefined; // the grid thumb, or urls[cropId] for a restored pick
  onThumbError: (p: Pick) => void; // C batches ids for 300 ms, then cropUrlsAction; at most once a minute per id
  check: CardCheck | null;
  problem?: FamilyRowProblem;
  note?: string;
  changing: boolean;
  joining: { from: string; fromName: string } | null;
  canJoin: boolean;
  nameRef?: React.RefObject<HTMLInputElement | null>;
  act: (a: PickerAction) => void;
  chooseWho: (c: Card, w: PersonWho) => void;
  change: () => void;
  openMenu: (c: Card, p: Pick, opener: HTMLElement) => void;
  startJoin: (c: Card) => void;
  joinHere: (c: Card) => void;
  cancelJoin: () => void;
  retry: (c: Card) => void;
  readBaby: (c: Card, form: HTMLFormElement) => void;
}

/** "Lots of hair" and the rest, as BabyLookFields names them, from the card's look (so Pick up restores them). */
function babyDefaults(c: Card) {
  const b = c.babyLook;
  return { babyHair: b.hairAmount, babyHairColor: b.hairColor, babyHairTexture: b.hairTexture, babyEyeColor: b.eyeColor, babySkinTone: b.skinTone, babyDetails: b.details };
}

/**
 * One person or dog (no hooks). Rendered ahead of time (card null) as the next card's name box, out
 * of sight: its name box is the same element once the card opens, so a focus given in the tap stays.
 * Each photo on it is a button that opens the face menu (Move, Make new person, Use first, Leave out);
 * the pill and note say where its photo checks are. A baby is drawn from words: no photos at all.
 */
export function PersonCard({
  cardKey: k,
  card,
  open,
  target,
  thumb,
  onThumbError,
  check: cardCheck,
  problem,
  note,
  changing,
  joining,
  canJoin,
  nameRef,
  act,
  chooseWho,
  change,
  openMenu,
  startJoin,
  joinHere,
  cancelJoin,
  retry,
  readBaby,
}: PersonCardProps) {
  const dog = card?.kind === "dog";
  const baby = card?.who === "baby";
  const label = card?.name.trim() || (dog ? "this dog" : "this person");
  const Label = `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
  const w = card?.who ? WHO[card.who] : null;
  const errors = problem?.errors ?? {};
  const n = card?.picks.length ?? 0;
  const check = baby ? null : cardCheck;
  // Photo checks are paused on our side: never a call for more photos, as each would get the same note.
  const paused = !!check?.paused;
  return (
    <li
      data-card={k}
      tabIndex={card ? -1 : undefined}
      data-testid={card ? "photo-card" : undefined}
      aria-hidden={card ? undefined : true}
      className={card ? `ss-card min-w-0 space-y-4 ${open ? "border-2 border-delft" : ""}` : "pointer-events-none fixed left-0 top-0 h-px w-px overflow-hidden opacity-0"}
    >
      {card ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            {dog && <span className="ss-pill">Dog</span>}
            {baby && <span className="ss-pill">Baby</span>}
            {check?.pill && (
              <span className={`ss-pill ss-pill--${check.pill}`} data-testid="card-pill">
                {PILL_TEXT[check.pill]}
              </span>
            )}
            {open && !baby && !(paused && n > 0 && n < target) && (
              <span className="body-s text-ink-muted">
                {n === 0
                  ? `Tap a photo of ${label} below.`
                  : n < target
                    ? `Tap up to ${target - n} more ${plural(target - n, "photo", "photos")} of ${label} below.`
                    : `${Label} has ${n} ${plural(n, "photo", "photos")}. Tap one to move it or leave it out.`}
              </span>
            )}
          </div>
          {!baby && n > 0 && (
            <ul className="flex flex-wrap gap-3">
              {card.picks.map((pick, j) => (
                <li key={pick.id}>
                  <button
                    type="button"
                    className="block rounded-[var(--radius-sm)]"
                    aria-haspopup="dialog"
                    onClick={(e) => openMenu(card, pick, e.currentTarget)}
                    data-testid="card-photo"
                  >
                    {thumb(pick) ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={thumb(pick)}
                        alt={`Photo ${j + 1} of ${label}`}
                        onError={() => onThumbError(pick)}
                        className="h-14 w-14 rounded-[var(--radius-sm)] bg-paper-sunk object-cover ring-1 ring-line"
                      />
                    ) : (
                      // A face picked before a reload whose photo isn't chosen again yet: nothing to show.
                      <span role="img" aria-label={`Photo ${j + 1} of ${label}`} className="block h-14 w-14 rounded-[var(--radius-sm)] bg-paper-sunk ring-1 ring-line" />
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {check?.note && (
            <p className="body-s text-ink-muted" data-testid="card-check-note">
              {check.note}
              {check.canRetry && (
                <>
                  {" "}
                  <button type="button" className={quiet} onClick={() => retry(card)} data-testid="check-again">
                    Check again
                  </button>
                </>
              )}
            </p>
          )}
          {/* The sort ended or the page is out of date ("Please reload the page to start again"): no "Check again" can help, a fresh page can. */}
          {check?.note && !check.canRetry && asksForReload(check.note) && <RefreshButton how="page" testId="card-check-refresh" />}
          {baby && (
            <p className="body-s text-ink-muted" data-testid="baby-note">
              Babies are drawn from the words you choose, so we won’t use this photo.
            </p>
          )}
        </div>
      ) : null}
      <label className="block min-w-0">
        <span className="label">{dog ? "The dog’s name" : "Name"}</span>
        <input
          ref={nameRef}
          id={`name-${k}`}
          value={card?.name ?? ""}
          onChange={(e) => card && act({ type: "name", key: k, name: e.currentTarget.value })}
          maxLength={40}
          autoComplete="off"
          autoCapitalize="words"
          enterKeyHint="done"
          tabIndex={card ? undefined : -1}
          className="ss-input mt-1"
          data-testid={card ? "card-name" : undefined}
        />
        <FieldError text={errors.firstName} />
      </label>
      {card && !dog ? (
        <div className="space-y-3" role="group" aria-labelledby={`who-${k}`}>
          <span className="label block" id={`who-${k}`}>
            Who is this?
          </span>
          {card.who && !changing ? (
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" className="ss-chip" aria-pressed="true" aria-label={`${whoLabel(card.who)} (chosen)`} onClick={change} data-who-chosen={k}>
                <Star />
                {whoLabel(card.who)}
              </button>
              <button type="button" className={quiet} onClick={change} aria-label={`Change who ${label} is`}>
                Change
              </button>
            </div>
          ) : (
            <div className="space-y-3" data-who-list={k}>
              {PERSON_WHO_GROUPS.map((g) => (
                <div key={g.label} className="space-y-2">
                  <p className="body-s text-ink-muted">{g.label}</p>
                  <div className="flex flex-wrap gap-2">
                    {g.who.map((id) => (
                      <button key={id} type="button" className="ss-chip" aria-pressed={card.who === id} onClick={() => chooseWho(card, id as PersonWho)}>
                        <Star />
                        {WHO[id].label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              <div className="space-y-2">
                <p className="body-s text-ink-muted">A newborn</p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="ss-chip" aria-pressed={baby} onClick={() => chooseWho(card, "baby")} data-testid="baby-chip">
                    <Star />
                    Baby
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : null}
      {card && baby ? (
        <>
          <div className="min-w-0">
            <span className="label" id={`pron-${k}`}>
              Girl or boy
            </span>
            <div className="mt-2 flex flex-wrap gap-2" role="group" aria-labelledby={`pron-${k}`} data-pronouns>
              {(
                [
                  ["she", "Girl"],
                  ["he", "Boy"],
                ] as const
              ).map(([v, l]) => (
                <button key={v} type="button" className="ss-chip" aria-pressed={card.pronouns === v} onClick={() => act({ type: "pronouns", key: k, pronouns: v })}>
                  {l}
                </button>
              ))}
            </div>
            <FieldError text={errors.pronouns} />
          </div>
          <form data-baby-form={k} className="grid gap-4 sm:grid-cols-2" onChange={(e) => readBaby(card, e.currentTarget)} onSubmit={(e) => e.preventDefault()}>
            <BabyLookFields name={(f) => `${f}_${k}`} label={card.name.trim() || "The baby"} defaults={babyDefaults(card)} errors={problem?.errors} />
          </form>
        </>
      ) : card && w?.kind === "child" ? (
        <div className="min-w-0">
          <span className="label" id={`age-${k}`}>
            Age
          </span>
          <div className="mt-2 grid max-w-sm grid-cols-6 gap-2" role="group" aria-labelledby={`age-${k}`} data-ages>
            {AGES.map((a) => (
              <button
                key={a}
                type="button"
                className="ss-chip justify-center px-0"
                aria-pressed={card.age === a}
                aria-label={`${a} year${a === 1 ? "" : "s"} old`}
                onClick={() => act({ type: "age", key: k, age: a })}
              >
                {a}
              </button>
            ))}
          </div>
          <FieldError text={errors.age} />
        </div>
      ) : card && card.who === "grownup" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block min-w-0">
            <span className="label">Who are they to the children?</span>
            <input
              id={`rel-${k}`}
              value={card.relationship}
              onChange={(e) => act({ type: "relationship", key: k, relationship: e.currentTarget.value })}
              maxLength={40}
              placeholder="Big brother, Nana, Godmother..."
              autoComplete="off"
              autoCapitalize="sentences"
              className="ss-input mt-1"
            />
            <FieldError text={errors.relationship} />
          </label>
          <div className="min-w-0">
            <span className="label" id={`pron-${k}`}>
              He or she
            </span>
            <div className="mt-2 flex flex-wrap gap-2" role="group" aria-labelledby={`pron-${k}`} data-pronouns>
              {(
                [
                  ["he", "He"],
                  ["she", "She"],
                ] as const
              ).map(([v, l]) => (
                <button key={v} type="button" className="ss-chip" aria-pressed={card.pronouns === v} onClick={() => act({ type: "pronouns", key: k, pronouns: v })}>
                  {l}
                </button>
              ))}
            </div>
            <FieldError text={errors.pronouns} />
          </div>
        </div>
      ) : null}
      {card && (problem?.message || note || (!w && (errors.relationship || errors.pronouns || errors.age)) || errors.species) ? (
        <div className="space-y-2">
          {problem?.message && (
            <p className="ss-note ss-note--error" role="alert">
              {problem.message}
            </p>
          )}
          <FieldError text={note ?? errors.species ?? (!w ? (errors.relationship ?? errors.pronouns ?? errors.age) : undefined)} />
        </div>
      ) : null}
      {/* Keyed buttons: React never reuses one button's node for another, so a focused one is never swapped away. */}
      {card ? (
        joining ? (
          <div className="flex flex-wrap items-center gap-x-4">
            {joining.from === k ? (
              <button key="join-cancel" type="button" className={quiet} onClick={cancelJoin} data-testid="join-cancel">
                Cancel
              </button>
            ) : (
              <button key="join-here" type="button" className="ss-btn ss-btn--secondary ss-btn--sm" onClick={() => joinHere(card)} aria-label={`Join here: ${label}`} data-testid="join-here">
                Join here
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-x-4">
            {!baby && !open && !paused && n < target && (
              <button key="add-photo" type="button" className={quiet} onClick={() => act({ type: "open", key: k })} aria-label={`Add a photo of ${label}`} data-add-photo>
                Add a photo
              </button>
            )}
            {canJoin && (
              <button key="join-with" type="button" className={quiet} onClick={() => startJoin(card)} aria-label={`Join ${label} with another card`} data-testid="join-with">
                Join with…
              </button>
            )}
            <button key="leave-out" type="button" className={quiet} onClick={() => act({ type: "leaveOut", key: k })} aria-label={`Leave out ${label}`} data-leave-out>
              Leave out
            </button>
          </div>
        )
      ) : null}
    </li>
  );
}
