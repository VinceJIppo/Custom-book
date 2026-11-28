/**
 * The visitor's network address, for rate limiting the contact form only (never stored as is).
 *
 * Headers a visitor sends can say anything, so only trust the hop that reached our host: the
 * right-most X-Forwarded-For entry, which Render adds. When that hop is Cloudflare (the domain
 * proxied through it), Cloudflare's own CF-Connecting-IP holds the real visitor. A request sent
 * straight to the onrender.com address can't fake its way past this, because its right-most hop
 * is its own address, not Cloudflare's.
 */

/** Cloudflare's published ranges (cloudflare.com/ips). */
const CF_V4 = [
  "173.245.48.0/20",
  "103.21.244.0/22",
  "103.22.200.0/22",
  "103.31.4.0/22",
  "141.101.64.0/18",
  "108.162.192.0/18",
  "190.93.240.0/20",
  "188.114.96.0/20",
  "197.234.240.0/22",
  "198.41.128.0/17",
  "162.158.0.0/15",
  "104.16.0.0/13",
  "104.24.0.0/14",
  "172.64.0.0/13",
  "131.0.72.0/22",
];
const CF_V6 = ["2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32"];

function v4(ip: string): number | null {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

/** The 8 groups of an IPv6 address as numbers (null if it isn't one). */
function v6(ip: string): number[] | null {
  const s = ip.toLowerCase();
  if (!/^[0-9a-f:]+$/.test(s) || (s.match(/::/g) ?? []).length > 1) return null;
  const [head, tail] = s.includes("::") ? s.split("::") : [s, undefined];
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

function inRange(ip: string, cidr: string): boolean {
  const [base, bitsText] = cidr.split("/");
  const bits = Number(bitsText);
  if (base.includes(":")) {
    const a = v6(ip);
    const b = v6(base);
    if (!a || !b) return false;
    for (let i = 0, left = bits; left > 0; i++, left -= 16) {
      const mask = left >= 16 ? 0xffff : (0xffff << (16 - left)) & 0xffff;
      if ((a[i] & mask) !== (b[i] & mask)) return false;
    }
    return true;
  }
  const a = v4(ip);
  const b = v4(base);
  if (a === null || b === null) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((a & mask) >>> 0) === ((b & mask) >>> 0);
}

export function isCloudflareIp(ip: string): boolean {
  return (ip.includes(":") ? CF_V6 : CF_V4).some((cidr) => inRange(ip, cidr));
}

/** The visitor's address from the request headers, or null when there's none. */
export function clientIpFrom(h: { get(name: string): string | null }): string | null {
  const hops = (h.get("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const edge = hops.at(-1) ?? h.get("x-real-ip")?.trim() ?? null;
  const cf = h.get("cf-connecting-ip")?.trim();
  if (cf && edge && isCloudflareIp(edge)) return cf;
  return edge || null;
}

/**
 * The bucket an address is counted in: itself for IPv4, its /64 network for IPv6 (one home or
 * phone gets a whole /64, so counting single IPv6 addresses would be easy to get around).
 */
export function ipBucket(ip: string): string {
  const s = ip.trim().toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, "");
  const groups = s.includes(":") ? v6(s) : null;
  return groups ? `${groups.slice(0, 4).map((g) => g.toString(16)).join(":")}::/64` : s;
}
