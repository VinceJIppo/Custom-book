import { LOOK_OVER_HOURS } from "@/lib/books/lookOver";
import type { CouponTerms } from "./rules";

export interface CouponMessage {
  name: string;
  /** The whole message, with the coupon's link in it. */
  text: string;
}

/**
 * Whole messages an admin can send with a coupon for a test order or a free book, the long one first. None for
 * the other kinds, which go out with one line. Signing in from the link saves the coupon by itself; only someone
 * who already was has to press Save coupon. No longer than what a coupon's code is looked for in
 * (CODE_TEXT_MAX), so people can paste one at checkout.
 */
export function couponMessages(c: CouponTerms, url: string): CouponMessage[] {
  if (c.kind === "test")
    return [
      {
        name: "long text",
        text: `Hi! I've been building StoryStar, a site that makes picture books starring your own child, and I'd love your help testing it before I open it up to everyone.

This link gives you a free test book: ${url}

1. Open it and sign in with your email. If you see Save coupon, tap it.
2. Pick a story and add your child. A clear photo of their face works best.
3. Read the story when it's ready, then look through the finished pictures.

It's only a test, so you won't be charged and no printed book will come in the mail. You can read the whole book on your phone with your kid, though.

If anything is confusing, looks wrong or makes you smile, tap Send feedback at the bottom of the screen. Please be honest. The small stuff helps the most.`,
      },
      {
        name: "short text",
        text: `Want to help me test StoryStar? It makes picture books starring your own child. This link gives you a free test book to read on your phone (nothing gets printed or mailed): ${url}

Sign in with your email and make a book. If anything seems off, or you love something, tap Send feedback at the bottom of the screen. Please be honest!`,
      },
    ];
  if (c.kind === "book")
    return [
      {
        name: "long text",
        text: `Hi! I've been building StoryStar, a site that makes picture books starring your own child, and I'd love to give you one.

This link covers one free hardcover book${c.shipping ? " and standard shipping" : ", and you only pay for shipping"}: ${url}

1. Open it and sign in with your email. If you see Save coupon, tap it.
2. Pick a story, add your child and place the order. A clear photo of their face works best.
3. Read the story when it's ready, then look through the finished pictures. You'll have ${LOOK_OVER_HOURS} hours to check the finished book before it goes to the printer.

${c.shipping ? "There's nothing to pay unless you want faster delivery or more copies. " : ""}I'd love to hear what they think of it.`,
      },
      {
        name: "short text",
        text: `I'd love to give you a free StoryStar book! It's a printed picture book starring your own child. This link covers the book${c.shipping ? " and standard shipping" : ", and you only pay for shipping"}: ${url}

Sign in with your email and pick a story. You'll have ${LOOK_OVER_HOURS} hours to check the finished book before it goes to the printer.`,
      },
    ];
  return [];
}
