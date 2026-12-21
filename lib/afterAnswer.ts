import { after } from "next/server";
import { errorMessage, log } from "./log";

/**
 * Runs `work` once the answer has gone out (next/server's after), so the visitor never waits for it.
 * Outside a request (tests, scripts) there is no answer to wait for, so it starts at once, also
 * without being waited for. `work` should handle its own errors; one it lets through is logged here
 * rather than left to crash the process as an unhandled rejection.
 */
export function afterAnswer(work: () => Promise<unknown>): void {
  const run = () => work().catch((err) => log.warn("Work after the answer failed", { err: errorMessage(err) }));
  try {
    after(run);
  } catch {
    void run();
  }
}
