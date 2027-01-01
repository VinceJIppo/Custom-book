import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { requireOnboardedUser } from "@/lib/session";
import { isAdminEmail } from "@/lib/admin";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { getStorage } from "@/lib/storage";
import { activeProviderNames } from "@/lib/providers/registry";
import { S3Storage } from "@/lib/storage/s3";
import { oldestWaitingJob, workerStatus } from "@/lib/jobs/heartbeat";
import { instanceName, serverBuild, shortBuild } from "@/lib/siteHealth/build";
import { latestReports, reportCounts, type ReportCounts, type ReportView } from "@/lib/siteHealth/reports";
import { latestBoots, type BootView } from "@/lib/siteHealth/boots";
import { deviceSummary, shortWait, whatHappened } from "@/lib/siteHealth/describe";
import { Disclosure } from "@/components/Disclosure";
import { EmailText } from "@/components/EmailText";
import { errorLine, markCause, markWords, unpackDetails } from "@/components/brand/codeReport";
import { REPORT_AFTER_FAILURES } from "@/components/clientReport";
import { viewerTimes, type ViewerTimes } from "@/lib/time";
import { aiBlockedState, BLOCK_AFFECTS, BLOCK_FIX, type AccountBlockReason } from "@/lib/ai/accountBlocked";
import { moveMisplacedAction } from "./actions";
import { BackToAdmin } from "@/app/admin/BackToAdmin";

export const dynamic = "force-dynamic";

type Check = { name: string; ok: boolean; detail: ReactNode };

/** Explains a storage error in plain words, with the setting most likely to blame. */
function storageHint(err: string): string {
  if (/InvalidAccessKeyId|Unauthorized|SignatureDoesNotMatch|AccessDenied|403/i.test(err))
    return "R2 refused the keys. Check S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY (no spaces or quotes), and that the R2 token has Object Read & Write on this bucket.";
  if (/NoSuchBucket|404/i.test(err)) return "The bucket wasn't found. Check S3_BUCKET matches the bucket name in Cloudflare exactly, and that S3_ENDPOINT has your account ID.";
  if (/ENOTFOUND|getaddrinfo|EAI_AGAIN/i.test(err)) return "The endpoint address doesn't exist. Check S3_ENDPOINT is https://<ACCOUNT_ID>.r2.cloudflarestorage.com.";
  if (/amazonaws/i.test(err)) return "It tried Amazon instead of Cloudflare: S3_ENDPOINT is missing.";
  return "See the error above.";
}

async function storageChecks(): Promise<Check[]> {
  const c = getConfig();
  const out: Check[] = [{ name: "Storage driver", ok: c.STORAGE_DRIVER === "s3", detail: c.STORAGE_DRIVER === "s3" ? "s3 (Cloudflare R2)" : "local: files live on the server disk and vanish on redeploy. Set STORAGE_DRIVER=s3." }];
  if (c.STORAGE_DRIVER === "s3") {
    const ep = c.S3_ENDPOINT ?? "";
    let epProblem = "";
    if (!ep) epProblem = "Missing. Without it the app talks to Amazon S3, not R2.";
    else if (!/^https:\/\/[a-f0-9]{32}\.(eu\.)?r2\.cloudflarestorage\.com\/?$/i.test(ep))
      epProblem = `Looks unusual: should be exactly https://<32-character account ID>.r2.cloudflarestorage.com with nothing after it (no bucket name, no slash path).`;
    out.push({ name: "S3_ENDPOINT", ok: !epProblem, detail: epProblem || ep.replace(/^(https:\/\/[a-f0-9]{4})[a-f0-9]+/i, "$1…") });
    out.push({ name: "S3_BUCKET", ok: !!c.S3_BUCKET, detail: c.S3_BUCKET ? c.S3_BUCKET : "Missing." });
    out.push({ name: "S3_REGION", ok: !c.S3_REGION || c.S3_REGION === "auto", detail: c.S3_REGION || "(not set, auto is used)" });
    const key = c.S3_ACCESS_KEY_ID ?? "";
    out.push({ name: "S3_ACCESS_KEY_ID", ok: /^[a-f0-9]{32}$/i.test(key), detail: key ? `${key.length} characters${/^[a-f0-9]{32}$/i.test(key) ? "" : " (R2 access key IDs are 32 letters and numbers: did you paste the token value or include a space?)"}` : "Missing." });
    const secret = c.S3_SECRET_ACCESS_KEY ?? "";
    out.push({ name: "S3_SECRET_ACCESS_KEY", ok: /^[a-f0-9]{64}$/i.test(secret), detail: secret ? `${secret.length} characters${/^[a-f0-9]{64}$/i.test(secret) ? "" : " (R2 secrets are 64 letters and numbers)"}` : "Missing." });
  }
  // The real test: save, read back and remove a tiny file.
  const testKey = `health/check-${Date.now()}.txt`;
  try {
    const s = getStorage();
    await s.put(testKey, Buffer.from("ok"), "text/plain");
    const back = await s.get(testKey);
    await s.delete(testKey);
    out.push({ name: "Save, read and delete a test file", ok: back?.data.toString() === "ok", detail: back ? "Worked." : "Saved, but reading it back returned nothing." });
  } catch (err) {
    const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    out.push({ name: "Save, read and delete a test file", ok: false, detail: `${msg.slice(0, 400)} → ${storageHint(msg)}` });
  }
  return out;
}

/** Books of the last 30 days whose words were finished with something left to look at (lib/jobs/handlers/story.ts). Only their numbers: the words are the family's. */
async function wordsCheck(): Promise<Check> {
  const name = "Story words";
  const jobs = await db.generationJob.findMany({ where: { type: "book.pages", status: "succeeded", finishedAt: { gt: new Date(Date.now() - 30 * 86_400_000) } }, orderBy: { finishedAt: "desc" }, take: 500, select: { bookId: true, result: true } });
  const books = [...new Set(jobs.filter((j) => (j.result as { left?: number } | null)?.left).map((j) => j.bookId))];
  return { name, ok: !books.length, detail: books.length ? `${books.length} finished in the last 30 days with something the last reading still asked about. Book ${books.slice(0, 20).join(", ")}${books.length > 20 ? " and more" : ""}.` : "Nothing left to look at in the last 30 days." };
}

/** "less than a minute", "1 minute", "40 minutes", "3 hours" or "2 days". */
function duration(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  if (minutes < 120) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} hours` : `${Math.floor(hours / 24)} days`;
}

/** Whether the background worker has checked in lately, and how long the oldest job has waited. */
async function workerCheck(times: ViewerTimes): Promise<Check> {
  const name = "Background worker";
  const now = new Date();
  try {
    const [status, oldest] = await Promise.all([workerStatus(now), oldestWaitingJob(now)]);
    const queue = oldest ? `Oldest job waiting: ${duration(now.getTime() - oldest.getTime())}.` : "No jobs waiting.";
    if (status.ok && status.lastSeen) return { name, ok: true, detail: `Last checked in ${duration(now.getTime() - status.lastSeen.getTime())} ago. ${queue}` };
    const since = status.lastSeen ? (
      <>
        No check-in since {times.moment(status.lastSeen, "dayTime")} ({duration(now.getTime() - status.lastSeen.getTime())} ago).
      </>
    ) : (
      "No check-in yet (the first one comes 5 minutes after the worker starts)."
    );
    return {
      name,
      ok: false,
      detail: (
        <>
          {since} Until it runs, books aren&apos;t being made, and alerts, the approval email and clean-ups have stopped. Look at the worker&apos;s logs in Render (storystar-web with one service, storystar-worker with two). {queue}
        </>
      ),
    };
  } catch (err) {
    return { name, ok: false, detail: `Couldn't read the worker's check-in: ${String(err).slice(0, 300)}` };
  }
}

/** Why the AI service refuses StoryStar's account, in a few words. */
const BLOCK_REASON: Record<AccountBlockReason, string> = {
  key: "the API key was refused",
  permission: "the API key isn't allowed to do this",
  credits: "the credit balance is too low",
  spend: "the spend limit is reached",
  model: "the model wasn't found",
  "on-hold": "the account is on hold",
};

/**
 * Whether the AI service is refusing StoryStar's own account (lib/ai/accountBlocked.ts): blocked
 * since when and why, what it said and how to fix it, while it lasts. It clears itself after the
 * next AI call that gets an answer.
 */
async function aiServiceCheck(times: ViewerTimes): Promise<Check> {
  const name = "AI service";
  const now = new Date();
  try {
    const s = await aiBlockedState();
    if (!s) return { name, ok: true, detail: "Not blocked: the AI service isn't refusing StoryStar's account." };
    const since = new Date(s.since);
    const last = new Date(s.lastAt);
    return {
      name,
      ok: false,
      detail: (
        <span data-testid="health-ai-blocked">
          Blocked since {times.moment(since, "dayTime")} ({BLOCK_REASON[s.reason] ?? s.reason}). Last refused {duration(now.getTime() - last.getTime())} ago. {BLOCK_AFFECTS} Anthropic said: {s.status ? `${s.status} ` : ""}
          {s.message} (request id {s.requestId ?? "none given"}). To fix it: {BLOCK_FIX[s.reason]} This clears by itself after the next AI call that works.
        </span>
      ),
    };
  } catch (err) {
    return { name, ok: false, detail: `Couldn't read the AI service's state: ${String(err).slice(0, 300)}` };
  }
}

const LIST = "divide-y divide-line overflow-hidden rounded-[var(--radius-md)] border border-line bg-paper-raised";
const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

/** The website process answering this page: its build, how long it has run, and its memory. */
function ThisServer() {
  const build = serverBuild();
  // The id this build was made with: next build writes it in here (deploymentIdFor in next.config.ts).
  const madeWith = process.env.NEXT_DEPLOYMENT_ID || "";
  const mem = process.memoryUsage();
  const rows: Array<[string, string]> = [
    ["Build", build ? shortBuild(build) : "local (not a Render deploy)"],
    ["Up for", duration(process.uptime() * 1000)],
    ["Memory", `${mb(mem.rss)} in all (RSS), with ${mb(mem.heapUsed)} of a ${mb(mem.heapTotal)} heap in use`],
    ["Instance", instanceName() ?? "unknown"],
  ];
  return (
    <section className="ss-card space-y-3" data-testid="health-server">
      <h2 className="title">This server</h2>
      {build && madeWith !== build && (
        <p className="ss-note ss-note--warn" data-testid="health-build-id">
          The pages weren&apos;t built with this deploy&apos;s id. They work, but a page left open during a deploy may not notice the update. The Dockerfile must have the line ARG RENDER_GIT_COMMIT before it builds.
        </p>
      )}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 body-s">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-ink-muted">{k}</dt>
            <dd className="break-words">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="body-s text-ink-muted">These are the website&apos;s own numbers. With one service (render.yaml) the background worker runs beside it on the same machine and uses memory of its own.</p>
    </section>
  );
}

function Counts({ label, c }: { label: string; c: ReportCounts }) {
  return (
    <div className="ss-card space-y-1">
      <p className="body-s font-semibold">{label}</p>
      <p>
        <span className="text-2xl tabular-nums">{c.notes}</span> <span className="body-s">note{c.notes === 1 ? "" : "s"} shown</span>
      </p>
      <p>
        <span className="text-2xl tabular-nums">{c.healed}</span> <span className="body-s">healed with a reload</span>
      </p>
      <p>
        <span className="text-2xl tabular-nums">{c.errors}</span> <span className="body-s">couldn&apos;t load at all</span>
      </p>
      <p>
        <span className="text-2xl tabular-nums">{c.pageErrors}</span> <span className="body-s">showed the error page</span>
      </p>
      <p>
        <span className="text-2xl tabular-nums">{c.pollFails}</span> <span className="body-s">kept failing to check for news</span>
      </p>
      {c.reloads > c.healed && <p className="body-s text-ink-muted">{c.reloads - c.healed} reload{c.reloads - c.healed === 1 ? "" : "s"} didn&apos;t help (a note followed)</p>}
    </div>
  );
}

function ReportItem({ r, times }: { r: ReportView; times: ViewerTimes }) {
  // A page that couldn't load reports no browser (only its error's digest or words, path and build).
  const from = [r.ua ? deviceSummary(r.ua) : "", r.conn ? `${r.conn} connection` : ""].filter(Boolean).join(" · ");
  // What the page's guard caught and saw (components/brand/codeReport.ts). Reports from before it kept that have none.
  const { details, files: failed } = unpackDetails(r.failed);
  const files = [...failed.map((f) => ({ f, state: "didn't load" })), ...r.pending.map((f) => ({ f, state: "still downloading" }))];
  const cause = markCause(details?.marks ?? []) ?? r.cause;
  // An error page took the page's place (and the note's with it), and the guard noticed the page's own code was gone.
  const replaced = r.kind === "stuck" && !!details?.marks.some((m) => m === "next-error" || m === "global-error");
  return (
    <li className="space-y-1 px-4 py-3" data-testid="health-report">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="min-w-0 break-all font-semibold">{r.path || "/"}</span>
        {times.moment(r.createdAt, "dayTime", "body-s text-ink-muted")}
      </div>
      <p className="body-s">
        {replaced ? "An error page had taken the page's place" : whatHappened(r.kind, r.why)}
        {r.kind === "stuck" && !replaced && ` (the note showed after ${shortWait(Math.max(0, r.ms - r.hiddenMs))} on screen)`}
      </p>
      {cause && (
        <p className="body-s">
          <span className="font-semibold">Likely cause:</span> {cause}
        </p>
      )}
      {details?.errors.map((e, i) => (
        <p key={i} className="body-s break-words" data-testid="health-report-error">
          <span className="font-semibold">JavaScript error:</span> {errorLine(e)}
        </p>
      ))}
      {(from || r.email) && (
        <p className="body-s break-words text-ink-muted">
          {from}
          {from && r.email && " · "}
          {r.email && <EmailText email={r.email} />}
        </p>
      )}
      {!!details?.marks.length && (
        <Disclosure summary="What the page looked like" summaryClassName="ss-summary body-s font-semibold">
          <ul className="body-s space-y-1 pb-1" data-testid="health-report-marks">
            {details.marks.map((m) => (
              <li key={m} className="break-words">
                {markWords(m)}
              </li>
            ))}
            <li>
              Page from build {details.pageBuild ? shortBuild(details.pageBuild) : "unknown"} and server on build {details.serverBuild ? shortBuild(details.serverBuild) : "unknown"}
            </li>
          </ul>
        </Disclosure>
      )}
      {files.length > 0 && (
        <Disclosure summary={`Code files (${files.length})`} summaryClassName="ss-summary body-s font-semibold">
          <ul className="body-s space-y-1 pb-1">
            {files.map(({ f, state }, i) => (
              <li key={i} className="break-all">
                {f} <span className="text-ink-muted">({state})</span>
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </li>
  );
}

function BootItem({ b, times }: { b: BootView; times: ViewerTimes }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3" data-testid="health-boot">
      <span className={`ss-pill ${b.label === "Deploy" ? "ss-pill--working" : "ss-pill--attention"}`}>{b.label}</span>
      <span className="font-semibold">{b.process === "web" ? "Website" : "Worker"}</span>
      {times.moment(b.startedAt, "dayTime", "body-s")}
      <span className="body-s text-ink-muted">Build {shortBuild(b.build)}</span>
      {b.stoppedAt && <span className="ss-pill ss-pill--ready">Stopped cleanly</span>}
      {b.afterUncleanStop && <span className="body-s w-full">The start before it never stopped cleanly: likely a crash or running out of memory.</span>}
    </li>
  );
}

/**
 * Admin-only: checks the background worker, whether the AI service is refusing StoryStar's account,
 * storage (R2) and which AI providers are switched on.
 * Below: this website process (build, time up, memory), the pages that didn't finish loading with
 * the likely cause of each (a deploy switchover, a restart of the website, or neither: often a slow
 * connection), and the website's and worker's starts labelled Deploy or Restart (lib/siteHealth).
 */
export default async function AdminHealth({ searchParams }: { searchParams: Promise<{ moved?: string; skipped?: string; error?: string }> }) {
  const me = await requireOnboardedUser();
  if (!isAdminEmail(me.email)) notFound();
  const sp = await searchParams;
  let misplaced: { count: number; more: boolean } | null = null;
  let misplacedError = "";
  try {
    const s = getStorage();
    if (s instanceof S3Storage) misplaced = await s.countMisplaced();
  } catch (err) {
    misplacedError = String(err).slice(0, 300);
  }
  // Pages that didn't finish loading, and the website's and worker's starts (lib/siteHealth).
  let counts: { day: ReportCounts; week: ReportCounts } | null = null;
  let reports: ReportView[] = [];
  let boots: BootView[] = [];
  let healthError = "";
  try {
    [counts, reports, boots] = await Promise.all([reportCounts(), latestReports(50), latestBoots(30)]);
  } catch (err) {
    healthError = String(err).slice(0, 300);
  }
  const c = getConfig();
  const p = activeProviderNames();
  const times = await viewerTimes();
  const checks: Check[] = [
    await workerCheck(times),
    await aiServiceCheck(times),
    ...(await storageChecks()),
    await wordsCheck(),
    { name: "Photo checker (vision)", ok: p.vision !== "mock", detail: `${p.vision}${p.vision === "mock" ? " (photos aren't really checked)" : ""}` },
    { name: "ANTHROPIC_API_KEY", ok: !!c.ANTHROPIC_API_KEY, detail: c.ANTHROPIC_API_KEY ? "set" : "missing" },
    { name: "GEMINI_API_KEY", ok: !!c.GEMINI_API_KEY, detail: c.GEMINI_API_KEY ? "set" : "missing" },
  ];
  return (
    <div className="space-y-6">
      <BackToAdmin />
      <div>
        <h1 className="heading">System check</h1>
        <p className="mt-1 text-ink-muted">Secrets are never shown, only whether they look right. Reload the page to run it again.</p>
      </div>
      {sp.moved !== undefined && (
        <p className="ss-note ss-note--success" role="status">
          Moved {sp.moved} file(s) back into place{Number(sp.skipped) > 0 && ` (${sp.skipped} already had a newer copy, so the old one was removed)`}. Pictures made before the endpoint fix should show again.
        </p>
      )}
      {sp.error && (
        <p className="ss-note ss-note--warn break-words" role="alert">
          Moving files didn&apos;t finish: {sp.error}. You can press the button again; it carries on where it stopped.
        </p>
      )}
      {misplaced && misplaced.count > 0 && (
        <section className="ss-card ss-card--piped">
          <h2 className="title">Files saved in the wrong folder</h2>
          <p className="mt-1 text-sm">
            {misplaced.count}
            {misplaced.more && "+"} file(s) were saved while S3_ENDPOINT ended in the bucket name, so the app can&apos;t find them (they show as broken pictures). Moving them puts them back where the app looks. Nothing is redrawn and it costs nothing.
          </p>
          <form action={moveMisplacedAction} className="mt-4">
            <button className="ss-btn ss-btn--primary">Move {misplaced.count}{misplaced.more && "+"} file(s) into place</button>
          </form>
        </section>
      )}
      {misplaced && misplaced.count === 0 && <p className="text-sm text-ink-muted">No files are in the wrong folder.</p>}
      {misplacedError && <p className="ss-note ss-note--warn break-words">Couldn&apos;t look for misplaced files: {misplacedError}</p>}
      <ul className="divide-y divide-line overflow-hidden rounded-[var(--radius-md)] border border-line bg-paper-raised">
        {checks.map((ch) => (
          <li key={ch.name} className="flex gap-3 px-4 py-3">
            <span
              role="img"
              className={`mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full text-sm font-bold ${ch.ok ? "bg-sage text-on-accent" : "bg-persimmon text-on-persimmon"}`}
              aria-label={ch.ok ? "ok" : "problem"}
            >
              {ch.ok ? "✓" : "✗"}
            </span>
            <span className="min-w-0">
              <span className="block break-words font-semibold">{ch.name}</span>
              <span className="block break-words text-sm text-ink-muted">{ch.detail}</span>
            </span>
          </li>
        ))}
      </ul>

      <ThisServer />

      {healthError && <p className="ss-note ss-note--warn break-words">Couldn&apos;t read the reports and starts: {healthError}</p>}

      <section className="space-y-3" data-testid="health-reports">
        <h2 className="title">Pages that didn&apos;t finish loading</h2>
        <p className="body-s text-ink-muted">
          Each time a page showed the &ldquo;This page didn&apos;t finish loading&rdquo; note, reloaded itself because one of its code files didn&apos;t load, couldn&apos;t load at all and showed the &ldquo;This page couldn&apos;t load&rdquo; page, showed the error page inside the site (such as &ldquo;We didn&apos;t get an answer in time&rdquo;), or
          had its checks for news (a book&apos;s progress, or a page waiting for its pictures, drawings or print files) fail {REPORT_AFTER_FAILURES} times in a row. For a server error, search the Render logs for its number to find the real error. Times are in your time zone.
        </p>
        <p className="body-s text-ink-muted" data-testid="health-cloudflare">
          Not counted here: a page that Cloudflare answered in our place with one of its own error pages (520, 521, 522, 523 or 524, when the website was down, restarting or too slow). Those never reach the website, so they only show in Cloudflare&apos;s dashboard: Analytics, HTTP traffic by status code.
        </p>
        {counts && (
          <div className="grid grid-cols-2 gap-3">
            <Counts label="Last 24 hours" c={counts.day} />
            <Counts label="Last 7 days" c={counts.week} />
          </div>
        )}
        {reports.length === 0 ? (
          <p className="text-ink-muted">No reports in the last 30 days.</p>
        ) : (
          <ul className={LIST} data-testid="health-report-list">
            {reports.map((r) => (
              <ReportItem key={r.id} r={r} times={times} />
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3" data-testid="health-boots">
        <h2 className="title">Website starts and deploys</h2>
        <p className="body-s text-ink-muted">
          Each start of the website and the background worker, newest first. Deploy is the first start of a new build; Restart is another start of a build that already ran. Stopped cleanly means it was asked to stop (by a deploy or a restart from Render) and noted it. A Restart with no clean stop before it usually means the process crashed or ran out of memory. A note shown within 3 minutes of the website starting names that start as its likely cause.
        </p>
        {boots.length === 0 ? (
          <p className="text-ink-muted">No starts recorded yet.</p>
        ) : (
          <ul className={LIST} data-testid="health-boot-list">
            {boots.map((b) => (
              <BootItem key={b.id} b={b} times={times} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
