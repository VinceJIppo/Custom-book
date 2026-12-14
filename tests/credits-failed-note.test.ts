import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import type { User } from "@prisma/client";
import { resetConfigCache } from "@/lib/config";
import { resetProviders } from "@/lib/providers/registry";
import { MockEmailProvider } from "@/lib/providers/email/mock";
import { chargeUsage } from "@/lib/credits";
import { makeUser, resetDb } from "./helpers";

// The page reads the signed-in person from the session; here it's whoever the test says.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/session", () => ({ requireOnboardedUser: async () => session.user }));
// Needs the browser's app router, which isn't there when a page is rendered on its own.
vi.mock("@/components/AutoRefresh", () => ({ AutoRefresh: () => null }));

import CreditsPage from "@/app/credits/page";

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

const html = async (page: Promise<ReactElement>) => renderToStaticMarkup(await page);

beforeEach(async () => {
  await resetDb();
  resetProviders({ email: new MockEmailProvider() });
  setEnv({ CREDITS_ENABLED: "true" });
});
afterEach(() => {
  setEnv({ CREDITS_ENABLED: undefined });
  resetProviders();
});

describe("the Credits page history", () => {
  it("names a failed photo check in plain words and says it was a try that didn't finish", async () => {
    session.user = await makeUser("parent@example.com");
    // As lib/credits/spend.ts charges a paid call that failed.
    await chargeUsage(session.user.id, 0.03, { note: "photo.check (failed)" });
    await chargeUsage(session.user.id, 0.02, { note: "photo.check" });
    const page = await html(CreditsPage({ searchParams: Promise.resolve({}) }));
    const history = /data-testid="credit-history"[\s\S]*?<\/table>/.exec(page)?.[0] ?? "";
    expect(history).not.toContain("photo.check");
    expect(history.match(/Checking a photo/g)).toHaveLength(2);
    // Only the failed one: "(a try that didn't finish)", as the page renders the apostrophe.
    expect(history.split(" (a try that didn&#x27;t finish)")).toHaveLength(2);
  });
});
