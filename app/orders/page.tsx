import Link from "next/link";
import { requireOnboardedUser } from "@/lib/session";
import { isAdmin, listOrders } from "@/lib/orders/service";
import { formatMoney } from "@/lib/orders/pricing";
import { isTestOrder } from "@/lib/orders/status";
import { OrderStatusBadge } from "@/components/OrderStatus";
import { viewerTimes } from "@/lib/time";
import type { ShippingAddress } from "@/lib/providers/print/types";

export const dynamic = "force-dynamic";

export default async function Orders() {
  const user = await requireOnboardedUser();
  const [orders, times] = await Promise.all([listOrders(user.id), viewerTimes()]);
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="heading">Your orders</h1>
        {isAdmin(user) && (
          <Link href="/admin/orders" className="ss-link body-s inline-flex min-h-11 items-center">
            Admin: all orders
          </Link>
        )}
      </div>
      {orders.length === 0 ? (
        <p className="text-ink-muted">No orders yet. Pick a story, and the book you buy will show up here.</p>
      ) : (
        <ul className="space-y-3" data-testid="order-list">
          {orders.map((o) => {
            const a = o.address as unknown as ShippingAddress | null;
            return (
              <li key={o.id}>
                <Link href={`/orders/${o.id}`} className="ss-card flex min-w-0 flex-wrap items-center justify-between gap-3 transition-shadow hover:border-delft hover:shadow-lift">
                  <span className="min-w-0">
                    <span className="title block break-words">{o.bookTitle}</span>
                    <span className="body-s mt-1 block text-ink-muted">
                      {times.moment(o.createdAt, "date")} · to {a?.name ?? "?"}, {a?.city ?? ""} · {formatMoney(o.totalCents - o.couponCents, o.currency)}
                      {isTestOrder(o) && " · test order"}
                    </span>
                  </span>
                  <OrderStatusBadge order={o} />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
