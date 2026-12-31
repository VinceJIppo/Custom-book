import Link from "next/link";
import type { ReactNode } from "react";
import { Star } from "@/components/brand/Star";
import { ContactEmail, contactEmail } from "@/components/ContactEmail";
import { getConfig } from "@/lib/config";
import { LINK_MINUTES } from "@/lib/auth/magicLink";

// The contact email and the sign-in length come from the site's settings when the page is shown.
export const dynamic = "force-dynamic";
export const metadata = {
  title: "Privacy policy | StoryStar",
  description: "What StoryStar collects, why, who receives it, how long we keep it and your choices, with every step your photos take.",
};

/**
 * The privacy policy. A DRAFT FOR LEGAL REVIEW: have a lawyer read it before StoryStar opens to the public.
 *
 * It grew out of the Photo privacy page (/photo-privacy now redirects here, and its section ids are kept, so
 * old links with #anchors still land in the right place). Every statement about StoryStar was checked against
 * the code (lib/, app/, scripts/, prisma/schema.prisma, render.yaml, next.config.ts, PROVIDERS.md); the photo
 * sections were also checked against Google's and Anthropic's published terms (November 2026). What Render
 * itself keeps (logs and database recovery copies) is from Render's own documentation (December 2026).
 * Error reports (page address, technical error message, timings, browser and device type, the signed-in account, kept 30 days) are
 * described as the error report work defines them. "Adding your family from photos" (#family-photos, which the
 * sorter's permission words link to: lib/familyPhotos/contract.ts FAMILY_CONSENT_HREF) was checked against
 * components/familyPhotos/engine.ts (the finder and its settings), lib/familyPhotos/crops.ts, photoKey.ts and
 * contract.ts (what the draft holds), lib/familyPhotos/service.ts (the check, the run's hours, Start over, Make
 * and the clean-up), lib/accounts/deleteAccount.ts, scripts/worker.ts and next.config.ts (the finder's files).
 *
 * [CONTACT EMAIL] is filled from the SUPPORT_EMAIL setting when the page is shown (the bracket shows while it is
 * empty). The support inbox is the Apple (iCloud Mail) mailbox that SUPPORT_EMAIL forwards to through Cloudflare
 * Email Routing (DEPLOY.md), which also receives every Contact us message (sendSupportInboxEmail) and testers' problems (emailProblem). How long we keep
 * support messages (12 months after the conversation ends), paid order records (7 years), the records kept to stop
 * misuse (2 years) and backups (up to 7 days) is the owner's policy (December 16, 2026): no scheduled job deletes
 * the first three yet, so until one does they are deleted by hand (the job is in BACKLOG.md). Update this page,
 * its "Last updated" date and the change notes below if the providers, their settings, these periods or the code
 * change.
 *
 * Change notes:
 * - December 31, 2026: an account keeps how many of its deleted books had a written story (User.storiesDeleted,
 *   lib/books/storyCounts.ts), only the number, so an admin's Story counts page (/admin/stories) stays right. It is
 *   set back to 0 when the account is deleted.
 * - December 30, 2026: people who agree to test the site (User.testerAt) have a Send feedback button and are asked
 *   a few short questions (lib/feedback): their words, screenshots, last pages, errors, device and version are kept
 *   until the account is deleted. Only the words of a problem are emailed, to the support inbox, and
 *   the tester gets a note once it is fixed (lib/feedback/notify.ts). A copy of the book or the drawings it is about, and how they
 *   were made (FeedbackRecord), goes with the book or the person. The last pages wait in the tab's own storage
 *   (components/feedback/trail.ts) and only reach us with some feedback.
 * - December 25, 2026: one gift link can hold several of an order's books, and an order can have several such links
 *   (lib/books/pile.ts), each kept with the order (OrderGift): the names on the presents, who they are from and a
 *   note. None of them shows that there are others. The visitor's browser remembers which
 *   ones were unwrapped (ss-presents, components/gift/opened.ts); that never reaches us. A parent can delete a
 *   single book (lib/books/deleteBook.ts).
 * - December 24, 2026: a parent can send a book as a digital gift (lib/books/gift.ts): a link anyone can open
 *   without an account, with the tag's names and a note kept on the book (Book.gift). Nothing about the person who
 *   opens it is asked for or kept, and our own logs and error reports leave the link's key out (lib/books/giftLink.ts).
 * - December 21, 2026: each sign-in email also carries a 6-digit code (lib/auth/magicLink.ts): only an HMAC of
 *   it and its count of tries are kept, on the link's own row, deleted with it by pruneSignInRecords; the tries
 *   per address, per network and across the site are counted in RateEvent (2 days), and an account keeps the
 *   number of codes tried since it last signed in (User.signinCodeTries, set back to 0 at each sign-in). The
 *   storystar_signin cookie (lib/auth.ts) holds the address the email went to for LINK_MINUTES, so the code box
 *   knows it. The same day StoryStar became an installable app (app/manifest.ts): the ss-tips cookie
 *   (lib/homeScreen/tips.ts, a year) remembers "Hide this tip" for the home screen tips, and an account keeps the
 *   date it first opened the installed app while signed in (User.homeScreenAppAt, app/api/home-screen-app), so
 *   the tips stop in the browser too; it is erased when the account is deleted.
 * - December 20, 2026: adding your family from photos opened to everyone: the "Adding your family from photos"
 *   section (#family-photos), with what the sorter sends and keeps in What we collect and How long we keep things.
 *   Also the ss-tz cookie (lib/time), so times show in the reader's own time zone. A customer's account never
 *   keeps the zone; only an admin's does, for the admin alert emails (lib/time's rememberTimeZone).
 * - December 16, 2026: how long we keep support messages, order records, the records kept to stop misuse and
 *   backups is now stated, and the support inbox provider (Apple iCloud Mail) is named.
 * - December 14, 2026: the Photo privacy page became this full privacy policy at /privacy.
 * - December 5, 2026: newborn babies (drawn from a description, no photo) and family pets added.
 * - November 27, 2026: first published as the Photo privacy page.
 */

const LAST_UPDATED = "December 31, 2026";

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-6 space-y-3">
      <h2 className="title">{title}</h2>
      {children}
    </section>
  );
}

function Sub({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <div id={id} className="scroll-mt-6 space-y-3 pt-2">
      <h3 className="font-semibold">{title}</h3>
      {children}
    </div>
  );
}

function Ext({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="ss-link" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

function Label({ children }: { children: ReactNode }) {
  return <strong className="font-semibold">{children}</strong>;
}

const SHORT = [
  "We collect what it takes to make and deliver your books and to keep StoryStar safe: your email address, what you tell us about your family, your photos, your books, where to send the books you order, and a few records that stop misuse.",
  "We ask for 1 to 3 photos only to draw the child's illustrated character. The book's pages are drawn from that character, never from the photos.",
  "Location and other hidden data are removed from every photo before it is checked or stored.",
  "Two services see the photos: Anthropic's Claude checks each one (for a clear face, or for a pet, one animal and no people), and Google's Gemini API draws the character. Under the business terms we use, neither may use them to train its models or improve its products.",
  "A newborn baby needs no photo at all. We draw them from the words you choose to describe them, and we never keep a photo of the baby.",
  "When you add your family from photos, your browser looks through them on your own phone or computer, and only the photos cut out for the people and dogs you add are sent to us.",
  "Photos are kept in private storage that only your account can reach, encrypted at rest.",
  "By default, the original photos are deleted as soon as you approve a character. You can delete photos, characters or everything about a child at any time, a single book unless a print order still needs it, and your whole account once any printed book you ordered has arrived.",
  "We never use your photos or your books for marketing, examples or training.",
  "We never sell your information and we show no ads. StoryStar has no analytics or advertising trackers, and the only cookies we set keep you signed in, show times in your own time zone and remember when you hide a tip.",
  "StoryStar is for grown-ups 18 and older. Children can't have accounts: what we know about a child comes from their parent or guardian.",
];

/** The contents list: every main section, in order. */
const CONTENTS: Array<[id: string, title: string]> = [
  ["who-we-are", "Who we are"],
  ["what-we-collect", "What we collect"],
  ["how-we-use-it", "How we use it"],
  ["photos", "Your photos step by step"],
  ["others", "Who receives your information"],
  ["digital-gifts", "Who can open a digital gift"],
  ["no-selling", "No selling and no ads"],
  ["cookies", "Cookies and browser storage"],
  ["deleting", "How long we keep things and how to delete them"],
  ["your-choices", "Your choices and rights"],
  ["children", "Children's privacy"],
  ["security", "Keeping it safe"],
  ["where", "Where your information is kept"],
  ["changes", "Changes to this policy"],
  ["questions", "Questions"],
];
const title = (id: string) => CONTENTS.find((c) => c[0] === id)![1];

/** The privacy policy, linked from the footer, the Terms, the homepage questions and the account page. */
export default function PrivacyPage() {
  const cfg = getConfig();
  const email = contactEmail();
  const mail = <ContactEmail email={email} />;
  const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
  return (
    <article className="mx-auto max-w-3xl space-y-10 text-[17px] leading-[26px]" data-testid="privacy-page">
      <header className="space-y-3">
        <p className="eyebrow">Privacy</p>
        <h1 className="display-l break-words">Privacy policy</h1>
        <p className="text-ink-muted">
          Last updated {LAST_UPDATED}. This policy explains what StoryStar collects, why, who receives it, how long we keep it and the choices you have. The photos you upload get the most care, so we
          explain step by step where they go, who can see them and how to delete them.
        </p>
      </header>

      <section className="ss-card ss-card--piped space-y-3" aria-labelledby="short-version">
        <h2 id="short-version" className="title">
          The short version
        </h2>
        <ul className="m-0 list-none space-y-2 p-0">
          {SHORT.map((s) => (
            <li key={s} className="flex gap-3">
              <Star className="mt-1.5 !h-3 !w-3 shrink-0 text-persimmon" />
              <span>{s}</span>
            </li>
          ))}
        </ul>
      </section>

      <nav aria-label="On this page" className="body-s">
        <p className="label">On this page</p>
        <ol className="mt-2 grid list-none gap-x-6 gap-y-1 p-0 sm:grid-cols-2">
          {CONTENTS.map(([id, t]) => (
            <li key={id}>
              <a href={`#${id}`} className="ss-link">
                {t}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      <Section id="who-we-are" title={title("who-we-are")}>
        <p>
          StoryStar is run by LCI Ventures, LLC, an Arizona limited liability company at 4224 E Sells Dr, Phoenix, AZ 85018 (&ldquo;StoryStar&rdquo;, &ldquo;we&rdquo; or &ldquo;us&rdquo;). We decide how
          the information in this policy is used. This policy covers the StoryStar website and app, the books you make with it and the printed books you order. Our{" "}
          <Link className="ss-link" href="/terms">
            Terms
          </Link>{" "}
          explain the rest of how StoryStar works.
        </p>
        <p>
          You can reach us at {mail}, through our{" "}
          <Link className="ss-link" href="/contact?topic=privacy#help">
            Contact us page
          </Link>
          , or by post at the address above.
        </p>
      </Section>

      <Section id="what-we-collect" title={title("what-we-collect")}>
        <p>Most of what we hold is what you give us. A little comes from using the site. This is all of it.</p>
        <ul className="list-disc space-y-2 pl-6">
          <li>
            <Label>Your account:</Label> your email address, which is how you sign in; the date you confirmed you are 18 or older; whether your account is approved and, if a new account is held for
            review, the automatic reasons why (such as a throwaway email service or several accounts from one network); a record of each browser you are signed in on, with roughly when you last used it;
            and, if you open StoryStar from its icon on your phone&apos;s home screen while signed in, the date you first did, so we stop showing you tips about adding it there. If you delete books, we
            keep how many of them had a story, only the number, until you delete your account. We also keep how many books you&apos;ve seen the first pages of before buying, only the number.
          </li>
          <li>
            <Label>Sign-in emails:</Label> when you ask for one, we keep the email address you typed and when the email was sent, even if you never use the link or make an account, so the link and its
            code work only for that address and no address gets too many. Each email has a sign-in link and a 6-digit code: we keep only scrambled copies of them, never the code itself, and how many
            times the code was tried. We delete all of it about an hour later. To stop anyone guessing codes, we also count the codes tried for each address, under a scrambled one-way code made from
            it, in our limit counters, and for your account how many codes were tried since you last signed in.
          </li>
          <li>
            <Label>Your family:</Label> for each child, grown-up and pet you add, their first name and any nickname; a child&apos;s age and pronouns; a grown-up&apos;s relationship to the children (such as Mom or
            Grandpa) and a few words about them; the details you choose to describe how someone looks (such as hair length, a newborn&apos;s hair, eyes and skin, or a pet&apos;s kind, coat and markings); a
            child&apos;s favorite colors, animals, foods and activities, their friends&apos; and pet&apos;s names and the lesson you would like the story to share; the date you confirmed you may upload their
            photos; their photos; and the characters drawn for them.
          </li>
          <li>
            <Label>Adding your family from photos:</Label> the photos cut out for the people and dogs you add, the names and choices you make while you sort, where each face
            you picked is in its photo, a scrambled one-way code made from each photo file, a few counts, and a record of the permission words you agreed to and when, all described{" "}
            <a href="#family-photos" className="ss-link">
              below
            </a>
            .
          </li>
          <li>
            <Label>Your books:</Label> the story and options you choose, the story&apos;s words and every change you make, the title, dedication and cover words, the notes you write when you ask for a
            character or picture to change, the pictures, and the print files; and any custom themes you make and the words you used for them.
          </li>
          <li>
            <Label>Orders:</Label> the recipient&apos;s name, shipping address and phone number (the carrier needs it), an email address for delivery updates if you give one, any gift note, the books and copies
            you ordered, the shipping option, prices and amounts paid, and the order&apos;s progress and tracking. If you choose to answer &ldquo;How did you hear about us?&rdquo;, we keep the answer you picked with the order.
          </li>
          <li>
            <Label>Digital gifts:</Label> when you send a book as a digital gift, who you say it is for and from, and any note you write. You send the link yourself, so we never ask for the other
            person&apos;s phone number or email address, and we don&apos;t record who opens it.{" "}
            <a href="#digital-gifts" className="ss-link">
              Who can open a digital gift
            </a>{" "}
            explains the rest.
          </li>
          <li>
            <Label>Payments:</Label> you pay on Stripe&apos;s own secure page and enter your card there, never with us. We keep the amount, whether it was paid or refunded, and Stripe&apos;s reference numbers for
            the checkout and the payment, so we can confirm it and give refunds. We never see or store your full card number. If you use a coupon, we keep which one with your
            account and order.
          </li>
          <li>
            <Label>Messages to us:</Label> what you write on our Contact us page, your email address and any name you give, the order or book you choose, your answers to its questions, photos you attach of a
            damaged or misprinted book, the page you came from, any error reference and which version of StoryStar you were using. We refuse a message that holds a card number, and we remove the code from
            any sign-in link pasted into one. Each message is also emailed to our support inbox, without its photos.
          </li>
          <li>
            <Label>Helping us test StoryStar:</Label> only if you&apos;ve agreed to be a tester or saved a test coupon, what you send with the Send feedback button or in answer to our short questions, any screenshots you add, the last
            few pages you opened and any errors on them, the kind of device and browser, the size of its window, whether you opened StoryStar from your home screen and in Daytime or Bedtime, and which version of StoryStar you were using. If it&apos;s about a book or a person&apos;s characters, we keep a copy of
            them as they were then, with your choices, the words, the pictures and how each was made, so we can find out why something came out wrong. We also keep the day you started, which questions you answered or skipped and when we told you something was fixed. A
            screenshot can show your child&apos;s name and picture, so only our own team sees it, and it is never emailed. When you report a problem or answer our question about the pictures, our support inbox gets an email with your words, your email address, the page and book it was about and what you were using, but never the screenshots or our copy of the book. If you tell us something in person or by text, we may note it with your name.
          </li>
          <li>
            <Label>Your network address:</Label> we never store it as it is. To limit how many sign-in links, new accounts and messages one network can send, and how many sign-in codes it can try, we keep a scrambled one-way code made from it
            (for a message, only when you aren&apos;t signed in). When the check that you aren&apos;t a robot is turned on, we send your address to Cloudflare along with the check.
          </li>
          <li>
            <Label>Server logs:</Label> what our server did and when, such as an account, book or order number, a page address and any error. They never contain image data.
          </li>
          <li>
            <Label>Error reports:</Label> when a page fails to load, your browser sends us a short report with the page address, any technical error message, how long each step took, the type of browser and device, and the account that
            was signed in, if any.
          </li>
          <li>
            <Label>Cookies and browser storage:</Label> one cookie that keeps you signed in, one that tells us your time zone, one that remembers when you hide a tip, and a few small notes your browser keeps for itself, all listed{" "}
            <a href="#cookies" className="ss-link">
              below
            </a>
            .
          </li>
        </ul>
      </Section>

      <Section id="how-we-use-it" title={title("how-we-use-it")}>
        <p>We use your information only to run StoryStar for you:</p>
        <ul className="list-disc space-y-2 pl-6">
          <li>to sign you in and run your account;</li>
          <li>to write each story and draw its characters, pictures and cover, and to check photos, the words you type and the pictures for safety and quality;</li>
          <li>to make print files, take payment through Stripe and have your books printed and shipped by Lulu;</li>
          <li>to show a book you send as a digital gift to anyone who has its link;</li>
          <li>
            to send the emails that come with using StoryStar: sign-in links, account approval, a story or pictures ready to read, reminders about them, order confirmations and shipping updates, our replies, a note when something you told us about is
            fixed, and confirmation that an account was deleted;
          </li>
          <li>to fix and improve StoryStar with what our testers tell us;</li>
          <li>to answer your messages and take printing and delivery claims to Lulu for you;</li>
          <li>to keep StoryStar safe and fair: stopping bots and misuse, keeping the free drawings and first pages to one set per person, and limiting how much free AI work can be used each day;</li>
          <li>to keep the records our accounts and the law require.</li>
        </ul>
        <p>We never use your photos, characters or books for marketing, for the examples on this site, or to train anything.</p>
      </Section>

      <Section id="photos" title={title("photos")}>
        <p>Photos of the people and pets you love deserve extra care. This is every step they take.</p>

        <Sub id="why" title="What we ask for and why">
          <p>
            To make the child the star of their book, we draw an illustrated character that looks like them. For that we ask for 1 to 3 photos of the child (or of a grown-up or pet you add to the story). You
            confirm that you are the child&apos;s parent or legal guardian, or that you have permission from the child&apos;s parent or legal guardian to upload the photos, and every account holder confirms they
            are 18 or older.
          </p>
        </Sub>

        <Sub id="newborns-and-pets" title="Newborn babies and pets">
          <ul className="list-disc space-y-2 pl-6">
            <li>
              <Label>Newborn babies:</Label> we never ask for a photo of a newborn, and we don&apos;t accept one. You describe the baby by choosing their hair, eye color and skin tone (and a few optional words),
              and Google&apos;s Gemini API draws the baby from that description alone. No photo of the baby is sent to Google, and we never keep one. The one exception is when you add your family from photos and mark a face as a baby only after its photo was checked: Anthropic&apos;s Claude has then seen that one photo, and we delete it. Your optional words are checked like everything else you type.
            </li>
            <li>
              <Label>Pets:</Label> photos of the family pet follow exactly the same path as a child&apos;s photos: hidden data removed, checked by Claude, drawn by Gemini, stored encrypted and deleted the same ways.
              For a pet, Claude checks that one animal is clearly visible and that no person is in the photo, so a photo with anyone in it is turned away. Pet photos need no permission box.
            </li>
          </ul>
        </Sub>

        <Sub id="upload" title="When you upload a photo">
          <ul className="list-disc space-y-2 pl-6">
            <li>Your browser turns the photo upright, applies any crop you choose and shrinks it before it leaves your device.</li>
            <li>
              Our server accepts only JPG, PNG and HEIC photos, removes all hidden data (including GPS location), and saves a fresh copy no larger than 2048 pixels. The original file name is not kept.
            </li>
            <li>
              The photo is then sent to Anthropic&apos;s Claude, which checks that one face is clearly visible and, if there are several people, where the main face is so you can crop to it. For a pet&apos;s
              photo, Claude checks instead that one animal is clearly visible and that no person is in it. Claude is instructed never to identify anyone.
            </li>
            <li>A photo that fails the check is not stored by us. It has already been sent to Anthropic for the check, as described below.</li>
          </ul>
        </Sub>

        <Sub id="family-photos" title="Adding your family from photos">
          <p>
            Instead of adding people one at a time, you can choose up to {cfg.FAMILY_PHOTOS_MAX_PHOTOS} everyday photos at once, group photos included, and tap who is who. This is what happens to
            those photos.
          </p>
          <ul className="list-disc space-y-2 pl-6">
            <li>
              <Label>Looking through the photos:</Label> software in your browser looks through the photos you choose, on your own phone or computer. It does this right there, so the photos you
              choose aren&apos;t sent to us or to anyone else for it.
            </li>
            <li>
              It finds faces, people and dogs, and notes only where each one is in the photo, how sure it is about each one and how big and sharp each face is, so the clearest faces are shown first. It
              doesn&apos;t map or measure the features of a face, compare one face with another or recognize who anyone is, and it doesn&apos;t guess anyone&apos;s age or sex.
            </li>
            <li>You tap who is who. The software never decides that two faces belong to the same person.</li>
            <li>
              <Label>What is sent:</Label> once you have said who someone is, the head-and-shoulders photo cut out around each face you picked for them is sent to us, cut so that no one
              else&apos;s head is in it. For a dog, it is the photo cut out around the dog, with no person in it. The rest of each photo never leaves your device.
            </li>
            <li>
              A face you mark as a newborn baby is never cut out or sent. If a photo of that face was already sent before you marked it as a baby, we delete that photo. A baby you add is
              drawn from the words you choose, like any newborn.
            </li>
            <li>
              Each photo that is sent is treated like a photo you upload: hidden data removed, checked by Anthropic&apos;s Claude and, once you make the characters, drawn by Google&apos;s
              Gemini and kept and deleted the same ways. A photo that fails the check is not stored by us.
            </li>
            <li>
              <Label>While you sort:</Label> the photos that pass wait in our private storage. The names and choices you make are saved with your account, along with where each face you
              picked is in its photo and a scrambled one-way code made from each photo file (never the photo or its file name), so you can pick up where you left off after a reload. We also
              keep a few counts, such as how many photos were looked at and how many faces were found.
            </li>
            <li>
              <Label>How long:</Label> a sort lasts up to {cfg.FAMILY_PHOTOS_RUN_HOURS} hours. When you make the characters, the photos you used become those people&apos;s photos, like any
              upload, and the photos you didn&apos;t use are deleted along with the names and choices saved for the sort. If you choose Start over, they are all deleted straight away. A sort
              you leave is deleted about 2 hours after its time runs out.
            </li>
            <li>After characters are made, we keep the sort&apos;s counts, never its photos or names, for 90 days.</li>
            <li>
              <Label>Your permission:</Label> when you tick the permission box, we keep a record of the exact words you agreed to and when, with your account. It is deleted when you delete
              your account.
            </li>
            <li>
              <Label>The finder&apos;s files:</Label> the software that looks through your photos is downloaded from our own site, never from another company, and your browser keeps a copy
              so it doesn&apos;t need to download it again.
            </li>
          </ul>
        </Sub>

        <Sub id="drawing" title="Drawing the character with Google">
          <p>
            Once a photo is accepted, we send your stored photos to Google&apos;s Gemini API to draw the character for you to approve, and again each time you choose Draw again. These are the only times the
            photos themselves are sent to Google, and the only times they are used for drawing. Every page and the cover are drawn from the character you approved, never from the photos.
          </p>
          <p>
            We use the paid Gemini API. Google&apos;s <Ext href="https://ai.google.dev/gemini-api/terms">Gemini API Additional Terms of Service</Ext> (effective March 23, 2026) say that for paid services Google
            &ldquo;doesn&apos;t use your prompts (including &hellip; files such as images &hellip;) or responses to improve our products&rdquo;, and processes them as a data processor under its Data Processing
            Addendum.
          </p>
          <ul className="list-disc space-y-2 pl-6">
            <li>We ask Google not to store these drawing requests for later use (the &ldquo;store: false&rdquo; setting).</li>
            <li>
              Google still keeps API requests and responses for a limited time to detect misuse and for legal reasons. Its{" "}
              <Ext href="https://ai.google.dev/gemini-api/docs/usage-policies">abuse monitoring policy</Ext> gives 55 days. If Google&apos;s safety systems flag something, authorized Google staff may review it.
            </li>
            <li>Pictures drawn by Gemini carry an invisible SynthID watermark that identifies them as made with Google&apos;s AI.</li>
            <li>If you choose to have pictures drawn overnight, the page requests go through Google&apos;s Batch Mode. Those requests carry the approved character and the story text, not your photos.</li>
          </ul>
        </Sub>

        <Sub id="anthropic" title="The photo check with Anthropic">
          <p>
            Anthropic&apos;s <Ext href="https://www.anthropic.com/legal/commercial-terms">Commercial Terms</Ext> say Anthropic may not train models on what its business customers send, and its{" "}
            <Ext href="https://platform.claude.com/docs/en/build-with-claude/vision">vision documentation</Ext> says uploaded images are not used to train models.
          </p>
          <ul className="list-disc space-y-2 pl-6">
            <li>
              Anthropic keeps API data only for a limited period under its <Ext href="https://platform.claude.com/docs/en/manage-claude/api-and-data-retention">data retention policy</Ext>. Content its automated
              safety systems flag can be kept for up to 2 years, and data can be kept longer where the law requires it.
            </li>
            <li>Anthropic checks every image it receives against a database of known child sexual abuse material and reports matches as the law requires.</li>
            <li>Claude also looks at your approved character (not the photos) to note details like hair and glasses, and checks each drawn page against it.</li>
          </ul>
        </Sub>

        <Sub id="storage" title="Where photos are kept and who can see them">
          <ul className="list-disc space-y-2 pl-6">
            <li>Photos and character pictures are kept in private cloud storage (Cloudflare R2), encrypted at rest by the storage provider. Nothing is public.</li>
            <li>The photos you upload to make a book are shown only to your signed-in account, through links that stop working after about five minutes.</li>
            <li>Our team has no screen for viewing those photos, and our logs never contain image data.</li>
            <li>
              Photos you attach when you report a damaged or misprinted book are kept in the same private storage. Our support team sees them, we share them with Lulu for your claim, and they are deleted when
              you delete your account.
            </li>
            <li>We never use your photos, characters or books for marketing, for the examples on this site, or to train anything.</li>
          </ul>
        </Sub>
      </Section>

      <Section id="others" title={title("others")}>
        <p>
          We work with a small number of companies to run StoryStar and to make and deliver your books. Each one gets only what it needs for its job and uses it under its own terms and privacy policy.
        </p>
        <ul className="list-disc space-y-2 pl-6">
          <li>
            <Label>Render</Label> runs our website, our database and the background work that writes and draws your books, so it holds everything in our database (your account, your family&apos;s details,
            books, orders, messages and testers&apos; feedback) and our server logs.
          </li>
          <li>
            <Label>Cloudflare</Label> keeps our files in its private R2 storage: photos, characters, pictures, print files, photos attached to messages and testers&apos; screenshots. When it is turned on, Cloudflare&apos;s check that
            you aren&apos;t a robot (Turnstile) runs on the sign-in page and, for visitors who aren&apos;t signed in, on the contact form, and we send Cloudflare its answer with your network address.
            Cloudflare&apos;s Email Routing also forwards the email you send to our contact address, the copy of each Contact us message, and the problems and answers about pictures our testers send, to our support inbox.
          </li>
          <li>
            <Label>Anthropic (Claude)</Label> writes and checks the story and checks what goes into it. It receives your photos for the photo check, the details you give about your family and the story you
            choose, the words you type (checked for safety), your approved characters and the drawn pages. It never receives your email address, a shipping address or payment details.
          </li>
          <li>
            <Label>Google (Gemini API)</Label> draws the characters, pages and cover. It receives your photos to draw a character (and again each time you choose Draw again), the description of a newborn or of
            anyone drawn from your words, the notes you write about what to change, and then the approved characters with each page&apos;s scene, its words and the names in it. It never receives your email
            address, a shipping address or payment details.
          </li>
          <li>
            Our printer, <Label>Lulu</Label>, receives the finished book files (the drawn pages and the words) and the shipping details, never the photos you upload to make a book. For an order that means the
            book titles, our order number, an email address Lulu can contact about the order (ours or yours), and the recipient&apos;s name, address, phone number and any delivery email. If you report a
            damaged or misprinted book, we send Lulu your description of the problem, the order and tracking details and the photos you attached, through links that stop working after 7 days, so they can
            approve a replacement.
          </li>
          <li>
            <Label>Stripe</Label> handles payment on its own page. It receives the order amount, the book title, the recipient&apos;s name, your email and our order number, never photos. The card details you enter go to Stripe, not to us.
          </li>
          <li>
            Our email provider, <Label>Resend</Label>, sends sign-in links and notices about your books and orders, never images. It receives your email address and the emails we send you, and delivers the
            messages you send from our Contact us page, and the problems and answers about pictures our testers send, to our support inbox.
          </li>
          <li>
            Our support inbox is hosted by <Label>Apple (iCloud Mail)</Label>. It receives the emails you send to our contact address and a copy of each message you send from our Contact us page:
            what you wrote and your answers, your email address and any name you give, the order or book you chose, the page you came from, any error reference or order number you typed, and how many
            photos you attached. The photos themselves stay in our private storage. If you help us test StoryStar, it also receives the words of each problem you report and of your answers about the pictures, with your email address, the page and book it
            was about and what you were using.
          </li>
          <li>If you delete your account, Stripe and Lulu keep their own records of past payments and orders under their own policies.</li>
        </ul>
        <p>
          We may also share information when the law requires it, to protect a child or anyone else from harm, or with a company that takes over StoryStar, which would have to keep the promises in this policy.
          We will tell you before any change in who receives your photos.
        </p>
      </Section>

      <Section id="digital-gifts" title={title("digital-gifts")}>
        <p>
          Your books are private unless you choose to send one as a digital gift. That makes a link with a long random key that can&apos;t be guessed. Anyone who has the link can open the book without
          an account, and pass the link on, so send it only to people you trust with it.
        </p>
        <ul className="list-disc space-y-2 pl-6">
          <li>
            <Label>What they see:</Label> the finished book, with the names, words and pictures in it, who the gift is for and from, your note, and, if you choose, a line saying a printed copy is coming.
            They never see your photos, your email address, your order or any other book.
          </li>
          <li>
            <Label>Several books in one link:</Label> from an order with more than one book you can also make a link that opens to a present for each book you choose, with a name on the front of each.
            Anyone with that link can open all of them. If you make another link for another family, neither link shows what is in the other.
          </li>
          <li>
            <Label>What we do with it:</Label> we ask search engines not to list the page, and the picture a messaging app shows with the link is the same wrapped present for everyone, with no name or
            title. The app you send the link with handles it under its own privacy policy.
          </li>
          <li>
            <Label>Turning it off:</Label> the link works until you turn it off on the page where you made it, or delete the book, the person it is about or your account. Then it stops for everyone, the
            names and note go, and a link you make later is a new one. A link with several books loses only the presents for the book or person you delete. We can&apos;t take back a picture someone has already saved.
          </li>
        </ul>
      </Section>

      <Section id="no-selling" title={title("no-selling")}>
        <p>
          We don&apos;t sell or rent your information, and we don&apos;t share it for advertising. StoryStar shows no ads and has no analytics, advertising or social media trackers, and its fonts, on the site
          and in our emails, come from our own site. We never use your photos, characters or books for marketing, for the examples on this site, or to train anything.
        </p>
      </Section>

      <Section id="cookies" title={title("cookies")}>
        <ul className="list-disc space-y-2 pl-6">
          <li>
            <Label>storystar_session</Label> (a cookie) keeps you signed in. It holds a random code (we store only a scrambled copy of it), the page&apos;s own scripts can&apos;t read it, and it lasts{" "}
            {days(cfg.SESSION_DAYS)} or until you sign out.
          </li>
          <li>
            <Label>storystar_signin</Label> (a cookie) holds the email address you just asked for a sign-in email for, so the sign-in page knows which email your code is for, even if the page
            reloads. Only our sign-in pages receive it, the page&apos;s own scripts can&apos;t read it, and it lasts {LINK_MINUTES} minutes or until you sign in.
          </li>
          <li>
            <Label>ss-tz</Label> (a cookie) holds your device&apos;s time zone, such as America/Phoenix, so the times on our pages (when you placed an order, for example) show in your own time. Your browser
            writes it again on each visit, so it lasts a year after your last visit (some browsers, such as Safari, keep it for less), and it changes when your device&apos;s time zone does. It
            isn&apos;t saved with your account.
          </li>
          <li>
            <Label>ss-tips</Label> (a cookie) remembers that you chose &ldquo;Hide this tip&rdquo;, so our tips about putting StoryStar on your phone&apos;s home screen stay hidden in this browser. It
            holds only the word &ldquo;hidden&rdquo;, our server sets it, the page&apos;s own scripts can&apos;t read it, and it lasts a year. It isn&apos;t saved with your account.
          </li>
          <li>
            <Label>ss-theme</Label> (saved in your browser) remembers whether you chose Daytime or Bedtime. It never leaves your browser, except that a tester&apos;s feedback says which of the two the page was in.
          </li>
          <li>
            <Label>ss-presents</Label> (saved in the browser of whoever opens a gift link with several books) remembers which presents have been unwrapped there, so the ones still to open are easy to see. It
            holds the first few letters of the link and the presents&apos; numbers, never leaves the browser, and &ldquo;Wrap them again&rdquo; clears it for that link. Otherwise it stays until the browser&apos;s data is cleared.
          </li>
          <li>
            <Label>ss-code-retry</Label> and <Label>ss-style-retry</Label> (kept until you close the tab) note the time of one automatic reload when a page arrives without its code or its styles, so it never
            reloads over and over.
          </li>
          <li>
            <Label>ss-feedback-trail</Label> (kept until you close the tab, only if you help us test StoryStar) holds the last few pages you opened and any errors on them. It reaches us only when you send us feedback.
          </li>
        </ul>
        <p>
          That is all: no advertising or analytics cookies. Stripe&apos;s payment page and Cloudflare&apos;s check that you aren&apos;t a robot are run by those companies, under their own cookie and privacy
          policies.
        </p>
      </Section>

      <Section id="deleting" title={title("deleting")}>
        <ul className="list-disc space-y-2 pl-6">
          <li>
            <Label>Original photos:</Label> by default they are deleted as soon as you approve a character. You can turn this off on the character page, and remove any photo with its &times; button.
          </li>
          <li>
            <Label>Characters:</Label> you can delete a character at any time; its pictures are erased straight away. If you approve a new character to replace one, the old one&apos;s pictures stay in
            storage, hidden, until you use &ldquo;Delete everything&rdquo;.
          </li>
          <li>
            <Label>Books:</Label> at the bottom of a book&apos;s page, &ldquo;Delete this book&rdquo; erases its story, pictures and print files straight away, along with any gift link to it and checkouts with it that you
            didn&apos;t pay for. The people in it and their characters stay, and so do records of paid orders (title, address, status), for our accounts. A book can&apos;t be deleted while a print order still
            needs it, or while a payment for it is still clearing.
          </li>
          <li>
            <Label>Delete everything:</Label> on the page of each child, grown-up or pet, this erases all their photos, characters, books, pages and print files, and checkouts for their books you didn&apos;t pay for. Records of paid orders (title, address,
            status) are kept for our accounts. Pictures of a grown-up or pet already drawn into a child&apos;s book stay with that book. Messages you sent us, with their photos, and what you told us as a tester stay until you delete your account or ask us. Any copy of their books or characters we kept with what you told us is erased.
          </li>
          <li>
            <Label>Your account:</Label> on your{" "}
            <Link className="ss-link" href="/account#delete">
              Account page
            </Link>
            , &ldquo;Delete my account&rdquo; erases all of the above for every child, grown-up and pet, plus your custom themes, checkouts you didn&apos;t pay for, the messages and any feedback you sent us, your photo
            sorts and the record of the permission you gave for them, sign-in details and email address, straight away. The email copies of your messages, and of what you told us as a tester, in our support inbox are deleted as described below. What we keep: records of paid orders (book title, recipient&apos;s name, shipping address and amount, with no email or phone) for our accounts; and a scrambled
            one-way copy of your email address, so a new account with the same address doesn&apos;t get all the free drawings and first pages again; a sign-up record linked to the closed account, holding a scrambled one-way code
            made from your email address, whether the account was approved, how many books you saw the first pages of before buying and, for about a week, a scrambled code made from your network address, so many accounts can&apos;t be made to get around our free
            limits; and a log of what the AI work cost (amounts, dates and the kind of work, never what was made), no longer linked to you. An account can&apos;t be deleted while a print order is unfinished
            or a payment is still clearing. We email you to confirm when we can.
          </li>
          <li>
            <Label>Backups:</Label> our database backups may keep deleted records for up to 7 days before they roll off. Photo files themselves are not in those backups. Render, which hosts our
            database, keeps its own recovery copies of it for up to 7 days under Render&apos;s rules.
          </li>
        </ul>
        <p>How long we keep everything else:</p>
        <ul className="list-disc space-y-2 pl-6">
          <li>Your account, your family&apos;s details, characters and books: until you delete them or your account.</li>
          <li>
            Sign-in links and codes: an email&apos;s link and its code work once between them (using one uses up the other), for {LINK_MINUTES} minutes. The link, the scrambled copy of its code, the
            count of tries and the email address it was sent to are deleted together about an hour after the email was sent. The counts of codes tried for each address stay in our limit counters for
            2 days, and your account&apos;s count goes back to zero each time you sign in. A signed-in browser stays signed in for{" "}
            {days(cfg.SESSION_DAYS)}, or until you sign out, and its record is deleted soon after that.
          </li>
          <li>Records of paid orders: 7 years, for our accounts and taxes.</li>
          <li>
            Adding your family from photos: the photos waiting in a sort, with the names and choices saved for it, until you make the characters or choose Start over, or about 2 hours after
            the sort&apos;s {cfg.FAMILY_PHOTOS_RUN_HOURS} hours run out. A sort&apos;s counts: 90 days after its characters are made. The record of the permission you gave: until you delete
            your account.
          </li>
          <li>
            Checkouts you started but didn&apos;t pay for, with their address, phone number, delivery email and any gift note: until you delete your account or a book in them, or use Delete everything for the
            child, grown-up or pet the book is about.
          </li>
          <li>
            Messages you send us, with their photos: 12 months after the conversation ends. They are deleted from our database sooner if you delete your account, along with any you sent from the
            same email address without signing in. Each message also reaches our support inbox as an email, as do the emails you send to our contact address. We delete those copies when you ask,
            and otherwise 12 months after the conversation ends.
          </li>
          <li>
            Feedback from testers, with its screenshots: until you delete your account, or sooner if you ask us. The words of each problem, and of your answers about the pictures, also reach our support inbox as an email, without the screenshots. We delete those emails when you ask, and otherwise 12 months after you sent the feedback. Deleting a book or a person deletes our copy of it, but not what you told us about it. Something you told us in person or by text that we noted with only your name stays until you ask us to delete it.
          </li>
          <li>
            The scrambled codes made from network addresses: 2 days in our limit counters, about a week in the sign-up record, and for a message sent without signing in, as long as the message.
          </li>
          <li>
            The records we keep after an account is deleted to stop misuse (the scrambled copy of the email address, the sign-up record and the log of what the AI work cost): 2 years.
          </li>
          <li>Error reports: 30 days.</li>
          <li>Server logs: Render, which runs our website, keeps them for up to 30 days, depending on our plan with Render.</li>
        </ul>
      </Section>

      <Section id="your-choices" title={title("your-choices")}>
        <ul className="list-disc space-y-2 pl-6">
          <li>
            <Label>See and correct:</Label> everything you told us about a child, grown-up or pet is on their page, where you can change it, and you can change a book&apos;s words and pictures before it is printed.
            Your orders are on your{" "}
            <Link className="ss-link" href="/orders">
              Orders
            </Link>{" "}
            page. To change the email address on your account, write to us.
          </li>
          <li>
            <Label>Delete:</Label> photos, characters, a book, everything about one person, or your whole account, as described{" "}
            <a href="#deleting" className="ss-link">
              above
            </a>
            . To delete anything else, ask us.
          </li>
          <li>
            <Label>Get a copy:</Label> ask us for a copy of the information we hold about you, and we will send it.
          </li>
          <li>
            <Label>Emails:</Label> we send only the emails that come with using StoryStar, listed above. We send no newsletters or marketing emails, so there is nothing to opt out of. If that ever changes,
            we will update this policy first, and every such email will have a way to stop them.
          </li>
        </ul>
        <p>
          Depending on where you live, the law may give you more rights over your information, such as to know what we hold, to correct it, to delete it, to get a copy or to object to how we use it. You can
          ask for any of these wherever you live, and we won&apos;t treat you differently for asking. To ask, choose{" "}
          <Link className="ss-link" href="/contact?topic=privacy#help">
            Privacy or deleting my data
          </Link>{" "}
          on our Contact us page, or write to {mail}. We handle privacy requests before almost anything else, and we may ask you to confirm a request from the email address on your account. If we can&apos;t
          do what you ask, we will tell you why. You can also complain to your local data protection authority.
        </p>
      </Section>

      <Section id="children" title={title("children")}>
        <ul className="list-disc space-y-2 pl-6">
          <li>
            StoryStar is a service for grown-ups 18 and older. Every account holder confirms they are 18 or older before making anything, and children can&apos;t have accounts. If we learn that an account
            belongs to someone under 18, we will close it.
          </li>
          <li>
            Everything we know about a child is given to us by their parent or legal guardian, or by a grown-up with their permission, who confirms that before uploading the child&apos;s photos. We don&apos;t
            knowingly collect information from children themselves, and we never contact them.
          </li>
          <li>
            We use a child&apos;s details and photos only to write and draw their books, to print the ones you order and, if you send a book as a digital gift, to show it to anyone who has the link. If you help us test StoryStar, we also use what you tell us, which may mention or show your child, to improve it. We never use them for marketing, never sell them and never use them to train anything.
          </li>
          <li>
            A child&apos;s photos go only to Anthropic for the photo check and to Google to draw their character, as described above, and by default they are deleted as soon as you approve the character. A
            newborn baby is drawn from your description, with no photo at all.
          </li>
          <li>You can see, change and delete everything about a child at any time, and Delete everything on their page erases it all, except records of paid orders, the number of stories in books you deleted, messages you sent us with their photos and, if you help us test StoryStar, what you told us. Those messages and that feedback go when you delete your account or ask us. Their email copies in our support inbox go when you ask us, or after 12 months, as described above.</li>
          <li>Please share only what the story needs, and leave out private details such as addresses and school names.</li>
          <li>If you think a child has given us information, write to us and we will delete it.</li>
        </ul>
      </Section>

      <Section id="security" title={title("security")}>
        <ul className="list-disc space-y-2 pl-6">
          <li>
            You sign in with a link or a 6-digit code we email you, which work once between them. There is no password to steal, and we store only scrambled copies of sign-in links, of sign-in codes
            and of the codes that keep browsers signed in. A sign-in code stops working after 5 tries, and only a few codes can be tried for one address each hour and each day, from one
            network, or across the whole site. If too many are tried for your account, codes for it stay off until you next sign in with the link, and we email you to say so. Never
            share a sign-in code: we will never call, text or email to ask for one.
          </li>
          <li>Photos, pictures and print files are kept in private, encrypted storage, and are only ever shown or shared through links that stop working after a set time. The one exception is a digital gift you choose to send, which works until you turn it off.</li>
          <li>Our database accepts connections only from our own services at Render.</li>
          <li>Our logs never contain image data, and the contact form refuses card numbers.</li>
          <li>
            No system is perfectly secure. If something goes wrong that puts your information at risk, we will tell you as the law requires. Please keep your email account secure, since anyone who can open
            your email can sign in to StoryStar.
          </li>
        </ul>
      </Section>

      <Section id="where" title={title("where")}>
        <p>
          StoryStar is run from the United States. Our website and database run in Render&apos;s Oregon region in the United States, and our files are kept in Cloudflare R2 storage. Anthropic, Google, Stripe,
          Resend, Cloudflare, Apple (our support inbox) and Lulu may handle information in the United States and in other countries where they work, and Lulu prints each book at the print site it chooses. If you use StoryStar from outside the
          United States, your information goes to the United States, where the law may protect it differently than where you live.
        </p>
      </Section>

      <Section id="changes" title={title("changes")}>
        <p>
          We will update this policy as StoryStar, the law or the companies we work with change, and post the new version here with its date. If a change matters, such as a new company receiving your photos,
          we will tell you by email or in the app before it takes effect.
        </p>
        <ul className="list-disc space-y-2 pl-6">
          <li>
            <Label>{LAST_UPDATED}:</Label> you may see the cover and first pages of a book before you buy it. We make them from the same drawings and details as the rest of the book, keep them with the book and
            delete them with it, and your account keeps how many books you have seen the first pages of, only the number. When you delete a book, your account keeps how many of your deleted books had a story, only the number.
          </li>
          <li>
            <Label>December 30, 2026:</Label> some families help us test StoryStar. We explain what their feedback holds in{" "}
            <a href="#what-we-collect" className="ss-link">
              What we collect
            </a>
            , including which of it is emailed to our support inbox, and how long we keep it.
          </li>
          <li>
            <Label>December 27, 2026:</Label> after you order, we ask how you heard about us. Answering is up to you: you pick from a list, we keep your pick with the order, and it is erased if you delete your
            account. You now buy a book before we make it, so accounts no longer hold a prepaid balance and we took that out of this policy.
          </li>
          <li>
            <Label>December 25, 2026:</Label> one gift link can now hold several books from an order, each its own wrapped present, and the browser it is opened in remembers which ones have been unwrapped. You
            can also delete a single book yourself, at the bottom of its page.
          </li>
          <li>
            <Label>December 24, 2026:</Label> you can now send a book as a digital gift, with a link the other person can open without an account. We explain who can see it and how to turn it off in{" "}
            <a href="#digital-gifts" className="ss-link">
              Who can open a digital gift
            </a>
            .
          </li>
          <li>
            <Label>December 21, 2026:</Label> each sign-in email now has a 6-digit code as well as the link, so you can sign in on a browser or Home Screen app the link doesn&apos;t open in. We keep
            only a scrambled copy of the code, deleted with the link, as{" "}
            <a href="#what-we-collect" className="ss-link">
              What we collect
            </a>{" "}
            explains, and a new cookie, listed in{" "}
            <a href="#cookies" className="ss-link">
              Cookies and browser storage
            </a>
            , remembers which email the code is for. StoryStar can now also be installed as an app on your phone: a cookie remembers when you hide our tips about it, and your account
            keeps the date you first opened the app while signed in, so the tips stop in your browser too, as{" "}
            <a href="#what-we-collect" className="ss-link">
              What we collect
            </a>{" "}
            and{" "}
            <a href="#cookies" className="ss-link">
              Cookies and browser storage
            </a>{" "}
            explain.
          </li>
          <li>
            <Label>December 20, 2026:</Label> adding your family from photos is now open to everyone, so we explain what your browser does with the photos you choose, what is sent to us,
            how long it is kept and the record of your permission, in{" "}
            <a href="#family-photos" className="ss-link">
              Adding your family from photos
            </a>
            . We also added a cookie that holds your time zone, so times show in your own time, listed in{" "}
            <a href="#cookies" className="ss-link">
              Cookies and browser storage
            </a>
            .
          </li>
          <li>
            <Label>December 16, 2026:</Label> we now say how long we keep the messages you send us, records of paid orders and the records we keep to stop misuse, and how long deleted records can stay
            in our backups. We also name the company that hosts our support inbox.
          </li>
          <li>
            <Label>December 14, 2026:</Label> our Photo privacy page became this full privacy policy. Everything it said about photos still applies. We added who we are, everything else we collect, who receives
            it, cookies, how long we keep things, your choices, children&apos;s privacy, how we keep it safe and where it is kept.
          </li>
          <li>
            <Label>December 5, 2026:</Label> added newborn babies, drawn from your description with no photo, and family pets.
          </li>
          <li>
            <Label>November 27, 2026:</Label> first published as our Photo privacy page.
          </li>
        </ul>
      </Section>

      <Section id="questions" title={title("questions")}>
        <p>
          Write to us at {mail} with any question about your privacy or your photos, or to ask us to delete something. You can also use our{" "}
          <Link className="ss-link" href="/contact?topic=privacy#help">
            Contact us page
          </Link>{" "}
          or write to LCI Ventures, LLC, 4224 E Sells Dr, Phoenix, AZ 85018. You can also read Google&apos;s <Ext href="https://policies.google.com/privacy">Privacy Policy</Ext> and Anthropic&apos;s{" "}
          <Ext href="https://www.anthropic.com/legal/privacy">Privacy Policy</Ext>.
        </p>
        <p>
          <Link className="ss-link" href="/">
            Back to StoryStar
          </Link>
        </p>
      </Section>
    </article>
  );
}
