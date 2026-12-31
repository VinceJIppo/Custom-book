"use client";

import { useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { deleteTestOrderAction } from "./actions";

/** The second step's button: once pressed it waits, so a second press can't ask to delete a deleted order. */
function ConfirmDelete() {
  const { pending } = useFormStatus();
  return (
    <button className="ss-btn ss-btn--secondary ss-btn--sm h-auto min-h-11 py-2 text-center" disabled={pending} data-testid="confirm-delete-test-order">
      {pending ? "Deleting..." : "Yes, delete it"}
    </button>
  );
}

/**
 * Admin: "Delete test order", then a second step that says what deleting does and doesn't do.
 * Shown only for orders placed with a test coupon (`coupon`) or paid with a test card (lib/orders/testOrders.ts testPaymentOf). Never
 * persimmon: quiet buttons, with the warning note around the second step.
 */
export function DeleteTestOrder({ orderId, back, coupon = false }: { orderId: string; back: string; coupon?: boolean }) {
  const [asking, setAsking] = useState(false);
  // The button pressed goes away with the step it opens or closes, so focus moves to what replaces it
  // (never the page itself, in the middle of a wide table). Not when the page first draws.
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) return;
    if (asking) panel.current?.focus();
    else opener.current?.focus();
  }, [asking]);
  const ask = (on: boolean) => {
    moved.current = true;
    setAsking(on);
  };
  if (!asking) {
    return (
      <button ref={opener} type="button" className="ss-btn ss-btn--secondary ss-btn--sm whitespace-nowrap" aria-expanded={false} onClick={() => ask(true)} data-testid="delete-test-order">
        Delete test order
      </button>
    );
  }
  return (
    <div ref={panel} tabIndex={-1} className="ss-note ss-note--warn w-72 max-w-full space-y-3" data-testid="delete-test-order-confirm">
      <p>
        This order was {coupon ? "placed with a test coupon" : "paid with a test card"}. Deleting it removes it and its printer checks from StoryStar. {coupon ? "Its book is kept but no longer counts as bought, so if it is still being made, that stops." : "Its book stays as it is."}
      </p>
      <p>{coupon ? "It never went to Lulu, and its coupon can be used for another test order." : "Nothing changes at the printer or with Stripe. If this order went to Lulu's live printer, its book is still printed and billed."}</p>
      <form action={deleteTestOrderAction}>
        <input type="hidden" name="orderId" value={orderId} />
        <input type="hidden" name="back" value={back} />
        <ConfirmDelete />
      </form>
      <button type="button" className="ss-link body-s inline-flex min-h-11 items-center" onClick={() => ask(false)} data-testid="keep-test-order">
        Keep it
      </button>
    </div>
  );
}
