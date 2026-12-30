import { ConfirmButton } from "@/components/ConfirmButton";
import { cardCents, formatMoney } from "@/lib/orders/pricing";
import { canCancel } from "@/lib/orders/status";
import { getPaymentProvider } from "@/lib/providers/registry";
import { cancelOrderAction } from "./actions";

type Cancellable = Parameters<typeof canCancel>[0] & Parameters<typeof cardCents>[0] & { id: string; bookTitle: string; currency: string; paymentProvider: string };

/** Admin: stops an order that isn't being printed yet (lib/orders/service.ts cancelOrder). Nothing for any other order. */
export function CancelOrder({ order, back }: { order: Cancellable; back: string }) {
  if (!canCancel(order)) return null;
  const card = cardCents(order);
  const after = [card > 0 && order.paymentProvider === getPaymentProvider().name && `${formatMoney(card, order.currency)} goes back to their card.`, order.couponCents > 0 && "Their coupon can be used again unless it has expired."].filter(Boolean).join(" ");
  return (
    <form action={cancelOrderAction}>
      <input type="hidden" name="orderId" value={order.id} />
      <input type="hidden" name="back" value={back} />
      <ConfirmButton confirmText={`Cancel the order for "${order.bookTitle || "this book"}"? It won't be printed or sent. ${after}`.trim()} className="ss-btn ss-btn--danger ss-btn--sm whitespace-nowrap" aria-label={`Cancel the order for ${order.bookTitle || "this book"}`} data-testid="cancel-order">
        Cancel order
      </ConfirmButton>
    </form>
  );
}
