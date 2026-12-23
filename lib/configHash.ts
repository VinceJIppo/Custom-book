import crypto from "node:crypto";

/**
 * A short code for a theme as it is stored: a different one means the theme was edited since. It doesn't
 * depend on the order of the fields, because the live database gives them back in an order of its own.
 */
export function configHash(config: unknown): string {
  const sorted = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sorted);
    if (!v || typeof v !== "object") return v;
    const fields = Object.entries(v).filter(([, x]) => x !== undefined);
    return Object.fromEntries(fields.sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)]));
  };
  return crypto.createHash("sha256").update(JSON.stringify(sorted(config))).digest("hex");
}
