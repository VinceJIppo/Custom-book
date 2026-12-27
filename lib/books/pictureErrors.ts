/**
 * Why a picture change didn't work, in words a parent can act on. The job's own error text
 * (service names, HTTP codes, file names) stays in the log and for admins.
 */
export function plainPictureError(raw: string | null | undefined): string {
  const e = (raw ?? "").trim();
  // Messages already written for parents (not bought, budgets, limits) are shown as they are.
  if (/bought|for one family|budget|limit|try again tomorrow/i.test(e) && !/HTTP \d{3}/.test(e)) return e.replace(/\.$/, "");
  if (/did not return a picture|safety|blocked|refus|prohibited/i.test(e)) return "the picture service wouldn't make that change. Try saying it another way, or use Redraw from scratch";
  if (/HTTP (408|429|5\d\d)|overloaded|unavailable|timed? ?out|ETIMEDOUT|ECONNRESET|busy/i.test(e)) return "the picture service was busy. Please try again in a minute";
  if (/Stored image is missing/i.test(e)) return "a drawing this picture needs is missing. Open the character's page, make sure a drawing is chosen, then try again";
  if (/worker stopped|restarted|out of memory/i.test(e)) return "we were interrupted while drawing (the site was being updated). Please try again";
  return "something went wrong while drawing. Please try again";
}
