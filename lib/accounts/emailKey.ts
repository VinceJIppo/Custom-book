/**
 * Recognising one inbox behind several addresses, and throwaway email services. Used only for
 * matching (welcome credits, sign-up review, rate limits): sign-in and email always use the
 * address exactly as the parent typed it, so nobody is merged into another account.
 */
import crypto from "node:crypto";
import { isDisposableEmailDomain } from "disposable-email-domains-js";
import { getConfig } from "../config";

/**
 * The inbox an address delivers to: lowercase, without a "+tag", and for Gmail without dots
 * (googlemail.com is gmail.com). "Jo.Ann+books@googlemail.com" -> "joann@gmail.com".
 */
export function emailKey(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 1) return e;
  let local = e.slice(0, at).split("+")[0];
  let domain = e.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return `${local || e.slice(0, at)}@${domain}`;
}

/** One-way code for an inbox: lets sign-up recognise it later without keeping the address. */
export function emailKeyHash(email: string): string {
  return crypto.createHash("sha256").update(`storystar:email-key:${emailKey(email)}`).digest("hex");
}

export function emailDomain(email: string): string {
  return email.trim().toLowerCase().split("@").pop() ?? "";
}

/** True for throwaway email services (a maintained public list, plus BLOCKED_EMAIL_DOMAINS). */
export function isThrowawayEmail(email: string): boolean {
  const domain = emailDomain(email);
  if (!domain) return false;
  const extra = (getConfig().BLOCKED_EMAIL_DOMAINS ?? "")
    .split(",")
    .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
    .filter(Boolean);
  if (extra.some((d) => domain === d || domain.endsWith(`.${d}`))) return true;
  return isDisposableEmailDomain(domain);
}
