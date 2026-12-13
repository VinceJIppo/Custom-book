import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => "/children/abc/character",
}));

import ErrorPage from "@/app/error";

const render = (error: unknown) => renderToStaticMarkup(createElement(ErrorPage, { error, retry: () => {} }));

describe("the error page", () => {
  it("says the connection dropped (never 'something went wrong on our side') when a request got no answer", () => {
    // Safari, Chrome and Firefox name a dropped request differently; Next.js says so for a reply that isn't its own.
    for (const error of [new TypeError("Load failed"), new TypeError("Failed to fetch"), new TypeError("NetworkError when attempting to fetch resource."), new Error("An unexpected response was received from the server.")]) {
      const html = render(error);
      expect(html, error.message).toContain('data-testid="error-connection"');
      expect(html).toContain("We couldn&#x27;t reach StoryStar");
      expect(html).toContain("Check your signal and try again. Your books and photos are safe.");
      expect(html).not.toContain("Something went wrong on our side");
    }
  });

  it("keeps the other pages as they were: a page from before an update, and a real error with its reference", () => {
    expect(render(Object.assign(new Error("Server Action \"7f\" was not found on the server."), { name: "UnrecognizedActionError" }))).toContain("StoryStar was just updated");
    const real = render(Object.assign(new Error("boom"), { digest: "123abc" }));
    expect(real).toContain("Something went wrong on our side");
    expect(real).toContain("Reference: 123abc");
    // An ordinary TypeError from a bug is not a dropped connection.
    expect(render(new TypeError("Cannot read properties of undefined"))).toContain("Something went wrong on our side");
  });
});
