# Providers

Every external service sits behind an interface in `lib/providers`, with a Mock
implementation so the app runs end to end with zero keys. `lib/providers/registry.ts`
is the only place that picks an implementation. An ESLint rule blocks provider SDK
imports outside each vendor's folder (`lib/providers/anthropic`, `gemini`, `openai`).

| Interface | Implementations | Used for |
|---|---|---|
| StoryProvider | Mock, Anthropic (Claude) | Story spine, setup agent (the opening), manuscript, editor review and rewrite, art direction, text rewrites, Character Bible, Custom Theme drafts |
| ImageProvider | Mock, **Gemini** (default), OpenAI | Character sheets, page art, picture edits |
| SpeechProvider | Mock (a tone), **Gemini** | AI voices reading the published sample books |
| Upscaler | Mock, Sharp (local) | Exact print pixels at 300 ppi |
| VisionProvider | Mock, Anthropic (Claude) | One-face photo check; page check (likeness to the character, and words versus picture) |
| ModerationProvider | Mock (word list), Anthropic | Parent free text: favorites, notes, themes, instructions |
| PrintProvider + PrintRouter | Mock, **Lulu** | Products, cover size, file validation, shipping options, quotes, print jobs, status, webhooks |
| PaymentProvider | Mock (offline test checkout), **Stripe** | Checkout, payment confirmation, webhooks, refunds |

Docs for every adapter below were read on **2026-11-20**. Prices in
`lib/cost/prices.ts` are high-side; actual cost is recorded from each response on
`GenerationJob.costUsd`.

## What goes where (child data)

| Data | Sent to |
|---|---|
| Raw photos of the child | **Image provider** (only to draw the character sheet) and **Claude** (one-face photo check). Never used for pages. Deleted by default once a character is approved. |
| Approved character sheet (illustration) | Image provider (every page), Claude (Character Bible, likeness checks) |
| First name, nickname, age, pronouns, favorites, pet, friend, lesson | Claude (story text). The image provider sees the hero's name inside scene prompts. |
| Final PDFs | Print provider (Phases 3 and 4) |

---

## Google Gemini: images (default)

Adapter: `lib/providers/gemini/image.ts` (raw HTTP, no SDK).

- **Endpoint:** `POST https://generativelanguage.googleapis.com/v1beta/interactions`
  (the Interactions API; `generateContent` is now "legacy"), headers `x-goog-api-key`
  and `Api-Revision: 2026-05-20`.
- **Model:** `gemini-nano-banana-2.1` ("Nano Banana 2.1", the recommended workhorse).
  Supports up to 14 reference images in all, but keeps the likeness of at most 4 characters
  in one go (Google's model page). A page with more people than that sends the hero's drawing,
  two more (in a grandparent's book the other grandparent always has one), and one family lineup
  picture holding everyone else's drawings with their names (lib/images/lineup.ts), with the exact
  head count in the prompt. Even so, a 14-person page often loses one person or blends two
  look-alike cousins, so the page check gets everyone's drawings and names who is missing or drawn
  like someone else, and up to `CROWD_FIXES` (default 2) edit passes add or redraw just those
  people, at most 3 drawings beside the hero's each time (about $0.06 for the edit plus the check).
  A character the story made up sends the one drawing of them the whole book copies, as a fifth when the
  family leaves room (`MAX_DRAWN_PEOPLE` in lib/books/references.ts) and never beside a lineup; the
  picture of the place goes last.
  "Change this picture" also sends the drawings of up to 3 people its note names.
  Also available: `gemini-3-pro-image` (premium, $0.134 to $0.24 per image).
- **Request:** text prompt plus `{type:"image", mime_type, data}` reference parts, and
  `response_format: {type:"image", aspect_ratio, image_size}`.
- **Storage:** the Interactions API stores requests for **55 days** by default (paid
  tier). The adapter always sends **`store: false`**, so nothing is kept for multi-turn use.
- **Data use:** Google's pricing page lists paid-tier inputs as **not** used to improve
  its products (the free tier is). Use a paid-tier key.
- **Watermark:** all Gemini images carry an invisible SynthID watermark.
- **Price (paid tier):** $0.0336 per 1K image, $0.0504 per 2K, $0.113 per 4K, plus
  about $0.0017 per reference image. Every page is drawn at `GEMINI_PAGE_SIZE`: 2K by
  default, enlarged for print. `auto` chooses per picture: 4K for spreads and pictures that
  fill the page, 2K for the cover and for pictures with the words above or below, which is
  every page in the house style. Estimates and the money set aside for a book follow this
  setting (`auto` is priced as 4K, the most it can choose) and `GEMINI_IMAGE_MODEL`
  (`lib/cost/pictures.ts`).

## Google Gemini: AI voices (sample books only)

Adapter: `lib/providers/gemini/speech.ts` (raw HTTP). Docs read, and four real voices made with it, on **2026-12-31**:
each read 117 words in 50 to 59 seconds of sound and took 12 to 15 seconds to make.

- **Google's age rule is an open question.** Its Gemini API terms (effective March 23, 2026) say the services may not be
  used in a site "directed towards or is likely to be accessed by individuals under the age of 18". The recordings are
  made ahead and no visitor's own words or taps reach Google, but a button children press to hear a story may well
  count. Ask Google or a lawyer. The same line covers the pictures.
- **Where they are used:** "Friendly" (Achird) reads every published sample book (`lib/samples/reading.ts`), and
  `/admin/voices` lets admins hear any of Google's 30 ready-made voices. Customers' own books are read by their phone or computer, and nothing in
  them is sent for a voice.
- **Reading speed:** chosen on `/admin/voices` for every book at once (`lib/books/readingSpeed.ts`). Recordings are played faster, never made again.
- **Request:** the same Interactions endpoint (v1beta only), model `gemini-3.8-flash-tts`. The words, the style
  ("warm and gentle, speaking slowly") and the voice go in separate fields, and `store: false` is always sent.
- **What is sent:** only published sample books' words, whose people are made up, and the recordings an admin makes (below).
- **Answer:** asked for as a 64 kbps MP3 (about 0.5 MB a minute), which Google's API reference lists but which hasn't been
  tried with a real key. If it is refused, the default is used, which has: a WAV file (24 kHz, mono, 16-bit: about 2.9 MB
  a minute) with Google's "made with AI" note after the sound.
- **Price:** $18 per 1M audio tokens and $1 per 1M text tokens from January 1, 2027 (half that before), at 25 tokens a
  second: $0.0045 for ten seconds. Each recording is made once for its words and kept in private
  storage: about $0.25 for a sample book, and nothing for playing it.
- **Copying a voice** (Google's voice replication, `lib/samples/ownVoice.ts`), only on `/admin/voices` and only for the
  admin who recorded it: their own, or another adult's who makes both recordings there, up to six. The browser records 10 to 30 seconds of talk and Google's consent sentence, and
  `POST /v1beta/voices` with `store: true` answers with a name for the copy; Google checks that both are the same adult.
  The site passes the two recordings on and stores neither. It keeps the copy's name and the story starts it read, and
  deletes those and the copy at Google with **Delete** or the account. Google
  deletes a copy after a year without use and allows 200 in a project. Its price list names no charge for copying.

## OpenAI GPT Image: images (comparison / alternative)

Adapter: `lib/providers/openai/image.ts` (raw HTTP).

- **Models:** `gpt-image-2.6-sunburst` (editing precision, default here) and
  `gpt-image-2.6-flare` (faster). `gpt-image-1.5` and `gpt-image-1-mini` shut down on
  Dec 1, 2026; `gpt-image-2` on Feb 10, 2027.
- **Endpoints:** `/v1/images/edits` (multipart, repeated `image[]` parts) when a
  character reference is attached, `/v1/images/generations` otherwise.
  `input_fidelity` is not used (newer models always use high fidelity).
- **Size:** custom `WxH`, multiples of 16, edges up to 3840 px, at most 8.3 MP. A full
  page is requested at 2624 x 2624; spreads at 3840 x 1936 and resized for print.
- **Price:** token based: $5 per 1M text input, $8 per 1M image input, $30 per 1M image
  output. Planning figure: about $0.30 per high-quality page. Use OpenAI's calculator for
  exact numbers; the app records real cost from the `usage` block.
- **Data use:** API data is not used for training by default. Abuse-monitoring logs keep
  content up to 30 days unless your org is approved for Zero Data Retention or
  Modified Abuse Monitoring.

## Anthropic (Claude): story, vision, moderation

Adapter folder: `lib/providers/anthropic/` (shared caller in `client.ts`).

- **Story:** `STORY_MODEL` (default `claude-sonnet-5-5`), structured JSON output,
  Zod-validated, retry with feedback. Four to eight calls per book: story spine, manuscript
  (one more try if verse lines run long), editor review, then when the editor finds problems a
  targeted rewrite (changed pages only), a second review and a final polish, and art direction.
  A story costs about $0.80 to $1.10 (see the in-app estimate). `npm run story:lab` runs
  just this part.
- **Vision:** `VISION_MODEL` (default `claude-sonnet-5-5`, effort `medium`):
  - Photo check: counts faces, checks the face is clear, returns friendly tips. About $0.01.
  - Page check, one call per picture, two scores from 0 to 1:
    - Likeness (when the hero is in the scene): compares the page with the approved sheet and
      Character Bible.
    - Words versus picture: compares the picture with the page's words, its must-show list and
      continuity notes (for example the words say the hat is on his head but it's on his toes,
      or the town is no longer upside down).

    Below 0.7 on either, the page is redrawn once with the specific problems as corrections.
    If it still fails, it's flagged for the parent with "Likeness:" and "Story:" notes.
    About $0.01 to $0.02 per check.
- **Moderation:** a free word list first blocks never-fine words (violence and weapons, drugs,
  sexual words, swearing). Everything else goes to Claude, which reads the whole text (up to 8,000
  characters; a longer text is refused, never cut) and decides gray-area words like "dead" or
  "blood" from the context ("our dog is dead", "a blood test"). Claude also flags swearing and
  name-calling aimed at anyone. Offline, the mock blocks the gray-area words too.
- **Character Bible and theme drafts:** one call each.
- Refusal fallbacks are on (`STORY_FALLBACKS`): a request a safety classifier declines
  is re-run on a fallback model in the same call.
- **Data use:** commercial API inputs are not used for training by default. Zero data
  retention is available to eligible organizations by arrangement.

## Lulu: printing

Adapter: `lib/providers/lulu/print.ts` (raw HTTP), checked against Lulu's OpenAPI spec
(`api.lulu.com/api-docs/openapi-specs/openapi_public.yml`), the Product Specification Sheet
and the Book Creation Guide on 2026-11-20.

- **Sandbox:** `https://api.sandbox.lulu.com`. Sandbox accounts are separate from production
  (developers.sandbox.lulu.com); print jobs there are never printed.
- **Auth:** OpenID Connect client credentials. `POST /auth/realms/glasstree/protocol/openid-connect/token`
  with `Authorization: Basic base64(client_key:client_secret)`. Tokens are cached and refreshed.
- **Products** (`lib/print/products.ts`), all premium full color on 80# coated white with a gloss cover.
  These use the new "dotted" POD package IDs (live March 31, 2026; the old 27-character IDs stop
  working Feb 1, 2027):

  | Product | POD package ID | Pages |
  |---|---|---|
  | Hardcover 8.5 x 8.5 (default) | `0850X0850.FC.PRE.CW.080CW444.GXX` | 24 to 800 |
  | Softcover 8.5 x 8.5 | `0850X0850.FC.PRE.PB.080CW444.GXX` | 32 to 800 |
  | Hardcover 8.5 x 11 | `0850X1100.FC.PRE.CW.080CW444.GXX` | 24 to 800 |
  | Softcover 8.5 x 11 | `0850X1100.FC.PRE.PB.080CW444.GXX` | 32 to 800 |

  Lulu has no full-color 8 x 10 product, so the portrait size is 8.5 x 11 (US Letter).
  Lulu lists base prices of $10.98 (hardcover) and $2.16 (softcover), plus $0.2148 per page for these
  products; orders use its live cost API instead.
- **Cover size:** `POST /cover-dimensions/` with the POD package ID and page count. The spine width
  comes from Lulu's published table (hardcover: 0.25 in for 24 to 84 pages) or formula (paperback:
  pages / 444 + 0.06 in). No spine text at 80 pages or fewer.
- **File rules we follow:** single-page interior PDF at trim + 0.125 in bleed; one-page wraparound
  cover; images 300 to 600 ppi; fonts embedded; no transparency; 0.5 in safety margin (plus gutter
  on the binding side and a hinge keep-out on hardcovers); no crop marks; no password protection.
- **Validation:** `POST /validate-interior/` and `/validate-cover/` take a public `source_url`; results
  are polled (`VALIDATED`/`NORMALIZED` = pass, `ERROR` = fail with reasons). Limits: 3 interior and
  6 cover validations per minute (the adapter backs off on HTTP 429).
- **Data sent:** only the final PDFs (via signed links that expire after `PRINT_FILE_URL_TTL_SECONDS`,
  6 hours by default; 3 days for orders, since Lulu may download them later). Never photos.
  For orders also the recipient's name, address and phone (required by the carrier).
- **Ordering** (checked against the same spec on 2026-11-21):
  - `POST /shipping-options/` lists shipping levels (MAIL, PRIORITY_MAIL, GROUND, EXPEDITED, EXPRESS,
    and business/home ground variants) with costs and delivery dates for an address.
  - `POST /print-job-cost-calculations/` prices one level: print, shipping, fulfillment, fees and
    tax, plus address warnings and a suggested address.
  - `POST /print-jobs/` creates the job: `line_items[].printable_normalization` with the cover and
    interior `source_url` and `pod_package_id`, `shipping_level`, `shipping_address` (phone required),
    `contact_email`, and our order id as `external_id`. A retried submission first searches
    `GET /print-jobs/?search=<order id>` so a job is never created twice.
  - Statuses: CREATED, UNPAID, PAYMENT_IN_PROGRESS, PRODUCTION_DELAYED, PRODUCTION_READY (shown as
    "with the printer"), IN_PRODUCTION, SHIPPED (tracking id, URLs and carrier), DELIVERED (only
    some carriers), REJECTED / ERROR (with the reason), CANCELED.
  - A new job stays **UNPAID** until it's paid in the Lulu developer portal, unless a card is on file.
  - Webhooks: `POST /webhooks/` with topic `PRINT_JOB_STATUS_CHANGED`; each delivery is signed with
    HMAC-SHA256 of the raw body using the API secret, in the `Lulu-HMAC-SHA256` header. Lulu retries
    5 times, then deactivates the webhook (reactivate in the portal). The app also polls open orders.

## Stripe: payments

Adapter: `lib/providers/stripe/payment.ts` (stripe-node 23.2.0), checked against Stripe's docs on
2026-11-21 (API version 2026-11-18).

- **Checkout:** a hosted Checkout Session in `payment` mode with one line item at the order total
  (inline `price_data`), `client_reference_id` and metadata set to our order id, a success URL with
  `{CHECKOUT_SESSION_ID}`, and a one-hour expiry (printer prices can change).
- **Fulfillment:** on `checkout.session.completed` and `checkout.session.async_payment_succeeded`
  the app retrieves the session and acts only when `payment_status` is `paid`. The return page does
  the same, so a late webhook doesn't delay the order; both may run, and the order is still sent
  once. `checkout.session.expired` and `async_payment_failed` are recorded.
- **Webhooks:** verified with `webhooks.constructEvent` on the raw request body and the endpoint's
  `whsec_` secret. Endpoint: `/api/webhooks/payment`.
- **Refunds:** admins can refund orders that won't be printed (`refunds.create` by payment intent).
- **Test mode only** until `ALLOW_LIVE_ORDERS=true`. Test card: 4242 4242 4242 4242.
- **Data sent:** the order total, the book title and page count, and the parent's email when it's
  a real address. No child data.

## Upscaler

`lib/providers/upscale/sharp.ts`: Lanczos resize to the exact print size, center crop to
the layout's aspect, sRGB, tagged 300 ppi. Gemini's 2K art (the default) is enlarged
about 1.04x for the pages and cover of a book in the house style (2528 px drawn, 2625 px
printed), about 1.28x for a picture that fills a square page, and about 1.9x for a spread. A hosted super-resolution model (Real-ESRGAN on
Replicate) can be added behind the same interface. Its docs page renders with JavaScript
and couldn't be read from this environment, so it wasn't built.

## Expected cost per book (high-side estimates the app shows)

| | 12 pages | 16 pages | 24 pages |
|---|---|---|---|
| Gemini at 2K (default) + Claude | $3.18 | $3.73 | $4.91 |
| Gemini at 4K + Claude | $4.37 | $5.24 | $7.10 |
| OpenAI + Claude | $9.32 | $11.07 | $14.88 |

These count a check of every picture, a redraw on a quarter of pages, the drawings the pages copy, and the look
at the whole book with a few redraws after it. A book with more than 3 people beside the hero costs
more (its crowded pages need fix passes): $4.02, $4.82 and $6.48 with Gemini at 2K. Real cost is
usually lower, and with `PICTURE_CHECK=flag` (the default) most of those redraws never happen: what
each job really cost is on the admin's AI spend page. With a dearer provider or size one book can need more
than `DAILY_COST_CAP_USD` ($10), so raise that with it: until then such a book only starts on a day
with nothing else.
One character drawing costs about $0.05 to $0.06 with Gemini (CHARACTER_SHEET_OPTIONS=1; each extra option adds the same).

## Comparison script

```bash
npm run compare -- --a gemini --b openai --character path/to/approved-sheet.png --style watercolor-storybook --name Teddy
```

It draws the same 4 scenes (full page, close-up, two-page spread, night scene) with each
provider and writes `comparisons/<time>/index.html` and `grid.png`, with time and cost per
image. A run costs roughly $0.20 (Gemini at 2K; $0.50 at 4K) plus $1.20 (OpenAI).

## Mock providers

- **Story:** deterministic eight-stage story from the child's details and the theme.
  Drafts custom themes by matching keywords.
- **Image:** SVG placeholders labeled with page, style and scene, showing the reserved text area.
- **Vision:** passes every photo and page. **Moderation:** small word list.
- **Upscaler:** pass-through. **Print:** the same product rules as Lulu; orders move through the statuses one step per `MOCK_PRINT_STEP_SECONDS`, and a recipient named "Reject Test" is rejected.
- **Payment:** an in-app test checkout page with Pay and Cancel buttons (no card, nothing charged).
