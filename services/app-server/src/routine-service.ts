import type { AgentResult } from '../../agent/src/agent.ts';
import { instantCommands } from '../../agent/src/instant.ts';
import { sayStep, whyFresh } from '../../agent/src/saved.ts';
import type { SavedTask } from '../../agent/src/saved.ts';
import type { AgentTaskView, RoutineLast, RoutinesView, RoutineView, SaveView } from './api-types.ts';
import { HttpError } from './http-error.ts';
import { CATCH_UP_MS, dueTime, nextTime, readWhen, ROUTINES_MAX, RoutineStore } from './routines.ts';
import type { Routine } from './routines.ts';
import type { Startup } from './startup.ts';

/** What a finished task left behind that could be done again. Kept in memory only, until you save it as a routine. */
export interface Learned {
  saved: SavedTask | null;
  /** Why there are no steps to repeat. */
  cannot: string | null;
}

export interface RoutineDeps {
  file: string;
  /** Null where Pipdo runs without its own window: nothing starts by itself there. */
  startup: Startup | null;
  /** Something else is running, or the microphone is open. */
  busy(): boolean;
  session(): Promise<{ locked: boolean; idleMs: number }>;
  /** Say on the screen what is about to start. False when you skip it. */
  countdown(text: string, hint: string, ms: number): Promise<boolean>;
  start(r: Routine, scheduled: boolean): Promise<{ v: AgentTaskView; finished: Promise<AgentResult | null> }>;
  changed(): void;
  now?: () => Date;
  countdownMs?: number;
  tickMs?: number;
}

/** Time to skip a routine that is about to start. */
const COUNTDOWN_MS = 10_000;
const TICK_MS = 15_000;
/** It does not grab the mouse while you use it: it waits for a quiet moment, but not forever. */
const QUIET_MS = 4000;
const QUIET_WAIT_MS = 5 * 60_000;
const LEARNED_MAX = 40;
/** "Dealt with up to" can only be this far ahead when the PC's clock was wrong at the time. */
const CLOCK_WAS_WRONG_MS = 24 * 3600_000;

const clock = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const text = (v: unknown, name: string, max: number): string => {
  if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, `Missing ${name}.`);
  if (v.length > max) throw new HttpError(400, `The ${name} is too long.`);
  return v.trim();
};
const when = (raw: unknown) => {
  try {
    return readWhen(raw);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
};
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function createRoutineService(d: RoutineDeps) {
  const store = new RoutineStore(d.file);
  const now = () => d.now?.() ?? new Date();
  const learned = new Map<string, Learned & { routineId?: string }>();
  let runningId: string | null = null;
  /** The routine that is due but has to wait, and why. */
  let waiting: { id: string; why: 'busy' | 'locked' | 'using' } | null = null;
  let ticking = false;
  let closed = false;

  const instant = (r: { mode: string; task: string }) => r.mode === 'drive' && !!instantCommands(r.task);

  function one(r: Routine): RoutineView {
    const next = r.on && r.when ? nextTime(r.when, new Date(Math.max(now().getTime(), Date.parse(r.handledTo)))) : null;
    return {
      id: r.id,
      name: r.name,
      task: r.task,
      mode: r.mode,
      how: r.how,
      noAi: r.how === 'steps' || instant(r),
      steps: r.saved?.steps.map(sayStep) ?? [],
      help: r.help,
      when: r.when,
      on: r.on,
      nextAt: d.startup ? (next?.toISOString() ?? null) : null,
      last: r.last,
      offer: r.offer ? { kind: r.offer.kind, steps: r.offer.saved.steps.map(sayStep) } : null,
      running: runningId === r.id,
      waiting: waiting?.id === r.id ? waiting.why : null,
      createdAt: r.createdAt,
    };
  }

  async function view(): Promise<RoutinesView> {
    return {
      routines: store.list.map(one),
      schedules: !!d.startup,
      startsWithWindows: d.startup ? await d.startup.on().catch(() => false) : null,
      damaged: store.damaged,
    };
  }

  /** What the task card offers for a finished task. */
  function saveView(t: AgentTaskView): SaveView | null {
    if (t.state !== 'done' || (t.mode !== 'drive' && t.mode !== 'background') || t.routine) return null;
    const l = learned.get(t.id);
    const by = l?.routineId ? store.get(l.routineId) : undefined;
    const steps = l?.saved?.steps.map(sayStep) ?? [];
    return {
      steps,
      cannot: steps.length || instant(t) ? null : (l?.cannot ?? null),
      fresh: l?.saved ? whyFresh(t.task, l.saved) : null,
      noAi: instant(t),
      routine: by ? { id: by.id, name: by.name } : null,
    };
  }

  function learn(taskId: string, l: Learned): void {
    learned.set(taskId, l);
    for (const k of learned.keys()) {
      if (learned.size <= LEARNED_MAX) break;
      learned.delete(k);
    }
  }

  function add(b: Record<string, unknown>): RoutineView {
    if (store.list.length >= ROUTINES_MAX) throw new HttpError(400, `You can keep up to ${ROUTINES_MAX} routines. Remove one first.`);
    const from = typeof b.from === 'string' ? learned.get(b.from) : undefined;
    const task = text(b.task, 'task', 2000);
    const saved = from?.saved ?? null;
    const mode = b.mode === 'background' ? 'background' : 'drive';
    if (b.how === 'steps' && !saved) throw new HttpError(400, 'The steps of that task are no longer kept. Run it once more, then save it.');
    if (mode === 'background' && !saved) throw new HttpError(400, 'Pipdo does not know which window this one works in. Run it once in the background, then save it.');
    const r = store.add({ name: oneLine(typeof b.name === 'string' && b.name.trim() ? text(b.name, 'name', 120) : cap(task)).slice(0, 80), task, mode, how: b.how === 'steps' ? 'steps' : 'ai', saved, help: b.help !== false, when: when(b.when), on: true, learn: true }, now());
    if (from) from.routineId = r.id;
    d.changed();
    return one(r);
  }

  const need = (id: string): Routine => {
    const r = store.get(id);
    if (!r) throw new HttpError(404, 'That routine is gone.');
    return r;
  };

  function update(id: string, b: Record<string, unknown>): RoutineView {
    const r = need(id);
    const next: Routine = { ...r };
    if (b.name !== undefined) next.name = oneLine(text(b.name, 'name', 120)).slice(0, 80);
    if (b.task !== undefined) {
      next.task = text(b.task, 'task', 2000);
      if (next.task !== r.task) {
        if (next.mode === 'background') throw new HttpError(400, 'Run the new task once in the background, then save it as its own routine.');
        // The steps belong to the old words.
        next.saved = null;
        next.how = 'ai';
        next.offer = null;
        next.learn = true;
      }
    }
    // Accept or drop the steps from the last run.
    if (typeof b.accept === 'boolean' && next.offer) {
      if (b.accept) {
        next.saved = next.offer.saved;
        next.how = 'steps';
      } else if (next.offer.kind === 'learned') next.learn = false;
      next.offer = null;
    }
    if (b.how === 'steps' || b.how === 'ai') {
      if (b.how === 'steps' && !next.saved) throw new HttpError(400, 'It has no saved steps yet. Run it once with the AI first.');
      next.how = b.how;
    }
    if (typeof b.help === 'boolean') next.help = b.help;
    if (b.when !== undefined) next.when = when(b.when);
    if (typeof b.on === 'boolean') next.on = b.on;
    if (b.seen === true && next.last) next.last = { ...next.last, seen: true };
    // A new time starts from now: switching it on at noon does not run this morning's.
    if (b.when !== undefined || (b.on === true && !r.on)) next.handledTo = now().toISOString();
    Object.assign(r, next);
    store.save();
    d.changed();
    return one(r);
  }

  function remove(id: string): void {
    if (runningId === id) throw new HttpError(409, 'It is running. Stop it first.');
    if (!store.remove(id)) throw new HttpError(404, 'That routine is gone.');
    d.changed();
  }

  const note = (r: Routine, l: Omit<RoutineLast, 'at' | 'ms' | 'used'> & Partial<RoutineLast>) => {
    r.last = { at: now().toISOString(), ms: null, used: 'none', ...l };
    try {
      store.save();
    } catch {
      // A full disk must not leave a routine marked as running. The next change saves it.
    }
    d.changed();
  };

  async function run(id: string, scheduled = false): Promise<{ v: AgentTaskView; finished: Promise<void> }> {
    const r = need(id);
    if (runningId) throw new HttpError(409, 'A routine is already running.');
    const { v, finished } = await d.start(r, scheduled);
    runningId = r.id;
    // Written before it starts, and replaced when it ends: a crash or a closed app leaves a true word behind.
    note(r, { at: v.startedAt, state: 'stopped', summary: 'Pipdo closed before it finished.', scheduled, seen: false });
    return {
      v,
      finished: finished.catch(() => null).then((res) => {
        runningId = null;
        if (!store.get(r.id)) return d.changed();
        const used = v.repeat === 'steps' ? 'steps' : v.repeat === 'helped' ? 'helped' : v.instant ? 'none' : 'ai';
        if (v.state === 'done' && res?.saved) {
          if (used === 'helped') r.offer = { kind: 'changed', saved: res.saved };
          else if (used === 'ai' && r.how === 'ai' && r.learn && !r.saved && !whyFresh(r.task, res.saved)) r.offer = { kind: 'learned', saved: res.saved };
        }
        const state = v.state === 'running' ? 'failed' : v.state;
        // You were there when you pressed Run; a scheduled one tells you what happened while you were away.
        note(r, { at: v.startedAt, state, summary: v.summary, ms: v.ms, used, scheduled, seen: !scheduled || state === 'done' });
      }),
    };
  }

  const wait = (id: string, why: 'busy' | 'locked' | 'using') => {
    if (waiting?.id === id && waiting.why === why) return;
    waiting = { id, why };
    d.changed();
  };

  /** Start what is due. Each time runs once; a time missed by more than a few hours is only reported. */
  async function tick(): Promise<void> {
    if (closed || ticking || !d.startup) return;
    ticking = true;
    try {
      const t = now();
      for (const r of store.list) if (Date.parse(r.handledTo) > t.getTime() + CLOCK_WAS_WRONG_MS) r.handledTo = t.toISOString();
      const due = store.list
        .filter((r) => r.on && r.when)
        .map((r) => ({ r, at: dueTime(r.when!, new Date(r.handledTo), t) }))
        .filter((x): x is { r: Routine; at: Date } => x.at !== null)
        .sort((a, b) => a.at.getTime() - b.at.getTime());
      for (const x of due) {
        if (t.getTime() - x.at.getTime() <= CATCH_UP_MS) continue;
        x.r.handledTo = t.toISOString();
        note(x.r, { at: x.at.toISOString(), state: 'missed', summary: 'Pipdo was closed or the PC was off or locked at that time.', scheduled: true, seen: false });
      }
      const x = due.find((y) => t.getTime() - y.at.getTime() <= CATCH_UP_MS);
      if (!x) {
        if (waiting) {
          waiting = null;
          d.changed();
        }
        return;
      }
      const { r, at } = x;
      if (runningId || d.busy()) return wait(r.id, 'busy');
      const s = await d.session();
      if (s.locked) return wait(r.id, 'locked');
      const late = now().getTime() - at.getTime();
      if (r.mode === 'drive' && s.idleMs < QUIET_MS && late < QUIET_WAIT_MS) return wait(r.id, 'using');
      if (closed || d.busy() || !store.get(r.id)) return;
      waiting = null;
      d.changed();
      const go = await d.countdown(r.name, `Your routine for ${clock(at)}   ·   ${r.mode === 'background' ? 'works in its own window' : 'uses the mouse'}   ·   Esc skips it`, d.countdownMs ?? COUNTDOWN_MS);
      if (closed || !store.get(r.id)) return;
      // Removed, switched off or moved to another time during the countdown.
      if (!r.on || !r.when || dueTime(r.when, new Date(r.handledTo), now())?.getTime() !== at.getTime()) return;
      // Something else started first: it keeps its turn.
      if (d.busy()) return wait(r.id, 'busy');
      r.handledTo = now().toISOString();
      if (!go) return note(r, { state: 'skipped', summary: 'You skipped it.', scheduled: true, seen: true });
      try {
        const { finished } = await run(r.id, true);
        void finished.catch(() => {});
      } catch (e) {
        note(r, { state: 'failed', summary: (e as Error).message, scheduled: true, seen: false });
      }
    } finally {
      ticking = false;
    }
  }

  const timer = d.startup ? setInterval(() => void tick().catch(() => {}), d.tickMs ?? TICK_MS) : null;
  timer?.unref();

  return {
    view,
    saveView,
    learn,
    add,
    update,
    remove,
    run,
    tick,
    get runningId() {
      return runningId;
    },
    async setStartup(on: boolean): Promise<void> {
      if (!d.startup) throw new HttpError(409, 'Open the desktop version to change this.');
      try {
        await d.startup.set(on);
      } catch (e) {
        throw new HttpError(500, (e as Error).message);
      }
      d.changed();
    },
    close(): void {
      closed = true;
      if (timer) clearInterval(timer);
    },
  };
}
export type RoutineService = ReturnType<typeof createRoutineService>;
