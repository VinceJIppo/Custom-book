/**
 * Cloudflare Turnstile (the "are you a person" check) and the network-address hash, shared by
 * the contact form and sign-in. Both only work when TURNSTILE_SITE_KEY and
 * TURNSTILE_SECRET_KEY are set.
 */
import crypto from "node:crypto";
import { getConfig } from "../config";
import { errorMessage, log } from "../log";
import { ipBucket } from "../support/clientIp";

export function turnstileEnabled() {
  const c = getConfig();
  return !!(c.TURNSTILE_SITE_KEY && c.TURNSTILE_SECRET_KEY);
}

/**
 * "passed", "failed" (no token, or Cloudflare said no), or "unavailable" (Cloudflare couldn't be
 * reached). Callers decide what an outage means: sign-in lets the person through and holds a
 * new account for review, so nobody is locked out while Cloudflare is down.
 */
export async function checkTurnstile(token: string | undefined, ip: string | null | undefined): Promise<"passed" | "failed" | "unavailable"> {
  if (!token) return "failed";
  try {
    const body = new URLSearchParams({ secret: getConfig().TURNSTILE_SECRET_KEY!, response: token, ...(ip ? { remoteip: ip } : {}) });
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return "unavailable";
    const json = (await res.json()) as { success?: boolean };
    return json.success === true ? "passed" : "failed";
  } catch (err) {
    log.warn("Turnstile check couldn't reach Cloudflare", { err: errorMessage(err) });
    return "unavailable";
  }
}

/** One-way, salted hash of a network address (IPv6 per /64), only for rate limits and sign-up checks. */
export function hashIp(ip: string): string {
  const salt = getConfig().STORAGE_SIGNING_SECRET ?? "storystar-support";
  return crypto.createHash("sha256").update(`${salt}:${ipBucket(ip)}`).digest("hex").slice(0, 32);
}
