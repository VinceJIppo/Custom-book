/**
 * Emails the admins (ADMIN_EMAILS) the same day something looks off, instead of when the
 * provider's bill arrives: the site's AI spend passing SITE_DAILY_ALERT_USD, the free budget
 * running out, or a burst of new accounts. Each alert goes out at most once a day. The worker
 * runs this every few minutes.
 */
import { db } from "../db";
import { getConfig } from "../config";
import { getEmailProvider } from "../providers/registry";
import { errorMessage, log } from "../log";
import { hit, DAY, HOUR } from "../rateLimit";
import { siteSpendToday, startOfToday } from "./siteBudget";

const appUrl = () => getConfig().APP_URL.replace(/\/$/, "");
const money = (n: number) => `$${n.toFixed(2)}`;

function adminEmails() {
  return (getConfig().ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
}

/** Sends one alert, once a day per kind (the key includes today's date). */
async function alertOnce(kind: string, subject: string, line: string): Promise<boolean> {
  const day = startOfToday().toISOString().slice(0, 10);
  if (!(await hit("admin.alert", `${day}:${kind}`, 1, DAY))) return false;
  const link = `${appUrl()}/admin/spend`;
  for (const to of adminEmails()) {
    try {
      await getEmailProvider().send({
        to,
        subject: `[StoryStar] ${subject}`,
        text: `${line}\n\nSee today's spend, top spenders and new accounts: ${link}`,
        html: `<p>${line.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!)}</p><p><a href="${link}">See today's spend</a></p>`,
        idempotencyKey: `alert-${day}-${kind}-${to}`,
      });
    } catch (err) {
      log.warn("Admin alert email failed", { kind, err: errorMessage(err) });
    }
  }
  log.warn(`Admin alert: ${subject}`, { line });
  return true;
}

/** Checks today's numbers and sends any alert that's due. Returns the kinds sent (for tests). */
export async function checkSpendAlerts(): Promise<string[]> {
  const cfg = getConfig();
  const sent: string[] = [];
  const spend = await siteSpendToday();
  if (cfg.SITE_DAILY_ALERT_USD > 0 && spend.total >= cfg.SITE_DAILY_ALERT_USD) {
    if (await alertOnce("site-spend", `AI spend today has passed ${money(cfg.SITE_DAILY_ALERT_USD)}`, `AI spend so far today is ${money(spend.total)}: ${money(spend.free)} by accounts that haven't paid and ${money(spend.paid)} by paying customers.`)) sent.push("site-spend");
  }
  if (spend.free >= cfg.FREE_DAILY_BUDGET_USD) {
    if (await alertOnce("free-budget", "The free budget for today is used up", `Accounts that haven't paid have spent ${money(spend.free)} today, the whole daily budget of ${money(cfg.FREE_DAILY_BUDGET_USD)}. Their new work waits until tomorrow.`)) sent.push("free-budget");
  }
  // A burst of sign-ups: more in the last hour than half a day's automatic approvals.
  const lastHour = await db.signupEvent.count({ where: { createdAt: { gte: new Date(Date.now() - HOUR) } } });
  const burst = Math.max(10, Math.ceil(cfg.SIGNUP_AUTO_APPROVE_PER_DAY / 2));
  if (lastHour >= burst) {
    if (await alertOnce("signups", `${lastHour} new accounts in the last hour`, `${lastHour} accounts were made in the last hour. If they look like a script, block them from the customers page, or set NEW_ACCOUNT_APPROVAL to all for a while.`)) sent.push("signups");
  }
  return sent;
}
