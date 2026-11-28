import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { resetConfigCache } from "@/lib/config";
import { getStorage } from "@/lib/storage";
import { getEmailProvider, resetProviders } from "@/lib/providers/registry";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { hasMetadata } from "@/lib/images/process";
import { deleteAccount } from "@/lib/accounts/deleteAccount";
import { containsCardNumber, createSupportRequest, luluClaimText, getSupportRequest, priorityFor, supportSubject, updateSupportRequest } from "@/lib/support/service";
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
  it("spots card numbers (Luhn-valid 13 to 19 digits) but not phone numbers or order numbers", () => {
    expect(containsCardNumber("my card is 4242 4242 4242 4242 thanks")).toBe(true);
    expect(containsCardNumber("4242-4242-4242-4242")).toBe(true);
    expect(containsCardNumber("call me on 217 555 0100")).toBe(false);
    expect(containsCardNumber("order 1234567890123456")).toBe(false); // fails the Luhn check
  });

  it("sets priority from the category, and only raises it for a double charge or a late order", () => {
    expect(priorityFor("safety", {})).toBe("P0");
    expect(priorityFor("privacy", {})).toBe("P1");
    expect(priorityFor("billing", { kind: "refund" })).toBe("P2");
    expect(priorityFor("billing", { kind: "twice" })).toBe("P1");
    expect(priorityFor("where", { order: { status: "shipped", estimatedArrival: "2026-11-01" }, today: "2026-11-28" })).toBe("P2");
    expect(priorityFor("where", { order: { status: "delivered", estimatedArrival: "2026-11-01" }, today: "2026-11-28" })).toBe("P3");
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
    expect(ack.replyTo).toBe(SUPPORT);

    // The admin page's claim block has what Lulu needs.
    const claim = await luluClaimText((await getSupportRequest(saved.id))!);
    expect(claim).toContain("Lulu print job: LULU-12345");
    expect(claim).toContain("Problem: There is a printing or binding fault");
    expect(claim).toMatch(/Photos:\n.+\n.+/);
  });

  it("only attaches the parent's own order, and asks for one when they have orders", async () => {
    const someoneElse = await makeUser("other@example.com");
    const theirs = await shippedOrder(someoneElse.id);
    const user = await makeUser("parent@example.com");
    await shippedOrder(user.id);
    const res = await createSupportRequest({ user, category: "where", orderId: theirs.id, message: "Where is my book please?" });
    expect(res).toMatchObject({ ok: false, errors: { orderId: expect.any(String) } });
    expect(await db.supportRequest.count()).toBe(0);
  });

  it("raises a late order to P2 and a double charge to P1", async () => {
    const user = await makeUser("parent@example.com");
    const late = await shippedOrder(user.id, { estimatedArrival: "2020-01-01" });
    const a = await createSupportRequest({ user, category: "where", orderId: late.id, message: "It still hasn't come, can you check?" });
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

    delete process.env.ADMIN_EMAILS;
    resetConfigCache();
    const res2 = await createSupportRequest({ user, category: "account", message: "Still can't sign in today." });
    expect((await db.supportRequest.findUniqueOrThrow({ where: { reference: (res2 as { reference: string }).reference } })).emailedAt).toBeNull();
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
