import type { Portrait } from "@/lib/books/thumbs";

/** Fills behind the initial of someone without a character yet (text on them is on-accent). */
const MONO = ["bg-ballet", "bg-buttercup", "bg-sage"];

/**
 * The small round picture of a person beside their name: the face of the character their books are
 * drawn from, or their initial until they have one. The name is always next to it, so it is hidden
 * from screen readers. `className` sets its size, its ring and the initial's size.
 */
export function PersonPicture({ name, picture, index = 0, className }: { name: string; picture?: Portrait | null; index?: number; className: string }) {
  return (
    <span aria-hidden="true" data-testid={picture ? "person-picture" : "person-initial"} className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-full ${className}`}>
      {picture ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={picture.src}
          alt=""
          // Until the face picture is made (offline stand-in drawings never get one): the
          // drawing's close-up, which is in its right-hand third.
          className={picture.face ? "h-full w-full object-cover" : "absolute right-0 top-1/2 h-[185%] w-auto max-w-none -translate-y-[42%]"}
        />
      ) : (
        <span className={`flex h-full w-full items-center justify-center font-display font-normal text-on-accent ${MONO[index % MONO.length]}`}>{[...name][0]?.toUpperCase()}</span>
      )}
    </span>
  );
}
