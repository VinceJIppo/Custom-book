/**
 * Which Stripe keys charge real cards: secret (sk_live_) and restricted (rk_live_) live keys.
 * The live-key guard in the Stripe adapter and the real-money check (lib/payments/realMoney.ts)
 * both use this, so they always agree. It imports nothing, so the adapter can use it without
 * an import loop through the provider registry.
 */
export const isLiveStripeKey = (key: string | undefined | null): boolean => /^(sk|rk)_live_/.test(key ?? "");
