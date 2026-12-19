import type { Brain, Shot } from './brains.ts';
import { describe, INPUT_VERBS, LineSplitter, parseLine, type Command, type Target } from './commands.ts';
import type { Capture, HelperEvent, PointInfo, UiElement, WindowInfo } from './helper.ts';
import { instantCommands } from './instant.ts';
import { shownElements, turnText, type ShownElement, type StepResult } from './prompt.ts';
import { checkCommand, type Verdict } from './safety.ts';

/** What the loop needs from the Windows helper (a fake in tests). */
export interface HelperLike {
  capture(opts?: { maxEdge?: number; maxTokens?: number; quality?: number }): Promise<Capture>;
  elements(opts?: { hwnd?: number; max?: number; timeoutMs?: number }): Promise<{ elements: UiElement[]; partial: boolean; window: WindowInfo | null }>;
  windows(): Promise<WindowInfo[]>;
  call<T = Record<string, unknown>>(cmd: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  pill(state: 'working' | 'done' | 'error' | 'hidden', text?: string, screen?: number): Promise<unknown>;
  confirm(text: string, timeoutMs?: number): Promise<{ allow: boolean; by: string }>;
  arm(on: boolean): Promise<unknown>;
  on(event: 'event', f: (e: HelperEvent) => void): unknown;
  off(event: 'event', f: (e: HelperEvent) => void): unknown;
}

export type Mode = 'drive' | 'watch' | 'ask';
export type Outcome = 'done' | 'stopped' | 'takeover' | 'failed' | 'asked' | 'limit' | 'shown';
export type StepStatus = 'running' | 'done' | 'skipped' | 'blocked' | 'declined' | 'failed' | 'shown';

export type AgentEvent =
  | { type: 'start'; task: string; mode: Mode; brain: string | null; model: string | null; instant: boolean; at: string }
  | { type: 'look'; turn: number; ms: number; app: string; exe: string; title: string; elements: number }
  | { type: 'thinking'; turn: number }
  | { type: 'thought'; turn: number; ms: number; firstMs?: number }
  | { type: 'step'; id: number; turn: number; text: string; status: StepStatus; note?: string; ms?: number }
  | { type: 'confirm'; text: string }
  | { type: 'confirmed'; allow: boolean; by: string }
  | { type: 'say'; text: string }
  /** It is waiting: you moved the mouse (by "mouse") or are typing to it (by "talk"). */
  | { type: 'pause'; on: boolean; by: string }
  | { type: 'question'; text: string }
  | { type: 'answer'; text: string; by: string }
  /** Something you told it from the box on the screen. */
  | { type: 'heard'; text: string }
  | { type: 'end'; outcome: Outcome; summary: string; turns: number; steps: number; ms: number };

/** A file you attached to show what you want: a picture, or text. */
export interface Example {
  name: string;
  kind: 'image' | 'text';
  /** Pictures: base64 PNG or JPEG. Text: the text itself. */
  data: string;
  mime?: 'image/png' | 'image/jpeg';
}

export interface AgentRequest {
  task: string;
  mode: Mode;
  examples?: Example[];
  /** Read its questions aloud. */
  speak?: boolean;
  maxTurns?: number;
  maxMs?: number;
}

export interface AgentDeps {
  helper: HelperLike;
  /** Null when the task is simple enough to run with no AI ("scroll down"). */
  brain: Brain | null;
  onEvent: (e: AgentEvent) => void;
  signal?: AbortSignal;
  /** Get the app's own window out of the way before looking at the screen. */
  hideApp?: () => Promise<void>;
  /** Bring the app back when you need to read something there. */
  showApp?: () => Promise<void>;
  /** Called once at the end with what the AI used. */
  onUsage?: (u: { ok: boolean; ms: number; turns: number; inputTokens: number; outputTokens: number }) => void;
  /** Longest wait for the screen to stop changing after a step (ms). */
  settleMs?: number;
  /** Notes you type while it works ("use the other window"); read at the start of each step. */
  steering?: string[];
}

export interface AgentResult {
  outcome: Outcome;
  summary: string;
  turns: number;
  steps: number;
  ms: number;
}

class Stop extends Error {}

const WAITS = { afterType: 40 };
/** How long the pointer takes to glide to a target, so you can follow it. */
const GLIDE = 220;
/** Longest wait for an answer, and for you to come back after moving the mouse. */
const ANSWER_MS = 180_000;
const PAUSE_MS = 120_000;

interface TurnState {
  cap: Capture;
  scaleX: number;
  scaleY: number;
  /** Window in front when the screenshot was taken. */
  hwnd: number | null;
  elements: Map<number, ShownElement>;
  partial: boolean;
  results: StepResult[];
  ended: boolean;
  endNote?: string;
  /** Screen point of the last action, to watch for the screen settling there. */
  lastPoint?: { x: number; y: number };
  /** Pauses seen when this look was taken: a newer pause means look again before acting. */
  holds: number;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Stop());
    const t = setTimeout(() => {
      signal.removeEventListener('abort', on);
      resolve();
    }, ms);
    const on = () => {
      clearTimeout(t);
      reject(new Stop());
    };
    signal.addEventListener('abort', on, { once: true });
  });
}

function pillText(cmd: Command, name?: string): string {
  const d = describe(cmd, name);
  switch (cmd.verb) {
    case 'click':
      return d.replace(/^Click/, 'Clicking');
    case 'double':
      return d.replace(/^Double-click/, 'Double-clicking');
    case 'right':
      return d.replace(/^Right-click/, 'Right-clicking');
    case 'type':
      return d.replace(/^Type/, 'Typing');
    case 'key':
      return d.replace(/^Press/, 'Pressing');
    case 'open':
      return d.replace(/^Open/, 'Opening');
    case 'scroll':
      return d.replace(/^Scroll/, 'Scrolling');
    default:
      return d;
  }
}

/**
 * One task: look at the screen, ask the brain, check each command with the safety gate, act,
 * and repeat until the brain says done, you stop it (Esc Esc, Stop, or clicking or typing yourself),
 * or the step limit is reached.
 */
export async function runAgent(req: AgentRequest, deps: AgentDeps): Promise<AgentResult> {
  const { helper, brain, onEvent } = deps;
  const started = Date.now();
  const maxTurns = Math.max(1, Math.min(60, req.maxTurns ?? 30));
  const maxMs = req.maxMs ?? 8 * 60_000;
  const ctl = new AbortController();
  let stopReason = 'stopped' as 'stopped' | 'takeover';
  const onExternal = () => ctl.abort();
  deps.signal?.addEventListener('abort', onExternal, { once: true });
  if (deps.signal?.aborted) ctl.abort();
  const steering = deps.steering ?? [];
  const held = { mouse: false, talk: false, since: 0, count: 0 };
  let answered: ((a: { text: string; by: string }) => void) | null = null;
  const onHelper = (e: HelperEvent) => {
    if (e.event === 'stop') {
      stopReason = 'stopped';
      ctl.abort();
    } else if (e.event === 'takeover' && req.mode === 'drive') {
      stopReason = 'takeover';
      ctl.abort();
    } else if (e.event === 'pause') {
      held.mouse = true;
      held.since = Date.now();
      held.count++;
      onEvent({ type: 'pause', on: true, by: 'mouse' });
    } else if (e.event === 'resume') {
      held.mouse = false;
      onEvent({ type: 'pause', on: held.talk, by: held.talk ? 'talk' : 'mouse' });
    } else if (e.event === 'talk') {
      held.talk = e.open;
      if (e.open) held.count++;
      onEvent({ type: 'pause', on: held.talk || held.mouse, by: held.talk ? 'talk' : 'mouse' });
    } else if (e.event === 'note') {
      const t = String(e.text ?? '')
        .trim()
        .slice(0, 1000);
      if (t) {
        steering.push(t);
        onEvent({ type: 'heard', text: t });
      }
    } else if (e.event === 'answer') {
      answered?.({ text: String(e.text ?? ''), by: String(e.by ?? '') });
    }
  };
  helper.on('event', onHelper);
  const signal = ctl.signal;

  const examples = (req.examples ?? []).slice(0, 6);
  // Examples need an AI to read them, so a task with examples is never an instant one.
  const readOnly = req.mode === 'ask';
  const instant = readOnly || examples.length ? null : instantCommands(req.task);
  const drive = req.mode === 'drive';
  const exampleShots: Shot[] = examples.filter((e) => e.kind === 'image').map((e) => ({ mime: e.mime ?? 'image/png', data: e.data, w: 0, h: 0 }));
  const exampleInfo = examples.map((e) => ({ name: e.name, kind: e.kind, text: e.kind === 'text' ? e.data : undefined }));
  let turns = 0;
  let stepId = 0;
  let screen: number | undefined;
  let tokensIn = 0;
  let tokensOut = 0;
  const history: string[] = [];
  let outcome = 'limit' as Outcome;
  let summary = '';
  let note: string | undefined;
  let strikes = 0;
  let previousObstacle = '';
  const declined = new Map<string, string>();
  let lastQuestion = '';

  onEvent({ type: 'start', task: req.task, mode: req.mode, brain: instant ? null : (brain?.id ?? null), model: instant ? null : (brain?.model ?? null), instant: !!instant, at: new Date().toISOString() });

  const step = (turn: number, text: string, status: StepStatus, extra: { note?: string; ms?: number; id?: number } = {}) => {
    const id = extra.id ?? ++stepId;
    onEvent({ type: 'step', id, turn, text, status, note: extra.note, ms: extra.ms });
    return id;
  };

  /** Wait while you have it paused. Paused too long by the mouse means you took over. */
  const waitHeld = async () => {
    while (held.mouse || held.talk) {
      if (held.mouse && !held.talk && Date.now() - held.since > PAUSE_MS) {
        stopReason = 'takeover';
        ctl.abort();
      }
      await sleep(120, signal);
    }
  };

  /** Ask you on the screen (and in the app) and wait for the answer. Null when none came. */
  const askUser = async (q: string): Promise<string | null> => {
    onEvent({ type: 'question', text: q });
    const before = steering.length;
    const got = new Promise<{ text: string; by: string }>((res) => {
      answered = res;
    });
    await helper.call('question', { text: q, speak: !!req.speak, timeoutMs: ANSWER_MS }).catch(() => {});
    let a: { text: string; by: string } | null = null;
    const until = Date.now() + ANSWER_MS + 5000;
    try {
      while (!a && Date.now() < until) {
        if (steering.length > before) {
          // Answered in the app instead.
          a = { text: steering.splice(before).join(' / '), by: 'app' };
          await helper.call('closeTalk', { by: 'app' }).catch(() => {});
          break;
        }
        a = await Promise.race([got, sleep(150, signal).then(() => null)]);
      }
    } finally {
      answered = null;
    }
    if (!a) await helper.call('closeTalk', { by: 'timeout' }).catch(() => {});
    const text = (a?.text ?? '').trim().slice(0, 1000);
    onEvent({ type: 'answer', text, by: a?.by ?? 'timeout' });
    held.mouse = false;
    return text || null;
  };
  let answeredThisTurn = false;

  /** Screenshot pixels (or #N) to a point on the real screen. */
  const resolveTarget = async (t: Target, st: TurnState): Promise<{ x: number; y: number; name?: string } | { gone: string }> => {
    if (t.kind === 'xy') {
      const grid = instant ? undefined : brain?.grid;
      const px = grid ? (t.x * st.cap.w) / grid : t.x;
      const py = grid ? (t.y * st.cap.h) / grid : t.y;
      const x = Math.round(st.cap.x + Math.max(0, Math.min(st.cap.w - 1, px)) / st.scaleX);
      const y = Math.round(st.cap.y + Math.max(0, Math.min(st.cap.h - 1, py)) / st.scaleY);
      return { x, y };
    }
    const listed = st.elements.get(t.i);
    if (!listed) return { gone: `#${t.i} is not in the list` };
    // Re-check just before acting: the element must still be there, with the same name.
    const now = await helper.call<{ exists: boolean; name?: string; x?: number; y?: number; w?: number; h?: number }>('element', { i: t.i }, 3000);
    if (!now.exists || now.x === undefined || now.w === undefined || now.y === undefined || now.h === undefined) return { gone: `#${t.i} is no longer on screen` };
    if ((now.name ?? '') !== listed.name) return { gone: `#${t.i} changed to “${now.name ?? ''}”` };
    return { x: Math.round(now.x + now.w / 2), y: Math.round(now.y + now.h / 2), name: listed.name };
  };

  const frontChanged = async (st: TurnState): Promise<boolean> => {
    if (st.hwnd === null) return false;
    const f = await helper.call<{ window: WindowInfo | null }>('foreground');
    return (f.window?.hwnd ?? null) !== st.hwnd;
  };

  /** Wait for the screen to stop changing near the last action (bounded). */
  const settleNear = async (at: { x: number; y: number } | null | undefined, maxMs: number) => {
    if (signal.aborted) throw new Stop();
    await helper.call('settle', { ...(at ?? {}), maxMs, quietMs: 110 }, maxMs + 3000).catch(() => {});
    if (signal.aborted) throw new Stop();
  };

  const gate = async (cmd: Command, at: { x: number; y: number } | null, st: TurnState): Promise<{ verdict: Verdict; target?: PointInfo | null }> => {
    let target: PointInfo | null = null;
    let focused: PointInfo | null = null;
    if (at && (cmd.verb === 'click' || cmd.verb === 'double' || cmd.verb === 'right' || cmd.verb === 'drag')) {
      target = await helper.call<PointInfo>('fromPoint', at, 3000).catch(() => null);
    }
    if (cmd.verb === 'type' || cmd.verb === 'key') focused = await helper.call<PointInfo>('focused', {}, 3000).catch(() => null);
    return { verdict: checkCommand(cmd, { target, focused, window: st.cap.window }), target };
  };

  /** Run one command. Returns how it went, for the activity list and the next turn. */
  const runOne = async (cmd: Command, line: string, turn: number, st: TurnState): Promise<void> => {
    const tgt = cmd.verb === 'click' || cmd.verb === 'double' || cmd.verb === 'right' || cmd.verb === 'move' || cmd.verb === 'type' || cmd.verb === 'scroll' ? cmd.target : null;
    const label = describe(cmd, tgt?.kind === 'el' ? st.elements.get(tgt.i)?.name : undefined);
    if (signal.aborted) return;
    if (st.ended) {
      st.results.push({ line, status: 'skipped', note: st.endNote });
      step(turn, label, 'skipped', { note: st.endNote });
      return;
    }
    // Enforce Ask locally, even if a provider streams executable commands.
    if (readOnly && cmd.verb !== 'done' && cmd.verb !== 'say' && cmd.verb !== 'ask') {
      st.results.push({ line, status: 'blocked', note: 'Answer in words only.' });
      return;
    }
    if (cmd.verb === 'say') {
      onEvent({ type: 'say', text: cmd.text });
      st.results.push({ line, status: 'done' });
      return;
    }
    if (cmd.verb === 'ask') {
      const q = cmd.text || 'I need your help to go on.';
      if (q.trim().toLowerCase() === lastQuestion) {
        outcome = 'asked';
        summary = 'Still missing a detail: ' + q;
        st.ended = true;
        return;
      }
      lastQuestion = q.trim().toLowerCase();
      const a = await askUser(q);
      st.ended = true;
      if (a) {
        history.push('Question: ' + q + ' / User answer: ' + a);
        answeredThisTurn = true;
        note = `${note ? `${note}\n` : ''}You asked: “${q}”. The user answered: “${a}”. Go on with that.`;
        st.endNote = 'it asked you, then looks again';
        st.results.push({ line, status: 'done', note: `answer: ${a}` });
        return;
      }
      outcome = 'asked';
      summary = q;
      st.endNote = 'the task ended';
      return;
    }
    if (cmd.verb === 'done') {
      // The prompt asks for done "Could not: …" when the task cannot be done; that is not a success.
      outcome = /^could not\b/i.test(cmd.text) ? 'failed' : 'done';
      summary = cmd.text || 'Done.';
      st.ended = true;
      st.endNote = 'the task ended';
      return;
    }
    // You paused it: wait, then look again rather than act on an old screenshot.
    if (held.mouse || held.talk) await waitHeld();
    if (held.count !== st.holds && cmd.verb !== 'wait') {
      st.ended = true;
      st.endNote = 'you paused it, so it looks again';
      st.results.push({ line, status: 'skipped', note: st.endNote });
      step(turn, label, 'skipped', { note: st.endNote });
      return;
    }
    const t0 = Date.now();
    const id = step(turn, label, 'running');
    const finish = (status: StepStatus, n?: string, endTurn = false) => {
      st.results.push({ line, status: status === 'shown' ? 'done' : (status as StepResult['status']), note: n });
      history.push(`${line} → ${status}${n ? ` (${n})` : ''}`);
      step(turn, label, status, { id, note: n, ms: Date.now() - t0 });
      if (endTurn) {
        st.ended = true;
        st.endNote ??= 'the screen changed, so these waited for a new look';
      }
    };
    try {
      if (cmd.verb === 'wait') {
        await sleep(cmd.ms, signal);
        return finish('done');
      }
      // Something else came to the front since the screenshot: look again before touching anything.
      if (drive && INPUT_VERBS.has(cmd.verb) && (await frontChanged(st))) {
        st.endNote = 'the front window changed';
        return finish('skipped', 'the front window changed; looking again', true);
      }
      let at: { x: number; y: number } | null = null;
      let name: string | undefined;
      if (cmd.verb === 'click' || cmd.verb === 'double' || cmd.verb === 'right' || cmd.verb === 'move' || (cmd.verb === 'type' && cmd.target) || (cmd.verb === 'scroll' && cmd.target)) {
        const tgt = cmd.verb === 'type' || cmd.verb === 'scroll' ? cmd.target! : cmd.target;
        const r = await resolveTarget(tgt, st);
        if ('gone' in r) return finish('skipped', r.gone, true);
        at = { x: r.x, y: r.y };
        name = r.name;
      }
      if (!drive) {
        // Watch: show where it would act, touch nothing.
        if (at) await helper.call('ring', at);
        const d = describe(cmd, name);
        await helper.pill('working', `Would ${d.charAt(0).toLowerCase()}${d.slice(1)}`, screen);
        await sleep(650, signal);
        return finish('shown');
      }
      const g = await gate(cmd, at, st);
      if (g.verdict.kind === 'deny') return finish('blocked', g.verdict.reason, true);
      if (g.verdict.kind === 'confirm') {
        const request = JSON.stringify([st.hwnd, g.verdict.reason]);
        const refused = declined.get(request);
        if (refused) return finish('declined', refused, true);
        onEvent({ type: 'confirm', text: g.verdict.reason });
        const a = await helper.confirm(g.verdict.reason, 20_000);
        onEvent({ type: 'confirmed', allow: a.allow, by: a.by });
        if (signal.aborted) return;
        if (!a.allow) {
          const reason = a.by === 'timeout' ? 'no answer within 20 s' : 'you said no';
          declined.set(request, reason);
          return finish('declined', reason, true);
        }
      }
      const doing = pillText(cmd, name ?? g.target?.name ?? undefined);
      if (signal.aborted) throw new Stop();
      await helper.pill('working', doing, screen);
      switch (cmd.verb) {
        case 'click':
        case 'double':
        case 'right':
          await helper.call('click', { ...at!, button: cmd.verb === 'right' ? 'right' : 'left', count: cmd.verb === 'double' ? 2 : 1, glideMs: GLIDE, label: doing });
          st.lastPoint = at!;
          await settleNear(at, 500);
          return finish('done');
        case 'move':
          await helper.call('move', { ...at!, glideMs: GLIDE, label: doing });
          return finish('done');
        case 'drag': {
          const a = await resolveTarget(cmd.from, st);
          const b = await resolveTarget(cmd.to, st);
          if ('gone' in a || 'gone' in b) return finish('skipped', 'the drag target moved', true);
          await helper.call('drag', { x1: a.x, y1: a.y, x2: b.x, y2: b.y }, 10_000);
          return finish('done', undefined, true);
        }
        case 'scroll': {
          const p = at ?? { x: Math.round(st.cap.x + st.cap.screenW / 2), y: Math.round(st.cap.y + st.cap.screenH / 2) };
          const w = st.cap.window;
          const point = at ?? (w && !w.minimized ? { x: Math.round(w.x + w.w / 2), y: Math.round(w.y + w.h / 2) } : p);
          const dy = cmd.dir === 'down' ? cmd.amount : cmd.dir === 'up' ? -cmd.amount : 0;
          const dx = cmd.dir === 'right' ? cmd.amount : cmd.dir === 'left' ? -cmd.amount : 0;
          await helper.call('scroll', { ...point, dy, dx });
          st.lastPoint = point;
          await settleNear(point, 500);
          return finish('done');
        }
        case 'type':
          if (at) {
            await helper.call('click', { ...at, glideMs: GLIDE, label: doing });
            st.lastPoint = at;
            await settleNear(at, 400);
          }
          await helper.call('type', { text: cmd.text }, 60_000);
          await sleep(WAITS.afterType, signal);
          return finish('done');
        case 'key':
          await helper.call('key', { keys: cmd.keys });
          await settleNear(st.lastPoint, 500);
          return finish('done');
        case 'open': {
          const before = (await helper.call<{ window: WindowInfo | null }>('foreground')).window?.hwnd ?? null;
          const r = await helper.call<{ how: string; name: string }>('open', { target: cmd.target }, 20_000);
          // Wait for the new window to come to the front, then let it paint.
          const until = Date.now() + 6000;
          while (Date.now() < until) {
            await sleep(150, signal);
            const f = await helper.call<{ window: WindowInfo | null }>('foreground');
            if ((f.window?.hwnd ?? null) !== before) break;
          }
          await sleep(450, signal);
          return finish('done', r.name && r.name !== cmd.target ? `opened ${r.name}` : undefined, true);
        }
      }
    } catch (e) {
      if (signal.aborted || e instanceof Stop) return;
      return finish('failed', (e as Error).message.slice(0, 200), true);
    }
  };

  // An explicit one-step app launch needs neither a screenshot nor a wait for the next frame.
  const launchOnly = drive && instant?.length === 1 && instant[0]?.verb === 'open' ? instant[0] : null;

  const newTurnState = async (turn: number): Promise<TurnState> => {
    const t0 = Date.now();
    const cap = await helper.capture();
    screen = cap.screen;
    let elements: ShownElement[] = [];
    let partial = false;
    if (cap.window && !instant) {
      const els = await helper.elements({ hwnd: cap.window.hwnd, max: 160, timeoutMs: 900 }).catch(() => null);
      if (els) {
        elements = shownElements(els.elements, cap);
        partial = els.partial;
      }
    }
    onEvent({ type: 'look', turn, ms: Date.now() - t0, app: cap.window?.process ?? '', exe: cap.window?.exe ?? '', title: cap.window?.title ?? '', elements: elements.length });
    const st: TurnState = {
      cap,
      scaleX: cap.w / cap.screenW,
      scaleY: cap.h / cap.screenH,
      hwnd: cap.window?.hwnd ?? null,
      elements: new Map(elements.map((e) => [e.i, e])),
      partial,
      results: [],
      ended: false,
      holds: held.count,
    };
    return st;
  };

  try {
    if (deps.hideApp) await deps.hideApp();
    if (drive) await helper.arm(true);
    if (launchOnly) {
      const label = describe(launchOnly);
      const verdict = checkCommand(launchOnly);
      const id = step(1, label, 'running');
      turns = 1;
      if (verdict.kind !== 'allow') {
        summary = verdict.reason;
        outcome = 'failed';
        step(1, label, 'blocked', { id, note: summary });
      } else {
        await helper.pill('working', pillText(launchOnly));
        await waitHeld();
        if (signal.aborted) throw new Stop();
        try {
          await helper.call('open', { target: launchOnly.target }, 20_000);
          outcome = 'done';
          summary = label;
          step(1, label, 'done', { id, ms: Date.now() - started });
        } catch (e) {
          outcome = 'failed';
          summary = (e as Error).message;
          step(1, label, 'failed', { id, note: summary });
        }
      }
    } else if (instant) {
      // No AI needed. Coordinates typed by you are screen pixels.
      turns = 1;
      const st = await newTurnState(1);
      st.scaleX = 1;
      st.scaleY = 1;
      st.cap = { ...st.cap, w: st.cap.screenW, h: st.cap.screenH };
      for (const c of instant) await runOne(c, describe(c), 1, st);
      const bad = st.results.find((r) => r.status !== 'done');
      outcome = bad ? (bad.status === 'declined' ? 'stopped' : 'failed') : drive ? 'done' : 'shown';
      summary = bad ? `${bad.line}: ${bad.note ?? bad.status}` : instant.map((c) => describe(c)).join(', ');
    } else {
      await helper.pill('working', 'Reading the screen…');
      if (!brain) throw new Error('No AI is connected. Connect one in Connections.');
      let prevResults: StepResult[] = [];
      let windows: WindowInfo[] = [];
      try {
        windows = await helper.windows();
      } catch {
        windows = [];
      }
      for (let turn = 1; turn <= maxTurns; turn++) {
        if (signal.aborted) throw new Stop();
        if (Date.now() - started > maxMs) {
          outcome = 'limit';
          summary = `Stopped after ${Math.round(maxMs / 60000)} minutes.`;
          break;
        }
        turns = turn;
        answeredThisTurn = false;
        await waitHeld();
        const steer = steering.splice(0);
        if (steer.length) {
          history.push('User instruction: ' + steer.join(' / '));
          note = `${note ? `${note}\n` : ''}The user says: ${steer.join(' / ')}. Follow this from now on.`;
          onEvent({ type: 'say', text: `Got it: ${steer.join(' / ')}` });
        }
        const st = await newTurnState(turn);
        const context = turnText({
          task: req.task,
          turn,
          maxTurns,
          first: turn === 1,
          history: brain.stateful ? undefined : history,
          results: brain.stateful ? prevResults : [],
          shot: {
            w: st.cap.w,
            h: st.cap.h,
            cursorX: Math.round((st.cap.cursorX - st.cap.x) * st.scaleX),
            cursorY: Math.round((st.cap.cursorY - st.cap.y) * st.scaleY),
          },
          window: st.cap.window,
          windows,
          elements: [...st.elements.values()],
          partialElements: st.partial,
          note,
          examples: exampleInfo,
          grid: brain.grid,
        });
        const text = readOnly
          ? 'ASK MODE. Read the visible screen and answer the question. No actions. Use done "your answer" with the full answer. Only use ask for an essential missing detail.\n' + context
          : context;
        note = undefined;
        const shot: Shot = { mime: 'image/jpeg', data: st.cap.image, w: st.cap.w, h: st.cap.h };
        onEvent({ type: 'thinking', turn });
        await helper.pill('working', turn === 1 ? 'Thinking…' : 'Looking again…', screen);

        // Commands run while the reply is still streaming in.
        const splitter = new LineSplitter();
        let chain: Promise<void> = Promise.resolve();
        let count = 0;
        const enqueue = (line: string) => {
          const cmd = parseLine(line);
          if (!cmd) return;
          count++;
          if (count > 6 && cmd.verb !== 'done' && cmd.verb !== 'ask') {
            st.results.push({ line, status: 'skipped', note: 'more than 5 commands in one step' });
            return;
          }
          chain = chain.then(() => runOne(cmd, line.trim(), turn, st));
        };
        // Stateful sessions keep the examples from the first step; the others get them every step.
        const extra = exampleShots.length && (turn === 1 || !brain.stateful) ? exampleShots : undefined;
        const out = await brain.turn(text, shot, (chunk) => splitter.push(chunk).forEach(enqueue), signal, extra);
        splitter.end().forEach(enqueue);
        tokensIn += out.usage?.inputTokens ?? 0;
        tokensOut += out.usage?.outputTokens ?? 0;
        onEvent({ type: 'thought', turn, ms: out.ms, firstMs: out.firstMs });
        await chain;
        if (signal.aborted) throw new Stop();
        if (readOnly && !st.ended) {
          const spoken = st.results.flatMap(r => { const c = parseLine(r.line); return c?.verb === 'say' ? [c.text] : []; });
          if (spoken.length) {
            summary = spoken.join('\n');
            outcome = 'done';
            break;
          }
          if (turn >= 2) {
            outcome = 'failed';
            summary = 'No answer received. Pipdo kept the screen unchanged.';
            break;
          }
          note = 'Answer with done "answer". Do not write any actions.';
          continue;
        }
        if (count === 0) {
          strikes++;
          note = 'Your last reply had no commands. Reply with command lines only, for example: click 120 300';
          if (strikes >= 3) {
            outcome = 'failed';
            summary = `The AI did not answer with commands. It said: “${out.text.trim().slice(0, 160)}”`;
            break;
          }
          continue;
        }
        strikes = 0;
        if (outcome === 'done' || outcome === 'asked' || (outcome === 'failed' && st.ended)) break;
        if (!drive && !answeredThisTurn) {
          outcome = 'shown';
          summary = 'Showed the next steps without touching anything.';
          break;
        }
        // A second identical failure is a real blocker. Avoid a costly retry loop.
        const obstacle = st.results.find(r => r.status === 'blocked' || r.status === 'failed' || r.status === 'declined');
        const key = obstacle && JSON.stringify([st.hwnd, obstacle.line, obstacle.status, obstacle.note]);
        if (obstacle && key === previousObstacle) {
          outcome = 'failed';
          summary = 'Stopped after the same problem twice. ' + (obstacle.note ?? obstacle.status);
          break;
        }
        previousObstacle = key ?? '';
        if (obstacle) note = 'That action was ' + obstacle.status + '. Do not repeat it. Use another safe approach, ask for a missing detail or explain why you cannot finish.';
        prevResults = st.results;
        // Let the screen finish changing before the next look (pages loading, menus opening).
        await settleNear(st.lastPoint, deps.settleMs ?? 1200);
      }
      if (outcome === 'limit' && !summary) summary = `Stopped after ${maxTurns} steps without finishing.`;
    }
  } catch (e) {
    if (signal.aborted || e instanceof Stop) {
      outcome = stopReason;
      summary = stopReason === 'takeover' ? 'You took over, so I stopped.' : 'Stopped by you.';
    } else {
      outcome = 'failed';
      summary = (e as Error).message;
    }
  } finally {
    helper.off('event', onHelper);
    deps.signal?.removeEventListener('abort', onExternal);
    await helper.call('closeTalk', { by: 'ended' }).catch(() => {});
    await helper.arm(false).catch(() => {});
    const ok = outcome === 'done' || outcome === 'shown';
    await helper.pill(ok ? 'done' : outcome === 'asked' ? 'working' : 'error', ok ? summary.slice(0, 90) || 'Done' : outcome === 'asked' ? summary.slice(0, 90) : summary.slice(0, 90), screen).catch(() => {});
    if (outcome === 'asked') setTimeout(() => void helper.pill('hidden').catch(() => {}), 8000).unref?.();
    if ((readOnly || outcome === 'failed' || outcome === 'asked') && deps.showApp) await deps.showApp().catch(() => {});
  }
  const ms = Date.now() - started;
  if (!instant) deps.onUsage?.({ ok: outcome !== 'failed', ms, turns, inputTokens: tokensIn, outputTokens: tokensOut });
  onEvent({ type: 'end', outcome, summary, turns, steps: stepId, ms });
  return { outcome, summary, turns, steps: stepId, ms };
}
