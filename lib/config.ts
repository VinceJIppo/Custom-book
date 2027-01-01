import { z } from "zod";
import { parseStepEffort } from "./providers/anthropic/effort";

/**
 * All runtime configuration, validated once. Every provider choice defaults to
 * "auto": the real provider when its key is present, otherwise the Mock.
 */
const bool = z
  .string()
  .optional()
  .transform((v) => v === "1" || v?.toLowerCase() === "true");

const EnvSchema = z.object({
  NODE_ENV: z.string().default("development"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  /**
   * The web address printed on the back of every book, e.g. "storystar.com" (no https://).
   * Empty: APP_URL's address without "www.". Set it when APP_URL isn't the address you want
   * on books (for example while the site still runs on its onrender.com address).
   */
  BOOK_SITE_ADDRESS: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/[a-z0-9._~/-]*)?$/, "Use an address like storystar.com, without https://")
    .max(60)
    .optional(),
  DATABASE_URL: z.string().min(1).default("file:./.data/dev.db"),

  SINGLE_USER_EMAIL: z.string().email().default("parent@storystar.local"),
  /**
   * single: no sign-in, everyone is SINGLE_USER_EMAIL (your own computer only).
   * email: magic-link sign-in; each parent sees only their own data.
   * auto: email in production, single otherwise.
   */
  AUTH_MODE: z.enum(["auto", "single", "email"]).default("auto"),
  /** How long a sign-in lasts on a browser. */
  SESSION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  /** Email: auto = Resend when RESEND_API_KEY is set, else mock (links appear on the sign-in page in development). */
  EMAIL_PROVIDER: z.enum(["auto", "mock", "resend"]).default("auto"),
  RESEND_API_KEY: z.string().optional(),
  /** Sender, e.g. "StoryStar <hello@yourdomain.com>" (the domain must be verified in Resend). */
  EMAIL_FROM: z.string().default("StoryStar <onboarding@resend.dev>"),

  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  STORAGE_LOCAL_DIR: z.string().default(".data/storage"),
  STORAGE_SIGNING_SECRET: z.string().optional(),
  STORAGE_ENCRYPTION_KEY: z.string().optional(),
  SIGNED_URL_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(30)
    .max(3600)
    .default(300),
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().optional(),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),

  STORY_PROVIDER: z.enum(["auto", "mock", "anthropic"]).default("auto"),
  ANTHROPIC_API_KEY: z.string().optional(),
  STORY_MODEL: z.string().default("claude-sonnet-5-5"),
  STORY_EFFORT: z
    .enum(["low", "medium", "high", "xhigh", "max"])
    .default("high"),
  /**
   * Per-step effort for scorecard comparisons, e.g. "setup=medium,manuscript=medium,fullRewrite=medium".
   * Steps not listed keep today's level. Steps: lib/providers/anthropic/effort.ts (STORY_STEPS).
   */
  STORY_STEP_EFFORT: z
    .string()
    .default("")
    .transform((v, c) => {
      try {
        return parseStepEffort(v);
      } catch (e) {
        c.addIssue({ code: "custom", message: (e as Error).message });
        return z.NEVER;
      }
    }),
  STORY_FALLBACKS: bool.default(true),
  /**
   * Who gets the writing and painting steps of 2027 (lib/books/newSteps.ts). "tested": only the stories tested with
   * them. "all": every book, which may only be the default once five different stories have passed every test.
   */
  STORY_STEPS: z.enum(["tested", "all"]).default("tested"),
  /**
   * Read the finished words once more when they were changed after serious problems, keep the best draft
   * instead of the latest, mend what is still wrong once, and leave an admin a note. About $0.07 to $0.12
   * for a book that needs it. Off: the last changes are never read, as before 2027.
   */
  FINAL_READ: bool.default(true),
  /**
   * Show the story's own idea to every step that writes or edits, when it has no page plan or approved words
   * (ideaText in lib/providers/anthropic/storyPrompts.ts), and move the plan's page numbers along when the
   * opening is planned again (lib/books/setup.ts). Off: only the first step sees the idea.
   */
  HOLD_TO_IDEA: bool.default(true),
  /**
   * The editor's note for the quiet wisdom voice (lib/schemas/voices.ts), and the rule for the editor and
   * every rewrite that the story's own rules are never said in the story (unsaidRules in
   * lib/providers/anthropic/storyPrompts.ts). Off: neither is told.
   */
  GENTLE_EDITOR: bool.default(true),
  /**
   * Read the whole picture plan against the words once before anything is painted, and mend the pages that
   * don't fit, once (readPlan in lib/providers/anthropic/story.ts). Worked out at $0.04 to $0.10 a book. Off: the
   * plan is held only to what code can check.
   */
  PLAN_READ: bool.default(true),
  /**
   * Someone who never saw the plan reads the finished words once more, and only the sentences they stopped at are
   * mended (lib/books/lastRead.ts). Measured at $0.07 to $0.16 and up to a minute a book. Never for approved words or
   * rhyme. Like the others here, only for the stories STORY_STEPS gives it to: in its last test (run 20) it was right to
   * leave two stories alone, and two of its nine mends in two others made a page worse.
   */
  LAST_READ: bool.default(true),

  IMAGE_PROVIDER: z.enum(["auto", "mock", "gemini", "openai"]).default("auto"),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_IMAGE_MODEL: z.string().default("gemini-nano-banana-2.1"),
  /** Output size for page art: auto picks per layout from print pixels. */
  GEMINI_PAGE_SIZE: z.enum(["auto", "1K", "2K", "4K"]).default("2K"),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_IMAGE_MODEL: z.string().default("gpt-image-2.6-sunburst"),
  OPENAI_IMAGE_QUALITY: z
    .enum(["low", "medium", "high", "xhigh", "max", "auto"])
    .default("high"),
  UPSCALER: z.enum(["auto", "mock", "sharp"]).default("auto"),

  VISION_PROVIDER: z.enum(["auto", "mock", "anthropic"]).default("auto"),
  VISION_MODEL: z.string().default("claude-sonnet-5-5"),
  VISION_EFFORT: z
    .enum(["low", "medium", "high", "xhigh", "max"])
    .default("medium"),
  /** Compare each page with the character sheet and its words. */
  CONSISTENCY_QA: bool.default(true),
  /**
   * What a failed picture check does. "flag" (cheaper): keep the picture and show the parent a
   * note so they can redraw it if they want. "redraw": redraw once automatically, then flag.
   */
  PICTURE_CHECK: z.enum(["flag", "redraw"]).default("flag"),
  /**
   * The look at the whole book after its last picture, for breaks between pages (someone on the wrong
   * side of a landmark, a carrier that comes and goes). "redraw": a few pages get one continuity redraw
   * each (a redraw that is not better keeps the old picture, flagged) and the rest are flagged. "flag":
   * every break is flagged for the parent and nothing is redrawn. "off": no whole-book check.
   */
  BOOK_CHECK: z.enum(["off", "flag", "redraw"]).default("redraw"),
  /** Parents read and approve the story before any pictures are drawn (and paid for). */
  STORY_REVIEW: bool.default(true),
  /**
   * Before the pages, draw each place the story comes back to (nobody in it), each change of clothes that
   * lasts and each made-up character once (lib/books/references.ts), and attach them to
   * every picture so the land, places and props match. Off: nothing is drawn or attached, but every
   * picture still gets the set's land, place and prop lines.
   */
  SET_PICTURE: bool.default(true),
  /**
   * Make the hardcover print files as soon as a book is finished, so parents can order straight away.
   * Admins' own books also get a booklet for a print shop, and are kept up to date (lib/books/printPackets.ts).
   */
  AUTO_PRINT_FILES: bool.default(true),
  /** How often to check on an overnight (batch) picture job, in seconds. */
  BATCH_POLL_SECONDS: z.coerce.number().int().min(0).default(300),
  MODERATION_PROVIDER: z.enum(["auto", "mock", "anthropic"]).default("auto"),
  PRINT_PROVIDER: z.enum(["auto", "mock", "lulu"]).default("auto"),
  LULU_API_BASE: z.string().url().default("https://api.sandbox.lulu.com"),
  // Trimmed: a space or line break pasted along with a key makes Lulu refuse it.
  LULU_CLIENT_KEY: z.string().trim().optional().transform((v) => v || undefined),
  LULU_CLIENT_SECRET: z.string().trim().optional().transform((v) => v || undefined),
  /**
   * Public base URL a print provider can download PDFs from (Lulu fetches files
   * itself). Defaults to APP_URL; on a laptop use a tunnel URL.
   */
  PUBLIC_BASE_URL: z.string().url().optional(),
  /** Lifetime of signed links handed to a print provider (PDFs only, never photos). */
  PRINT_FILE_URL_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(300)
    .max(7 * 86400)
    .default(6 * 3600),

  /** Mock printer: seconds between status steps (created, printing, shipped, delivered). */
  MOCK_PRINT_STEP_SECONDS: z.coerce.number().int().min(1).default(60),

  /** Payments: auto = Stripe when STRIPE_SECRET_KEY is set, else the offline mock checkout. */
  PAYMENT_PROVIDER: z.enum(["auto", "mock", "stripe"]).default("auto"),
  STRIPE_SECRET_KEY: z.string().optional(),
  /** Signing secret of the Stripe webhook endpoint (whsec_...). */
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  /**
   * Safety switch: live Stripe keys and Lulu production are refused unless this
   * is true, so a test setup can never charge a real card or print a real book.
   */
  ALLOW_LIVE_ORDERS: bool.default(false),
  /**
   * Your margin on top of the printer's price for the book (printing, fulfillment and fees; never
   * shipping, which is passed through at cost): a percentage plus a flat amount (USD). Never shown to customers.
   */
  ORDER_MARGIN_PERCENT: z.coerce.number().min(0).max(500).default(20),
  ORDER_MARGIN_FLAT_USD: z.coerce.number().min(0).max(1000).default(0),
  /** Add the card processing fee (2.9% + $0.30) to the price so it doesn't come out of your pocket. */
  ORDER_COVER_CARD_FEES: bool.default(true),
  /**
   * Days to allow for printing and delivery together, for the homepage's "order by" date before a gift
   * day (lib/orders/giftDates.ts). Empty: no date is shown.
   */
  GIFT_LEAD_DAYS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(1).max(90).optional()),
  /** Email the printer contacts about print problems (defaults to the parent's email). */
  ORDER_CONTACT_EMAIL: z.string().email().optional(),
  /** Comma-separated emails that can see the admin orders page (single-user mode: that user). */
  ADMIN_EMAILS: z.string().optional(),
  /**
   * A long random value for an uptime monitor: /api/health?worker=1&token=<value> says whether
   * the background worker is running (503 while it is late). Without the right value that address
   * answers 403, so the public can't see whether the warnings and background work are running.
   */
  HEALTH_TOKEN: z.string().trim().optional(),
  /**
   * The public support address (e.g. support@your-domain, forwarded to your inbox). Contact
   * page requests are emailed here with the parent as the reply-to; without it they go to
   * ADMIN_EMAILS. Every request is also saved and listed at /admin/support.
   */
  SUPPORT_EMAIL: z.string().email().optional(),
  /**
   * How soon we reply, as the contact page, the message sent page and the acknowledgement email put it
   * ("we reply within 2 business days"). Empty: "within 2 business days", the owner's promise.
   */
  SUPPORT_RESPONSE_TIME: z.string().trim().max(60).default("within 2 business days"),
  /** Contact messages per hour from accounts still waiting for approval (or blocked), all together; each still gets one a day. */
  SUPPORT_PENDING_MAX_PER_HOUR: z.coerce.number().int().min(1).max(1000).default(30),
  /** Contact page messages allowed per hour: per account, or per network address for visitors. */
  SUPPORT_MAX_PER_HOUR: z.coerce.number().int().min(1).max(50).default(5),
  /**
   * Messages allowed per hour from all visitors who aren't signed in, across the whole site.
   * Over it, visitors are asked to sign in or try later (signed-in parents are never affected).
   */
  SUPPORT_VISITOR_MAX_PER_HOUR: z.coerce.number().int().min(1).max(1000).default(30),
  /** Cloudflare Turnstile for visitors who aren't signed in (both keys, or neither). */
  TURNSTILE_SITE_KEY: z.string().optional(),
  TURNSTILE_SECRET_KEY: z.string().optional(),
  /** How often the worker checks open orders with the printer (webhooks are faster). */
  ORDER_POLL_MINUTES: z.coerce.number().int().min(1).default(30),

  CHARACTER_SHEET_OPTIONS: z.coerce.number().int().min(1).max(4).default(1),
  /**
   * How many stored pictures the PDF renderer prepares at once. 1 keeps the worker's memory
   * lowest (a 2 GB server ran out of memory with no limit); more is faster on a machine with
   * several CPUs and memory to spare.
   */
  PRINT_IMAGE_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(1),

  /**
   * Who reviews new accounts (lib/accounts/approval.ts):
   * - "all" (or "true"): every new account waits for an admin (ADMIN_EMAILS) to approve it.
   * - "auto": new accounts are approved straight away, up to SIGNUP_AUTO_APPROVE_PER_DAY a
   *   day, unless something looks off (the same inbox as another account, a throwaway email
   *   domain, several accounts from one network, the free budget used up); those wait for you.
   * - "off" (or "false"): new accounts are approved straight away.
   * Accounts already waiting keep waiting until an admin approves them, and accounts an admin
   * declined or blocked stay blocked, in every mode.
   */
  NEW_ACCOUNT_APPROVAL: z
    .string()
    .optional()
    .transform((v): "all" | "auto" | "off" => {
      const s = (v ?? "").trim().toLowerCase();
      if (s === "1" || s === "true" || s === "all") return "all";
      return s === "auto" ? "auto" : "off";
    }),
  /** "auto" approval: the most new accounts approved without review per day (UTC); later ones wait for you. */
  SIGNUP_AUTO_APPROVE_PER_DAY: z.coerce.number().int().min(0).max(10000).default(20),
  /** "auto" approval: new accounts from one network (IPv6: one /64) in 24 hours before the next ones wait for review. */
  SIGNUP_MAX_PER_NETWORK_PER_DAY: z.coerce.number().int().min(1).max(1000).default(3),
  /** Extra email domains to treat as throwaway (comma-separated), on top of the built-in list. */
  BLOCKED_EMAIL_DOMAINS: z.string().optional(),
  /** Sign-in links one network may ask for per hour for emails that have no account yet. */
  SIGNIN_LINKS_PER_NETWORK_PER_HOUR: z.coerce.number().int().min(1).max(1000).default(10),
  /** Sign-in links per hour, across the whole site, to emails that have no account yet. */
  SIGNIN_NEW_EMAIL_LINKS_PER_HOUR: z.coerce.number().int().min(1).max(100000).default(60),
  /** Of those, links per hour to new addresses whose bot check didn't run (blocked widget, Cloudflare down). */
  SIGNIN_UNCHECKED_LINKS_PER_HOUR: z.coerce.number().int().min(1).max(10000).default(10),
  /**
   * Sign-in codes one network may try per hour, right or wrong, for every address together
   * (lib/auth/magicLink.ts redeemSignInCode). Room for a whole family, or a shared school or
   * office network, with a few typos each.
   */
  SIGNIN_CODE_TRIES_PER_NETWORK_PER_HOUR: z.coerce.number().int().min(5).max(1000).default(30),
  /**
   * Sign-in codes that may be tried per hour across the whole site, right or wrong, every address
   * and network together. It bounds guessing however many addresses and networks someone uses:
   * at most this many in 1,000,000 chances an hour that any account's code is guessed. Past it,
   * codes pause until the hour's count drops (links still work) and the admins are emailed. Size
   * it to real sign-ins: each code sign-in takes one or two tries.
   */
  SIGNIN_CODE_TRIES_PER_HOUR: z.coerce.number().int().min(5).max(100000).default(100),
  /**
   * Parents buy a book before it is written (lib/books/paid.ts). Admins never have to. Off: any approved
   * account can make a book first and order it afterwards (tests of the book itself run this way).
   */
  PAY_FIRST: bool.default(true),
  /**
   * A parent may see a book's cover and its first two pages before buying it (lib/books/preview.ts): "on",
   * "testers" (only accounts that help test the site) or "off". Only while books are bought first.
   */
  FREE_PREVIEW: z.enum(["off", "testers", "on"]).default("on"),
  /** How many books an account may see the first pages of for free. Each book it buys adds one. */
  FREE_PREVIEWS_PER_ACCOUNT: z.coerce.number().int().min(0).max(100).default(1),
  /** What one account may cost in drawings and checks before it buys anything, ever (USD). */
  FREE_ACCOUNT_USD: z.coerce.number().min(0).default(2),
  /** Picture changes and story rewrites that come with every book. */
  PICTURE_CHANGES_PER_BOOK: z.coerce.number().int().min(0).default(10),
  STORY_REWRITES_PER_BOOK: z.coerce.number().int().min(0).default(5),
  DAILY_COST_CAP_USD: z.coerce.number().min(0).default(10),
  DAILY_BOOK_CAP: z.coerce.number().int().min(0).default(10),
  /**
   * The most AI spend per day (UTC) across all accounts that have never paid real money.
   * Past it, their new work waits until tomorrow, and new sign-ups wait for review in "auto"
   * mode. Paying customers and admins are never held up by it.
   */
  FREE_DAILY_BUDGET_USD: z.coerce.number().min(0).default(100),
  /** Admins get an email when the whole site's AI spend today passes this (0: no alert), and again at 2, 5, 10, 20 and 50 times it. */
  SITE_DAILY_ALERT_USD: z.coerce.number().min(0).default(50),
  /** Photo checks one account may run per hour (each is a paid AI call). */
  PHOTO_CHECKS_PER_HOUR: z.coerce.number().int().min(1).max(1000).default(20),
  /** "Add your family from photos": the most photos one visit looks at. */
  FAMILY_PHOTOS_MAX_PHOTOS: z.coerce.number().int().min(1).max(60).default(30),
  /** Hours a photo sort keeps its checked photos and the names typed so far before it is cleaned up. */
  FAMILY_PHOTOS_RUN_HOURS: z.coerce.number().int().min(1).max(47).default(23),
  /** Photo sorts one account may start a day (each tick of the permission box). Admins are never limited. */
  FAMILY_PHOTOS_RUNS_PER_DAY: z.coerce.number().int().min(1).max(1000).default(20),
  /** Paid word checks (moderation) one account may run per hour. */
  MODERATION_CHECKS_PER_HOUR: z.coerce.number().int().min(1).max(10000).default(60),
  /** "Try again" on a book's failed steps, per book per day, for accounts that have never paid. */
  FREE_RETRIES_PER_BOOK_PER_DAY: z.coerce.number().int().min(0).max(100).default(2),
  /** Paid word checks a day for an account that has used up its free allowance (so it can still fix a name). */
  UNFUNDED_WORD_CHECKS_PER_DAY: z.coerce.number().int().min(0).max(1000).default(20),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(3),
  JOB_LEASE_SECONDS: z.coerce.number().int().min(10).default(300),
  /**
   * The worker's memory watch (lib/jobs/memoryWatch.ts): above this many MB in its container it closes
   * the print browser and takes no new jobs until memory falls. Unset: 85% of the container's own
   * limit (about 1.7 GB of 2 GB), and nothing when the container has none. 0 turns the watch off.
   */
  WORKER_MEMORY_LIMIT_MB: z.coerce.number().int().min(0).max(1_000_000).optional(),
  /**
   * How long a look at the free accounts' spend today is reused (lib/cost/siteBudget.ts). Near the
   * budget, the last check before work is saved always looks again.
   */
  FREE_BUDGET_CACHE_SECONDS: z.coerce.number().int().min(15).max(60).default(30),
  /**
   * What the worker's other slots take while a print render runs (lib/jobs/runner.ts): "light" (the
   * story's words, plans, order steps; pictures and drawings wait for the render) or "all" (anything
   * but a second render). "all" is for a worker with a machine of its own, and for the e2e tests,
   * whose specs run side by side and would otherwise wait minutes behind each other's renders.
   */
  PRINT_RENDER_SIDE_JOBS: z.enum(["light", "all"]).default("light"),
  /** Most pictures one picture job may draw across all its tries (each one is billed). */
  MAX_DRAWS_PER_PICTURE: z.coerce.number().int().min(1).max(20).default(4),
  /**
   * A crowded page (drawn with a family lineup) whose check finds someone missing or drawn like someone
   * else: how many fix passes may add or redraw just those people (each one edit plus a check, about
   * $0.08). They count toward MAX_DRAWS_PER_PICTURE, and run in "flag" mode too. 0 turns them off.
   */
  CROWD_FIXES: z.coerce.number().int().min(0).max(4).default(2),
  /**
   * Cost ceiling for each story job, each AI call a parent waits for and each picture check: this
   * many times what the work was checked or held at, and always room for one full try more. Only
   * new tries stop at the ceiling (lib/cost/ceiling.ts).
   */
  COST_CEILING_FACTOR: z.coerce.number().min(1).max(10).default(2),
});

export type AppConfig = z.infer<typeof EnvSchema> & {
  storageSigningSecret: string;
  storageEncryptionKey: string;
  /**
   * Whether sign-in emails carry a 6-digit code. Their hashes are keyed with STORAGE_SIGNING_SECRET
   * (lib/auth/magicLink.ts), and the development value is public, so in production without the
   * secret codes are off (an error is logged) and the emailed link still signs people in.
   */
  signinCodesOn: boolean;
};

let cached: AppConfig | null = null;

const DEV_SIGNING_SECRET = "dev-only-signing-secret-change-me-in-env-local";
const DEV_ENCRYPTION_KEY = "dev-only-encryption-key-change-me-in-env-local";

export function getConfig(): AppConfig {
  if (cached) return cached;
  // A blank value (e.g. "KEY=" copied from .env.example) means "not set".
  const env0 = Object.fromEntries(
    Object.entries(process.env).filter(
      ([, v]) => v !== undefined && v.trim() !== "",
    ),
  );
  // Cloud coding sessions keep the name ANTHROPIC_API_KEY for their own sign-in and never pass it
  // to commands, so there the key can be given as STORYSTAR_ANTHROPIC_API_KEY instead.
  if (!env0.ANTHROPIC_API_KEY && env0.STORYSTAR_ANTHROPIC_API_KEY) env0.ANTHROPIC_API_KEY = env0.STORYSTAR_ANTHROPIC_API_KEY;
  const parsed = EnvSchema.safeParse(env0);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const env = parsed.data;
  const isProd = env.NODE_ENV === "production";
  // The production check runs when the app starts, not while `next build` prerenders pages.
  if (isProd && process.env.NEXT_PHASE !== "phase-production-build") {
    const problems: string[] = [];
    if (
      env.STORAGE_DRIVER === "local" &&
      (!env.STORAGE_SIGNING_SECRET || !env.STORAGE_ENCRYPTION_KEY)
    )
      problems.push(
        "STORAGE_SIGNING_SECRET and STORAGE_ENCRYPTION_KEY are required with local storage.",
      );
    if (
      env.STORAGE_DRIVER === "s3" &&
      (!env.S3_BUCKET || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY)
    )
      problems.push(
        "STORAGE_DRIVER=s3 needs S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY (and S3_ENDPOINT for R2).",
      );
    if (env.APP_URL.startsWith("http://localhost"))
      problems.push(
        "APP_URL must be the site's public https address (it goes into sign-in links and checkout).",
      );
    if (problems.length)
      throw new Error(
        `Production configuration is incomplete:\n  ${problems.join("\n  ")}`,
      );
  }
  cached = {
    ...env,
    storageSigningSecret: env.STORAGE_SIGNING_SECRET || DEV_SIGNING_SECRET,
    storageEncryptionKey: env.STORAGE_ENCRYPTION_KEY || DEV_ENCRYPTION_KEY,
    signinCodesOn: !isProd || !!env.STORAGE_SIGNING_SECRET,
  };
  return cached;
}

/** For tests only. */
export function resetConfigCache() {
  cached = null;
}
