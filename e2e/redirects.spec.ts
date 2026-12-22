import { expect, test } from "@playwright/test";

/**
 * A page that sends the visitor elsewhere answers with a real redirect (307), not a page that starts
 * to load and then redirects itself with a script (a 200 holding NEXT_REDIRECT): that comes from a
 * loading screen around a page whose own check redirects (tests/real-redirects.test.ts).
 */
test("pages that send a visitor on answer with a real redirect", async ({ request }) => {
  // Only ever sends the visitor on: to Welcome (not yet past the grown-ups check) or the character page.
  const person = await request.get("/children/no-such-person", { maxRedirects: 0 });
  expect(person.status()).toBe(307);
  expect(new URL(person.headers().location, "http://x").pathname).toMatch(/^\/(welcome|children\/no-such-person\/character)$/);
  for (const page of ["/", "/people/new", "/signin"]) {
    const res = await request.get(page, { maxRedirects: 0 });
    // Shown (200) or sent on (307): never a page that redirects itself once its script runs.
    expect([200, 307], page).toContain(res.status());
    if (res.status() === 200) expect(await res.text(), page).not.toContain("NEXT_REDIRECT");
  }
});
