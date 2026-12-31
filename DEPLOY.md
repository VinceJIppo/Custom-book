# Putting StoryStar online

The finished setup runs without your laptop:

```
Visitors ──> yourdomain.com (Cloudflare DNS) ──> Render: storystar-web (Next.js)
                                                   │
                         Render: storystar-worker ─┤── Render Postgres (storystar-db)
                         (books, pictures, PDFs)   │
                                                   └── Cloudflare R2 (photos, pictures, PDFs; private)
Email: Resend · Payments: Stripe · Printing: Lulu · Story and pictures: Anthropic, Google Gemini
```

Your laptop keeps working as before (SQLite, no sign-in, local files). Production uses Postgres,
email sign-in and R2. `render.yaml` describes the Render side; nothing secret is in the repo.

Do the steps in order. Use **test/sandbox keys** throughout; going live is the last section.

## 1. Cloudflare: domain and storage

1. Create a Cloudflare account and buy a domain (Domain Registration > Register Domains).
2. **R2 > Create bucket**, name it `storystar`. Leave public access **off** (no r2.dev URL, no
   custom domain on the bucket): the app hands out short-lived signed links.
3. **R2 > Manage API tokens > Create API token**: permission **Object Read & Write**, applied to the
   `storystar` bucket only. Copy the **Access Key ID**, **Secret Access Key** and the **S3 endpoint**
   (`https://<ACCOUNT_ID>.r2.cloudflarestorage.com`). The secret is shown only once.

## 2. Resend: email

1. Create a Resend account. **Domains > Add domain**: your domain (or a subdomain like `mail.yourdomain.com`).
2. Resend lists DNS records. Add each one in Cloudflare (**DNS > Records**), then click **Verify** in Resend.
3. **API Keys > Create**, with sending access. Your sender will be like `StoryStar <hello@yourdomain.com>`.

## 3. Render: app and database

`render.yaml` is the **lite** setup, about **$31 a month**: one service (1 CPU, 2 GB) runs the
website and the background worker together, plus the smallest paid database. That is plenty for
launch and early customers. When orders pick up, switch to `render.two-services.yaml` (about $70 a
month): the website and the worker get their own machines, so making print files never slows the
site down. To switch, open the Blueprint in Render, set **Blueprint path** to
`render.two-services.yaml`, and sync. Check current prices on render.com/pricing.

Don't put the app on a 512 MB plan: making print PDFs (headless Chromium) needs about 2 GB.

1. Create a Render account and connect GitHub with access to this repository.
2. **New > Blueprint**, pick the repository and the branch you want to deploy. Render reads
   `render.yaml` and shows the database and the web service.
3. Fill in the values it asks for (with the two-service file, each service asks separately; use the same values in both):

   | Key | Value |
   |---|---|
   | `APP_URL` | `https://yourdomain.com` (your real address; it goes into sign-in links, and `yourdomain.com` is printed on the back of every book) |
   | `BOOK_SITE_ADDRESS` | optional: the web address printed on the back of every book, e.g. `yourdomain.com`, when it isn't `APP_URL`'s (for example while the site still runs on its onrender.com address). With the two-service file, set the same value on both services |
   | `ADMIN_EMAILS` | your email. You get an email (at most one an hour) when new accounts are waiting; approve them at `/admin/accounts` (`NEW_ACCOUNT_APPROVAL` is off in `render.yaml`, so only the few whose bot check couldn't run wait) |
   | `SUPPORT_EMAIL` | the public support address, e.g. `support@yourdomain.com`. It must receive mail: forward it to your own inbox (for example with Cloudflare Email Routing). Contact page messages arrive there with the parent as the reply-to, and parents' replies come back to it. Empty: they go to `ADMIN_EMAILS` |
   | `SUPPORT_RESPONSE_TIME` | optional: how soon you reply, as the contact page, the message sent page and the acknowledgement email put it ("we reply within 2 business days"). Empty: `within 2 business days` |
   | `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | from step 1 (bucket `storystar`) |
   | `RESEND_API_KEY`, `EMAIL_FROM` | from step 2 |
   | `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` | your keys |
   | `LULU_CLIENT_KEY`, `LULU_CLIENT_SECRET` | Lulu **sandbox** keys |
   | `STRIPE_SECRET_KEY` | Stripe **test** key (`sk_test_...`) |
   | `STRIPE_WEBHOOK_SECRET` | leave empty for now (step 5) |

4. **Apply**. The first deploy builds the image (a few minutes), applies the database migrations,
   and starts the app (website and worker together). When it's live, `https://<service>.onrender.com/api/health`
   answers `{"ok":true}`.
   The worker checks in every 5 minutes. If it stops checking in for 15 minutes, `ADMIN_EMAILS` get
   an email (at most one a day while it stays stopped) and `/admin/health` shows when it last
   checked in. The host's health check keeps passing either way, so Render never restarts the
   website because of the worker.
   For a warning that doesn't depend on email, add `HEALTH_TOKEN` in the dashboard (a long random
   value, e.g. from `openssl rand -hex 24`) and point an uptime monitor at
   `/api/health?worker=1&token=<HEALTH_TOKEN>`. It answers `{"ok":true,"worker":"ok"}`, or 503
   while the worker is late. Without the right token it answers 403, so visitors can't see whether
   the worker (and with it every warning email) is running.
   `/admin/health` (linked as Site health on `/admin/users`) also lists every page that showed
   "This page didn't finish loading" or reloaded itself, with its likely cause: a deploy (the page's
   code came from the previous build) or a restart of the website. Below that, each start of the
   website and the worker is marked Deploy or Restart; a Restart in the same container as a start
   that never stopped cleanly usually means a crash or running out of memory, and the page says so.
   Each report also says what the page looked like and the first JavaScript errors. It reads the
   build from `RENDER_GIT_COMMIT`, which Render sets on its own, both while it builds the image (the
   `ARG RENDER_GIT_COMMIT` line in the `Dockerfile`) and while the site runs. The two must be the
   same: if the build didn't get it, the log says so at every start and Site health shows a warning
   under "This server".
   If Anthropic refuses StoryStar's own account (a revoked `ANTHROPIC_API_KEY`, too few credits, the
   spend limit reached, a missing model), every admin gets an email the first time (again at most
   once every 6 hours for each reason while it lasts) and Site health shows "AI service: Blocked
   since ..." with Anthropic's message and the fix. Parents see a short note that it's paused on
   our side, and aren't charged. It clears by itself after the next AI call that works.

## 4. Your domain

1. In Render, open **storystar-web > Settings > Custom Domains** and add `yourdomain.com` (and `www.`).
2. Render shows the DNS records. Add them in Cloudflare. Set them to **DNS only** (grey cloud)
   until Render has verified the domain and issued the certificate.
3. Open `https://yourdomain.com`: you get the sign-in page. Sign in with your admin email.

## 5. Webhooks

- **Stripe** (test mode): in the Dashboard open Workbench, then the Webhooks tab, and create an event
  destination for your account with the **Snapshot** payload format (the app reads the full event, so
  Thin events won't work), destination type Webhook endpoint, URL `https://yourdomain.com/api/webhooks/payment`,
  events `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
  `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`,
  `charge.dispute.created` and `charge.dispute.closed` (an order
  refunded in the Stripe dashboard is marked refunded here too, and a chargeback marks the order disputed until Stripe closes it). Copy the signing secret
  (`whsec_...`) into `STRIPE_WEBHOOK_SECRET` on **storystar-web** and save (it redeploys).
  To add events to an endpoint you already have, open it in the same Webhooks tab, edit it, select the
  extra events and save. The signing secret doesn't change, so Render needs no update.
- **Lulu**: on your laptop, with the same sandbox keys in `.env.local`, run
  `npm run lulu:check -- --webhook https://yourdomain.com`.

No tunnel is needed any more: Lulu downloads the PDFs straight from R2 with signed links.

## 6. Test it end to end

1. Make a book (as admin you never have to buy first), make print files, order it.
2. Pay with Stripe's test card `4242 4242 4242 4242`, any future date, any CVC.
3. The order page shows "With the printer". In the Lulu sandbox the job stays UNPAID unless a card
   is on file in your Lulu developer account (it's never charged in the sandbox).
4. Sign in from another browser with a different email: that account sees only its own data, can
   have a child drawn for free, sees the cover and first two pages of a book, and buys it before the
   rest is written.

## Going live (later)

- **Stripe:** activate your account (business details), switch to live mode, create a live webhook
  endpoint, and set the live `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`.
- **Lulu:** create a production developer account, add a card, set `LULU_API_BASE=https://api.lulu.com`
  and the production keys, and subscribe the webhook again.
- Set `ALLOW_LIVE_ORDERS=true` (the app refuses live keys until you do), then order one real book for yourself.
  Set `LULU_API_BASE` and `ALLOW_LIVE_ORDERS` in the Render dashboard (render.yaml leaves both to it),
  and change them together: live keys with `ALLOW_LIVE_ORDERS` off (or sandbox keys against
  production) stop shipping prices and checkout. Customers then see "We can't take orders right
  now", admins see the exact setting to fix, and you get one email a day until it's fixed.
- Before opening to people outside your family: a lawyer's review of the privacy policy (`/privacy`,
  `app/privacy/page.tsx`) and the terms (`/terms`, `lib/legal/terms.ts`), with their bracketed facts
  filled in (the app stores photos of children; `SUPPORT_EMAIL` fills `[CONTACT EMAIL]` on both), the
  friendly-error work in `BACKLOG.md`, and error alerts (Sentry).
- Check that your Render Postgres plan includes backups, and how to restore one.

## Opening sign-ups (no approval for most new accounts)

Every new account gets some free drawings (`FREE_ACCOUNT_USD`), which are real AI calls, so a script that makes
many accounts could spend your money. Before you stop approving every account by hand:

1. **Spend limits at the providers (the hard ceiling).** In the Anthropic Console, give
   StoryStar its own API key (its own workspace if your plan has them), set a monthly spend
   limit if offered, and make sure credits don't top themselves up. For the Gemini key, check
   its billing in Google AI Studio or Google Cloud: lower the quotas if you can and turn on
   budget emails (a Google budget alert only emails you; it doesn't stop spending). Check the
   exact options in each console, and set them well above a normal day.
2. **Turnstile.** In Cloudflare, create a Turnstile widget and add every hostname the site
   is reached on: your domain, its `www.` form if you use one, and the `onrender.com` address
   (a hostname missing from the widget fails every check there). Set `TURNSTILE_SITE_KEY` and
   `TURNSTILE_SECRET_KEY` in Render. The sign-in and contact forms then check for bots. If
   the check can't run (Cloudflare down, or the widget blocked by the browser), people can
   still sign in, up to `SIGNIN_UNCHECKED_LINKS_PER_HOUR` new addresses an hour, and new
   accounts made that way wait for you.
3. **The budget and limits.** The defaults are in `.env.example`: `FREE_DAILY_BUDGET_USD`
   (what accounts that have never paid may spend in a day, all together),
   `SITE_DAILY_ALERT_USD` (an email when the day's spend passes it, and again at 2, 5, 10,
   20 and 50 times it) and
   `SIGNUP_AUTO_APPROVE_PER_DAY` (new accounts approved without you per day). Pick them from
   how many new families you expect and what you'd be willing to lose on a bad day.
   `COST_CEILING_FACTOR` (2 by default) caps each story step and each AI rewrite, theme draft,
   word check, photo check or picture check: once one has cost that many times its usual figure
   (and always at least one full try more, so a cut-off answer is still tried again), it stops
   before its next try and is charged for what it used. In the first week, search the web and
   worker logs for "cost ceiling". If real books stop there, raise it (to 3, say).
   Failed AI calls are charged like any other, so they show in `/admin/spend` too.
4. **Switch.** Set `NEW_ACCOUNT_APPROVAL` in `render.yaml` and push: Render copies the file, so a
   change made only in the dashboard can be overwritten. `"off"` (what it is now) approves every new
   account straight away, except the few whose bot check couldn't run. `auto` also holds accounts that
   look risky or come after the day's number, with the reason shown, and `"all"` holds every one.
   Accounts already waiting keep waiting in every mode, so approve or decline them at
   `/admin/accounts`. Watch `/admin/spend` for a week; block an account from `/admin/users` if it
   spends oddly.

Parents buy a book before it is written (`PAY_FIRST`). They may see its cover and first two pages first:
set `FREE_PREVIEW` to `testers` or `off` in Render to change who can (nothing needs undoing: books started
meanwhile carry on). Until `ALLOW_LIVE_ORDERS=true` with a live
Stripe key, only admins can buy one: a test card would otherwise pay for real writing and drawing,
so everyone else is told ordering isn't open yet. On the live site only payments Stripe marks as
live count as paid: test-card orders made before the switch never make an account a paying customer,
and neither does an order that is refunded or charged back.

A paid book waits for its parent to approve it, so a "paid" order that isn't at the printer is normal
(its page says "Paid, book being made"). Refund one from `/admin/orders`: the work on it stops. The
Terms promise a full refund until the parent approves the words. They are reminded by email 1, 3 and 7
days after the story is written, and nothing more happens until they do. Once the book is finished they
have 72 hours to look it over (`/admin/orders` shows when that ends), with a reminder a day before. Then
the worker sends it to the printer as it is, and Lulu bills you. If it can't be sent you get an email.
A book waits while its parent's message on `/admin/support` is open, so mark those resolved. For a parent who
wrote to you another way, press **Add 72 hours** on `/admin/orders`.

Chargebacks: when a bank opens one on a printed book, the order shows "Payment disputed" and the
error log says so. It stops counting as paid, a book still being made stops, and it isn't sent to the
printer if it hadn't been yet (one already printing carries on, and its tracking is still saved as
evidence). Answer the dispute in the Stripe dashboard. When Stripe closes it, the order follows by
itself: won, it goes back to where it was and counts again (one that was approved and never sent is
sent then); lost, it is marked refunded. If that message never arrives, use the Dispute won or Dispute
lost button on `/admin/orders`. Parents can't delete their account while an order is disputed.

Still counted as plain "paid" on purpose: the order count on the account page, the
paid-order list on the contact page, and the check that asks a parent with paid orders which
order a message is about. These include test-card, refunded and disputed payments, since a parent
may still need to ask about any of them; none of them gives paying status.

## What happens at a deploy

Render builds the new version, applies the database migrations, starts the new copy next to the old
one and sends visitors to it once it answers. A minute later it asks the old copy to stop:

1. The website part answers the requests it already has and stops, within seconds.
2. The worker part takes no new job and lets a running story, picture or print job finish, for a
   little over 4 minutes (`maxShutdownDelaySeconds` in `render.yaml`). The new worker takes every new
   job meanwhile.
3. A job that still isn't done goes back in the queue, and the new worker starts it again about 20
   seconds later. It doesn't count as a failed try, but the AI work in it so far is paid for again. An
   order that was just being sent to the printer is looked up there first, so it isn't printed twice.

So a deploy while a book is being made is safe, and with no job running the old copy is gone at once.
In **storystar-web > Logs** every stop shows `Worker stopping` and then `Worker stopped`, with how many
jobs it gave back. A line `[start] Out of time` means something didn't stop by itself in time and was
killed.

To change the time, change `maxShutdownDelaySeconds` (Render allows up to 300) and set
`SHUTDOWN_SECONDS` to the same number.

## Updating the database later

A migration may only **add** things: tables, columns, indexes. At every deploy the old version keeps
running on the already changed database for 2 to 3 minutes, and up to 7 while it finishes a job, so
removing or renaming something its code still uses would break the site for that long. First deploy the
code that no longer uses it, and remove it in a later deploy. The same goes for going back to an earlier
deploy with Render's Rollback: it brings back the code, never the database. To go back to
a version from before 22 December 2026, first set the service's Docker Command to `npm run start:all`:
those versions don't have `scripts/start-all.mjs`. A gift link to several books (the `OrderGift` table, from
25 December 2026) says it can't be found in any earlier version, and opens again once a newer one is back.
Don't go back to a version from before books were bought first (the `buy_first` migration) while any order
says "Paid, book being made", "Story ready to read" or "Ready to approve", or a checkout is open: the old
version would send those to the printer with no files. Set `ALLOW_LIVE_ORDERS=false` first so no new
payment starts, then finish or refund the waiting orders. An earlier version also doesn't know about
coupons: turn them off on `/admin/coupons` before going back.

Edit `prisma/schema.prisma` as usual and run `npm run db:push` locally. For production, add a
migration with `SHADOW_DATABASE_URL=<an empty Postgres> npm run db:migration -- <name>`, commit it,
and deploy: Render applies it before the new version goes live. `npm run test:postgres` runs the
tests against Postgres. It is a check before you deploy, not a step on the live site: run it
anywhere that has an empty, throwaway Postgres database (your computer, or a Claude cloud session,
which has Postgres installed), with `TEST_DATABASE_URL` pointing at that database. Never point it
at the Render database: the tests delete the rows they use.
