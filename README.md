# StoryStar

Personalized picture books where your child is the hero. A parent creates a child
profile, picks a theme, and gets an illustrated book to read as an animated flipbook,
export as print-ready PDFs, and (later) order as a printed hardcover.

**Status: Phase 3 (print-ready export).** Runs end to end with zero API keys;
add keys to draw real characters, write real stories, and check files with Lulu.

## Quick start

Requires Node 22+.

```bash
npm install
npm run setup                   # creates .env.local from .env.example if missing,
                                # the SQLite DB, and seeds the 6 built-in themes
npm run dev                     # web on http://localhost:3000 plus the background worker
```

`npm run dev` starts two processes: the Next.js app and the job worker
(`scripts/worker.ts`). Generation only progresses while the worker runs.

Keys (all optional) go in `.env.local`; restart after changing it:

- `ANTHROPIC_API_KEY`: Claude writes the stories, checks photos and likeness, moderates text, drafts themes.
- `GEMINI_API_KEY`: Gemini draws the character and every page (the default image provider).
- `OPENAI_API_KEY`: OpenAI as an alternative image provider (or to compare against Gemini).
- `LULU_CLIENT_KEY` and `LULU_CLIENT_SECRET`: Lulu sandbox keys, to get exact cover sizes and have
  Lulu validate the print files.

The PDF renderer uses headless Chromium. Install it once with `npx playwright install chromium`.

See [PROVIDERS.md](PROVIDERS.md) for exactly what is sent where and what it costs.

## The flow

Every new book uses one **house theme** (The Wishing Garden) and one **house art style**
(hand-painted whimsy), so each person's character is drawn **once** and used in every book
(`HOUSE_THEME_ID` and `HOUSE_STYLE` in `lib/schemas/theme.ts`). Other themes are hidden; books
made earlier keep their theme and style.

1. **Add a child:** name, age, boy or girl. Favorite things, pet, friends and a lesson are
   optional (folded under "More about them").
2. **Photos:** the next screen. Upload 1 to 3 photos (JPG, PNG or HEIC; crop around the face if
   there are other people). Location data is stripped and each photo is checked for one clear
   face. **Drawing starts by itself** as soon as a photo is added; use the drawing or draw again (up to 3 tries). The
   character details can be fixed under "Fix a detail". Grown-ups work the same way.
3. **New book, two questions:** pick one of the **ready-made stories** (each has its own voice),
   then who else is in it: family, the pet and best friend on the child's profile, or
   "No additional characters". An optional "personal touch" holds a dedication and anything to
   include. Everything else is set: the story's own length (16 pages unless it sets one), the
   reading level for the child's age, pictures right away. Admins can open "All options".
4. **Read the story** before any pictures: tap Edit on a page, or "Change something" for a
   rewrite. "Looks good, draw the pictures" (or tick "draw overnight" for about half the cost).
   Pictures are checked against the character and the words, and redrawn once if needed.
5. **Read the book** (page-turning on computers, swipe on phones). **Edit pages** stays available.
6. **Order:** hardcover only. The print files are made automatically when the book is finished
   (`AUTO_PRINT_FILES`) and the print checks fix what they can, so **Order** goes straight to the
   address, shipping and payment. The Print files page is for admins. There, each of an
   admin's own books also has a FedEx booklet: the book laid out as a stapled booklet on 11 x 17
   paper, to print at a shop's counter (`lib/print/booklet.ts`; the page says what to tell them).
   The worker makes both for every finished book of the accounts in `ADMIN_EMAILS`, and again when a
   book changes, one book at a time while nothing else waits (`lib/books/printPackets.ts`).
   **/admin/booklets** lists all of them, each with one PDF to download (cover first).
   **/admin/home-printing** has the same books for letter paper on a printer at home: large (one page
   on each side, stapled down the edge) or small (folded and stapled on the fold).

After payment the app freezes a copy of the exact PDFs and creates the print job. Status updates
arrive by webhook, with polling as a fallback. **Orders** lists your orders; **/admin/orders**
lists everyone's with the printer status.

## Going online

See **DEPLOY.md**: Cloudflare (domain and R2 storage), Render (web app, worker, Postgres, from
`render.yaml` and the `Dockerfile`), Resend (email), then Stripe and Lulu webhooks.

## Accounts, sign-in and rewards (Phase 5)

- **Sign-in:** with `AUTH_MODE=email` (the default in production) parents sign in with an emailed
  magic link: no passwords. Links are one-time, expire in 15 minutes and are stored only as hashes;
  the link opens a "Sign in" button so email scanners can't use it up. Sessions are httpOnly
  cookies (30 days). On your own computer the default is `single` (no sign-in). To try sign-in
  locally, set `AUTH_MODE=email`; without `RESEND_API_KEY` the link appears on the page.
- **Email:** Resend (`RESEND_API_KEY`, `EMAIL_FROM` on a domain you verified in Resend).
- **Buying first:** a parent can have their child drawn for free, may see the cover and first two pages
  of a book (below), then buys it before the rest is written (`PAY_FIRST`, `lib/books/paid.ts`). Payment
  starts the story; the parent approves the words, the pictures are drawn, and the finished book goes to
  the printer when they approve it, or as it is after 72 hours (`lib/orders/lookOver.ts`, with a reminder a day before; the hours are in
  `lib/books/lookOver.ts`). Each book comes with `PICTURE_CHANGES_PER_BOOK` picture changes,
  `STORY_REWRITES_PER_BOOK` rewrites and one switch to someone's newer drawing.
  Before buying, an account may cost at most `FREE_ACCOUNT_USD` in all (`lib/spending`). The other
  safety caps stay: `DAILY_COST_CAP_USD` and `DAILY_BOOK_CAP` per account per day,
  `FREE_DAILY_BUDGET_USD` across accounts that have never paid, and the hourly photo and word check
  limits. Admins (`ADMIN_EMAILS`) never have to buy first and have no allowance or change limits.
  **/admin/stories** (Story counts) says how many stories each account has had written
  (`lib/books/storyCounts.ts`), deleted books' included.
  On a published sample book, Read plays recordings of Google's "Friendly" voice, made once by the worker
  (`lib/samples/reading.ts`): **/admin/samples** starts them for the ones without, and publishing starts
  them by itself. Every other book is read by the phone or computer. **/admin/voices** (Reading voices)
  has every ready-made Google voice to try, one at a time (`lib/samples/voices.ts`), and there an admin can
  record copies of their own or another adult's voice (`lib/samples/ownVoice.ts`), which only they hear. Google's age rule for them is in `PROVIDERS.md`.
  **/admin/users** has **Reset today's limit** for any account that spent today: its spend and books
  started count from zero for the rest of the day (UTC), with nothing deleted from the spend log.
- **First pages before buying:** one short piece of writing makes a book's title, cover scene and first two
  pages, and three pictures are painted from it at full size (`lib/books/preview.ts`, jobs `preview.words` and
  `preview.picture`). They are kept beside the book in `BookPreview`. Once the book is bought, the rest is
  written around them and the pictures go into it, unless their words, the drawings or the whole story change.
  `FREE_PREVIEW` is `on`, `testers` or `off`; `FREE_PREVIEWS_PER_ACCOUNT` is how many an account gets for free,
  and each book it buys adds one. They count toward `FREE_DAILY_BUDGET_USD`, not `FREE_ACCOUNT_USD`, and are
  offered only to people who could buy the book. Admins start whole books straight away, so use another
  account to see them.

## Ordering (Phase 4)

How a test order flows:

```
Order form -> shipping options (printer price + your margin + card fee = one total per speed)
  -> checkout (Stripe test mode, or the offline test checkout) -> payment confirmed
  -> a book bought before it is made is written and drawn first (around the cover and first pages, if
     the parent saw them), then approved by the parent (or 72 hours pass)
  -> order "paid": exact PDFs frozen, print job queued (exactly once, even if the webhook and
     the return page both confirm the payment)
  -> worker creates the Lulu print job -> status by webhook (or polling every ORDER_POLL_MINUTES)
```

- **Prices** are always recalculated on the server from Lulu's cost API at checkout. The margin
  (`ORDER_MARGIN_PERCENT`, default 20, plus `ORDER_MARGIN_FLAT_USD`) applies to printing,
  fulfillment and fees only; shipping is passed through at cost. `ORDER_COVER_CARD_FEES=true`
  (default) adds Stripe's fee so it isn't your loss. Customers see two lines: "Book: {title}"
  (printing, fulfillment and fees, card fee allowance and the margin rolled together) and Shipping. The margin is never shown to them. Admins see every line on the order page.
- **Addresses** are checked against the printer's rules (name 35 characters, street and city 30,
  a phone number, state codes where required) and Lulu's corrections are offered.
- **Rejected orders** show Lulu's reason and a fix path: make new print files, then "Send to the
  printer again" (no new charge). Admins can also check status, resend and refund.
- **Digital gifts** (`lib/books/gift.ts`): once a book is ordered, "Send gift link" on the book and order
  pages makes a private link (`/gift/<key>`) the parent sends themselves. It opens with no account: a wrapped
  parcel to untie, the note, then the flip book. An admin can send any of their finished books. To open it to
  every finished book, change `giftAllowed`. For an order with several books, "Send one link" on the order page
  (`lib/books/pile.ts`) makes one link that opens to a pile of presents, each with its child's name on the front.
  An order can have several, one for each family, each with only the books chosen for it. The picture messaging
  apps show with a link is `public/brand/gift-preview.jpg` (the same for every gift, so it never spoils one).
- **Coupons** (`lib/coupons`): an admin makes them on `/admin/coupons` for friends and family and sends the link
  (`/coupon/<code>`). It is saved on the account and comes off the next order: one whole book (with or without
  shipping), money off, or a part of the books' price. An order it covers in full skips Stripe and is paid as it
  is placed (`paymentProvider` "coupon"); you pay the printer. Refunding an order gives its coupon back. On the live
  site a coupon needs Lulu production, and one that doesn't cover everything needs live Stripe keys. The texts to
  send with a test order or a free book are in `lib/coupons/messages.ts`.
- **Test orders:** a coupon of the kind "Test order" pays for everything and places an order with the practice
  printer (`lib/providers/print/practice.ts`, `Order.provider` "test") instead of Lulu. The story and pictures are
  really made (and cost what they cost), the parent approves the book, and the order goes on to "delivered" one step
  each `ORDER_POLL_MINUTES`, with its emails, all marked as a test. An admin can delete it like a test-card order.
- **Cancelling** (`cancelOrder`): on All orders and on the order's page an admin can stop an order until the printer
  starts on it. One Lulu has already is cancelled there first (`PUT /print-jobs/{id}/status/`), then the card is
  refunded and the coupon given back.
- **Safety switch:** live Stripe keys (`sk_live_` or `rk_live_`) and Lulu production are refused unless
  `ALLOW_LIVE_ORDERS=true`.
- **Lulu sandbox payment:** a new Lulu print job waits as UNPAID until it's paid in the Lulu
  developer portal, unless a card is on file there (then it moves on by itself). The order page
  says so.

### Trying it with no keys

The mock printer and test checkout run everything offline: order a book, press **Pay (test)**,
and watch the status move from "With the printer" to "Printing", "Shipped" and "Delivered", one
step per `MOCK_PRINT_STEP_SECONDS` (60 by default; use **Check status now**). Ship to a recipient
named **Reject Test** to try the rejection and fix path.

### Trying it with Stripe test mode and the Lulu sandbox

1. Stripe: in the Stripe dashboard switch on **Test mode**, copy the secret key (`sk_test_...`) into
   `STRIPE_SECRET_KEY`. For webhooks on your own computer install the Stripe CLI and run
   `stripe listen --forward-to localhost:3000/api/webhooks/payment`; put the `whsec_...` it prints
   in `STRIPE_WEBHOOK_SECRET`. (Without webhooks the order is still confirmed when you return
   from checkout.) Pay with the test card `4242 4242 4242 4242`, any future date, any CVC.
2. Lulu: sandbox keys in `.env.local` and a tunnel in `PUBLIC_BASE_URL` (see below), so Lulu can
   download the PDFs. Then `npm run lulu:check -- --webhook` subscribes Lulu's status webhook to
   `/api/webhooks/print/lulu` on that address. `npm run lulu:check -- --quote 10001 NY` shows real
   prices for every shipping speed.
3. Restart `npm run dev`, make print files, and order.

### Validating with Lulu from your own computer

Lulu downloads the PDFs from a public link, and `localhost` isn't public. Use a temporary tunnel:

1. Put your Lulu **sandbox** keys in `.env.local`.
2. In a second terminal, run `npx cloudflared tunnel --url http://localhost:3000` and copy the
   `https://....trycloudflare.com` address it prints.
3. Set `PUBLIC_BASE_URL=` to that address in `.env.local`, restart `npm run dev`, and use
   **Validate with Lulu**. Through that address the app serves only signed PDF links; every other
   page answers 404, so your book and photos stay private. Stop the tunnel (Ctrl+C) when done.

`npm run lulu:check` tests your keys (it prints cover sizes for each product),
`npm run lulu:check -- <exportId>` validates one set of files from the command line,
`npm run lulu:check -- --quote 10001 NY` prints real prices, and `npm run lulu:check -- --webhook`
subscribes status webhooks for orders. The tunnel address also accepts the signed webhooks.

## How stories are written

A story is written like a real picture book, in stages (`lib/providers/anthropic/story.ts`):

1. **Story spine** (outline): the world rule and why the obvious fix fails, the problem and goal,
   attempts that fail for clear reasons, a turning point the child causes, the resolution, the
   lesson shown through a choice, setups with the page they pay off on, and continuity facts
   (for example "the whole town stays upside down until page 11"). Every page says how it follows
   from the one before. Outlines missing these are sent back.
   **Setup agent** (`planSetup`, `lib/books/setup.ts`): plans the opening, about a quarter of the
   story (12 pages: 3; 16: 4; 24: 6). The hero's everyday world and what they love, the
   "One day..." disruption and its cause, why it matters to this hero, why they (not a grown-up)
   act, and their decision to go, plus details planted for later. Its pages replace the spine's
   first pages; the adventure starts right after. Plans that don't fit are sent back.
   The plan also has a **kid summary** (the story in five to seven sentences a five-year-old
   could say back) and stays inside a **story budget** for its length (`lib/books/budget.ts`: for
   12 pages, two named helpers, two real people with real parts, one failed try).
2. **Manuscript:** the whole book in one go, so it reads as one story. Rhyming books are written
   in plain prose first, so the logic is settled before any rhyme.
3. **Blind reader, then editor:** a reader who never sees the plan retells the story from the
   words alone, listing every moment a listening child would be lost. The editor then compares
   that retelling with the plan (so gaps it would fill in from the plan still get caught) and
   scores how much came through (`retellingMatch`). After serious problems the **whole story is
   rewritten** (no page-by-page patching), read blind and edited again; wording notes get a light
   **polish**. Rhyming books are then **put into verse** from the checked prose, and the verse is
   read blind and edited once more. Words that were changed after serious problems get one **last
   reading** (`FINAL_READ`): the best draft is kept, not the latest, what is still wrong in it gets one
   more targeted rewrite, and anything left is noted for an admin (`Book.outline.wordsNote`, shown on
   the sample's page, in a feedback record and, for customers' books, as a number in System check).

   Printed words never contain long dashes, and rhyming verse has a word limit per line (8 for
   ages 2 to 4, 10 for ages 4 to 6; `lib/schemas/storyText.ts`). In every other voice a page for
   ages 2 to 4 (children under 4) has at most 30 words. Over-long lines and pages get one redraft.
4. **Art direction:** for the final words, each page gets a scene, a **must-show** list phrased
   exactly as the words say ("the teapot hat on the Mayor's head"), and continuity notes, plus a
   short **story summary** that goes into every illustration prompt along with the page's words and
   what the pages before and after show. A picture may not show an object or character before the
   page whose words introduce it.

The editor's notes (with each blind retelling and match score) and the summary are saved on the book. Run the story scorecard for current time and cost per book.

### Story scorecard: measure whether stories make sense

```bash
npm run story-scorecard                                   # 10 stories, mixed themes and voices
npm run story-scorecard -- --label before --count 10
npm run story-scorecard -- --label after --compare story-lab/scorecard-before.json
```

Writes stories exactly as the app does, then scores each finished story with a fresh blind read:
retelling match, confusing moments and major issues, plus time and cost. `--compare` shows the
change against an earlier run. Output in `story-lab/` (Markdown to read, JSON to compare).

### Story Lab: tune stories without making a book

```bash
npm run story:lab -- --theme topsy-turvy-town --name Oliver --age 5
npm run story:lab -- --theme space-explorer --name Mia --age 7 --voice adventure --length 16 --lesson "sharing" --runs 3
npm run story:lab -- --list
```

Runs the same story pipeline with no images and no database, and writes a readable file to
`story-lab/` (gitignored): the spine, the editor's notes, every page with its picture plan and
must-show list, and the summary. Use it to judge stories, tweak the prompts in
`lib/providers/anthropic/storyPrompts.ts` or the voices, and run again. Without an Anthropic key it
uses the offline writer (free, formulaic).

## Family stories (more than one real person)

Add grown-ups (Mom, Dad, Grandpa...) and pets under **Family & friends** on the home page. **Add a
grown-up** and **Add a pet** both open one screen, **Add family members** (`/people/new`), where you
add up to 6 children, grown-ups and pets at once (each row chooses Grown-up, Child or Pet; `?add=child`
or `?add=pet` starts with that row): for each a name, then who they are to the children and male or
female (grown-ups), age and male or female (children) or what kind of animal (pets), plus one optional
photo. A child row can be ticked as a newborn baby: the age and photo give way to the baby's look, and
the baby's drawing starts on save. Photos are shrunk in the
browser and the whole save stays under the 25 MB request limit. Every photo is sent as text (`lib/images/photoText.ts`),
because Cloudflare's firewall now and then takes a JPEG's bytes for an attack and refuses the upload. Every row is checked before anything
is saved (a wrong row saves nothing and shows its errors); then each profile is created and each photo
goes through the usual photo check (one at a time, with the usual limits). A photo that passes starts
that person's drawing straight away; one that fails keeps the profile and says what to fix. The screen
then lists what happened to each person, with links, and **Continue** goes back where you came from
(`?returnTo=`, same-site paths only; the new-book page links here with its own address). Edit one
person at a time afterwards: `/people/{id}/edit` for a grown-up (what the children call them, a few
words about them, how they look) and `/pets/{id}/edit` for a pet.

A pet is drawn from photos like a child. Its photo check looks for one animal and no people, so it needs
no permission box. In stories a pet behaves like a real animal (it never talks). A newborn baby is a
child with the **This is a newborn baby** box ticked: no age and no photo, just a few choices about how
they look, and the drawing starts as soon as the profile is saved. Books for a newborn use the newborn
story (Welcome Little One), and only newborns can have it. Unticking the box once the baby has grown
starts the character afresh: add photos and the drawing starts, with its own 3 tries (the tries used on
the baby don't count, and ticking the box again brings the baby drawing back rather than more tries).
Books made earlier keep the baby drawing.

The switch for all of this is `FAMILY_EXTRAS_LIVE` in `lib/features.ts`. While it is off, the home page
offers only **Add a grown-up**, `/people/new` (still **Add family members**) adds children and grown-ups
only (no Pet choice and no newborn box, `?add=pet` is ignored, and a pet sent anyway is refused, as is a
new pet on the pet form),
the newborn box shows only on a profile that is already a newborn, and the end-to-end tests for newborns
and pets are skipped in favor of one that checks the children-and-grown-ups screens. Profiles already made keep
working.

In the new-book form, **Who else is in the story?** adds up to 3 people (grown-ups, siblings or pets; each name has the person's face from their character beside it, or their initial until they have one, so two people with the same name can be told apart),
each with a note about their part ("Mama is secretly a superhero, and Oliver doesn't know it").
An answer is required: at least one of them, or "No additional characters".
Choose who the story is mostly about, and what it's about (a parent's job, a family secret, a big
change coming up). The story writer plans around that; every picture gets each person's character
sheet (or description), and the cover says "starring Oliver and Mama". Notes are checked for
protected characters and moderated like all parent text.

## Gentle ink & wash and Quiet wisdom

- **Gentle ink & wash** art style: fine pencil-and-ink lines, muted watercolor washes, small scenes
  that fade into a white page. Books in this style use a quiet page look: classic serif words
  (EB Garamond) on top and the picture below on white.
- **Quiet wisdom** voice: plain words, small questions and honest answers, feelings named gently,
  soft humor, nature as a mirror, never a stated moral.
- **Quiet Meadow** theme pairs with both (original friends: Bramble the hedgehog, Old Willa the
  goose and Puddle the otter).

Like every style and voice, these describe qualities only; well-known characters, their authors and
illustrators are on the protected list and suggest Quiet Meadow instead.

## Story voices

The **Topsy-Turvy Town** theme and the **Whimsical ink** art style (wobbly ink lines, leaning
buildings, bold flat colors) pair with it for a classic rhyme-book feel, using only original
characters and places.

Every new book defaults to **Rhyming and mischievous**: bouncy rhyming couplets, invented silly
words, a cheeky narrator who talks to the reader, and gloriously ridiculous grown-ups, with a warm
heart and nothing mean or scary. Other voices: **Classic storybook**, **Gentle bedtime** and
**Big adventure**. Voices live in `lib/schemas/voices.ts` (style guide, sample, and reading-level
rules, since rhyming verse can't be "two or three short sentences per page"). They describe qualities and
never name real authors, so the writer produces original verse rather than borrowed lines,
characters or coined words. Page rewrites keep the book's voice. Books made before voices existed
stay "Classic storybook".

## Big-hearted adventures

A simple, warm and funny voice, make-believe or everyday, where the child's good heart wins the
day and the virtue is shown through a choice, never named. Pages stay short: a voice can set
`maxWordsPerPage`, and longer prose pages go back for a redraft (`proseProblems` in
`lib/schemas/storyText.ts`). A voice can also set an `editorNote`, which the editor sees, and the
writer then gives a reason only where a child needs one.

Four base stories use it: **The Giant Who Flipped the Board** (being a good sport), **Telling the
Moon** (gratitude), **The Best Seat in the House** (a family dog and a baby in their first year,
for a baby of 1 or older, not the newborn list) and **Where Is Big Cup** (measuring cups and
spoons). A base story's
starter can set its own `length` (these are 12 pages) and `openingPages` for a slow opening; with
no lesson from the parent, the story builds the trait shown on its card.

## Add a story made in the story maker

A story an admin makes, or a copy they edit, never reaches parents by itself. Its page
(`/themes/<id>`) says under **Before parents see it** which names and wording are still to fix, and holds
the finished file to copy (`lib/storyFile.ts`). That page checks nothing else. The file starts
`"hidden": true`, and the story stays hidden until it has passed the story gate, which tests how it reads
and how its pictures turn out.

Testing a new story in full costs about $8. It needs a coding session to run the judges, and the GitHub job's
cap (`CAP_USD` in `.github/workflows/story-runs.yml`) must be raised by that much once the owner agrees.

**Put the story in the app, hidden**

1. **Save the file** under the name the page gives, `themes/<id>.json`, and leave `"hidden": true` in it.
   The name must match the `id` inside, or the app stops with an error. Every book's title page says "A
   `name` story" (a leading "The" is left out), so take anything like "(my version)" out of `name`.
2. **Register it** in `themes/index.ts`: one `import`, and one line in `BUILT_IN_THEME_FILES`. The
   database copy is made by the app (`syncBuiltInThemes`).
3. **Give it a plan, with what must be said and its hard pages.** In the story's `starters` entry:
   - `plan` says what happens on every page. Its `mustSay` lists the few words a page can't do without.
   - `hardPages` names at least two pages (0 is the cover) whose pictures are easiest to get wrong, each with
     yes or no questions for the picture judges. "Yes" must be the right answer to every one.

   The limits are in `lib/schemas/theme.ts`.
4. **Choose three made-up families:** the first in `SAMPLE_PEOPLE` (`lib/samples/people.ts`), which is also the
   family of its sample book, and two more in `MORE_FAMILIES` (`lib/samples/gateFamilies.ts`). Never use a
   real family. Use names no other sample and no character in the story has, and make the three differ, as the
   comment in `gateFamilies.ts` says.
5. **Paint its card pictures:** `npm run theme-samples -- <id>` paints three (two of its world and one
   for its story card) into `public/theme-samples/<id>/`, for about $0.03 each. It needs
   `GEMINI_API_KEY` in `.env.local`. Look at them.
6. **Commit and push all of it** before the gate, because the GitHub job uses the pushed file.

**Run the gate**

```bash
npm run story-gate -- <id> --max-usd 10
```

Run the same command again after every step: it goes on from where it was. It stops at the first thing that
fails, and before a run that could take the story over `--max-usd`, which counts every run so far. It takes the
story through these stages in this order:

1. **Free checks:** the file, its plan, the house rules, the three families, and the pictures on disk.
2. **The plan**, read by three word judges.
3. **The words** for the three families, read by three judges each. The first family's must pass before the
   other two are paid for.
4. **The picture plan**, read against the words.
5. **The hard pages**, each painted twice, and every question answered "yes" for both by two judges.
6. **The card pictures**, checked by two judges.
7. **One whole book.**

When it stops, it says what to do next:

- **"The judges are next":** in a coding session, run the script it names (`judge-words.js` or
  `judge-pictures.js` in `workshop/story-reliability/judges/`) with the file it names, save what comes back, and
  add `--answers <that file>`. This costs nothing extra.
- **The keys don't work from here:** it prints what to put in `workshop/story-reliability/next.json`. Push that,
  let the GitHub job run, fetch the branch `claude/story-results`, and add `--results <its run folder>`.
- **Something needs a second look:** only one judge marked it. Look, and add `--rule-ok "<why it is fine>"` or
  `--look-ok "<why it is fine>"`, or change the story.
- **It failed:** change the story and run it again. A changed file is tested from the start. After a fix
  outside the file, `--again words`, `--again pictures` or `--again book` makes those results again.

`--practice` goes through the same steps for free with the stand-ins and never counts.

The gate writes the story's receipt, `themes/receipts/<id>.json`, which says what passed. Commit it together
with `workshop/story-gate/<id>/`, which keeps every result so nothing is paid for twice. A receipt holds only
for the file as it was tested. Every build starts by checking the receipts (`scripts/check-receipts.ts`) and
stops if parents could see a story without one that passed. Only the 20 stories from before the gate may have
one that says "parked". After a change to one of those 20, `npm run story-receipt -- --refresh` parks it again.

**Show it to parents**

1. **Take out `"hidden": true` and add `"houseOrder": <number>`** after `starters`. The receipt still holds,
   because neither changes a book. The four original stories (`wishing-garden`, `sunny-classroom`,
   `cottage-hens`, `first-big-snow`) stay last.
   A Big-hearted adventures story goes just before them, and a Quiet wisdom story just before
   `giant-who-flipped-the-board`. Then add 1 to the `houseOrder` of every children's story after the
   new one. No test looks for two stories with the same number, so check that yourself. The highest
   number allowed is 20 (`ThemeConfigSchema` in `lib/schemas/theme.ts`), and the 16 children's stories
   in the app now use 1 to 16, so there is room for 4 more before that limit must be raised. The
   stories made only for newborns, pets and grandparents (`welcome-little-one`, `hearthlight` and
   `kettle-lane`) have lists of their own, so leave their numbers as they are.
2. **Update the pinned lists:**
   - `tests/base-stories.test.ts`: a Big-hearted adventures story's id goes in the `bigHearted` list. In
     the test "are offered after the quiet wisdom stories and before the four original stories...", it
     also goes at the end of the expected list, with `slice(-10, -4)` and `ids.length - 11` each
     reaching one further back (`-11` and `12`). A Quiet wisdom story takes the place of
     `puddle-full-of-sky` there, and nothing else in the file changes.
   - `e2e/book.spec.ts`: the number of story cards (`toHaveCount(16)`) and the comment above it.
3. **Run the tests:** `npm test`, `npm run typecheck`, `npm run lint` and `npm run test:e2e`.
   `tests/base-stories.test.ts` holds the story to the same rules as its page did
   (`lib/schemas/storyRules.ts`). Then have it reviewed and deploy it.

## Stories that keep their approved words

`themes/littlest-hat.json` (The Littlest Hat, for newborns) has `words` instead of a plan: the finished
words, once for a family with two grown-ups and once for one (`ApprovedWordsSchema` in
`lib/schemas/theme.ts`). `lib/books/approvedWords.ts` fills in the names and pronouns and adds the lines
of a brother, sister, pet or grandparent. The writer is asked only for the dreams a parent typed, the page
that names them, and a request in the parent's own words. Nothing else it sends back is used. A change to
the approved words is a change to the test that holds them word for word (`tests/approved-words.test.ts`).

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Web + worker with reload |
| `npm run worker` | Worker only |
| `npm run setup` | `db:push` + `db:seed` |
| `npm test` | Unit and integration tests (Vitest, uses `prisma/.data/test.db`) |
| `npm run test:e2e` | Browser tests (Playwright, desktop and phone); starts `npm run dev` if needed |
| `npm run lint` / `npm run typecheck` | ESLint (includes the provider-import rule) / TypeScript |
| `npm run db:studio` | Browse the dev database |
| `npm run compare -- --a gemini --b openai --character sheet.png` | Same 4 scenes from 2 image providers, side by side |
| `npm run render:pdfs -- <bookId> [productId]` | Render a book's print PDFs and preflight from the command line (to `exports/`) |
| `npm run lulu:check [-- <exportId> \| --quote ZIP STATE \| --webhook URL]` | Check Lulu keys and cover sizes; validate an export; show real prices; subscribe order webhooks |
| `npm run story:lab -- --theme <id> --name <name> --age <n>` | Write a story only (no images, no database) to `story-lab/` for review |
| `npm run story-gate -- <id> --max-usd 10` | Test a new story before parents may see it (see "Add a story made in the story maker") |
| `npm run story-receipt -- --refresh` | Bring the receipts up to date: one that still fits is kept, and a changed story from before the gate is parked |

## How it fits together

```
Browser ── Next.js App Router (server actions, API routes)
              │  creates rows + queues jobs, reads progress
              ▼
          SQLite / Postgres (Prisma) ◄── Worker (scripts/worker.ts)
              ▲                            │ claims jobs, retries with backoff
              │                            ▼
          Storage (encrypted, signed URLs)  Providers (lib/providers/*): Story, Image,
                                            Upscaler, Moderation, Print (+ PrintRouter)
```

- **Generation pipeline** (`lib/jobs/handlers`): `book.outline` → `book.pages` → one
  `page.illustrate` per story page + `book.cover`. Each page is its own job, so a single
  page can be redone without touching the rest. Jobs survive refreshes and restarts; a
  job whose worker dies is reclaimed when its lease expires.
- **Themes are data** (`themes/*.json`, validated by `lib/schemas/theme.ts`). Each book
  freezes a copy of its theme and child details, so later edits never change it.
- **One layout source for screen and print** (`components/book/BookPage.tsx`). Pages are
  laid out in physical inches using CSS container units; the flipbook scales them, and
  `/print/[bookId]` renders them at exact size with bleed (the Phase 3 PDF source).
- **Print geometry** (`lib/print/geometry.ts`, `padding.ts`, `lib/books/paginate.ts`):
  bleed, safe area, gutter, 300 ppi targets, spreads on facing pages, and padding to the
  product's page rules with designed pages.

## Safety and privacy (implemented so far)

- Adults only (age confirmation); single-user mode (Auth.js sign-in is still to come).
- Guardian consent checkbox before the first photo upload. Photos are re-encoded with all
  metadata (including GPS) removed, stored encrypted, used only for the character sheet,
  and deleted after approval by default. Gemini requests are sent with `store: false`.
- Protected-names check (`lib/safety/protected-names.json`) on favorites, lessons,
  dedications and instructions, with original-theme suggestions. Child, pet and friend
  names are never checked (a real child can be called Elsa).
- Moderation check on all parent free text: a free word list, then Claude when a key is set (the offline mock blocks a wider list).
- All files are encrypted at rest: by the app (AES-256-GCM) with the local driver, and by the storage provider with R2. Files are served only via short-lived signed URLs.
- A digital gift is the one page of a family's book that opens without signing in. Its 144-bit key works until
  the parent turns the link off (or the book, child or account goes); its pictures are asked for one by one and
  passed on to short-lived links; its page carries no account or book ids (only the pictures' short-lived storage links do), is kept out of search engines, sends no
  referrer, and its key is left out of our logs and health reports.
- "Delete this child and everything about them" removes their files and all DB rows.
- "Delete this book", at the bottom of a book's page, removes one book the same way (`lib/books/deleteBook.ts`).
  It is refused while a paid order still needs the book (not shipped yet, or waiting for a fix), and never gives
  back a place in the daily limits.
- Logs strip image data and base64 (`lib/log.ts`).
- Daily cost and book caps; a cost estimate is shown before every book.
- Orders: only the final PDFs go to the printer (frozen copies, via signed links). Webhooks are
  signature-checked (Stripe signing secret; Lulu HMAC with your API secret). Deleting a child
  or a book deletes its order PDFs; paid orders stay as records without the book link.

## Project layout

```
app/                  pages, server actions, API routes (/api/files, /api/books/[id]/status)
components/           ChildForm, BookWizard, BookLive, book/BookPage, flipbook/Flipbook
lib/providers/        interfaces, mocks, registry; vendor folders anthropic/, gemini/, openai/
lib/jobs/             queue, runner, handlers
lib/schemas/          Zod schemas (theme, child, book, story)
lib/print/            geometry, padding, products (Lulu SKUs), cover layout, PDF renderer, PDF inspector, preflight
lib/books/            services, pagination, view model, progress
lib/orders/           order flow (quotes, checkout, print jobs, status), address rules, pricing
lib/providers/payment, lib/providers/stripe   payment interface, offline test checkout, Stripe Checkout
lib/storage/          local encrypted driver, S3 stub
lib/characters/       photos, character sheets, Character Bible
lib/images/           photo intake (HEIC, rotation, metadata stripping), references
lib/customThemes.ts   Custom Theme Builder (admins only, at /themes)
lib/storyFile.ts      a saved story as its finished file, and what is left before parents can pick it
lib/safety/           protected names
lib/cost/             prices and estimates
prisma/               schema and seed
themes/               built-in theme JSON
tests/, e2e/          Vitest and Playwright
```
