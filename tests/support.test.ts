import sharp from "sharp";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { getStorage } from "@/lib/storage";
import { getEmailProvider, resetProviders } from "@/lib/providers/registry";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { hasMetadata } from "@/lib/images/process";
import { deleteAccount } from "@/lib/accounts/deleteAccount";
import {
  containsCardNumber,
  createSupportRequest,
  getSupportRequest,
  hashIp,
  listSupportRequests,
  luluClaimText,
  priorityFor,
  redactSignInLinks,
  sendSupportInboxEmail,
  supportSubject,
  updateSupportRequest,
} from "@/lib/support/service";
import { clientIpFrom, ipBucket, isCloudflareIp } from "@/lib/support/clientIp";
import { CATEGORIES } from "@/lib/support/categories";
import ContactSent from "@/app/contact/sent/page";
import { makeUser, resetDb } from "./helpers";

const SUPPORT = "support@storystar.test";
const mail = () => getEmailProvider() as MockEmailProvider;

async function photoWithLocation() {
  return sharp({ create: { width: 900, height: 700, channels: 3, background: "#8899aa" } })
    .withMetadata({ exif: { IFD0: { Copyright: "Family" } } })
    .jpeg()
    .toBuffer();
}

async function shippedOrder(userId: string, extra: Partial<{ status: string; estimatedArrival: string }> = {}) {
  return db.order.create({
    data: { userId, provider: "mock", providerOrderId: "LULU-12345", bookTitle: "Theo and the Snow House", status: extra.status ?? "shipped", paidAt: new Date(), estimatedArrival: extra.estimatedArrival ?? null },
  });
}

describe("contact page triage rules", () => {
  it("spots card numbers (a card network's prefix and length, passing the Luhn check) but not phone, order or tracking numbers", () => {
    expect(containsCardNumber("my card is 4242 4242 4242 4242 thanks")).toBe(true);
    expect(containsCardNumber("4242-4242-4242-4242")).toBe(true);
    expect(containsCardNumber("card 4111111111111111 12 27")).toBe(true);
    expect(containsCardNumber("amex 3782 822463 10005")).toBe(true);
    expect(containsCardNumber("5555555555554444")).toBe(true);
    expect(containsCardNumber("call me on 217 555 0100")).toBe(false);
    expect(containsCardNumber("order 1234567890123456")).toBe(false); // fails the Luhn check
    // Carrier tracking numbers: long digit runs that the old check flagged about 1 time in 10.
    for (const tracking of ["9400111899223197428490", "9405 5036 9930 0123 4567 89", "420902109400111899223197428490", "123456789012", "794644790132555", "1Z999AA10123456784"]) {
      expect(containsCardNumber(`Tracking ${tracking}`), tracking).toBe(false);
    }
  });

  it("hides the code in a pasted sign-in link", () => {
    expect(redactSignInLinks("I used https://storystar.example/signin/verify?email=a%40b.com&token=abc123DEF_- and it failed")).toBe(
      "I used https://storystar.example/signin/verify?email=a%40b.com&token=[removed] and it failed",
    );
    expect(redactSignInLinks("no links here")).toBe("no links here");
  });

  it("reads the visitor's address from the hop that reached us, trusting Cloudflare's header only from Cloudflare", () => {
    const h = (o: Record<string, string>) => ({ get: (k: string) => o[k] ?? null });
    // Sent straight to the host: a made-up Cloudflare header and a made-up first hop are ignored.
    expect(clientIpFrom(h({ "x-forwarded-for": "1.2.3.4, 203.0.113.9", "cf-connecting-ip": "9.9.9.9" }))).toBe("203.0.113.9");
    // Through Cloudflare: the last hop is Cloudflare, so its header names the visitor.
    expect(clientIpFrom(h({ "x-forwarded-for": "198.51.100.7, 172.70.1.2", "cf-connecting-ip": "198.51.100.7" }))).toBe("198.51.100.7");
    expect(clientIpFrom(h({ "x-real-ip": "198.51.100.8" }))).toBe("198.51.100.8");
    expect(clientIpFrom(h({}))).toBeNull();
    expect(isCloudflareIp("104.16.1.1")).toBe(true);
    expect(isCloudflareIp("2606:4700:10::1")).toBe(true);
    expect(isCloudflareIp("8.8.8.8")).toBe(false);
    // IPv6 addresses count per /64, so one home can't get around the limit by changing addresses.
    expect(ipBucket("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2::/64");
    expect(hashIp("2001:db8:1:2::5")).toBe(hashIp("2001:db8:1:2:ffff:ffff:ffff:ffff"));
    expect(hashIp("2001:db8:1:3::5")).not.toBe(hashIp("2001:db8:1:2::5"));
    expect(ipBucket("::ffff:203.0.113.9")).toBe("203.0.113.9");
  });

  it("sets priority from the category, and only raises it for a double charge, a mistake in a just-paid order, a wrong address or a late order", () => {
    expect(priorityFor("safety", {})).toBe("P0");
    expect(priorityFor("privacy", {})).toBe("P1");
    expect(priorityFor("billing", { kind: "refund" })).toBe("P2");
    expect(priorityFor("billing", { kind: "twice" })).toBe("P1");
    expect(priorityFor("billing", { kind: "cancel" })).toBe("P1");
    expect(priorityFor("where", { kind: "address" })).toBe("P1");
    expect(priorityFor("where", { kind: "status", order: { status: "shipped", estimatedArrival: "2026-11-01" }, today: "2026-11-28" })).toBe("P2");
    expect(priorityFor("where", { kind: "status", order: { status: "shipped", estimatedArrival: "2026-12-01" }, today: "2026-11-28" })).toBe("P3");
    // Only orders still on their way can be late.
    for (const status of ["delivered", "cancelled", "refunded", "rejected", "failed"]) {
      expect(priorityFor("where", { kind: "status", order: { status, estimatedArrival: "2026-11-01" }, today: "2026-11-28" }), status).toBe("P3");
    }
    expect(priorityFor("other", {})).toBe("P4");
  });

  it("puts the tags first in the subject so inbox filters can match them", () => {
    expect(supportSubject({ priority: "P0", category: "safety", reference: "SS-ABCDE", message: "Page 3 shows something odd\nmore", orderId: null })).toBe("[P0][Safety] Page 3 shows something odd (SS-ABCDE)");
    expect(supportSubject({ priority: "P2", category: "damaged", reference: "SS-ABCDE", message: "Bent corner", orderId: "cm1234567890abcdef" })).toBe("[P2][Damaged] Order 90ABCDEF: Bent corner (SS-ABCDE)");
  });
});

describe("contact page requests", () => {
  beforeEach(async () => {
    await resetDb();
    resetProviders({ email: new MockEmailProvider() });
    process.env.SUPPORT_EMAIL = SUPPORT;
    process.env.SUPPORT_RESPONSE_TIME = "within 2 business days";
    resetConfigCache();
  });
  afterEach(() => {
    delete process.env.SUPPORT_EMAIL;
    delete process.env.SUPPORT_RESPONSE_TIME;
    delete process.env.ADMIN_EMAILS;
    resetConfigCache();
  });

  it("saves a damaged-book report with clean photos, emails support (parent as reply-to) and acknowledges the parent", async () => {
    const user = await makeUser("parent@example.com");
    const order = await shippedOrder(user.id);
    const photo = await photoWithLocation();
    expect(await hasMetadata(photo)).toBe(true);
    const res = await createSupportRequest({ user, category: "damaged", kind: "print", orderId: order.id, message: "Pages 4 and 5 are stuck together and smudged.", photos: [photo, photo] });
    if (!res.ok) throw new Error(res.message);
    expect(res.reference).toMatch(/^SS-[A-Z0-9]{5}$/);
    const saved = await db.supportRequest.findUniqueOrThrow({ where: { reference: res.reference! } });
    expect(saved).toMatchObject({ category: "damaged", priority: "P2", status: "new", orderId: order.id, userId: user.id, email: "parent@example.com" });
    expect(saved.emailedAt).not.toBeNull();
    const keys = saved.photoKeys as string[];
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(new RegExp(`^users/${user.id}/support/`));
    const stored = await getStorage().get(keys[0]);
    expect(await hasMetadata(stored!.data)).toBe(false);

    const toSupport = mail().lastTo(SUPPORT)!;
    expect(toSupport.subject).toBe(`[P2][Damaged] Order ${order.id.slice(-8).toUpperCase()}: Pages 4 and 5 are stuck together and smudged. (${res.reference})`);
    expect(toSupport.replyTo).toBe("parent@example.com");
    expect(toSupport.text).toContain("There is a printing or binding fault");
    expect(toSupport.text).toContain(`/admin/support/${saved.id}`);
    const ack = mail().lastTo("parent@example.com")!;
    expect(ack.subject).toBe(`We got your message (${res.reference})`);
    expect(ack.text).toContain("We reply within 2 business days.");
    // A signed-in parent's address is proven, so their copy repeats what they wrote.
    expect(ack.text).toContain("Pages 4 and 5 are stuck together and smudged.");
    expect(ack.replyTo).toBe(SUPPORT);

    // The admin page's claim block has what Lulu needs, in words (not our internal codes).
    const claim = await luluClaimText((await getSupportRequest(saved.id))!);
    expect(claim).toContain("Lulu print job: LULU-12345");
    expect(claim).toContain("Order status: Shipped");
    expect(claim).not.toContain("Shipped: ");
    expect(claim).toContain("Problem: There is a printing or binding fault");
    expect(claim).toMatch(/Photos:\n.+\n.+/);
  });

  it("never keeps the key of a digital gift: a message sent from its page says only which kind of page it was", async () => {
    const user = await makeUser("parent@example.com");
    const res = await createSupportRequest({ user, category: "other", kind: "question", message: "The page said something went wrong.", fromPath: `/gift/${"k".repeat(24)}` });
    if (!res.ok) throw new Error(res.message);
    expect(await db.supportRequest.findUniqueOrThrow({ where: { reference: res.reference! } })).toMatchObject({ fromPath: "/gift/[key]" });
    expect(JSON.stringify(mail().lastTo(SUPPORT))).not.toContain("k".repeat(24));
  });

  it("only attaches the parent's own order, and asks for one when they have orders", async () => {
    const someoneElse = await makeUser("other@example.com");
    const theirs = await shippedOrder(someoneElse.id);
    const user = await makeUser("parent@example.com");
    await shippedOrder(user.id);
    const res = await createSupportRequest({ user, category: "where", kind: "status", orderId: theirs.id, message: "Where is my book please?" });
    expect(res).toMatchObject({ ok: false, errors: { orderId: expect.any(String) } });
    expect(await db.supportRequest.count()).toBe(0);
  });

  it("raises a late order to P2 and a double charge to P1", async () => {
    const user = await makeUser("parent@example.com");
    const late = await shippedOrder(user.id, { estimatedArrival: "2020-01-01" });
    const a = await createSupportRequest({ user, category: "where", kind: "status", orderId: late.id, message: "It still hasn't come, can you check?" });
    const b = await createSupportRequest({ user, category: "billing", kind: "twice", message: "I see two charges for the same book on Nov 3." });
    const rows = await db.supportRequest.findMany({ orderBy: { createdAt: "asc" } });
    expect(a.ok && b.ok).toBe(true);
    expect(rows.map((r) => r.priority)).toEqual(["P2", "P1"]);
  });

  it("refuses card numbers, and never saves them", async () => {
    const user = await makeUser("parent@example.com");
    const res = await createSupportRequest({ user, category: "billing", kind: "refund", message: "Refund to card 4242 4242 4242 4242 please" });
    expect(res).toMatchObject({ ok: false, errors: { message: expect.stringMatching(/card number/) } });
    expect(await db.supportRequest.count()).toBe(0);
  });

  it("lets visitors write with an email, drops bots that fill the hidden field, and rate-limits per network address", async () => {
    expect(await createSupportRequest({ user: null, category: "other", message: "Do you ship to Japan at all?", ip: "203.0.113.9" })).toMatchObject({ ok: false, errors: { email: expect.any(String) } });
    expect(await createSupportRequest({ user: null, category: "other", email: "x@y.com", message: "Buy cheap watches now!!!", honeypot: "http://spam", ip: "203.0.113.9" })).toEqual({ ok: true, reference: null });
    expect(await db.supportRequest.count()).toBe(0);
    for (let i = 0; i < 5; i++) {
      const r = await createSupportRequest({ user: null, category: "other", email: "visitor@example.com", message: `Question number ${i} about gifts`, orderNumber: "ABCD1234", ip: "203.0.113.9" });
      expect(r.ok).toBe(true);
    }
    const sixth = await createSupportRequest({ user: null, category: "other", email: "visitor@example.com", message: "One more question about gifts", ip: "203.0.113.9" });
    expect(sixth).toMatchObject({ ok: false, message: expect.stringMatching(/last hour/) });
    // A different address isn't affected, and the network address itself is never stored.
    expect((await createSupportRequest({ user: null, category: "other", email: "else@example.com", message: "A question about gift notes", ip: "198.51.100.4" })).ok).toBe(true);
    const row = await db.supportRequest.findFirstOrThrow({ where: { email: "else@example.com" } });
    expect(row.ipHash).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(row)).not.toContain("198.51.100.4");
  });

  it("goes to the admins when no support address is set, and flags a request whose email didn't go out", async () => {
    delete process.env.SUPPORT_EMAIL;
    process.env.ADMIN_EMAILS = "owner@example.com";
    resetConfigCache();
    const user = await makeUser("parent@example.com");
    const res = await createSupportRequest({ user, category: "account", message: "My sign-in link says it expired." });
    expect(mail().lastTo("owner@example.com")?.subject).toMatch(/^\[P3\]\[Account\]/);
    expect((await db.supportRequest.findUniqueOrThrow({ where: { reference: (res as { reference: string }).reference } })).emailedAt).not.toBeNull();

    // The parent's replies go to the inbox that got the request.
    expect(mail().lastTo("parent@example.com")?.replyTo).toBe("owner@example.com");

    delete process.env.ADMIN_EMAILS;
    resetConfigCache();
    const res2 = await createSupportRequest({ user, category: "account", message: "Still can't sign in today." });
    const unsent = await db.supportRequest.findUniqueOrThrow({ where: { reference: (res2 as { reference: string }).reference } });
    expect(unsent.emailedAt).toBeNull();
    // With nowhere for replies to go, the parent's copy doesn't promise that replying works.
    expect(mail().lastTo("parent@example.com")?.text).not.toContain("reply to this email");

    // "Send it again" (admin) sends only the support email: the parent never gets a second copy.
    process.env.ADMIN_EMAILS = "owner@example.com";
    resetConfigCache();
    const before = mail().sent.filter((m) => m.to === "parent@example.com").length;
    expect(await sendSupportInboxEmail(unsent)).toBe(true);
    expect(mail().sent.filter((m) => m.to === "parent@example.com").length).toBe(before);
    expect((await db.supportRequest.findUniqueOrThrow({ where: { id: unsent.id } })).emailedAt).not.toBeNull();
  });

  it("never sends a visitor's own words back to the address they typed, and sends a visitor at most two copies a day", async () => {
    for (let i = 0; i < 3; i++) {
      const r = await createSupportRequest({ user: null, category: "other", email: "Someone@Example.com", name: "Click here", orderNumber: "WIN-A-PRIZE", message: `Visit https://phish.example/${i} for a prize`, ip: `203.0.113.${i + 1}` });
      expect(r.ok).toBe(true);
    }
    const copies = mail().sent.filter((m) => m.to === "someone@example.com");
    expect(copies).toHaveLength(2);
    for (const c of copies) {
      expect(`${c.subject}\n${c.text}\n${c.html}`).not.toMatch(/phish|prize|Click here|WIN-A-PRIZE/i);
      expect(c.text).toMatch(/Your reference is SS-/);
    }
    // The support inbox still gets every message in full.
    expect(mail().sent.filter((m) => m.to === SUPPORT && m.text.includes("phish.example"))).toHaveLength(3);
  });

  it("checks a visitor's email properly, and limits visitors with no address and all visitors together", async () => {
    for (const email of ["a@b.c?subject=x", "<x@y.com>", "x@y", "x y@z.com"]) {
      expect(await createSupportRequest({ user: null, category: "other", email, message: "A question about gift notes", ip: "203.0.113.9" }), email).toMatchObject({ ok: false, errors: { email: expect.any(String) } });
    }
    // No address at all: one shared bucket, not "no limit".
    for (let i = 0; i < 5; i++) expect((await createSupportRequest({ user: null, category: "other", email: `v${i}@example.com`, message: "A question about gift notes", ip: null })).ok).toBe(true);
    expect(await createSupportRequest({ user: null, category: "other", email: "v9@example.com", message: "A question about gift notes", ip: null })).toMatchObject({ ok: false, message: expect.stringMatching(/last hour/) });

    process.env.SUPPORT_VISITOR_MAX_PER_HOUR = "7";
    resetConfigCache();
    try {
      expect((await createSupportRequest({ user: null, category: "other", email: "w1@example.com", message: "A question about gift notes", ip: "198.51.100.1" })).ok).toBe(true);
      expect((await createSupportRequest({ user: null, category: "other", email: "w2@example.com", message: "A question about gift notes", ip: "198.51.100.2" })).ok).toBe(true);
      expect(await createSupportRequest({ user: null, category: "other", email: "w3@example.com", message: "A question about gift notes", ip: "198.51.100.3" })).toMatchObject({ ok: false, message: expect.stringMatching(/sign in/) });
      // Signed-in parents are never held up by visitors.
      const user = await makeUser("parent@example.com");
      expect((await createSupportRequest({ user, category: "other", message: "A question about gift notes" })).ok).toBe(true);
    } finally {
      delete process.env.SUPPORT_VISITOR_MAX_PER_HOUR;
      resetConfigCache();
    }
  });

  it("takes photos only with one of the parent's paid orders, and hides a pasted sign-in code", async () => {
    const user = await makeUser("parent@example.com");
    const res = await createSupportRequest({
      user,
      category: "damaged",
      kind: "damaged",
      message: "The cover is bent. My link was /signin/verify?email=p%40e.com&token=SECRET123 by the way.",
      photos: [await photoWithLocation()],
    });
    if (!res.ok) throw new Error(res.message);
    const saved = await db.supportRequest.findUniqueOrThrow({ where: { reference: res.reference! } });
    expect(saved.photoKeys).toEqual([]);
    expect(saved.message).not.toContain("SECRET123");
    expect(mail().sent.some((m) => m.text.includes("SECRET123"))).toBe(false);
  });

  it("lists the most urgent first, then the oldest, and says how many there are", async () => {
    const user = await makeUser("parent@example.com");
    await createSupportRequest({ user, category: "other", message: "An idea for a new story world." });
    await createSupportRequest({ user, category: "safety", message: "Page 3 shows something odd to me." });
    await createSupportRequest({ user, category: "account", message: "My sign-in link says it expired." });
    const { rows, total } = await listSupportRequests();
    expect(total).toBe(3);
    expect(rows.map((r) => r.priority)).toEqual(["P0", "P3", "P4"]);
  });

  it("marks a request resolved, and deleting the account deletes its requests and photos", async () => {
    const user = await makeUser("parent@example.com");
    const order = await shippedOrder(user.id, { status: "delivered" });
    const res = await createSupportRequest({ user, category: "damaged", kind: "damaged", orderId: order.id, message: "The corner arrived crushed.", photos: [await photoWithLocation()] });
    const saved = await db.supportRequest.findUniqueOrThrow({ where: { reference: (res as { reference: string }).reference } });
    const resolved = await updateSupportRequest(saved.id, { status: "resolved", adminNote: "Lulu reprinting" });
    expect(resolved.resolvedAt).not.toBeNull();
    expect((await updateSupportRequest(saved.id, { status: "new" })).resolvedAt).toBeNull();

    const key = (saved.photoKeys as string[])[0];
    expect(await getStorage().exists(key)).toBe(true);
    expect((await deleteAccount(user.id)).ok).toBe(true);
    expect(await db.supportRequest.count({ where: { id: saved.id } })).toBe(0);
    expect(await getStorage().exists(key)).toBe(false);
  });
});

describe("the reply time", () => {
  beforeEach(async () => {
    await resetDb();
    resetProviders({ email: new MockEmailProvider() });
    process.env.SUPPORT_EMAIL = SUPPORT;
    delete process.env.SUPPORT_RESPONSE_TIME;
    resetConfigCache();
  });
  afterEach(() => {
    delete process.env.SUPPORT_EMAIL;
    delete process.env.SUPPORT_RESPONSE_TIME;
    resetConfigCache();
  });

  const sent = async () => renderToStaticMarkup(await ContactSent({ searchParams: Promise.resolve({ ref: "SS-ABCDE" }) }));

  it("is within 2 business days while SUPPORT_RESPONSE_TIME is empty, on the sent page and in the parent's copy", async () => {
    expect(await sent()).toContain("We reply within 2 business days.");
    const user = await makeUser("parent@example.com");
    await createSupportRequest({ user, category: "account", message: "My sign-in link says it expired." });
    expect(mail().lastTo("parent@example.com")!.text).toContain("We reply within 2 business days.");
  });

  it("uses the setting's words when it is set", async () => {
    process.env.SUPPORT_RESPONSE_TIME = "within 1 business day";
    resetConfigCache();
    expect(await sent()).toContain("We reply within 1 business day.");
  });
});

describe("the Payments and refunds choices", () => {
  it("offer to cancel or fix an order just paid for, and nothing about credits", () => {
    const labels = CATEGORIES.billing.asks.kind!.options.map((o) => o.label);
    expect(labels).toContain("Cancel or fix an order I just paid for");
    for (const l of labels) expect(l, l).not.toMatch(/credit/i);
  });
});
