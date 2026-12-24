import type { Brain, Shot } from './brains.ts';
import { describe, INPUT_VERBS, LineSplitter, parseLine, type Command, type Target } from './commands.ts';
import type { Capture, HelperEvent, PointInfo, UiElement, WindowInfo } from './helper.ts';
import { instantCommands } from './instant.ts';
import { elementAt, LIVE_NOTE, shownElements, turnText, type ShownElement, type StepResult } from './prompt.ts';
import { checkCommand, type Verdict } from './safety.ts';
import { commandFor, findTarget, needsTarget, rightPlace, SAVED_MAX, sameTitle, sayStep, stepFor, whyNotFound, windowFor, withField, wrongField, type SavedStep, type SavedTask } from './saved.ts';

/** What the loop needs from the Windows helper (a fake in tests). */
export interface HelperLike {
  capture(opts?: { maxEdge?: number; maxTokens?: number; quality?: number; hwnd?: number }): Promise<Capture>;
  elements(opts?: { hwnd?: number; max?: number; timeoutMs?: number }): Promise<{ elements: UiElement[]; partial: boolean; window: WindowInfo | null }>;
  windows(): Promise<WindowInfo[]>;
  call<T = Record<string, unknown>>(cmd: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  pill(state: 'working' | 'done' | 'error' | 'hidden', text?: string, screen?: number): Promise<unknown>;
  confirm(text: string, timeoutMs?: number): Promise<{ allow: boolean; by: string }>;
  /** together: when you use the mouse or keyboard it waits for you, instead of ending the task. */
  arm(on: boolean, together?: boolean): Promise<unknown>;
  on(event: 'event', f: (e: HelperEvent) => void): unknown;
  off(event: 'event', f: (e: HelperEvent) => void): unknown;
}

/** drive: with the mouse. background: inside one window, your pointer stays put. watch: show me. ask: answer only. */
export type Mode = 'drive' | 'background' | 'watch' | 'ask';
/** mouse: a background task reached a step that only works with the mouse. */
export type Outcome = 'done' | 'stopped' | 'takeover' | 'failed' | 'asked' | 'limit' | 'shown' | 'mouse';
export type StepStatus = 'running' | 'done' | 'skipped' | 'blocked' | 'declined' | 'failed' | 'shown';

export type AgentEvent =
  | { type: 'start'; task: string; mode: Mode; brain: string | null; model: string | null; instant: boolean; at: string }
  /** The saved steps no longer fit the screen, so an AI takes it from here. */
  | { type: 'handover'; why: string; brain: string; model: string }
  | { type: 'look'; turn: number; ms: number; app: string; exe: string; title: string; elements: number }
  | { type: 'thinking'; turn: number }
  | { type: 'thought'; turn: number; ms: number; firstMs?: number }
  | { type: 'step'; id: number; turn: number; text: string; status: StepStatus; note?: string; ms?: number }
  | { type: 'confirm'; text: string }
  | { type: 'confirmed'; allow: boolean; by: string }
  | { type: 'say'; text: string }
  /** It is waiting: you moved the mouse (by "mouse"), are typing to it (by "talk") or pressed Pause (by "you"). */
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
  /** Background: the window to work in. Default: the top window that is not the app's own. */
  hwnd?: number;
  /** Do these saved steps instead of asking an AI. */
  saved?: SavedTask;
  /** You are talking with it while it works, and may use the mouse too. */
  live?: boolean;
}

/** Pause and Continue from the app: the agent finishes the step it is on, then waits. */
export interface AgentControl {
  paused: boolean;
}

export interface AgentDeps {
  helper: HelperLike;
  /** Null when the task is simple enough to run with no AI ("scroll down"). */
  brain: Brain | null;
  onEvent: (e: AgentEvent) => void;
  signal?: AbortSignal;
  /** Who aborted the signal, when it was not you (the AI app that asked for the task). */
  stoppedBy?: () => string | undefined;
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
  control?: AgentControl;
  /** The app's own windows, never a background target. */
  ownWindow?: (w: WindowInfo) => boolean;
  /** Saved steps: the AI that finishes the task when a step no longer fits. Null when you want it to stop instead. */
  takeOver?: () => Brain | null;
  /** Saved steps: longest wait for a control or window to show up (ms). */
  findMs?: number;
}

export interface AgentResult {
  outcome: Outcome;
  summary: string;
  turns: number;
  steps: number;
  ms: number;
  /** What it did, ready to be done again without an AI. */
  saved: SavedTask | null;
  /** Why it cannot be done again without an AI. */
  cannotRepeat: string | null;
}

class Stop extends Error {}

const WAITS = { afterType: 40 };
/** How long the pointer takes to glide to a target, so you can follow it. */
const GLIDE = 220;
/** Longest wait for an answer, and for you to come back after moving the mouse. */
const ANSWER_MS = 180_000;
const PAUSE_MS = 120_000;
/** Saved steps: how long a page or window gets to show the next control. */
const FIND_MS = 8000;

interface TurnState {
  cap: Capture;
  scaleX: number;
  scaleY: number;
  /** Window in front when the screenshot was taken. */
  hwnd: number | null;
  /** The window as it was just before the current step; its title may have changed since the look. */
  front: WindowInfo | null;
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
  const { helper, onEvent } = deps;
  let brain = deps.brain;
  const started = Date.now();
  const maxTurns = Math.max(1, Math.min(60, req.maxTurns ?? 30));
  const maxMs = req.maxMs ?? 8 * 60_000;
  const ctl = new AbortController();
  let stopReason = 'stopped' as 'stopped' | 'takeover';
  const onExternal = () => ctl.abort();
  deps.signal?.addEventListener('abort', onExternal, { once: true });
  if (deps.signal?.aborted) ctl.abort();
  const steering = deps.steering ?? [];
  const held = { mouse: false, talk: false, user: false, since: 0, count: 0 };
  const bg = req.mode === 'background';
  let answered: ((a: { text: string; by: string }) => void) | null = null;
  const onHelper = (e: HelperEvent) => {
    if (e.event === 'stop') {
      stopReason = 'stopped';
      ctl.abort();
    } else if (e.event === 'takeover' && req.mode === 'drive') {
      stopReason = 'takeover';
      ctl.abort();
    } else if (e.event === 'pause') {
      // Pause pressed in the app, or by the AI app that asked for this task: no takeover timer.
      const you = e.by === 'app' || e.by === 'mcp' || e.by === 'voice';
      if (you) held.user = true;
      else {
        held.mouse = true;
        youActed = true;
      }
      held.since = Date.now();
      held.count++;
      onEvent({ type: 'pause', on: true, by: you ? 'you' : 'mouse' });
    } else if (e.event === 'resume') {
      held.mouse = false;
      held.user = false;
      if (deps.control) deps.control.paused = false;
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
  const instant = readOnly || examples.length || req.saved ? null : instantCommands(req.task);
  /** It acts: with the mouse, or inside one window in the background. */
  const drive = req.mode === 'drive' || bg;
  let target: number | null = req.hwnd ?? null;
  let mouseNeeds = 0;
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
  /** Steps that worked, so the task can be done again without an AI. */
  const kept: SavedStep[] = [];
  let cannotRepeat: string | null = null;
  /** The last step was skipped and nothing was done after it, so the kept steps are not the whole task. */
  let undone = false;
  /** The last look, unless something was done since. */
  let lastLook: TurnState | null = null;
  let usedAi = false;
  /** Live: you used the mouse or keyboard since the last look. */
  let youActed = false;

  onEvent({ type: 'start', task: req.task, mode: req.mode, brain: instant ? null : (brain?.id ?? null), model: instant ? null : (brain?.model ?? null), instant: !!instant, at: new Date().toISOString() });

  const step = (turn: number, text: string, status: StepStatus, extra: { note?: string; ms?: number; id?: number } = {}) => {
    const id = extra.id ?? ++stepId;
    onEvent({ type: 'step', id, turn, text, status, note: extra.note, ms: extra.ms });
    return id;
  };

  /** Wait while you have it paused. Paused too long by the mouse means you took over. */
  const waitHeld = async () => {
    while (held.mouse || held.talk || held.user || deps.control?.paused) {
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
    st.front = f.window ?? null;
    return (f.window?.hwnd ?? null) !== st.hwnd;
  };

  /** Note down a step in a form that can be done again: which app, which control, what was typed. */
  const keepStep = async (cmd: Command, at: { x: number; y: number } | null, under: PointInfo | null | undefined, st: TurnState): Promise<SavedStep | { cannot: string } | null> => {
    if (instant || !drive) return null;
    if (bg) st.front = (await helper.windows().catch(() => [] as WindowInfo[])).find((w) => w.hwnd === st.hwnd) ?? st.cap.window;
    const tgt = 'target' in cmd && typeof cmd.target === 'object' ? cmd.target : null;
    let e: ShownElement | null = null;
    if (tgt?.kind === 'el') e = st.elements.get(tgt.i) ?? null;
    else if (tgt && at) {
      e = elementAt(st.elements.values(), at);
      // A spot inside a large area, or on something smaller than the listed control, is not the control itself.
      const itself = !!e && e.role !== 'document' && !(e.role === 'edit' && e.box.h > 80) && (!under || under.unknown || under.name === e.name || (!under.name && (under.context ?? '') === e.name));
      if (!itself) e = null;
    }
    const w = st.front ?? st.cap.window;
    return stepFor(cmd, { app: w?.process ?? '', title: w?.title ?? '' }, e, st.elements.values());
  };

  /** Wait for the screen to stop changing near the last action (bounded). */
  const settleNear = async (at: { x: number; y: number } | null | undefined, maxMs: number) => {
    if (signal.aborted) throw new Stop();
    await helper.call('settle', { ...(at ?? {}), maxMs, quietMs: 110 }, maxMs + 3000).catch(() => {});
    if (signal.aborted) throw new Stop();
  };

  const pointInfo = (e: ShownElement): PointInfo => ({ role: e.role, name: e.name, password: e.password, disabled: e.disabled });
  /** What Windows says is at a point on the screen; when it does not answer, what the last look listed there. */
  const whatIsAt = async (p: { x: number; y: number }, st: TurnState): Promise<PointInfo> => {
    const seen = await helper.call<PointInfo>('fromPoint', p, 3000).catch(() => null);
    if (seen && !seen.unknown) return seen;
    const e = elementAt(st.elements.values(), p);
    return e ? pointInfo(e) : { unknown: true };
  };

  const gate = async (cmd: Command, at: { x: number; y: number } | null, st: TurnState, drop: { x: number; y: number } | null = null): Promise<{ verdict: Verdict; target?: PointInfo | null; focused?: PointInfo | null }> => {
    let target: PointInfo | null = null;
    let focused: PointInfo | null = null;
    // Typing into a listed field: check that field. The one with focus now is not where the text goes.
    const into = cmd.verb === 'type' && cmd.target?.kind === 'el' ? st.elements.get(cmd.target.i) : undefined;
    if (bg) {
      // The window may be behind others, so read the control from the list, not from the screen.
      const t = cmd.verb === 'click' || cmd.verb === 'double' || cmd.verb === 'right' || cmd.verb === 'type' ? cmd.target : null;
      const el = t?.kind === 'el' ? st.elements.get(t.i) : at ? elementAt(st.elements.values(), at) : null;
      if (el) target = pointInfo(el);
      else if (at && cmd.verb !== 'type') target = { unknown: true };
      if (cmd.verb === 'type' && el) focused = target;
      else if (cmd.verb === 'type' || cmd.verb === 'key') focused = await helper.call<PointInfo>('focusedIn', { hwnd: st.hwnd }, 3000).catch(() => null);
      return { verdict: checkCommand(cmd, { target, focused, window: st.cap.window }), target, focused };
    }
    if (at && (cmd.verb === 'click' || cmd.verb === 'double' || cmd.verb === 'right' || cmd.verb === 'drag')) target = await whatIsAt(at, st);
    if (into) focused = pointInfo(into);
    else if (cmd.verb === 'type' || cmd.verb === 'key') focused = await helper.call<PointInfo>('focused', {}, 3000).catch(() => null);
    return { verdict: checkCommand(cmd, { target, focused, drop: drop ? await whatIsAt(drop, st) : null, window: st.cap.window }), target, focused };
  };

  /** Run one command. Returns how it went, for the activity list and the next turn. again: the saved step it repeats. */
  const runOne = async (cmd: Command, line: string, turn: number, st: TurnState, again?: SavedStep): Promise<void> => {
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
      cannotRepeat ??= 'it asked you something on the way';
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
      // Paused: the task stays open until you continue, and a note you added meanwhile comes first.
      if (held.mouse || held.talk || held.user || deps.control?.paused) await waitHeld();
      if (steering.length) {
        st.ended = true;
        st.endNote = 'you added something, so it goes on';
        answeredThisTurn = true;
        st.results.push({ line, status: 'skipped', note: st.endNote });
        return;
      }
      // The prompt asks for done "Could not: …" when the task cannot be done; that is not a success.
      outcome = /^could not\b/i.test(cmd.text) ? (bg && /needs the mouse/i.test(cmd.text) ? 'mouse' : 'failed') : 'done';
      summary = cmd.text || (req.live ? '' : 'Done.');
      st.ended = true;
      st.endNote = 'the task ended';
      return;
    }
    // You said something new: the rest of this step was chosen without it, so it looks again first.
    if (steering.length) {
      st.ended = true;
      st.endNote = 'you said something, so it looks again';
      st.results.push({ line, status: 'skipped', note: st.endNote });
      step(turn, label, 'skipped', { note: st.endNote });
      return;
    }
    // You paused it: wait, then look again rather than act on an old screenshot.
    if (held.mouse || held.talk || held.user || deps.control?.paused) await waitHeld();
    if (held.count !== st.holds && cmd.verb !== 'wait') {
      st.ended = true;
      st.endNote = 'you paused it, so it looks again';
      st.results.push({ line, status: 'skipped', note: st.endNote });
      step(turn, label, 'skipped', { note: st.endNote });
      return;
    }
    const t0 = Date.now();
    const id = step(turn, label, 'running');
    let keep: SavedStep | { cannot: string } | null = null;
    const finish = (status: StepStatus, n?: string, endTurn = false) => {
      if (status === 'done') {
        lastLook = null;
        if (keep && 'cannot' in keep) cannotRepeat ??= keep.cannot;
        else if (keep) kept.push(keep);
        undone = false;
      } else if (status === 'skipped') undone = true;
      else if (status === 'failed') cannotRepeat ??= 'one of its steps did not work the first time';
      else if (status === 'declined') cannotRepeat ??= 'one of its steps was not allowed';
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
        keep = await keepStep(cmd, null, null, st);
        const until = Date.now() + cmd.ms;
        while (!steering.length && Date.now() < until) await sleep(Math.min(200, Math.max(1, until - Date.now())), signal);
        return finish('done');
      }
      // Something else came to the front since the screenshot: look again before touching anything.
      if (drive && !bg && INPUT_VERBS.has(cmd.verb) && (await frontChanged(st))) {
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
      let drop: { x: number; y: number } | null = null;
      if (cmd.verb === 'drag') {
        const a = await resolveTarget(cmd.from, st);
        const b = await resolveTarget(cmd.to, st);
        if ('gone' in a || 'gone' in b) return finish('skipped', 'the drag target moved', true);
        at = { x: a.x, y: a.y };
        drop = { x: b.x, y: b.y };
      }
      if (!drive) {
        // Watch: show where it would act, touch nothing.
        if (at) await helper.call('ring', at);
        const d = describe(cmd, name);
        await helper.pill('working', `Would ${d.charAt(0).toLowerCase()}${d.slice(1)}`, screen);
        await sleep(650, signal);
        return finish('shown');
      }
      const g = await gate(cmd, at, st, drop);
      // Repeating: text and Enter go where the keyboard is, so that has to be the same place as before.
      const off = again && !at ? wrongField(again, g.focused) : null;
      if (off) return finish('skipped', off, true);
      if (g.verdict.kind === 'deny') return finish('blocked', g.verdict.reason, true);
      if (g.verdict.kind === 'confirm') {
        const request = JSON.stringify([st.hwnd, g.verdict.reason]);
        const refused = declined.get(request);
        if (refused) return finish('declined', refused, true);
        onEvent({ type: 'confirm', text: g.verdict.reason });
        const a = await helper.confirm(g.verdict.reason, 20_000);
        onEvent({ type: 'confirmed', allow: a.allow, by: a.by });
        if (signal.aborted) return;
        // You said something else instead of deciding: it looks again with that in mind, and may ask once more.
        if (!a.allow && a.by === 'changed') return finish('skipped', 'you said something, so it looks again', true);
        if (!a.allow) {
          const reason = a.by === 'timeout' ? 'no answer within 20 s' : 'you said no';
          declined.set(request, reason);
          return finish('declined', reason, true);
        }
      }
      const doing = pillText(cmd, name ?? g.target?.name ?? undefined);
      keep = await keepStep(cmd, at, g.target, st);
      if (keep && 'do' in keep && !at) keep = withField(keep, g.focused);
      if (signal.aborted) throw new Stop();
      await helper.pill('working', doing, screen);
      if (bg) return await runBackground(cmd, at, st, finish);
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
          await helper.call('drag', { x1: at!.x, y1: at!.y, x2: drop!.x, y2: drop!.y }, 10_000);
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
            // The click may have landed somewhere else, or the page may have moved the focus on.
            const now = await helper.call<PointInfo>('focused', {}, 3000).catch(() => null);
            const check = checkCommand(cmd, { focused: now, window: st.cap.window });
            if (check.kind === 'deny') return finish('blocked', check.reason, true);
            const wrong = again ? wrongField(again, now) : null;
            if (wrong) return finish('skipped', wrong, true);
            if (keep && 'do' in keep) keep = withField(keep, now);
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

  /** One step inside the target window: its controls' own actions, or messages; never the pointer. */
  const runBackground = async (cmd: Command, at: { x: number; y: number } | null, st: TurnState, finish: (status: StepStatus, n?: string, endTurn?: boolean) => void): Promise<void> => {
    /** did: the control took it. (`ok` only says that the helper answered.) */
    type Did = { did: boolean; how?: string; why?: string };
    const hwnd = st.hwnd;
    const needsMouse = (why: string) => {
      mouseNeeds++;
      if (mouseNeeds >= 2 || instant) {
        outcome = 'mouse';
        summary = `This needs the mouse: ${why}. Choose Continue with the mouse to finish it.`;
        st.ended = true;
        st.endNote = 'it needs the mouse';
      } else note = `${note ? `${note}\n` : ''}That step needs the mouse (${why}). Try a #N element, a single key, or reply done "Could not: needs the mouse".`;
      finish('blocked', `needs the mouse: ${why}`, true);
    };
    const pause = () => sleep(260, signal);
    const el = (t: Target | null | undefined) => (t?.kind === 'el' ? t.i : null);
    if (hwnd === null) return needsMouse('there is no window to work in');
    switch (cmd.verb) {
      case 'click':
      case 'double':
      case 'right': {
        const i = el(cmd.target);
        let r: Did = { did: false, why: 'no control there' };
        if (i !== null && cmd.verb !== 'right') r = await helper.call<Did>('act', { i, action: cmd.verb, hwnd }, 6000);
        if (!r.did && at) r = await helper.call<Did>('postClick', { hwnd, ...at, button: cmd.verb === 'right' ? 'right' : 'left', count: cmd.verb === 'double' ? 2 : 1 });
        // A browser ignores clicks sent to it, but its fields can still be filled in.
        if (!r.did && i !== null && cmd.verb !== 'right') r = await helper.call<Did>('act', { i, action: 'field', hwnd }, 6000);
        if (!r.did) return needsMouse(r.why ?? 'this control');
        await pause();
        return finish('done', undefined, r.how === 'message');
      }
      case 'type': {
        const i = el(cmd.target);
        let r: Did = { did: false };
        if (i !== null) r = await helper.call<Did>('act', { i, action: 'set', text: cmd.text, hwnd }, 6000);
        if (!r.did && (i === null || st.elements.get(i)?.focus)) r = await helper.call<Did>('postText', { hwnd, text: cmd.text }, 60_000);
        if (!r.did) return needsMouse(r.why ?? 'this field');
        await pause();
        return finish('done');
      }
      case 'key': {
        const r = await helper.call<Did>('postKeys', { hwnd, keys: cmd.keys });
        if (!r.did) return needsMouse(r.why ?? 'that key');
        await pause();
        return finish('done', undefined, true);
      }
      case 'scroll': {
        const dy = cmd.dir === 'down' ? cmd.amount : cmd.dir === 'up' ? -cmd.amount : 0;
        const dx = cmd.dir === 'right' ? cmd.amount : cmd.dir === 'left' ? -cmd.amount : 0;
        const i = el(cmd.target);
        const r = i !== null ? await helper.call<Did>('act', { i, action: 'scroll', dy, dx, hwnd }, 6000) : await helper.call<Did>('scrollWindow', { hwnd, dy, dx }, 6000);
        if (!r.did) return needsMouse(r.why ?? 'scrolling here');
        await pause();
        return finish('done');
      }
      case 'open': {
        // Opening an app always shows it; Pipdo then works in that window.
        const before = (await helper.call<{ window: WindowInfo | null }>('foreground')).window?.hwnd ?? null;
        const r = await helper.call<{ how: string; name: string }>('open', { target: cmd.target }, 20_000);
        const until = Date.now() + 6000;
        while (Date.now() < until) {
          await sleep(150, signal);
          const f = (await helper.call<{ window: WindowInfo | null }>('foreground')).window;
          if (f && f.hwnd !== before && !deps.ownWindow?.(f)) {
            target = f.hwnd;
            break;
          }
        }
        await sleep(450, signal);
        return finish('done', r.name && r.name !== cmd.target ? `opened ${r.name}` : undefined, true);
      }
      default:
        return needsMouse(cmd.verb === 'drag' ? 'dragging' : 'moving the pointer');
    }
  };

  /** The window a background task works in: the one asked for, else the top one that is not ours. */
  const pickTarget = async (): Promise<number> => {
    const list = await helper.windows().catch(() => [] as WindowInfo[]);
    if (target !== null && list.some((w) => w.hwnd === target)) return target;
    const w = list.find((x) => !x.minimized && !deps.ownWindow?.(x));
    if (!w) throw new Error('There is no open window to work in. Open the app first, or choose With the mouse.');
    target = w.hwnd;
    return target;
  };

  // An explicit one-step app launch needs neither a screenshot nor a wait for the next frame.
  const launchOnly = drive && instant?.length === 1 && instant[0]?.verb === 'open' ? instant[0] : null;

  const newTurnState = async (turn: number): Promise<TurnState> => {
    const t0 = Date.now();
    const cap = bg ? await helper.capture({ hwnd: await pickTarget() }) : await helper.capture();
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
      front: cap.window,
      elements: new Map(elements.map((e) => [e.i, e])),
      partial,
      results: [],
      ended: false,
      holds: held.count,
    };
    lastLook = st;
    return st;
  };

  /**
   * Do saved steps with no AI. Before each one the window and the control are looked up again, and the
   * safety gate runs as always. Null when all of them worked; otherwise what no longer fits.
   */
  const repeat = async (saved: SavedTask): Promise<string | null> => {
    const findMs = deps.findMs ?? FIND_MS;
    // The first step that touches a window checks its title too: another file in the same app is not the same task.
    let first = true;
    for (const [k, s] of saved.steps.entries()) {
      const free = s.do === 'open' || s.do === 'wait';
      const t = needsTarget(s);
      const until = Date.now() + findMs;
      let raised = false;
      let tries = 0;
      turns = k + 1;
      for (;;) {
        await waitHeld();
        if (signal.aborted) throw new Stop();
        if (steering.length) return 'you added something';
        const st = await newTurnState(k + 1);
        let e: ShownElement | null = null;
        let missing: string | null = null;
        if (!free && !rightPlace(s, first, st.cap.window)) {
          missing = `${st.cap.window ? `“${st.cap.window.title.slice(0, 60)}” is in front` : 'no window is in front'}, not “${s.title.slice(0, 60)}”`;
          const w = raised ? null : windowFor(s, (await helper.windows().catch(() => [] as WindowInfo[])).filter((x) => !deps.ownWindow?.(x)));
          if (w && w.hwnd !== st.hwnd) {
            raised = true;
            if (bg) target = w.hwnd;
            else {
              if (w.minimized) await helper.call('restore', { hwnd: w.hwnd }).catch(() => {});
              await helper.call('activate', { hwnd: w.hwnd }).catch(() => {});
              await sleep(250, signal);
            }
            continue;
          }
        } else if (t) {
          e = findTarget(t, st.elements.values());
          if (!e) missing = whyNotFound(t, st.elements.values());
        }
        if (missing) {
          if (Date.now() >= until) return missing;
          await sleep(Math.min(300, findMs), signal);
          continue;
        }
        await runOne(commandFor(s, e), sayStep(s), k + 1, st, s);
        if (signal.aborted) throw new Stop();
        const r = st.results.at(-1);
        if (r?.status === 'done') {
          await settleNear(bg ? null : st.lastPoint, bg ? 0 : Math.min(400, deps.settleMs ?? 400));
          break;
        }
        // Another window came up or you paused it: look again, a few times.
        if (r?.status === 'skipped' && ++tries < 4) continue;
        if (r?.status === 'declined') {
          outcome = 'stopped';
          summary = r.note === 'you said no' ? `You said no to “${sayStep(s)}”, so it stopped there.` : `“${sayStep(s)}” needs your OK, and nobody pressed Allow. It stopped there.`;
          return summary;
        }
        if (bg && /^needs the mouse/.test(r?.note ?? '')) {
          outcome = 'mouse';
          summary = `“${sayStep(s)}” needs the mouse. Choose Continue with the mouse to finish it.`;
          return summary;
        }
        return r?.note ?? 'a step did not work';
      }
      if (s.do !== 'wait') first = false;
    }
    // Did it end where it ended before? A question such as “Replace the file?” would still be open.
    if (saved.endApp === null || bg) return null;
    const until = Date.now() + Math.min(3000, findMs);
    for (;;) {
      const w = (await helper.call<{ window: WindowInfo | null }>('foreground')).window;
      if (w && w.process.toLowerCase() === saved.endApp.toLowerCase() && sameTitle(w.title, saved.endTitle ?? '')) return null;
      if (Date.now() >= until) return `all steps ran, but it ended in “${(w?.title ?? 'the desktop').slice(0, 60)}”, not “${(saved.endTitle ?? '').slice(0, 60)}”`;
      await sleep(Math.min(250, findMs), signal);
    }
  };

  try {
    // Background work leaves the app, the pointer and your mouse alone: no hiding, no pause on mouse moves.
    if (deps.hideApp && !bg) await deps.hideApp();
    if (drive && !bg) await helper.arm(true, !!req.live);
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
      if (outcome !== 'mouse') outcome = bad ? (bad.status === 'declined' ? 'stopped' : 'failed') : drive ? 'done' : 'shown';
      summary = bad ? `${bad.line}: ${bad.note ?? bad.status}` : instant.map((c) => describe(c)).join(', ');
    }
    if (req.saved) {
      await helper.pill('working', 'Repeating the saved steps…');
      const n = req.saved.steps.length;
      const why = await repeat(req.saved);
      if (why === null) {
        outcome = 'done';
        summary = `Did the ${n === 1 ? 'saved step' : `${n} saved steps`} again. No AI used.`;
      } else if (outcome === 'limit') {
        brain = deps.takeOver?.() ?? null;
        if (brain) {
          const did = kept.map((s, i) => `${i + 1}. ${sayStep(s)}`);
          onEvent({ type: 'handover', why, brain: brain.id, model: brain.model });
          history.push(...kept.map((s) => `${sayStep(s)} → done`));
          note = `This task was started from saved steps. ${did.length ? `Already done:\n${did.join('\n')}\n` : ''}Then it stopped fitting: ${why}. Look at the screen and finish the task from here. Do not repeat what is already done.`;
        } else {
          outcome = 'failed';
          summary = `Stopped after ${kept.length} of ${n} steps: ${why}.`;
        }
      }
    }
    // Saved steps that finished, or ended for a reason of their own, need no AI.
    const forAi: boolean = !instant && (!req.saved || !!brain) && outcome === 'limit';
    if (forAi) {
      await helper.pill('working', 'Reading the screen…');
      if (!brain) throw new Error('No AI is connected. Connect one in Connections.');
      usedAi = true;
      const ai = brain;
      const before = turns;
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
        turns = before + turn;
        answeredThisTurn = false;
        await waitHeld();
        const steer = steering.splice(0);
        if (steer.length) {
          cannotRepeat ??= 'you told it something on the way';
          history.push('User instruction: ' + steer.join(' / '));
          note = `${note ? `${note}\n` : ''}The user says: ${steer.join(' / ')}. Follow this from now on.`;
          // In Live it answers in its own words.
          if (!req.live) onEvent({ type: 'say', text: `Got it: ${steer.join(' / ')}` });
        }
        if (req.live && youActed) {
          youActed = false;
          note = `${note ? `${note}\n` : ''}The user just used the mouse or keyboard themselves. See what changed and go on from there.`;
        }
        if (req.live && drive && !bg && turn > 1 && deps.ownWindow && deps.hideApp) {
          // You opened the app to read or type something. Out of the way again before the next look.
          const f = (await helper.call<{ window: WindowInfo | null }>('foreground')).window;
          if (f && deps.ownWindow(f)) await deps.hideApp();
        }
        const st = await newTurnState(turns);
        const context = turnText({
          task: req.task,
          turn,
          maxTurns,
          first: turn === 1,
          history: ai.stateful ? undefined : history,
          results: ai.stateful ? prevResults : [],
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
          grid: ai.grid,
        });
        const liveNote = req.live ? (turn === 1 || !ai.stateful ? `${LIVE_NOTE}\n\n` : 'LIVE MODE.\n') : '';
        const text = liveNote + (readOnly
          ? 'ASK MODE. Read the visible screen and answer the question. No actions. Use done "your answer" with the full answer. Only use ask for an essential missing detail.\n' + context
          : bg
            ? 'BACKGROUND MODE. You work inside this one window while the user keeps using the computer; the screenshot shows only this window. Act on #N elements wherever you can. You cannot move the pointer or drag, and Ctrl or Alt shortcuts do not work. When the task needs the mouse, reply done "Could not: needs the mouse".\n' + context
            : context);
        note = undefined;
        const shot: Shot = { mime: 'image/jpeg', data: st.cap.image, w: st.cap.w, h: st.cap.h };
        onEvent({ type: 'thinking', turn: turns });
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
            chain = chain.then(() => void (undone = true));
            return;
          }
          chain = chain.then(() => runOne(cmd, line.trim(), before + turn, st));
        };
        // Stateful sessions keep the examples from the first step; the others get them every step.
        const extra = exampleShots.length && (turn === 1 || !ai.stateful) ? exampleShots : undefined;
        const out = await ai.turn(text, shot, (chunk) => splitter.push(chunk).forEach(enqueue), signal, extra);
        splitter.end().forEach(enqueue);
        tokensIn += out.usage?.inputTokens ?? 0;
        tokensOut += out.usage?.outputTokens ?? 0;
        onEvent({ type: 'thought', turn: turns, ms: out.ms, firstMs: out.firstMs });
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
        if (outcome === 'done' || outcome === 'asked' || outcome === 'mouse' || (outcome === 'failed' && st.ended)) break;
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
        // In the background the window may be covered, so there is no screen area to watch.
        if (bg) await sleep(350, signal);
        else await settleNear(st.lastPoint, deps.settleMs ?? 1200);
      }
      if (outcome === 'limit' && !summary) summary = `Stopped after ${maxTurns} steps without finishing.`;
    }
  } catch (e) {
    if (signal.aborted || e instanceof Stop) {
      outcome = stopReason;
      summary = stopReason === 'takeover' ? 'You took over, so I stopped.' : `Stopped by ${deps.stoppedBy?.() ?? 'you'}.`;
    } else {
      outcome = 'failed';
      summary = (e as Error).message;
    }
  } finally {
    helper.off('event', onHelper);
    deps.signal?.removeEventListener('abort', onExternal);
    await helper.call('closeTalk', { by: 'ended' }).catch(() => {});
    if (!bg) await helper.arm(false).catch(() => {});
    const ok = outcome === 'done' || outcome === 'shown';
    await helper.pill(ok ? 'done' : outcome === 'asked' ? 'working' : 'error', ok ? summary.slice(0, 90) || 'Done' : outcome === 'asked' ? summary.slice(0, 90) : summary.slice(0, 90), screen).catch(() => {});
    if (outcome === 'asked') setTimeout(() => void helper.pill('hidden').catch(() => {}), 8000).unref?.();
    if ((readOnly || outcome === 'failed' || outcome === 'asked' || outcome === 'mouse') && deps.showApp && !bg && !req.live) await deps.showApp().catch(() => {});
  }
  const ms = Date.now() - started;
  if (usedAi) deps.onUsage?.({ ok: outcome !== 'failed', ms, turns, inputTokens: tokensIn, outputTokens: tokensOut });
  onEvent({ type: 'end', outcome, summary, turns, steps: stepId, ms });
  if (undone) cannotRepeat ??= 'its last step did not run';
  if (held.count) cannotRepeat ??= 'you stepped in while it worked';
  if (kept.length > SAVED_MAX) cannotRepeat ??= 'it took too many steps';
  const end = !bg && lastLook ? (lastLook as TurnState).cap.window : null;
  const saved = outcome === 'done' && drive && kept.length && !cannotRepeat ? { steps: kept, endApp: end?.process ?? null, endTitle: end?.title ?? null } : null;
  return { outcome, summary, turns, steps: stepId, ms, saved, cannotRepeat: outcome === 'done' ? cannotRepeat : null };
}
