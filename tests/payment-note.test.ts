import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { resetConfigCache } from "@/lib/config";
import { MOCK_PAYMENT_LINE, paymentNote, STRIPE_PAYMENT_LINE, STRIPE_TEST_MODE_NOTE } from "@/lib/payments/paymentNote";
import { PACKS_NOT_OPEN } from "@/lib/credits/purchase";

const ADMIN = "owner@example.com";
const PARENT = "parent@example.com";
const KEYS = ["PAYMENT_PROVIDER", "STRIPE_SECRET_KEY", "ADMIN_EMAILS"] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

function setEnv(vars: Partial<Record<(typeof KEYS)[number], string | undefined>>) {
  for (const k of KEYS) {
    const v = vars[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  resetConfigCache();
});

describe("what the order page says about paying", () => {
  it("says secure checkout by Stripe to everyone when Stripe has a live key, with no test-mode note", () => {
    setEnv({ STRIPE_SECRET_KEY: "sk_live_abc123", ADMIN_EMAILS: ADMIN });
    for (const email of [PARENT, ADMIN]) expect(paymentNote(email)).toEqual({ line: "Payment: secure checkout by Stripe.", adminNote: null });
    setEnv({ STRIPE_SECRET_KEY: "rk_live_abc123", ADMIN_EMAILS: ADMIN });
    expect(paymentNote(ADMIN).adminNote).toBeNull();
  });

  it("says the same to customers when Stripe has a test key, and tells only admins it is in test mode", () => {
    setEnv({ STRIPE_SECRET_KEY: "sk_test_abc123", ADMIN_EMAILS: ADMIN });
    expect(paymentNote(PARENT)).toEqual({ line: STRIPE_PAYMENT_LINE, adminNote: null });
    expect(paymentNote(ADMIN)).toEqual({ line: STRIPE_PAYMENT_LINE, adminNote: STRIPE_TEST_MODE_NOTE });
    expect(STRIPE_TEST_MODE_NOTE).toBe("Stripe is in test mode, so only test cards work and nothing is charged.");
    expect(STRIPE_PAYMENT_LINE).not.toMatch(/test/i);
  });

  it("keeps the offline wording for the mock checkout", () => {
    setEnv({ PAYMENT_PROVIDER: "mock", STRIPE_SECRET_KEY: "sk_test_abc123", ADMIN_EMAILS: ADMIN });
    expect(paymentNote(PARENT)).toEqual({ line: MOCK_PAYMENT_LINE, adminNote: null });
    expect(MOCK_PAYMENT_LINE).toBe("Payment: test checkout (no card needed).");
  });

  it("is what the order page shows, and the page has no test-mode wording of its own", () => {
    const source = fs.readFileSync("app/books/[id]/order/page.tsx", "utf8");
    expect(source).toContain("paymentNote(user.email)");
    expect(source).not.toMatch(/Stripe \(test|test mode/i);
  });
});

describe("the Credits page while payments aren't real", () => {
  it("tells customers packs aren't on sale yet, without saying payments are in test mode", () => {
    expect(PACKS_NOT_OPEN).toBe("Credit packs aren't on sale yet.");
    expect(PACKS_NOT_OPEN).not.toMatch(/test|real payment/i);
  });
});
