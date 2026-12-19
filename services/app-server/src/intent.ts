import type { Intent, RunMode } from './api-types.ts';

/**
 * Instant commands for the ask bar: plain rules, no model, no network.
 * "run yesterday", "rehearse 14 Dec", "sign in", "what needs me", "stop".
 * Anything else comes back as unknown, so the UI can say plainly what it can do today.
 */

export interface IntentWorkflow {
  id: string;
  name: string;
  /** Today's date in the workflow's own time zone (YYYY-MM-DD), for dates like "14 Dec". */
  today: string;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*';

const RUN_VERB = /\b(run|do|redo|rerun|make|get|pull|fetch|export|download|start|go|rehears\w*|practi[cs]e|try|test|dry[- ]?run)\b/;
const REHEARSE = /\b(rehears\w*|practi[cs]e|try|test|dry[- ]?run)\b/;
const FOR_REAL = /\b(for real|live|really)\b/;

function iso(y: number, m: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

/** "yesterday", "today", "2026-12-14", "14 Dec", "Dec 14th". A month-day later than today means last year. */
export function parseDate(text: string, today: string): string | null {
  const t = text.toLowerCase();
  if (/\byesterday\b/.test(t)) return 'yesterday';
  if (/\btoday\b/.test(t)) return 'today';
  const isoMatch = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(t);
  if (isoMatch) return iso(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
  const dm = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b`).exec(t);
  const md = new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`).exec(t);
  let day: number | undefined;
  let mon: string | undefined;
  if (dm) [day, mon] = [Number(dm[1]), dm[2]];
  else if (md) [mon, day] = [md[1], Number(md[2])];
  if (day === undefined || mon === undefined) return null;
  const m = MONTHS.indexOf(mon.slice(0, 3)) + 1;
  const year = Number(today.slice(0, 4));
  const d = iso(year, m, day);
  if (!d) return null;
  return d > today ? iso(year - 1, m, day) : d;
}

function pickWorkflow(t: string, workflows: IntentWorkflow[]): IntentWorkflow | undefined {
  if (workflows.length <= 1) return workflows[0];
  const words = new Set(t.split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  let best: IntentWorkflow | undefined;
  let bestScore = 0;
  for (const wf of workflows) {
    const score = `${wf.name} ${wf.id}`.toLowerCase().split(/[^a-z0-9]+/).filter((w) => words.has(w)).length;
    if (score > bestScore) [best, bestScore] = [wf, score];
  }
  return best ?? workflows[0];
}

export function parseIntent(text: string, workflows: IntentWorkflow[]): Intent {
  const t = text.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9\s'/-]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return { kind: 'unknown', text };
  if (/^(stop|cancel|halt|abort)\b/.test(t)) return { kind: 'stop' };

  const wf = pickWorkflow(t, workflows);
  if (/\b(sign ?in|log ?in|login)\b/.test(t) && wf) return { kind: 'signin', workflowId: wf.id };

  if (/\b(check (the )?(workspace|setup|everything|laptop)|doctor|health ?check|diagnos\w*)\b/.test(t)) return { kind: 'go', to: 'check' };
  if (/\b(needs? (you|me)|inbox|blocked|stuck|problems?|what went wrong)\b/.test(t)) return { kind: 'go', to: 'needs' };

  const date = wf ? parseDate(t, wf.today) : null;
  if (wf && (date || RUN_VERB.test(t))) {
    const mode: RunMode | null = REHEARSE.test(t) ? 'rehearsal' : FOR_REAL.test(t) ? 'run' : null;
    return { kind: 'run', workflowId: wf.id, date: date ?? 'yesterday', mode };
  }

  if (/\b(history|activity|past runs|runs|receipts?|log)\b/.test(t)) return { kind: 'go', to: 'activity' };
  if (/\b(models?|council|ai|providers?|claude|codex|gemini|opencode|openrouter|ollama)\b/.test(t)) return { kind: 'go', to: 'models' };
  if (/\b(privacy|trust|safety|what leaves|data|permissions?)\b/.test(t)) return { kind: 'go', to: 'trust' };
  if (/\b(workflows?|jobs?)\b/.test(t)) return { kind: 'go', to: 'workflows' };
  return { kind: 'unknown', text };
}
