import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { SavedTask } from '../../agent/src/saved.ts';
import { readSaved } from '../../agent/src/saved.ts';
import type { AgentState, RoutineLast, RoutineWhen } from './api-types.ts';

/** A task you saved: run it with one click, or at a time you choose. Kept on this PC only. */
export interface Routine {
  id: string;
  name: string;
  task: string;
  mode: 'drive' | 'background';
  /** steps: do the saved steps with no AI. ai: the AI looks at the screen each time. */
  how: 'steps' | 'ai';
  saved: SavedTask | null;
  /** When a saved step no longer fits, let the AI finish. */
  help: boolean;
  when: RoutineWhen | null;
  on: boolean;
  /** Every scheduled time up to here was dealt with, so none runs twice. */
  handledTo: string;
  last: RoutineLast | null;
  /** Steps learned from the last run that you have not accepted yet. */
  offer: { kind: 'learned' | 'changed'; saved: SavedTask } | null;
  /** Offer the steps after a run with the AI. Off once you said no. */
  learn: boolean;
  createdAt: string;
}

export const ROUTINES_MAX = 50;
/** A time missed by more than this is skipped: a morning job should not start at night. */
export const CATCH_UP_MS = 6 * 3600_000;

/** 0 is Sunday, as in Date. */
export function readWhen(raw: unknown): RoutineWhen | null {
  if (raw === null || raw === undefined) return null;
  const w = raw as { days?: unknown; at?: unknown };
  const at = typeof w.at === 'string' ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(w.at) : null;
  if (!at) throw new Error('Choose a time.');
  const days = Array.isArray(w.days) ? [...new Set(w.days)].filter((d): d is number => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6).sort((a, b) => a - b) : [];
  if (!days.length) throw new Error('Choose at least one day.');
  return { days, at: at[0] };
}

/** This schedule's time on the day `offset` days from `day`, on the PC's own clock. */
function timeOn(when: RoutineWhen, day: Date, offset: number): Date | null {
  const [h, m] = when.at.split(':').map(Number) as [number, number];
  // Built from the calendar date, so 09:00 stays 09:00 when the clocks change.
  const d = new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset, h, m, 0, 0);
  const wanted = new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset).getDay();
  return when.days.includes(wanted) ? d : null;
}

/** The next time after `from`. */
export function nextTime(when: RoutineWhen, from: Date): Date | null {
  for (let i = 0; i <= 8; i++) {
    const d = timeOn(when, from, i);
    if (d && d > from) return d;
  }
  return null;
}

/** The latest time that has come since `handledTo`. Several missed days count once. */
export function dueTime(when: RoutineWhen, handledTo: Date, now: Date): Date | null {
  for (let i = 0; i >= -8; i--) {
    const d = timeOn(when, now, i);
    if (d && d <= now) return d > handledTo ? d : null;
  }
  return null;
}

const STATES: ReadonlySet<string> = new Set<AgentState | 'missed' | 'skipped'>(['done', 'stopped', 'takeover', 'failed', 'asked', 'limit', 'shown', 'mouse', 'missed', 'skipped']);
const isDate = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v));

function readRoutine(raw: unknown): Routine | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.name !== 'string' || typeof r.task !== 'string' || !r.task.trim() || !isDate(r.handledTo) || !isDate(r.createdAt)) return null;
  let when: RoutineWhen | null = null;
  try {
    when = readWhen(r.when);
  } catch {
    /* keep the routine, drop the broken time */
  }
  const saved = readSaved(r.saved);
  const offer = r.offer as { kind?: unknown; saved?: unknown } | null | undefined;
  const offered = offer ? readSaved(offer.saved) : null;
  const l = r.last as RoutineLast | null | undefined;
  return {
    id: r.id,
    name: r.name.slice(0, 120),
    task: r.task.slice(0, 2000),
    mode: r.mode === 'background' ? 'background' : 'drive',
    how: r.how === 'steps' && saved ? 'steps' : 'ai',
    saved,
    help: r.help !== false,
    when,
    on: r.on !== false,
    handledTo: r.handledTo,
    last: l && isDate(l.at) && STATES.has(l.state) ? { at: l.at, state: l.state, summary: typeof l.summary === 'string' ? l.summary.slice(0, 600) : null, ms: typeof l.ms === 'number' ? l.ms : null, used: l.used === 'steps' || l.used === 'helped' || l.used === 'none' ? l.used : 'ai', scheduled: l.scheduled === true, seen: l.seen === true } : null,
    offer: offered ? { kind: offer?.kind === 'changed' ? 'changed' : 'learned', saved: offered } : null,
    learn: r.learn !== false,
    createdAt: r.createdAt,
  };
}

export class RoutineStore {
  private file: string;
  list: Routine[] = [];
  /** The file is there but cannot be read: it is set aside, never written over. */
  readonly damaged: string | null = null;

  constructor(file: string) {
    this.file = file;
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      return; // none yet
    }
    try {
      const data: unknown = JSON.parse(text);
      if (!Array.isArray(data)) throw new Error('not a list');
      this.list = data.map(readRoutine).filter((r): r is Routine => r !== null);
    } catch {
      const aside = `${file}.damaged-${Date.now()}`;
      try {
        renameSync(file, aside);
      } catch {
        /* the next save replaces it */
      }
      this.damaged = aside;
    }
  }

  get(id: string): Routine | undefined {
    return this.list.find((r) => r.id === id);
  }

  add(r: Omit<Routine, 'id' | 'createdAt' | 'handledTo' | 'last' | 'offer'>, now: Date): Routine {
    const x: Routine = { ...r, id: randomUUID(), createdAt: now.toISOString(), handledTo: now.toISOString(), last: null, offer: null };
    const before = this.list;
    this.list = [x, ...before];
    try {
      this.save();
    } catch (e) {
      this.list = before;
      throw e;
    }
    return x;
  }

  remove(id: string): boolean {
    const n = this.list.length;
    this.list = this.list.filter((r) => r.id !== id);
    if (this.list.length === n) return false;
    this.save();
    return true;
  }

  save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.list, null, 1));
    renameSync(`${this.file}.tmp`, this.file);
  }
}
