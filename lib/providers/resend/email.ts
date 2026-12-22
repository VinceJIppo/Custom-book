/**
 * Resend adapter (raw HTTP). Checked against resend.com/docs on 2026-11-21:
 * POST https://api.resend.com/emails with Authorization: Bearer <key>,
 * JSON { from, to, subject, html, text }, optional Idempotency-Key header
 * (keys last 24 hours); the response is { id }.
 * Idempotency answers, checked against resend.com/docs/dashboard/emails/idempotency-keys on
 * 2026-11-30: the same key with the same payload gets the first response again without a second
 * email; the same key with a different payload gets 409 invalid_idempotent_request; the same key
 * while the first request is still running gets 409 concurrent_idempotent_requests (safe to
 * retry later). The check below looks for the error's name anywhere in a 409 body.
 */
import type { EmailMessage, EmailProvider } from "../email/types";
import { IdempotencyKeyReusedError, PermanentProviderError } from "../types";

export class ResendEmailProvider implements EmailProvider {
  readonly name = "resend";
  /** timeoutMs: how long one send may take before it gives up (15 s by default), so a hung request never holds up whoever is waiting on it. */
  constructor(private readonly opts: { apiKey: string; from: string; fetchImpl?: typeof fetch; timeoutMs?: number }) {}

  async send(m: EmailMessage) {
    const res = await (this.opts.fetchImpl ?? fetch)("https://api.resend.com/emails", {
      method: "POST",
      // Gives up as a failed send (tried again like any other): the idempotency key keeps a late success from going out twice.
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15_000),
      headers: {
        Authorization: `Bearer ${this.opts.apiKey}`,
        "Content-Type": "application/json",
        ...(m.idempotencyKey ? { "Idempotency-Key": m.idempotencyKey } : {}),
      },
      body: JSON.stringify({ from: this.opts.from, to: [m.to], subject: m.subject, html: m.html, text: m.text, ...(m.replyTo ? { reply_to: m.replyTo } : {}) }),
    });
    const body = await res.text();
    if (!res.ok) {
      const msg = `Resend failed (HTTP ${res.status}): ${body.slice(0, 300)}`;
      if (res.status === 429 || res.status >= 500) throw new Error(msg);
      // The key was used before for different content, so an earlier send with it got through.
      if (res.status === 409 && m.idempotencyKey && body.includes("invalid_idempotent_request")) throw new IdempotencyKeyReusedError(msg);
      throw new PermanentProviderError(msg);
    }
    return { id: (JSON.parse(body) as { id: string }).id };
  }
}
