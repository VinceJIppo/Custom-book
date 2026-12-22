import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { resetProviders } from "@/lib/providers/registry";
import { notifyOrderStatus } from "@/lib/orders/notify";
import { makeUser, RecordingEmail, resetDb } from "./helpers";

describe("order emails for several books", () => {
  let mail: RecordingEmail;
  beforeEach(async () => {
    await resetDb();
    mail = new RecordingEmail();
    resetProviders({ email: mail });
  });
  afterEach(() => resetProviders());

  async function orderOf(books: Array<[string, number, number]>) {
    const user = await makeUser("parent@example.com");
    const order = await db.order.create({
      data: { userId: user.id, provider: "mock", bookTitle: books[0][0], status: "paid", totalCents: 30016, trackingUrl: "https://track.example/abc" },
    });
    for (const [i, [bookTitle, pageCount, quantity]] of books.entries()) {
      await db.orderItem.create({ data: { orderId: order.id, bookTitle, pageCount, quantity, position: i, productId: "hardcover-8.5" } as never });
    }
    return order;
  }

  it("lists each book on its own row, like the order page, instead of one long sentence", async () => {
    const order = await orderOf([
      ["Riley and the Puddle Full of Sky", 24, 1],
      ["Theo and the Twisty Tree", 20, 2],
      ["Gigi and Papa and the Secret of Kettle Lane", 24, 1],
    ]);
    await notifyOrderStatus(order, "paid");
    const m = mail.to("parent@example.com")[0];
    expect(m.subject).toBe("Order confirmed: Riley and the Puddle Full of Sky");
    // The words, then one row per book: its title, its pages and its copies.
    expect(m.html).toContain("we&#39;re sending your 4 books to the printer:");
    for (const t of ["Riley and the Puddle Full of Sky", "Theo and the Twisty Tree", "Gigi and Papa and the Secret of Kettle Lane"]) expect(m.html).toContain(`${t}<br><span`);
    expect(m.html).toContain(">2 copies</td>");
    expect(m.html).toContain(">24 pages</span>");
    expect(m.html).not.toContain("&quot; and &quot;");
    expect(m.text).toContain("- Theo and the Twisty Tree (20 pages): 2 copies");
    expect(m.text).toContain("They're printed together and shipped together.");

    await notifyOrderStatus(order, "shipped");
    const shipped = mail.to("parent@example.com")[1];
    expect(shipped.html).toContain("Good news: your books have been printed and shipped:");
    expect(shipped.html).toContain("Theo and the Twisty Tree<br><span");
    // The tracking page is still a link, under the list.
    expect(shipped.html).toMatch(/<a href="https:\/\/track\.example\/abc"/);
    expect(shipped.html.indexOf("Theo and the Twisty Tree")).toBeLessThan(shipped.html.indexOf("track.example"));

    await notifyOrderStatus(order, "delivered");
    expect(mail.to("parent@example.com")[2].text).toContain("- Gigi and Papa and the Secret of Kettle Lane (24 pages): 1 copy");
  });

  it("keeps a one-book order's email as it was", async () => {
    const order = await orderOf([["Siena and the Plum Tree", 24, 1]]);
    await notifyOrderStatus(order, "paid");
    const m = mail.to("parent@example.com")[0];
    expect(m.text).toContain('we\'re sending "Siena and the Plum Tree" to the printer.');
    expect(m.html).not.toContain(">1 copy</td>");
  });
});
