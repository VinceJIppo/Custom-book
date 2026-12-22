/**
 * Emails the admins (ADMIN_EMAILS) the same day something looks off, instead of when the
 * provider's bill arrives: the site's AI spend passing SITE_DAILY_ALERT_USD, the free budget
 * running out, or a burst of new accounts. Each alert goes out at most once a day, but spend
 * alerts come back at each bigger step (2, 5, 10, 20 and 50 times the line), so a runaway day
 * isn't hidden behind one early email. The worker runs this every few minutes.
 */
import { db } from "../db";
import { getConfig } from "../config";
import { emailAdminsOnce } from "../adminMail";
import { DAY, HOUR } from "../rateLimit";
import { siteSpendToday, startOfToday } from "./siteBudget";
import { brandedHtml } from "../email/layout";

const appUrl = () => getConfig().APP_URL.replace(/\/$/, "");
const money = (n: number) => `$${n.toFixed(2)}`;

/**
 * Sends one alert, once a day per kind (the key includes today's date). The alert is recorded
 * only after at least one admin address accepted the email, so if the send fails it goes out on
 * the next check (every few minutes) instead of being lost for the day. Only one process sends
 * a given alert at a time.
 */
async function alertOnce(kind: string, subject: string, line: string): Promise<boolean> {
  const day = startOfToday().toISOString().slice(0, 10);
  const link = `${appUrl()}/admin/spend`;
  return emailAdminsOnce({
    kind: "admin.alert",
    key: `${day}:${kind}`,
    windowMs: DAY,
    what: "Admin alert",
    summary: subject,
    meta: { kind, line },
    build: (to) => ({
      subject: `[StoryStar] ${subject}`,
      text: `${line}\n\nSee today's spend, top spenders and new accounts: ${link}`,
      html: brandedHtml({ eyebrow: "Admin alert", heading: kind === "signups" ? "Sign-up alert" : "Spend alert", lines: [{ text: subject, strong: true }, line], button: { label: "See today's spend", href: link } }),
      // The same key on every try today, though the numbers in the text may have moved on. If a
      // send that looked failed did get through, the email service refuses the next try as a
      // reused key (or, with the same text, answers as for the first), so it isn't delivered
      // twice, and emailAdmins counts that address as done (lib/adminMail.ts).
      idempotencyKey: `alert-${day}-${kind}-${to}`,
    }),
  });
}

/** Each spend alert fires again when spend passes the next of these multiples of its line. */
export const ALERT_STEPS = [1, 2, 5, 10, 20, 50];

/** The biggest step that `amount` has passed, or 0 when it hasn't reached the line. */
function stepPassed(amount: number, line: number) {
  if (!(line > 0)) return 0;
  return ALERT_STEPS.filter((m) => amount >= line * m).pop() ?? 0;
}

/** Checks today's numbers and sends any alert that's due. Returns the kinds sent (for tests). */
export async function checkSpendAlerts(): Promise<string[]> {
  const cfg = getConfig();
  const sent: string[] = [];
  const spend = await siteSpendToday();
  const split = `${money(spend.free)} by accounts that haven't paid, ${money(spend.paid)} by paying customers and ${money(spend.admin)} by admins`;
  const siteStep = stepPassed(spend.total, cfg.SITE_DAILY_ALERT_USD);
  if (siteStep) {
    const line = cfg.SITE_DAILY_ALERT_USD * siteStep;
    const kind = `site-spend-x${siteStep}`;
    if (await alertOnce(kind, `AI spend today has passed ${money(line)}`, `AI spend so far today is ${money(spend.total)}: ${split}.${siteStep > 1 ? ` That's ${siteStep} times the alert line of ${money(cfg.SITE_DAILY_ALERT_USD)}. If it isn't real demand, block the top spenders, set NEW_ACCOUNT_APPROVAL to all, or lower the provider spend limits.` : ""}`)) sent.push(kind);
  }
  if (spend.free >= cfg.FREE_DAILY_BUDGET_USD) {
    if (await alertOnce("free-budget", "The free budget for today is used up", `Accounts that haven't paid have spent ${money(spend.free)} today, the whole daily budget of ${money(cfg.FREE_DAILY_BUDGET_USD)}. Their new work waits until tomorrow.`)) sent.push("free-budget");
  }
  // Free spend well past the budget means something got around it (work already running when
  // the budget filled, or a gap in the checks): worth a look the same day, louder each step.
  const overStep = stepPassed(spend.free, cfg.FREE_DAILY_BUDGET_USD * 1.5);
  if (overStep) {
    const kind = `free-over-x${overStep}`;
    if (await alertOnce(kind, `Free accounts are ${money(spend.free - cfg.FREE_DAILY_BUDGET_USD)} over today's budget`, `Accounts that haven't paid have spent ${money(spend.free)} today against a budget of ${money(cfg.FREE_DAILY_BUDGET_USD)}. Some work got past the budget check: look at today's top spenders, and block any account that looks like abuse.`)) sent.push(kind);
  }
  // A burst of sign-ups: more in the last hour than half a day's automatic approvals.
  const lastHour = await db.signupEvent.count({ where: { createdAt: { gte: new Date(Date.now() - HOUR) } } });
  const burst = Math.max(10, Math.ceil(cfg.SIGNUP_AUTO_APPROVE_PER_DAY / 2));
  if (lastHour >= burst) {
    if (await alertOnce("signups", `${lastHour} new accounts in the last hour`, `${lastHour} accounts were made in the last hour. If they look like a script, block them from the customers page, or set NEW_ACCOUNT_APPROVAL to all for a while.`)) sent.push("signups");
  }
  return sent;
}
