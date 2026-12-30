import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { LuluPrintProvider, LULU_SANDBOX, mapLuluJob, verifyLuluHmac } from "@/lib/providers/lulu/print";
import { catalogAsProducts } from "@/lib/providers/print/mock";
import { WebhookSignatureError, type ShippingAddress } from "@/lib/providers/print/types";
import { ProviderAuthError, ProviderSetupError } from "@/lib/providers/types";
import { getPrintRouter, resetProviders } from "@/lib/providers/registry";
import { resetConfigCache } from "@/lib/config";

const product = catalogAsProducts("lulu").find((p) => p.id === "hardcover-square-8.5")!;
const address: ShippingAddress = { name: "Grandma Rose", street1: "12 Elm Street", street2: "Apt 4", city: "Springfield", stateCode: "IL", postcode: "62704", countryCode: "US", phone: "+1 217 555 0100" };

function fake(routes: Array<(url: string, init: RequestInit) => Response | null>) {
  const calls: Array<{ url: string; init: RequestInit; body: unknown }> = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init, body: init.body ? JSON.parse(String(init.body).startsWith("{") ? String(init.body) : "null") : null });
    for (const r of routes) {
      const res = r(url, init);
      if (res) return res;
    }
    return new Response("unexpected", { status: 500 });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const token = (url: string) => (url.endsWith("/openid-connect/token") ? Response.json({ access_token: "tok", expires_in: 3600 }) : null);
const lulu = (f: typeof fetch) => new LuluPrintProvider({ baseUrl: LULU_SANDBOX, clientKey: "key", clientSecret: "secret", fetchImpl: f, sleep: async () => {} });
const api = (calls: Array<{ url: string; body: unknown }>) => calls.filter((c) => !c.url.endsWith("/token"));

describe("Lulu ordering adapter (no network)", () => {
  it("cancels a print job until Lulu starts on it, and says how far it got when it is too late", async () => {
    const at = (name: string, answer: () => Response) =>
      fake([token, (url, init) => (init.method === "PUT" && url.endsWith("/print-jobs/77/status/") ? answer() : null), (url) => (url.endsWith("/print-jobs/77/") ? Response.json({ id: 77, status: { name } }) : null)]);
    const ok = at("CANCELED", () => Response.json({ name: "CANCELED" }));
    expect(await lulu(ok.f).cancelOrder("77")).toMatchObject({ providerOrderId: "77", status: "cancelled" });
    expect(api(ok.calls)[0]).toMatchObject({ body: { name: "CANCELED" } });
    const no = () => Response.json(["Invalid transition from PRODUCTION_READY to CANCELED requested"], { status: 400 });
    expect(await lulu(at("IN_PRODUCTION", no).f).cancelOrder("77")).toMatchObject({ status: "in_production", providerStatus: "IN_PRODUCTION" });
    expect(await lulu(at("PRODUCTION_READY", no).f).cancelOrder("77")).toMatchObject({ status: "created", providerStatus: "PRODUCTION_READY" });
    // The answer got lost, but the job is cancelled.
    expect((await lulu(at("CANCELED", () => new Response("", { status: 502 })).f).cancelOrder("77")).status).toBe("cancelled");
    // Nothing was cancelled and it isn't too late: say so instead of guessing.
    await expect(lulu(at("PRODUCTION_DELAYED", () => new Response("", { status: 502 })).f).cancelOrder("77")).rejects.toThrow("502");
    // Taking its payment: a no for now, which the worker tries again (not a permanent error).
    const busy = await lulu(at("PAYMENT_IN_PROGRESS", no).f).cancelOrder("77").catch((e) => e);
    expect(busy.message).toBe("Lulu can't cancel it just now (PAYMENT_IN_PROGRESS). Try again in a minute.");
    expect(busy).not.toHaveProperty("permanent");
    // Lulu said yes: looking at the job afterwards can fail or be a moment behind, and it is cancelled all the same.
    const yes = () => Response.json({ name: "CANCELED" });
    expect(await lulu(at("CREATED", yes).f).cancelOrder("77")).toEqual({ providerOrderId: "77", status: "cancelled", providerStatus: "CANCELED" });
    const blind = fake([token, (url, init) => (init.method === "PUT" ? yes() : null), () => new Response("", { status: 502 })]);
    expect(await lulu(blind.f).cancelOrder("77")).toEqual({ providerOrderId: "77", status: "cancelled", providerStatus: "CANCELED" });
  });

  it("lists shipping speeds for the address, cheapest per level, without business-only options", async () => {
    const { f, calls } = fake([
      token,
      (url) =>
        url.endsWith("/shipping-options/")
          ? Response.json([
              { level: "EXPRESS", cost_excl_tax: "39.00", currency: "USD", max_delivery_date: "2026-11-25T00:00:00Z", total_days_min: 6, total_days_max: 8, transit_time: 1, traceable: true },
              { level: "MAIL", cost_excl_tax: "5.99", currency: "USD", min_delivery_date: "2026-11-28", max_delivery_date: "2026-12-04", traceable: false },
              { level: "MAIL", cost_excl_tax: "4.99", currency: "USD", max_delivery_date: "2026-12-05" },
              { level: "GROUND_BUS", cost_excl_tax: "9.00", currency: "USD", business_only: true },
            ])
          : null,
    ]);
    const options = await lulu(f).shippingOptions([{ product, pageCount: 32, quantity: 1 }], address);
    expect(options.map((o) => [o.level, o.costExclTax])).toEqual([
      ["MAIL", 4.99],
      ["EXPRESS", 39],
    ]);
    expect(options[1]).toMatchObject({ arrivalMax: "2026-11-25", daysMin: 6, daysMax: 8, transitDays: 1, traceable: true });
    expect(api(calls)[0].body).toEqual({
      line_items: [{ pod_package_id: product.sku, page_count: 32, quantity: 1 }],
      shipping_address: { country: "US", state: "IL", postcode: "62704", city: "Springfield", street1: "12 Elm Street", street2: "Apt 4", name: "Grandma Rose", phone_number: "+1 217 555 0100" },
      currency: "USD",
    });
  });

  it("quotes print, shipping, fulfillment and tax from a cost calculation, with address corrections", async () => {
    const { f, calls } = fake([
      token,
      (url) =>
        url.endsWith("/print-job-cost-calculations/")
          ? Response.json(
              {
                currency: "USD",
                line_item_costs: [{ total_cost_incl_tax: "17.28" }],
                shipping_cost: { total_cost_incl_tax: "5.39" },
                fulfillment_cost: { total_cost_incl_tax: "0.81" },
                fees: [{ total_cost_incl_tax: "0.50" }],
                total_tax: "1.78",
                total_cost_incl_tax: "23.98",
                shipping_address: { warnings: [{ message: "street1: 12 Elm Street -> 12 Elm St" }], suggested_address: { street1: "12 Elm St", city: "Springfield", postcode: 62704, state_code: "IL", country_code: "US" } },
              },
              { status: 201 },
            )
          : null,
    ]);
    const q = await lulu(f).quote([{ product, pageCount: 32, quantity: 1 }], address, "MAIL");
    expect(q).toMatchObject({ printCost: 17.28, shippingCost: 5.39, fulfillmentCost: 0.81, fees: 0.5, tax: 1.78, total: 23.98, shippingLevel: "MAIL", itemCosts: [17.28] });
    expect(q.addressWarnings).toEqual([{ message: "street1: 12 Elm Street -> 12 Elm St" }]);
    expect(q.suggestedAddress).toMatchObject({ street1: "12 Elm St", postcode: "62704" });
    expect(api(calls)[0].body).toMatchObject({
      shipping_option: "MAIL",
      line_items: [{ pod_package_id: product.sku, page_count: 32, quantity: 1 }],
      shipping_address: { name: "Grandma Rose", street1: "12 Elm Street", city: "Springfield", state_code: "IL", postcode: "62704", country_code: "US", phone_number: "+1 217 555 0100" },
    });
  });

  it("creates a print job with the PDF URLs, product, shipping level and our order id", async () => {
    const { f, calls } = fake([
      token,
      (url, init) =>
        url.endsWith("/print-jobs/") && init.method === "POST"
          ? Response.json({ id: 4242, status: { name: "CREATED", message: "Print-job is currently being validated" }, estimated_shipping_dates: { arrival_max: "2026-12-04" } }, { status: 201 })
          : null,
    ]);
    const state = await lulu(f).createOrder({
      items: [
        {
          product,
          pageCount: 32,
          quantity: 1,
          interiorUrl: "https://pub.example/api/files/i.pdf?sig=1",
          coverUrl: "https://pub.example/api/files/c.pdf?sig=2",
          title: "Oliver and the Giggle-Bell",
          externalId: "order_123",
        },
      ],
      address,
      shippingLevel: "GROUND",
      externalId: "order_123",
      contactEmail: "owner@example.com",
    });
    expect(state).toMatchObject({ providerOrderId: "4242", status: "created", providerStatus: "CREATED", estimatedArrival: "2026-12-04" });
    expect(api(calls)[0].body).toEqual({
      contact_email: "owner@example.com",
      external_id: "order_123",
      shipping_level: "GROUND",
      shipping_address: { name: "Grandma Rose", street1: "12 Elm Street", street2: "Apt 4", city: "Springfield", state_code: "IL", postcode: "62704", country_code: "US", phone_number: "+1 217 555 0100" },
      line_items: [
        {
          external_id: "order_123",
          title: "Oliver and the Giggle-Bell",
          quantity: 1,
          printable_normalization: { pod_package_id: product.sku, cover: { source_url: "https://pub.example/api/files/c.pdf?sig=2" }, interior: { source_url: "https://pub.example/api/files/i.pdf?sig=1" } },
        },
      ],
    });
  });

  it("prices several books together and sends them in one print job (one parcel, one shipping charge)", async () => {
    const { f, calls } = fake([
      token,
      (url) =>
        url.endsWith("/print-job-cost-calculations/")
          ? Response.json(
              {
                currency: "USD",
                line_item_costs: [{ total_cost_incl_tax: "17.28" }, { total_cost_incl_tax: "34.56" }],
                shipping_cost: { total_cost_incl_tax: "7.10" },
                fulfillment_cost: { total_cost_incl_tax: "0.81" },
                fees: [],
                total_tax: "3.10",
                total_cost_incl_tax: "59.75",
              },
              { status: 201 },
            )
          : null,
      (url, init) => (url.endsWith("/print-jobs/") && init.method === "POST" ? Response.json({ id: 77, status: { name: "CREATED" } }, { status: 201 }) : null),
    ]);
    const books = [
      { product, pageCount: 32, quantity: 1 },
      { product, pageCount: 24, quantity: 2 },
    ];
    const q = await lulu(f).quote(books, address, "GROUND");
    expect(q).toMatchObject({ printCost: 51.84, shippingCost: 7.1, total: 59.75, itemCosts: [17.28, 34.56] });
    expect(api(calls)[0].body).toMatchObject({
      shipping_option: "GROUND",
      line_items: [
        { pod_package_id: product.sku, page_count: 32, quantity: 1 },
        { pod_package_id: product.sku, page_count: 24, quantity: 2 },
      ],
    });
    const urls = (n: number) => ({ interiorUrl: `https://pub.example/i${n}.pdf`, coverUrl: `https://pub.example/c${n}.pdf` });
    const state = await lulu(f).createOrder({
      items: [
        { ...books[0], ...urls(1), title: "Book One", externalId: "item_1" },
        { ...books[1], ...urls(2), title: "Book Two", externalId: "item_2" },
      ],
      address,
      shippingLevel: "GROUND",
      externalId: "order_9",
      contactEmail: "owner@example.com",
    });
    expect(state.providerOrderId).toBe("77");
    const job = api(calls)[1].body as { external_id: string; shipping_level: string; line_items: Array<{ external_id: string; title: string; quantity: number; printable_normalization: { interior: { source_url: string } } }> };
    expect(job.external_id).toBe("order_9");
    expect(job.shipping_level).toBe("GROUND");
    expect(job.line_items.map((l) => [l.external_id, l.title, l.quantity, l.printable_normalization.interior.source_url])).toEqual([
      ["item_1", "Book One", 1, "https://pub.example/i1.pdf"],
      ["item_2", "Book Two", 2, "https://pub.example/i2.pdf"],
    ]);
  });

  it("finds an earlier print job by our exact order id (search can match other fields)", async () => {
    const { f, calls } = fake([
      token,
      (url) => (url.includes("/print-jobs/?search=") ? Response.json({ results: [{ id: 1, external_id: "order_1234", status: { name: "CREATED" } }, { id: 2, external_id: "order_123", status: { name: "UNPAID" } }] }) : null),
    ]);
    const found = await lulu(f).findOrderByExternalId("order_123");
    expect(found?.providerOrderId).toBe("2");
    expect(api(calls)[0].url).toBe(`${LULU_SANDBOX}/print-jobs/?search=order_123`);
  });

  it("keeps every parcel's tracking when the books ship in more than one", () => {
    const one = mapLuluJob({ id: 1, status: { name: "SHIPPED" }, line_items: [{ tracking_id: "T1", tracking_urls: ["https://track.example/T1"], carrier_name: "UPS" }, { tracking_id: "T1", tracking_urls: ["https://track.example/T1"] }] });
    expect(one).toMatchObject({ trackingNumber: "T1", trackingUrl: "https://track.example/T1" });
    expect(one.trackings).toBeUndefined();
    const two = mapLuluJob({ id: 1, status: { name: "SHIPPED" }, line_items: [{ tracking_id: "T1", tracking_urls: ["https://track.example/T1"], carrier_name: "UPS" }, { tracking_id: "T2", tracking_urls: ["https://track.example/T2"], carrier_name: "UPS" }] });
    expect(two.trackingNumber).toBe("T1");
    expect(two.trackings).toEqual([
      { number: "T1", url: "https://track.example/T1", carrier: "UPS" },
      { number: "T2", url: "https://track.example/T2", carrier: "UPS" },
    ]);
  });

  it("maps every Lulu status to ours, with a plain-English reason", () => {
    expect(mapLuluJob({ id: 1, status: { name: "UNPAID" } })).toMatchObject({ status: "created", providerStatus: "UNPAID", reason: expect.stringMatching(/Add a card in your Lulu developer account/) });
    expect(mapLuluJob({ id: 1, status: { name: "PRODUCTION_DELAYED" } }).status).toBe("created");
    expect(mapLuluJob({ id: 1, status: { name: "IN_PRODUCTION" } }).status).toBe("in_production");
    expect(mapLuluJob({ id: 1, status: { name: "DELIVERED" } }).status).toBe("delivered");
    expect(mapLuluJob({ id: 1, status: { name: "CANCELED" } }).status).toBe("cancelled");
    const rejected = mapLuluJob({ id: 1, status: { name: "REJECTED", message: "File error." }, line_items: [{ status: { name: "REJECTED", messages: { error: "Interior page size does not match the product." } } }] });
    expect(rejected).toMatchObject({ status: "rejected", reason: "File error. Interior page size does not match the product." });
  });

  it("reads tracking from the status (shipped example in Lulu's docs) or the line items", () => {
    const fromStatus = mapLuluJob({
      id: 42776,
      status: { name: "SHIPPED", line_item_statuses: [{ name: "SHIPPED", messages: { tracking_id: "3d4a_1", tracking_urls: ["https://track.example/3d4a_1"], carrier_name: "Carrier" } }] },
    });
    expect(fromStatus).toMatchObject({ status: "shipped", trackingNumber: "3d4a_1", trackingUrl: "https://track.example/3d4a_1", carrier: "Carrier" });
    const fromItems = mapLuluJob({ id: 9, status: { name: "SHIPPED" }, line_items: [{ tracking_id: "T9", tracking_urls: ["https://t/9"], carrier_name: "UPS" }] });
    expect(fromItems).toMatchObject({ trackingNumber: "T9", trackingUrl: "https://t/9", carrier: "UPS" });
  });

  it("accepts webhooks only with a valid HMAC of the raw body (hex or base64)", async () => {
    const body = JSON.stringify({ topic: "PRINT_JOB_STATUS_CHANGED", data: { id: 77, status: { name: "IN_PRODUCTION" } } });
    const mac = crypto.createHmac("sha256", "secret").update(body).digest();
    const p = lulu(fake([]).f);
    expect(await p.handleWebhook(body, { "lulu-hmac-sha256": mac.toString("hex") })).toMatchObject({ providerOrderId: "77", status: "in_production" });
    expect(await p.handleWebhook(body, { "lulu-hmac-sha256": mac.toString("base64") })).toMatchObject({ status: "in_production" });
    await expect(p.handleWebhook(body, { "lulu-hmac-sha256": "0".repeat(64) })).rejects.toBeInstanceOf(WebhookSignatureError);
    await expect(p.handleWebhook(body, {})).rejects.toBeInstanceOf(WebhookSignatureError);
    // A re-serialized body (different whitespace) no longer matches.
    await expect(p.handleWebhook(JSON.stringify(JSON.parse(body), null, 2), { "lulu-hmac-sha256": mac.toString("hex") })).rejects.toBeInstanceOf(WebhookSignatureError);
    expect(verifyLuluHmac(body, mac.toString("hex"), "")).toBe(false);
    const other = JSON.stringify({ topic: "SOMETHING_ELSE", data: { id: 1 } });
    expect(await p.handleWebhook(other, { "lulu-hmac-sha256": crypto.createHmac("sha256", "secret").update(other).digest("hex") })).toBeNull();
  });

  it("subscribes the status webhook once", async () => {
    const { f, calls } = fake([
      token,
      (url, init) => (url.endsWith("/webhooks/") && init.method === "GET" ? Response.json({ results: [] }) : null),
      (url, init) => (url.endsWith("/webhooks/") && init.method === "POST" ? Response.json({ id: "w1", url: "https://pub.example/api/webhooks/print/lulu", topics: ["PRINT_JOB_STATUS_CHANGED"], is_active: true }, { status: 201 }) : null),
    ]);
    const w = await lulu(f).subscribeWebhook("https://pub.example/api/webhooks/print/lulu");
    expect(w.created).toBe(true);
    expect(api(calls)[1].body).toEqual({ topics: ["PRINT_JOB_STATUS_CHANGED"], url: "https://pub.example/api/webhooks/print/lulu" });
  });
});

describe("refused printer keys", () => {
  it("say which Lulu account the keys must come from, as a setup error", async () => {
    const refused: typeof fetch = async () => new Response("{}", { status: 401 });
    const err = await lulu(refused).shippingOptions([{ product, pageCount: 32, quantity: 1 }], address).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderAuthError);
    expect(err.message).toMatch(/HTTP 401/);
    expect(err.message).toMatch(/developers\.sandbox\.lulu\.com/);
    expect(err.message).toMatch(/LULU_API_BASE=https:\/\/api\.lulu\.com/);
  });
});

describe("Lulu production while live orders are off", () => {
  it("refuses every call to Lulu as a setup problem, but still lists the products", async () => {
    let called = false;
    const f: typeof fetch = async () => {
      called = true;
      return new Response("{}", { status: 200 });
    };
    const p = new LuluPrintProvider({ baseUrl: "https://api.lulu.com", clientKey: "key", clientSecret: "secret", fetchImpl: f, liveBlocked: true });
    const err = await p.shippingOptions([{ product, pageCount: 32, quantity: 1 }], address).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderSetupError);
    expect(err.message).toMatch(/ALLOW_LIVE_ORDERS/);
    expect(called).toBe(false);
    expect((await p.getProducts()).length).toBeGreaterThan(0);
  });

  it("never breaks setting up the printer, so book pages keep working", async () => {
    const keys = ["PRINT_PROVIDER", "LULU_CLIENT_KEY", "LULU_CLIENT_SECRET", "LULU_API_BASE", "ALLOW_LIVE_ORDERS"] as const;
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    Object.assign(process.env, { PRINT_PROVIDER: "lulu", LULU_CLIENT_KEY: "key", LULU_CLIENT_SECRET: "secret", LULU_API_BASE: "https://api.lulu.com", ALLOW_LIVE_ORDERS: "false" });
    resetConfigCache();
    resetProviders();
    try {
      const router = getPrintRouter();
      expect((await router.defaultProduct("square-8.5")).pageRules).toBeTruthy();
      const err = await router.provider("lulu").shippingOptions([{ product, pageCount: 32, quantity: 1 }], address).catch((e) => e);
      expect(err).toBeInstanceOf(ProviderSetupError);
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
      resetConfigCache();
      resetProviders();
    }
  });
});
