/** The business days (Monday to Friday) after today until a calendar date ("2026-12-28"), that date included. */
export function businessDaysUntil(day: string | undefined, now = new Date()): number | undefined {
  const end = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(end)) return undefined;
  let n = 0;
  for (let d = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`) + 86400_000; d <= end; d += 86400_000) if (new Date(d).getUTCDay() % 6) n++;
  return n || undefined;
}
