import { expect, type Page } from "@playwright/test";

/**
 * Notes how each photo this page sends goes up. Call it before the first page opens, and the function it gives
 * back once photos were sent: every one must have gone as text (lib/images/photoText.ts).
 */
export async function photosAsText(page: Page) {
  const seen: string[] = [];
  await page.exposeFunction("notePhoto", (head: string) => void seen.push(head));
  await page.addInitScript(() => {
    const send = window.fetch;
    window.fetch = async (to, init) => {
      if (init?.body instanceof FormData)
        for (const v of init.body.values())
          if (v instanceof File && v.size > 0) await (window as unknown as { notePhoto: (head: string) => Promise<void> }).notePhoto(await v.slice(0, 16).text());
      return send(to, init);
    };
  });
  return (atLeast = 1) => {
    expect(seen.length).toBeGreaterThanOrEqual(atLeast);
    for (const head of seen) expect(head).toBe("storystar-photo:");
  };
}
