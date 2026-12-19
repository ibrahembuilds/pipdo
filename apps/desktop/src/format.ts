import type { RunView } from './api.ts';

const dayFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayYearFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const timeFmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });

/** A report date (YYYY-MM-DD) as "Tue 15 Dec". Report dates are calendar days, so format them in UTC. */
export function reportDay(iso: string, withYear = false): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : (withYear ? dayYearFmt : dayFmt).format(d);
}

export function clock(isoTime: string): string {
  return timeFmt.format(new Date(isoTime));
}

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '';
  if (ms < 100) return '<0.1 s';
  if (ms < 1000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m} min${s ? ` ${s} s` : ''}`;
}

export function elapsed(fromIso: string, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(fromIso)) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function money(currency: string, amount: string | null | undefined): string {
  return amount === null || amount === undefined ? 'N/A' : `${currency} ${amount}`;
}

/** "Today", "Yesterday" or "Earlier", by the local calendar day the run last changed. */
export function dayGroup(isoTime: string, now = new Date()): 'Today' | 'Yesterday' | 'Earlier' {
  const d = new Date(isoTime);
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (d.getTime() >= start) return 'Today';
  if (d.getTime() >= start - 86_400_000) return 'Yesterday';
  return 'Earlier';
}

export const MODE_TEXT = { run: 'Run for real', rehearsal: 'Rehearsal' } as const;

export function stateText(r: Pick<RunView, 'state' | 'mode'>): string {
  switch (r.state) {
    case 'verified':
      return r.mode === 'rehearsal' ? 'Rehearsed' : 'Verified';
    case 'needs_you':
      return 'Needs you';
    case 'running':
      return 'Running';
    case 'cancelled':
      return 'Stopped';
    default:
      return 'Failed';
  }
}

/** Plain words for a parked run's code: what to call the action button. */
export function fixFor(code: string): { label: string; redo?: string[]; signIn?: boolean; explain: string } {
  switch (code) {
    case 'signin_required':
      return { label: 'Sign in, then continue', signIn: true, explain: 'Opens the portal in this workflow’s own browser window. You sign in yourself; the run continues as soon as you are in.' };
    case 'report_invalid':
    case 'total_mismatch':
      return { label: 'Download again and re-check', redo: ['export', 'verify'], explain: 'Downloads the report once more and checks it from the start. Later steps run only if it passes.' };
    case 'display_unverified':
      return { label: 'Show it again', redo: ['display'], explain: 'Opens the summary in Notepad again and reads it back.' };
    case 'portal_unreachable':
      return { label: 'Try again', explain: 'Continues from the last finished step once the portal answers.' };
    case 'target_not_found':
      return { label: 'Try again', explain: 'The portal page may have changed. Try once more; if it fails again, the workflow needs a new revision.' };
    default:
      return { label: 'Continue', explain: 'Continues from the last finished step. Finished steps are not repeated.' };
  }
}
