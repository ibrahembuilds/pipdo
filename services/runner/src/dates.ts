/** Today's date (YYYY-MM-DD) in an IANA time zone, e.g. "Asia/Kuala_Lumpur". */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Resolve a date input: "yesterday", "today", or an explicit YYYY-MM-DD.
 * Relative words use the workflow's time zone, not the laptop's, so schedules survive travel.
 */
export function resolveDate(input: string, timeZone: string, now: Date = new Date()): string {
  const v = input.trim().toLowerCase();
  if (v === 'today') return todayIn(timeZone, now);
  if (v === 'yesterday') return addDays(todayIn(timeZone, now), -1);
  if (isIsoDate(v)) return v;
  throw new Error(`Not a date: "${input}". Use yesterday, today or YYYY-MM-DD.`);
}
