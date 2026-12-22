/**
 * The look of every email StoryStar sends, so an email feels like the website: the star-ceiling
 * header with the wordmark and scalloped hem, a cream card with a Young Serif heading and Figtree
 * words, a persimmon pill button with its ballet ring, and a hand-written sign-off.
 *
 * Email apps don't read CSS variables, so the Daytime token values are copied in EMAIL_COLORS
 * (tests/email-layout.test.ts checks they still match storystar-brand/tokens/tokens.css). Bedtime
 * isn't used here: an email can't follow the site's theme switch, so it is always Daytime, and
 * asks mail apps not to repaint it dark. Web fonts load where the mail app allows them (Apple Mail,
 * iOS); everywhere else the same sizes fall back to Georgia and Helvetica. They come from our own
 * site (APP_URL/brand/fonts, like the website), never a font service, so no font service learns when
 * an email is opened (the privacy policy says so).
 *
 * Only the html part comes from here. Each email keeps its own plain-text part.
 */
import { getConfig } from "../config";

/** The Daytime tokens (storystar-brand/tokens/tokens.css), as email apps need them: plain hex. */
export const EMAIL_COLORS = {
  paper: "#fbf6ec",
  "paper-raised": "#fffdf8",
  "paper-sunk": "#f3ecdd",
  ink: "#1e2a4f",
  "ink-muted": "#5b6385",
  line: "#e4dac6",
  delft: "#2e4c9e",
  "on-delft": "#fffdf8",
  persimmon: "#c03f27",
  "on-persimmon": "#fffdf8",
  ballet: "#f3c6cd",
  "ballet-deep": "#a8425e",
} as const;

const C = EMAIL_COLORS;
const FONT_SANS = "Figtree, 'Avenir Next', 'Helvetica Neue', Helvetica, Arial, sans-serif";
const FONT_DISPLAY = "'Young Serif', 'Iowan Old Style', Georgia, 'Times New Roman', serif";
// The brand's script is for names and sign-offs only (BRAND.md); these are the nearest hands a
// mail app already has when it won't load Sacramento.
const FONT_SCRIPT = "Sacramento, 'Snell Roundhand', 'Apple Chancery', 'Brush Script MT', cursive";
/** The brand's font files, from our own site (public/brand/fonts, as app/brand/tokens.css loads them). */
const EMAIL_FONTS: Array<[family: string, file: string, weight: string]> = [
  ["Young Serif", "YoungSerif-Regular.woff2", "400"],
  ["Figtree", "Figtree-Variable.woff2", "300 900"],
  ["Sacramento", "Sacramento-Regular.woff2", "400"],
];
const fontFaces = (app: string) =>
  EMAIL_FONTS.map(([family, file, weight]) => `@font-face { font-family: '${family}'; src: url('${app}/brand/fonts/${file}') format('woff2'); font-weight: ${weight}; font-style: normal; font-display: swap; }`).join("\n");

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A link the email may point at (anything else is shown as text, never as a link). */
const safeHref = (href: string) => (/^https?:\/\//i.test(href) ? esc(href) : null);

export interface EmailLine {
  text: string;
  /** Makes the whole line a link (an address the reader may want to tap, like a tracking page). */
  href?: string;
  /** A link after the words, on the same line ("How to add it to your home screen: storystar.com/home-screen"). */
  link?: { text: string; href: string };
  /** Smaller grey text, for the fine print. */
  muted?: boolean;
  /** Bold, for a line that needs to stand out (admin alerts). */
  strong?: boolean;
}

export interface BrandedEmail {
  /** The inbox preview line (hidden in the email itself). */
  preheader?: string;
  /** Small persimmon caps above the heading, like the site's eyebrows (e.g. "Order confirmed"). */
  eyebrow?: string;
  /** The card's heading. Starts with a capital and has no comma (the brand's heading rules). */
  heading: string;
  /** The words, one paragraph each, as plain text. */
  lines: Array<string | EmailLine>;
  /**
   * A list under the words, one row each, like the site's lists (the books in an order): a bold
   * name, a smaller grey note under it, and a figure on the right ("2 copies").
   */
  list?: Array<{ text: string; note?: string; right?: string }>;
  /** More words under the list. */
  afterList?: Array<string | EmailLine>;
  /** The one call to action, a persimmon pill like the site's primary button. */
  button?: { label: string; href: string };
  /**
   * A code to type in, under the button (the sign-in code): a line saying what it's for, then the
   * digits big in a quiet panel, in two halves ("123 456"), then an optional line right under them
   * (the sign-in code's "never share this code").
   */
  code?: { intro: string; value: string; note?: string };
  /** Fine print under the button (order numbers, how long a link works). */
  after?: Array<string | EmailLine>;
  /** "With love," and a hand-written "StoryStar": for emails to parents, not admin notices. */
  signoff?: boolean;
  /** Why this email came (shown small under the card). */
  footnote?: string;
}

const line = (l: string | EmailLine, size = 16): string => {
  const x = typeof l === "string" ? { text: l } : l;
  if (!x.text) return "";
  const muted = x.muted;
  const style = `margin:0 0 14px;font-family:${FONT_SANS};font-size:${muted ? 14 : size}px;line-height:${muted ? 21 : 25}px;color:${muted ? C["ink-muted"] : C.ink};${x.strong ? "font-weight:700;" : ""}`;
  const href = x.href ? safeHref(x.href) : null;
  const body = esc(x.text).replace(/\n/g, "<br>");
  const a = (to: string, words: string) => `<a href="${to}" style="color:${C.delft};text-decoration:underline;word-break:break-word">${words}</a>`;
  // Never a link to anything but a web address (the words alone then).
  const to = x.link ? safeHref(x.link.href) : null;
  const tail = x.link ? ` ${to ? a(to, esc(x.link.text)) : esc(x.link.text)}` : "";
  return `<p style="${style}">${href ? a(href, body) : body}${tail}</p>`;
};

/** Rows divided by thin lines, as the site's order page lists its books. */
function list(rows: NonNullable<BrandedEmail["list"]>) {
  const cells = rows
    .map((r, i) => {
      const top = i === 0 ? "" : `border-top:1px solid ${C.line};`;
      const note = r.note ? `<br><span style="font-size:14px;line-height:20px;font-weight:400;color:${C["ink-muted"]}">${esc(r.note)}</span>` : "";
      return `<tr>
<td style="${top}padding:10px 12px 10px 0;font-family:${FONT_SANS};font-size:16px;line-height:22px;font-weight:600;color:${C.ink};word-break:break-word">${esc(r.text)}${note}</td>
<td align="right" valign="top" style="${top}padding:10px 0;font-family:${FONT_SANS};font-size:15px;line-height:22px;font-weight:600;color:${C.ink};white-space:nowrap">${r.right ? esc(r.right) : ""}</td>
</tr>`;
    })
    .join("\n");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 18px">\n${cells}\n</table>`;
}

function button(b: { label: string; href: string }) {
  const href = safeHref(b.href);
  // Never a link to anything but a web address (and never shown as one).
  if (!href) return line(b.label);
  // The site's primary button: persimmon pill with a thin ballet ring just inside its edge.
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 22px">
<tr><td style="border-radius:999px;background:${C.persimmon};padding:4px">
<a href="${href}" style="display:inline-block;padding:12px 26px;border:1.5px solid ${C.ballet};border-radius:999px;background:${C.persimmon};color:${C["on-persimmon"]};font-family:${FONT_SANS};font-size:16px;line-height:20px;font-weight:600;text-decoration:none">${esc(b.label)}</a>
</td></tr></table>`;
}

/**
 * A code people read and type (the sign-in code): big, in a quiet panel, in two halves. The gap
 * between the halves is spacing, not a character, so copying it gives just the digits.
 */
function codeBlock(c: NonNullable<BrandedEmail["code"]>) {
  const half = Math.ceil(c.value.length / 2);
  return `${line(c.intro)}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px">
<tr><td style="background:${C["paper-sunk"]};border:1.5px solid ${C.line};border-radius:12px;padding:12px 24px;font-family:${FONT_SANS};font-size:34px;line-height:42px;font-weight:700;letter-spacing:.08em;color:${C.ink};white-space:nowrap">${esc(c.value.slice(0, half))}<span style="padding-left:.45em">${esc(c.value.slice(half))}</span></td></tr>
</table>${c.note ? `\n${line({ text: c.note, strong: true })}` : ""}`;
}

/** The email's html: the site's header, a card with the message, and the footer. */
export function brandedHtml(e: BrandedEmail): string {
  const app = getConfig().APP_URL.replace(/\/$/, "");
  const site = app.replace(/^https?:\/\//, "");
  const header = `${app}/brand/email/header.png`;
  const pre = e.preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${esc(e.preheader)}&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;</div>` : "";
  const eyebrow = e.eyebrow
    ? `<p style="margin:0 0 10px;font-family:${FONT_SANS};font-size:13px;line-height:16px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:${C.persimmon}">${esc(e.eyebrow)}</p>`
    : "";
  const signoff = e.signoff
    ? `<p style="margin:22px 0 0;font-family:${FONT_SANS};font-size:16px;line-height:22px;color:${C.ink}">With love,</p>
<p style="margin:0;font-family:${FONT_SCRIPT};font-size:36px;line-height:40px;font-weight:400;color:${C["ballet-deep"]}">StoryStar</p>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<title>${esc(e.heading)}</title>
<!--[if !mso]><!--><style>
${fontFaces(esc(app))}
</style><!--<![endif]-->
<!--[if mso]><style>h1, p, td, a { font-family: Georgia, 'Times New Roman', serif !important; } p, td, a { font-family: Arial, Helvetica, sans-serif !important; }</style><![endif]-->
<style>
  :root { color-scheme: light only; }
  body { margin:0; padding:0; background:${C.paper}; }
  a { color:${C.delft}; }
  @media (max-width: 620px) { .ss-card { padding: 26px 22px !important; } .ss-heading { font-size: 26px !important; line-height: 32px !important; } }
</style>
</head>
<body style="margin:0;padding:0;background:${C.paper}">
${pre}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.paper}">
<tr><td align="center" style="padding:0 0 32px">
<!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px">
<tr><td style="padding:0;line-height:0;font-size:0">
<a href="${esc(app)}" style="text-decoration:none"><img src="${esc(header)}" width="600" height="136" alt="StoryStar" style="display:block;width:100%;max-width:600px;height:auto;border:0;color:${C.ink};font-family:${FONT_DISPLAY};font-size:30px;line-height:60px;text-align:center"></a>
</td></tr>
<tr><td style="padding:28px 16px 0">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td class="ss-card" style="background:${C["paper-raised"]};border:1.5px solid ${C.line};border-radius:16px;padding:34px 36px">
${eyebrow}<h1 class="ss-heading" style="margin:0 0 16px;font-family:${FONT_DISPLAY};font-size:30px;line-height:36px;font-weight:400;color:${C.ink}">${esc(e.heading)}</h1>
${e.lines.map((l) => line(l)).join("\n")}
${e.list?.length ? list(e.list) : ""}
${(e.afterList ?? []).map((l) => line(l)).join("\n")}
${e.button ? button(e.button) : ""}
${e.code ? codeBlock(e.code) : ""}
${(e.after ?? []).map((l) => line(typeof l === "string" ? { text: l, muted: true } : { muted: true, ...l })).join("\n")}
${signoff}
</td></tr>
</table>
</td></tr>
<tr><td align="center" style="padding:22px 24px 0;font-family:${FONT_SANS};font-size:13px;line-height:20px;color:${C["ink-muted"]}">
${e.footnote ? `${esc(e.footnote)}<br>` : ""}StoryStar · Picture books where your child is the star.<br>
<a href="${esc(app)}" style="color:${C["ink-muted"]};text-decoration:underline">${esc(site)}</a>
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>`;
}
