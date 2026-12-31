import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement, type ReactElement } from "react";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { getConfig, resetConfigCache } from "@/lib/config";
import { emailInHtml, makeUser, resetDb } from "./helpers";

// The account page reads the signed-in person; here it's whoever the test says.
const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getOptionalUser: async () => session.user,
  authMode: () => "email",
}));

import PrivacyPage from "@/app/privacy/page";
import TermsPage from "@/app/terms/page";
import AccountPage from "@/app/account/page";
import { SiteFooter } from "@/components/brand/SiteFooter";
import { Landing } from "@/components/Landing";
import { FAMILY_CONSENT_HREF, FAMILY_CONSENT_WORDS } from "@/lib/familyPhotos/contract";
import { TERMS } from "@/lib/legal/terms";
import { PHASE_PRODUCTION_SERVER } from "next/constants";
import nextConfig from "@/next.config";
import { TIPS_COOKIE, TIPS_HIDDEN, tipsCookieOptions } from "@/lib/homeScreen/tips";

const SUPPORT = "help@storystar.test";

function setEnv(vars: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfigCache();
}

const render = (el: ReactElement) => renderToStaticMarkup(el);
const privacy = () => render(createElement(PrivacyPage));
const terms = () => render(createElement(TermsPage));
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;|&apos;/g, "'").replace(/&amp;/g, "&").replace(/&quot;/g, '"');
const headings = (html: string) => [...html.matchAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/g)].map((m) => text(m[2]).trim());
/** Site paths the page links to, without their ?query and #fragment. */
const sitePaths = (html: string) => [...html.matchAll(/href="(\/[^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, "&").split(/[?#]/)[0]);
const pageFile = (path: string) => (path === "/" ? "app/page.tsx" : `app${path}/page.tsx`);

afterEach(() => setEnv({ SUPPORT_EMAIL: undefined, SESSION_DAYS: undefined }));

describe("the privacy policy page", () => {
  it("is the privacy policy, and keeps every section id the Photo privacy page had so old #links still land", () => {
    const html = privacy();
    expect(headings(html)[0]).toBe("Privacy policy");
    for (const id of ["short-version", "why", "newborns-and-pets", "upload", "drawing", "anthropic", "storage", "deleting", "others", "questions"]) {
      expect(html, id).toContain(`id="${id}"`);
    }
  });

  it("keeps every photo promise, at the top", () => {
    const short = text(/aria-labelledby="short-version"[\s\S]*?<\/section>/.exec(privacy())![0]);
    for (const promise of [
      "We ask for 1 to 3 photos only to draw the child's illustrated character. The book's pages are drawn from that character, never from the photos.",
      "Location and other hidden data are removed from every photo before it is checked or stored.",
      "Under the business terms we use, neither may use them to train its models or improve its products.",
      "A newborn baby needs no photo at all.",
      "Photos are kept in private storage that only your account can reach, encrypted at rest.",
      "By default, the original photos are deleted as soon as you approve a character.",
      "We never use your photos or your books for marketing, examples or training.",
    ]) {
      expect(short, promise).toContain(promise);
    }
  });

  it("says who runs StoryStar and where to write", () => {
    const t = text(privacy());
    expect(t).toContain("StoryStar is run by LCI Ventures, LLC, an Arizona limited liability company at 4224 E Sells Dr, Phoenix, AZ 85018");
    expect(t).toContain("write to LCI Ventures, LLC, 4224 E Sells Dr, Phoenix, AZ 85018");
  });

  it("fills the contact email from the SUPPORT_EMAIL setting as an email link, and keeps the bracket while it is empty", () => {
    setEnv({ SUPPORT_EMAIL: undefined });
    const without = privacy();
    expect(without).toContain("[CONTACT EMAIL]");
    expect(without).not.toContain("mailto:");
    setEnv({ SUPPORT_EMAIL: SUPPORT });
    const withEmail = privacy();
    expect(withEmail).not.toContain("[CONTACT EMAIL]");
    expect(withEmail).toContain(`href="mailto:${SUPPORT}"`);
  });

  it("gives the sign-in length from the settings", () => {
    setEnv({ SESSION_DAYS: "14" });
    expect(text(privacy())).toContain("it lasts 14 days or until you sign out");
  });

  it("starts every heading with a capital and never puts a comma in one", () => {
    const hs = headings(privacy());
    expect(hs.length).toBeGreaterThan(15);
    for (const h of hs) {
      expect(h, h).not.toContain(",");
      expect(h[0], h).toBe(h[0].toUpperCase());
      expect(h[0], h).toMatch(/[A-Z]/);
    }
  });

  it("never has an em or en dash, on the page or in its source", () => {
    expect(privacy()).not.toMatch(/[\u2013\u2014]|&mdash;|&ndash;/);
    expect(fs.readFileSync("app/privacy/page.tsx", "utf8")).not.toMatch(/[\u2013\u2014]|&mdash;|&ndash;/);
  });

  it("links only to pages that exist", () => {
    const paths = sitePaths(privacy());
    expect(paths.length).toBeGreaterThan(3);
    for (const p of paths) expect(fs.existsSync(pageFile(p)), p).toBe(true);
  });

  it("keeps no bracketed fact but the contact email, which the SUPPORT_EMAIL setting fills", () => {
    setEnv({ SUPPORT_EMAIL: undefined });
    const shown = new Set([...privacy().matchAll(/\[([A-Z][A-Z ]+)\]/g)].map((m) => `[${m[1]}]`));
    expect([...shown]).toEqual(["[CONTACT EMAIL]"]);
    setEnv({ SUPPORT_EMAIL: SUPPORT });
    expect(privacy()).not.toMatch(/\[[A-Z][A-Z ]+\]/);
  });

  it("says how long we keep messages, order records, the records that stop misuse and backups, as the owner decided", () => {
    const t = text(privacy()).replace(/\s+/g, " ");
    for (const s of [
      "Last updated December 31, 2026.",
      "our database backups may keep deleted records for up to 7 days before they roll off.",
      "Records of paid orders: 7 years, for our accounts and taxes.",
      "Messages you send us, with their photos: 12 months after the conversation ends.",
      "We delete those copies when you ask, and otherwise 12 months after the conversation ends.",
      "The records we keep after an account is deleted to stop misuse (the scrambled copy of the email address, the sign-up record and the log of what the AI work cost): 2 years.",
      "December 16, 2026: we now say how long we keep the messages you send us",
      "December 14, 2026: our Photo privacy page became this full privacy policy.",
    ]) {
      expect(t, s).toContain(s);
    }
  });

  it("says what the code really does with messages, sign-in links, unpaid checkouts, themes, holds and claims", () => {
    const t = text(privacy()).replace(/\s+/g, " ");
    for (const s of [
      // Every Contact us message is also emailed to the support inbox (sendSupportInboxEmail), through Cloudflare Email Routing.
      "Each message is also emailed to our support inbox, without its photos.",
      "Cloudflare's Email Routing also forwards the email you send to our contact address, the copy of each Contact us message, and the problems and answers about pictures our testers send, to our support inbox.",
      "Our support inbox is hosted by Apple (iCloud Mail).",
      // LoginToken keeps the address typed; the worker's pruneSignInRecords deletes it.
      "even if you never use the link or make an account",
      "the email address it was sent to are deleted together about an hour after the email was sent",
      // The code's HMAC and tries are on the same row (pruneSignInRecords), the tries per address in RateEvent.
      "we keep only scrambled copies of them, never the code itself, and how many times the code was tried",
      // Expired unpaid orders keep the address until the account, the book or its person is deleted.
      "Checkouts you started but didn't pay for, with their address, phone number, delivery email and any gift note: until you delete your account or a book in them, or use Delete everything",
      // One book at a time (lib/books/deleteBook.ts).
      "\u201CDelete this book\u201D erases its story, pictures and print files straight away",
      "can't be deleted while a print order still needs it",
      "any custom themes you make and the words you used for them",
      "if a new account is held for review, the automatic reasons why",
      // luluClaimText: the parent's words, order and tracking details and 7-day photo links.
      "we send Lulu your description of the problem, the order and tracking details and the photos you attached, through links that stop working after 7 days",
      "and its fonts, on the site and in our emails, come from our own site.",
      "We collect what it takes to make and deliver your books and to keep StoryStar safe:",
    ]) {
      expect(t, s).toContain(s);
    }
    expect(t).not.toContain("We collect only what it takes");
    expect(t).not.toContain("receives only the finished book files");
  });
});

describe("the installed app, in the privacy policy", () => {
  const cookies = () => text(/<section id="cookies"[\s\S]*?<\/section>/.exec(privacy())![0]).replace(/\s+/g, " ");

  it("lists the ss-tips cookie in Cookies and browser storage, before That is all", () => {
    const t = cookies();
    const tip = t.indexOf("ss-tips (a cookie) remembers that you chose \u201cHide this tip\u201d, so our tips about putting StoryStar on your phone's home screen stay hidden in this browser.");
    expect(tip).toBeGreaterThan(0);
    expect(t).toContain("It holds only the word \u201chidden\u201d, our server sets it, the page's own scripts can't read it, and it lasts a year. It isn't saved with your account.");
    expect(tip).toBeLessThan(t.indexOf("That is all"));
    // The cookie the code sets has that name, value and length, and the page's scripts can't read it.
    expect([TIPS_COOKIE, TIPS_HIDDEN]).toEqual(["ss-tips", "hidden"]);
    expect(tipsCookieOptions()).toMatchObject({ httpOnly: true, path: "/", maxAge: 365 * 24 * 60 * 60 });
  });

  it("says which cookies we set, at the top and in What we collect, and that the account keeps the date it first opened the app", () => {
    const t = text(privacy()).replace(/\s+/g, " ");
    for (const s of [
      "the only cookies we set keep you signed in, show times in your own time zone and remember when you hide a tip.",
      "one cookie that keeps you signed in, one that tells us your time zone, one that remembers when you hide a tip, and a few small notes your browser keeps for itself",
      "and, if you open StoryStar from its icon on your phone's home screen while signed in, the date you first did, so we stop showing you tips about adding it there.",
      "StoryStar can now also be installed as an app on your phone: a cookie remembers when you hide our tips about it, and your account keeps the date you first opened the app while signed in",
    ]) {
      expect(t, s).toContain(s);
    }
    expect(t).not.toContain("the only cookies we set keep you signed in and show times in your own time zone.");
    // The page's date already is the day of this change.
    expect(t).toContain("Last updated December 31, 2026.");
  });
});

describe("the old Photo privacy address", () => {
  it("redirects permanently to /privacy, with no #fragment of its own so an incoming one is kept", async () => {
    const redirects = await nextConfig(PHASE_PRODUCTION_SERVER).redirects!();
    const r = redirects.find((x) => x.source === "/photo-privacy");
    expect(r).toMatchObject({ destination: "/privacy", permanent: true });
    expect(r!.destination).not.toContain("#");
    expect(fs.existsSync("app/photo-privacy/page.tsx")).toBe(false);
  });

  it("is linked from nowhere any more: the photo sorter's permission words (family-photos-2) name the privacy policy and link to its section", () => {
    expect(FAMILY_CONSENT_HREF).toBe("/privacy#family-photos");
    expect(FAMILY_CONSENT_WORDS).toContain("as our privacy policy explains.");
    expect(FAMILY_CONSENT_WORDS).not.toContain("Photo privacy");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e.name) && fs.readFileSync(p, "utf8").includes('"/photo-privacy')) offenders.push(p);
      }
    };
    for (const dir of ["app", "components", "lib"]) walk(dir);
    expect(offenders).toEqual([]);
  });
});

describe("adding your family from photos, in the privacy policy", () => {
  const section = () => text(/<div id="family-photos"[\s\S]*?<\/div>/.exec(privacy())![0]).replace(/\s+/g, " ");

  it("has the section the permission words link to, inside Your photos step by step", () => {
    const html = privacy();
    const [path, id] = FAMILY_CONSENT_HREF.split("#");
    expect(path).toBe("/privacy");
    expect(html).toContain(`<div id="${id}" class="scroll-mt-6 space-y-3 pt-2"><h3 class="font-semibold">Adding your family from photos</h3>`);
    expect(html.indexOf('id="family-photos"')).toBeGreaterThan(html.indexOf('id="upload"'));
    expect(html.indexOf('id="family-photos"')).toBeLessThan(html.indexOf('id="drawing"'));
    expect(html).toContain('<a href="#family-photos" class="ss-link">');
  });

  it("says what the sorter's code does, with the photos a visit and the hours a sort lasts from the settings", () => {
    const cfg = getConfig();
    const t = section();
    for (const s of [
      `you can choose up to ${cfg.FAMILY_PHOTOS_MAX_PHOTOS} everyday photos at once, group photos included, and tap who is who.`,
      "software in your browser looks through the photos you choose, on your own phone or computer. It does this right there, so the photos you choose aren't sent to us or to anyone else for it.",
      "It doesn't map or measure the features of a face, compare one face with another or recognize who anyone is, and it doesn't guess anyone's age or sex.",
      "The software never decides that two faces belong to the same person.",
      "the head-and-shoulders photo cut out around each face you picked for them is sent to us, cut so that no one else's head is in it.",
      "The rest of each photo never leaves your device.",
      "A face you mark as a newborn baby is never cut out or sent. If a photo of that face was already sent before you marked it as a baby, we delete that photo.",
      "checked by Anthropic's Claude and, once you make the characters, drawn by Google's Gemini",
      "A photo that fails the check is not stored by us.",
      "a scrambled one-way code made from each photo file (never the photo or its file name)",
      `a sort lasts up to ${cfg.FAMILY_PHOTOS_RUN_HOURS} hours.`,
      "If you choose Start over, they are all deleted straight away. A sort you leave is deleted about 2 hours after its time runs out.",
      "we keep the sort's counts, never its photos or names, for 90 days.",
      "we keep a record of the exact words you agreed to and when, with your account. It is deleted when you delete your account.",
      "the software that looks through your photos is downloaded from our own site, never from another company, and your browser keeps a copy",
    ]) {
      expect(t, s).toContain(s);
    }
    expect(t).not.toMatch(/admin|preview/i);
  });

  it("also says so at the top, in what we collect, how long we keep things and the change notes", () => {
    const t = text(privacy()).replace(/\s+/g, " ");
    for (const s of [
      "When you add your family from photos, your browser looks through them on your own phone or computer, and only the photos cut out for the people and dogs you add are sent to us.",
      "Adding your family from photos: the photos cut out for the people and dogs you add, the names and choices you make while you sort",
      "your photo sorts and the record of the permission you gave for them",
      `or about 2 hours after the sort's ${getConfig().FAMILY_PHOTOS_RUN_HOURS} hours run out.`,
      "December 20, 2026: adding your family from photos is now open to everyone",
    ]) {
      expect(t, s).toContain(s);
    }
  });

  it("explains who can open a digital gift, how to turn it off and what we never ask", () => {
    const t = text(privacy()).replace(/\s+/g, " ");
    for (const s of [
      "Anyone who has the link can open the book without an account, and pass the link on",
      "They never see your photos, your email address, your order or any other book.",
      "the link works until you turn it off on the page where you made it",
      "so we never ask for the other person's phone number or email address, and we don't record who opens it.",
      "The one exception is a digital gift you choose to send, which works until you turn it off.",
      "to show a book you send as a digital gift to anyone who has its link;",
      "to print the ones you order and, if you send a book as a digital gift, to show it to anyone who has the link.",
      "Children can't have accounts: what we know about a child comes from their parent or guardian.",
      "Several books in one link: from an order with more than one book",
      "ss-presents (saved in the browser of whoever opens a gift link with several books)",
      "December 27, 2026: after you order, we ask how you heard about us.",
      "we keep the answer you picked with the order.",
      "December 25, 2026: one gift link can now hold several books from an order",
      "December 24, 2026: you can now send a book as a digital gift",
      "December 21, 2026: each sign-in email now has a 6-digit code",
    ]) {
      expect(t, s).toContain(s);
    }
    expect(privacy()).toContain('id="digital-gifts"');
  });

  it("says what testers' feedback holds, who sees it and how long it is kept", () => {
    const t = text(privacy()).replace(/\s+/g, " ");
    for (const s of [
      "Helping us test StoryStar: only if you've agreed to be a tester or saved a test coupon, what you send with the Send feedback button or in answer to our short questions, any screenshots you add",
      "only our own team sees it, and it is never emailed. When you report a problem or answer our question about the pictures, our support inbox gets an email with your words, your email address, the page and book it was about and what you were using, but never the screenshots or our copy of the book.",
      "which questions you answered or skipped and when we told you something was fixed.",
      "our replies, a note when something you told us about is fixed, and confirmation that an account was deleted;",
      "it also receives the words of each problem you report and of your answers about the pictures, with your email address, the page and book it was about and what you were using.",
      "The email copies of your messages, and of what you told us as a tester, in our support inbox are deleted as described below.",
      "We delete those emails when you ask, and otherwise 12 months after you sent the feedback.",
      "to fix and improve StoryStar with what our testers tell us;",
      "books, orders, messages and testers' feedback) and our server logs.",
      "photos attached to messages and testers' screenshots.",
      "the messages and any feedback you sent us",
      "Feedback from testers, with its screenshots: until you delete your account, or sooner if you ask us.",
      "December 30, 2026: some families help us test StoryStar.",
      "If you delete books, we keep how many of them had a story, only the number, until you delete your account.",
      // Neither deleting a book nor a child takes it along, and one noted under a name is on no account.
      "Something you told us in person or by text that we noted with only your name stays until you ask us to delete it.",
      "Messages you sent us, with their photos, and what you told us as a tester stay until you delete your account or ask us.",
      "If you help us test StoryStar, we also use what you tell us, which may mention or show your child, to improve it.",
      "erases it all, except records of paid orders, the number of stories in books you deleted, messages you sent us with their photos and, if you help us test StoryStar, what you told us. Those messages and that feedback go when you delete your account or ask us. Their email copies in our support inbox go when you ask us, or after 12 months, as described above.",
    ]) {
      expect(t, s).toContain(s);
    }
  });

  it("and the Terms describe it, linking to the same section", () => {
    const html = terms();
    expect(text(html)).toContain(
      "When you add your family from photos, software in your browser finds the faces and dogs in the photos you choose, on your own phone or computer, and you tap who is who. It never recognizes anyone or compares one face with another. Only the photos cut out for the people and dogs you add are sent to us, and each one is checked and drawn like a photo you upload. A face you mark as a newborn baby is never cut out or sent. If a photo of that face was already sent before you marked it as a baby, we delete that photo.",
    );
    expect(html).toContain('<a class="ss-link" href="/privacy#family-photos">privacy policy</a>');
    expect(text(html)).toContain("We ask you to confirm this for each person you add, or once for everyone you add when you add your family from photos.");
  });
});

describe("the character page", () => {
  it("links How we handle photos to the privacy policy's photo section", () => {
    expect(fs.readFileSync("app/children/[id]/character/page.tsx", "utf8")).toMatch(/<Link href="\/privacy#photos" className="ss-link">\s*How we handle photos/);
    expect(privacy()).toContain('id="photos"');
  });
});

describe("the footer", () => {
  it("links to the privacy policy as Privacy", () => {
    for (const signedIn of [false, true]) {
      const html = render(createElement(SiteFooter, { signedIn }));
      expect(html).toContain('<a href="/privacy">Privacy</a>');
      expect(html).not.toContain("photo-privacy");
    }
  });
});

describe("the terms page", () => {
  it("names the company, its address and the date the terms take effect", () => {
    const t = text(terms());
    expect(t).toContain("StoryStar is run by LCI Ventures, LLC, an Arizona limited liability company at 4224 E Sells Dr, Phoenix, AZ 85018");
    expect(t).toContain("These terms take effect on December 1, 2026.");
    expect(t).toContain("or by post to LCI Ventures, LLC, 4224 E Sells Dr, Phoenix, AZ 85018.");
    for (const p of ["[COMPANY LEGAL NAME]", "[STATE OF FORMATION]", "[ENTITY TYPE]", "[MAILING ADDRESS]", "[EFFECTIVE DATE]", "[PRIVACY POLICY URL]"]) expect(t, p).not.toContain(p);
  });

  it("agrees with the privacy policy about Lulu and photos, and about the support inbox", () => {
    const t = text(terms());
    expect(t).not.toContain("Lulu never receives your photos");
    expect(t).not.toContain("Never your photos.");
    expect(t).toContain("Lulu never receives the photos you upload to make a book (only photos you attach to a damage claim)");
    expect(t).toContain("Never the photos you upload to make a book; for a damage or misprint claim, only your description of the problem");
    expect(t).toContain("Cloudflare (R2 storage, Turnstile and Email Routing)");
    expect(t).toContain("Apple (iCloud Mail)");
    expect(t).not.toContain("[SUPPORT INBOX PROVIDER]");
    expect(t).toContain("also arrive in our support inbox.");
  });

  it("points to the privacy policy in one sentence, and never to the old Photo privacy page", () => {
    const html = terms();
    expect(text(html)).toContain(
      "Our privacy policy explains where your photos go, who sees them and how to delete them, and how we handle the rest of your information, such as your email address and shipping details.",
    );
    expect(html).toContain('<a class="ss-link" href="/privacy">privacy policy</a>');
    expect(html).not.toContain("photo-privacy");
    expect(text(html)).not.toMatch(/Photo privacy/i);
  });

  it("fills every [CONTACT EMAIL] from the SUPPORT_EMAIL setting, and keeps the bracket while it is empty", () => {
    setEnv({ SUPPORT_EMAIL: undefined });
    const without = terms();
    expect(without).toContain("[CONTACT EMAIL]");
    expect(without).not.toContain("mailto:");
    setEnv({ SUPPORT_EMAIL: SUPPORT });
    const withEmail = terms();
    expect(withEmail).not.toContain("[CONTACT EMAIL]");
    // Every place the Terms name the contact email (the data file keeps the placeholder).
    const places = JSON.stringify({ ...TERMS, placeholders: [] }).split("[CONTACT EMAIL]").length - 1;
    expect(places).toBeGreaterThan(5);
    expect(withEmail.match(new RegExp(`href="mailto:${SUPPORT}"`, "g"))).toHaveLength(places);
  });
});

describe("the account page", () => {
  beforeEach(async () => {
    await resetDb();
    session.user = await makeUser("parent@example.com");
  });
  afterEach(() => {
    session.user = null;
  });

  const account = async () => render(await AccountPage({ searchParams: Promise.resolve({}) }));

  it("links to the privacy policy as Privacy, and to its section on deleting", async () => {
    const html = await account();
    expect(html).toMatch(/<a class="[^"]*" href="\/privacy">Privacy<\/a>/);
    expect(html).toContain('href="/privacy#deleting"');
    expect(html).not.toContain("photo-privacy");
  });

  it("fills the contact email in the note on an order that needs a fix, and keeps the bracket while it is empty", async () => {
    await db.order.create({ data: { userId: session.user!.id, provider: "mock", status: "rejected", bookTitle: "Hazel and the Moon", paidAt: new Date() } });
    setEnv({ SUPPORT_EMAIL: undefined });
    expect(text(await account())).toContain("or write to us at [CONTACT EMAIL] for a refund");
    setEnv({ SUPPORT_EMAIL: SUPPORT });
    const html = await account();
    expect(html).toContain(`write to us at <a href="mailto:${SUPPORT}" class="ss-link break-words">${emailInHtml(SUPPORT)}</a> for a refund`);
    expect(html).not.toContain("[CONTACT EMAIL]");
  });
});

describe("the homepage questions", () => {
  it("say how long printing takes and that delivery speed is chosen at checkout, and link to the privacy policy's photo section", () => {
    const html = render(createElement(Landing, { signedIn: false, startHref: "/signin" }));
    const t = text(html).replace(/\s+/g, " ");
    expect(t).toContain(
      "Lulu, our print partner, makes each book to order. Printing starts when you approve your finished book, or 72 hours after it is finished, and can be as quick as 3-5 business days, but may be delayed during holiday seasons. Then it ships at the speed you choose at checkout, from standard mail to overnight. Gift orders can ship straight to the lucky reader.",
    );
    expect(t).not.toContain("[YOUR SHIPPING WINDOW]");
    expect(html).toContain('href="/privacy#photos">Read how we handle photos</a>');
    expect(html).not.toContain("photo-privacy");
  });
});
