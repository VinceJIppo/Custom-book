import { afterEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import { answerWithin, VISITOR_CALL, visitorCallLimits, whileVisitorWaits } from "@/lib/visitorWait";
import { ClaudeJson, realCaller, type ModelCaller } from "@/lib/providers/anthropic/client";

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("work a visitor waits for", () => {
  it("AI calls inside it see the visitor limits (through awaits); background work sees none", async () => {
    expect(visitorCallLimits()).toBeUndefined();
    const seen = await whileVisitorWaits(async () => {
      await tick(5);
      return visitorCallLimits();
    });
    expect(seen).toEqual({ timeoutMs: 45_000, maxRetries: 1, maxAttempts: 2 });
    expect(seen).toBe(VISITOR_CALL);
    expect(visitorCallLimits()).toBeUndefined();
  });

  it("an answer that keeps coming back unusable gets 2 tries while a visitor waits, and 3 in the background", async () => {
    let calls = 0;
    const caller: ModelCaller = async () => {
      calls++;
      return { text: "{", stopReason: "end_turn", model: "claude-sonnet-5-5", usage: { input_tokens: 10, output_tokens: 10 } };
    };
    const claude = new ClaudeJson({ model: "claude-sonnet-5-5", effort: "low", fallbacks: false, caller });
    const wire = z.object({ text: z.string() });
    const ask = () => claude.generate({ label: "test", system: "s", build: () => "c", wire, schema: wire, maxTokens: 100 });
    await expect(ask()).rejects.toThrow(/failed after 3 attempts/);
    expect(calls).toBe(3);
    calls = 0;
    await expect(whileVisitorWaits(ask)).rejects.toThrow(/failed after 2 attempts/);
    expect(calls).toBe(2);
  });
});

/** A stand-in for the AI service that takes requests and never answers them. */
async function silentService() {
  let requests = 0;
  const server = http.createServer(() => {
    requests++;
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = realCaller({ model: "claude-sonnet-5-5", effort: "low", fallbacks: false, apiKey: "test-key" });
  const ask = () => call({ system: "s", content: "c", format: { type: "json_schema", schema: { type: "object" } }, maxTokens: 10 });
  const stop = async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    delete process.env.ANTHROPIC_BASE_URL;
  };
  return { ask, requests: () => requests, stop };
}

describe("the Claude caller's time limits", () => {
  it("while a visitor waits, a service that never starts answering is given up on after the time limit, with one more try", async () => {
    const s = await silentService();
    try {
      const started = Date.now();
      const err = await whileVisitorWaits(s.ask, { timeoutMs: 300, maxRetries: 1, maxAttempts: 2 }).catch((e: Error) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).name).toMatch(/Timeout/);
      expect(s.requests()).toBe(2);
      expect(Date.now() - started).toBeLessThan(8000);
    } finally {
      await s.stop();
    }
  });

  it("background work keeps the SDK's own long wait", async () => {
    const s = await silentService();
    const pending = s.ask().then(
      () => "answered",
      () => "failed",
    );
    await tick(1500);
    // Still waiting on the first request: none of the visitor limits apply.
    expect(s.requests()).toBe(1);
    expect(await Promise.race([pending, tick(10).then(() => "waiting")])).toBe("waiting");
    await s.stop();
    // With the service gone the SDK's own tries fail quickly.
    expect(await pending).toBe("failed");
  }, 20_000);
});

describe("answerWithin: a paid action answers within its limit", () => {
  it("answers with the work's result when it is done in time", async () => {
    expect(await answerWithin("Quick work", async () => "done", "late", 1000)).toBe("done");
  });

  it("past the limit it answers 'late', while the work finishes on its own, once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = vi.spyOn(console, "log").mockImplementation(() => {});
    let saved = 0;
    let limitsInside: unknown;
    const started = Date.now();
    const answer = await answerWithin(
      "Slow work",
      async () => {
        limitsInside = visitorCallLimits();
        await tick(300);
        saved++;
        return "done";
      },
      "late",
      50,
    );
    expect(answer).toBe("late");
    expect(Date.now() - started).toBeLessThan(250);
    expect(saved).toBe(0);
    // The work runs as work a visitor waits for, so its AI calls get the visitor limits.
    expect(limitsInside).toBe(VISITOR_CALL);
    await vi.waitFor(() => expect(saved).toBe(1));
    await vi.waitFor(() => expect(info.mock.calls.some((c) => String(c[0]).includes("Slow work finished after the visitor was told"))).toBe(true));
    expect(warn.mock.calls.some((c) => String(c[0]).includes("Slow work took longer than the visitor can wait"))).toBe(true);
    expect(saved).toBe(1);
  });

  it("an error in time is thrown as usual; one after the answer is only logged", async () => {
    await expect(answerWithin("Broken work", async () => Promise.reject(new Error("boom")), "late", 1000)).rejects.toThrow("boom");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const answer = await answerWithin(
        "Late broken work",
        async () => {
          await tick(100);
          throw new Error("late boom");
        },
        "late",
        20,
      );
      expect(answer).toBe("late");
      await vi.waitFor(() => expect(warn.mock.calls.some((c) => String(c[0]).includes("Late broken work failed after"))).toBe(true));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});
