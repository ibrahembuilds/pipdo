/**
 * Pipdo on pipdo.site: the real screens, with a small script where the app server would be.
 * It only changes a pretend poster on the page around it. No AI, no microphone, nothing leaves the page.
 */
import type { AgentStepView, AgentTaskView, AgentView, BrainChoice, ConnectionsView, ConnectionView, LiveLine, LiveView, ModelSettings, Overview, RoutinesView, RoutineView, ServerEvent, UpdateView } from './api.ts';

import type { Act, Field } from './poster.ts';
import { understand, upper } from './poster.ts';

const NAMES: Record<Field, string> = { title: 'Title', date: 'Date', price: 'Price', color: 'Colour', size: 'Size' };
const poster = { title: 'Spring Market', date: 'Saturday 13 March', price: 'Free entry', color: 'blue' };

// ---- what the page around us shows ----

const tell = (m: object) => parent.postMessage({ pipdo: true, ...m }, location.origin);
const nap = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ---- the state the real app server would keep ----

const model: ModelSettings = { model: null, effort: null, defaultModel: null, defaultEffort: null, modelName: 'Sonnet', models: [], efforts: [], checkedAt: null };
const brain: BrainChoice = { ...model, id: 'claude', name: 'Claude', logo: 'claude', billing: 'subscription', dataUse: 'standard', blocked: null };
let id = 1;
const at = () => new Date().toISOString();
let live: LiveView | null = { id: 'live-1', startedAt: at(), mode: 'background', mic: false, speak: false, problem: null, taskId: null, lines: [] };
let task: AgentTaskView | null = null;
const recent: AgentTaskView[] = [];
let queue: Act[] = [];
let round = 0;
let touched = 0;

const out: ((e: ServerEvent) => void)[] = [];
const send = (e: ServerEvent) => out.forEach((f) => f(structuredClone(e)));
const sendTask = () => task && send({ type: 'agent', task });
const sendLive = () => send({ type: 'live', live });

function line(from: LiveLine['from'], kind: LiveLine['kind'], text: string): void {
  if (!live) return;
  live = { ...live, lines: [...live.lines, { id: id++, from, kind, text, at: at() }].slice(-40) };
  sendLive();
}

const describe = () => `A poster: “${poster.title}”, ${poster.date}, ${poster.price}, in ${poster.color}.`;
const HELP = 'On this page I can only change the poster: its title, date, price, size or colour. On your PC I work in your own apps.';

function newTask(text: string, mode: AgentTaskView['mode']): AgentTaskView {
  return {
    id: `t${id++}`, task: text, mode, brain: 'claude', brainLabel: 'Claude', brainLogo: 'claude', model: null, effort: null, instant: false, live: !!live,
    state: 'running', phase: 'looking', paused: false, pausedBy: null, hwnd: 7, question: null, chat: [], examples: [], startedAt: at(), endedAt: null, ms: null,
    app: { process: 'poster', title: 'Poster', exe: '' }, turns: 1, steps: [], said: [], notes: [], confirm: null, summary: null, firstMs: 600, save: null,
  };
}

function finish(state: AgentTaskView['state'], summary: string): void {
  if (!task) return;
  round++;
  queue = [];
  task = { ...task, state, phase: 'ended', paused: false, endedAt: at(), ms: Date.now() - Date.parse(task.startedAt), summary, steps: task.steps.map((s) => (s.status === 'running' ? { ...s, status: 'skipped' } : s)) };
  recent.unshift(task);
  recent.splice(5);
  tell({ do: 'rest' });
  sendTask();
  if (live) {
    live = { ...live, taskId: null };
    line('pipdo', 'result', summary);
  }
  task = null;
}

/** Wait, but not while you use the mouse or pressed Pause. False: something newer took over. */
async function wait(ms: number, mine: number): Promise<boolean> {
  for (let left = ms; left > 0; left -= 40) {
    await nap(40);
    while (task?.paused && mine === round) await nap(60);
    if (mine !== round) return false;
  }
  return mine === round;
}

async function step(text: string, ms: number, mine: number): Promise<boolean> {
  if (!task) return false;
  const s: AgentStepView = { id: id++, turn: task.turns, text, status: 'running' };
  task = { ...task, phase: 'acting', steps: [...task.steps, s] };
  sendTask();
  const ok = await wait(ms, mine);
  if (!task) return false;
  task = { ...task, steps: task.steps.map((x) => (x.id === s.id ? { ...x, status: ok ? 'done' : 'skipped', ms } : x)) };
  sendTask();
  return ok;
}

async function work(): Promise<void> {
  const mine = ++round;
  const did: string[] = [];
  while (queue.length && task) {
    const a = queue[0] as Act;
    task = { ...task, phase: 'thinking', turns: task.turns + 1 };
    sendTask();
    if (!(await wait(480, mine))) return;
    tell({ do: 'go', field: a.field });
    if (!(await step(`Click “${NAMES[a.field]}”`, 720, mine))) return;
    if (task.mode === 'watch') {
      queue.shift();
      did.push(`Click “${NAMES[a.field]}” to change it.`);
      continue;
    }
    const typed = a.field === 'title' || a.field === 'date' || a.field === 'price';
    const ms = typed ? Math.min(1700, 260 + a.value.length * 60) : 420;
    tell({ do: 'set', field: a.field, value: a.value, ms });
    if (!(await step(typed ? `Type “${a.value}”` : `Pick “${upper(a.value)}”`, ms, mine))) return;
    if (a.field !== 'size') poster[a.field] = a.value;
    queue.shift();
    did.push(a.field === 'color' ? `The poster is ${a.value} now.` : a.field === 'size' ? `The title is ${a.value} now.` : `The ${a.field} is “${a.value}” now.`);
  }
  if (mine === round) finish(task?.mode === 'watch' ? 'shown' : 'done', did.join(' '));
}

/** A sentence from you: start, change, stop or answer. */
function hear(text: string, mode: AgentTaskView['mode'] = 'background'): void {
  line('you', 'say', text);
  const t = text.trim();
  if (/^(stop|cancel|halt)\b/i.test(t)) return task ? finish('stopped', 'Stopped.') : line('pipdo', 'say', 'Nothing is running.');
  if (/^(pause|wait)[.!]?$/i.test(t) && task) return pause('you');
  if (/^(continue|go on|resume)[.!]?$/i.test(t) && task) return go();
  const acts = mode === 'ask' ? null : understand(t);
  if (!acts) {
    const answer = mode === 'ask' || /\b(what|which|where|see|screen|describe)\b/i.test(t) ? describe() : HELP;
    if (live) return void nap(550).then(() => line('pipdo', 'say', answer));
    task = newTask(text, mode);
    sendTask();
    return void nap(900).then(() => finish('done', answer));
  }
  if (task && live) {
    // You changed your mind: the new wish replaces the old one for the same thing, the rest stays.
    queue = [...acts, ...queue.filter((q) => !acts.some((a) => a.field === q.field))];
    task = { ...task, paused: false, pausedBy: null, notes: [...task.notes, text] };
    line('pipdo', 'say', `Got it: ${acts.map((a) => (a.field === 'title' ? `“${a.value}”` : a.value)).join(', ')}.`);
  } else {
    if (task) return;
    queue = acts;
    task = newTask(text, mode);
    if (live) live = { ...live, taskId: task.id };
    line('pipdo', 'say', acts.length > 1 ? 'Sure, one after the other.' : `Sure, I’ll change the ${NAMES[(acts[0] as Act).field].toLowerCase()}.`);
  }
  sendTask();
  void work();
}

function pause(by: string): void {
  if (!task) return;
  task = { ...task, paused: true, pausedBy: by, phase: 'paused' };
  sendTask();
}
function go(): void {
  if (!task) return;
  task = { ...task, paused: false, pausedBy: null, phase: 'acting' };
  sendTask();
}

window.addEventListener('message', (e: MessageEvent<{ pipdo?: string; text?: string; field?: 'title' | 'date' | 'price'; value?: string }>) => {
  if (e.origin !== location.origin || e.source !== parent) return;
  const m = e.data;
  if (m?.pipdo === 'say' && m.text) {
    if (!live) startLive();
    hear(m.text);
  }
  // Like in the app: while you use your mouse, Pipdo waits, and goes on when you stop.
  if (m?.pipdo === 'touch' && task) {
    touched = Date.now();
    if (!task.paused) {
      pause('mouse');
      const watch = setInterval(() => {
        if (task?.pausedBy === 'mouse' && Date.now() - touched < 1600) return;
        clearInterval(watch);
        if (task?.pausedBy === 'mouse') go();
      }, 100);
    }
  }
  if (m?.pipdo === 'edited' && m.field && m.value) poster[m.field] = m.value;
});

function startLive(): void {
  live = { id: `live-${id++}`, startedAt: at(), mode: 'background', mic: false, speak: false, problem: null, taskId: null, lines: [] };
  sendLive();
}

// ---- the answers ----

const agentView = (): AgentView => ({
  available: true, detail: '', running: task, recent, pins: [], quickKey: true, shortcut: 'Ctrl+Shift+Space', voice: null,
  brain: 'claude', brains: [brain], tasksToday: recent.length, list: null, live,
});
const conn = (c: Partial<ConnectionView> & Pick<ConnectionView, 'id' | 'name' | 'logo' | 'how' | 'billing' | 'destination'>): ConnectionView => ({
  label: c.name, type: 'openai-compatible', enabled: true, model: 'default', agentModel: null, screen: model, dataUse: 'standard', leavesDevice: c.how !== 'local', status: 'not-ready',
  detail: 'Works in the app on your PC.', hasKey: false, keyEnv: null, keyFromEnv: false, installed: true, signIn: null, getName: null, getUrl: null, canDrive: true, consentAt: null, needsConsent: false,
  usageToday: { calls: 0, failures: 0 }, councilRole: null, ...c,
});
const connections = (): ConnectionsView => ({
  providers: [
    conn({ id: 'claude', name: 'Claude', logo: 'claude', how: 'signin', billing: 'subscription', destination: 'Anthropic, through the Claude Code app', status: 'ready', detail: '' }),
    conn({ id: 'codex', name: 'Codex', logo: 'codex', how: 'signin', billing: 'subscription', destination: 'OpenAI, through the Codex app' }),
    conn({ id: 'gemini', name: 'Gemini', logo: 'gemini', how: 'key', billing: 'free', destination: 'Google' }),
    conn({ id: 'ollama', name: 'Ollama', logo: 'ollama', how: 'local', billing: 'local', destination: 'this PC' }),
  ],
  agentBrain: 'claude', allowPaid: false, policy: { mode: 'approved-cloud', allowPaid: false, allowMayTrain: false }, mcp: { on: false, node: 'node.exe', script: 'pipdo-mcp' }, checkedAt: at(),
});
const overview: Overview = { home: '', workflows: [], active: null, needsYou: [], recent: [], practicePortal: null, signIn: null, aiCallsToday: 0 };
const example = (r: Pick<RoutineView, 'id' | 'name' | 'steps' | 'when' | 'last' | 'nextAt'>): RoutineView => ({ task: r.name, mode: 'background', how: 'steps', noAi: true, help: true, on: !!r.when, offer: null, running: false, waiting: null, createdAt: at(), ...r });
const day = (d: number, h: number, min = 0) => new Date(new Date(new Date().setDate(new Date().getDate() + d)).setHours(h, min, 0, 0)).toISOString();
const routines: RoutinesView = {
  routines: [
    example({ id: 'orders', name: 'Export the orders', steps: ['Click “Export”', 'Type “Orders” into “File name”', 'Click “Save”'], when: { days: [1, 2, 3, 4, 5], at: '09:00' }, nextAt: day(1, 9), last: { at: day(0, 9), state: 'done', summary: 'Orders saved.', ms: 4000, used: 'steps', scheduled: true, seen: true } }),
    example({ id: 'invoice', name: 'Fill in the invoice form', steps: ['Type the customer into “Name”', 'Click “Create”'], when: null, nextAt: null, last: { at: day(-1, 16, 20), state: 'done', summary: 'Invoice created.', ms: 3200, used: 'steps', scheduled: false, seen: true } }),
  ],
  schedules: true, startsWithWindows: false, damaged: null };
const updates: UpdateView = { version: '', latest: null, newer: false, show: false, auto: true, checkedAt: null, error: null };

function answer(path: string, body: Record<string, unknown> | null): object {
  if (path === '/api/agent') return agentView();
  if (path === '/api/overview') return overview;
  if (path === '/api/routines') return routines;
  if (path === '/api/updates') return updates;
  if (path === '/api/connections') return connections();
  if (path === '/api/apps') return { apps: [{ hwnd: 7, title: 'Poster', process: 'poster', icon: null, foreground: true }] };
  if (path === '/api/doctor') return { checks: [] };
  if (path.startsWith('/api/runs')) return { runs: [] };
  if (path === '/api/agent/live') {
    if (body?.on === true && !live) startLive();
    else if (body?.on === false) {
      if (task) finish('stopped', 'Stopped.');
      live = null;
      sendLive();
    } else if (live && (body?.mode === 'drive' || body?.mode === 'background')) {
      live = { ...live, mode: body.mode };
      sendLive();
    } else if (body?.speak === true) throw new Error('In the app Pipdo reads its answers aloud. This page stays silent.');
    else if (body?.mic === true) throw new Error('In the app you just talk. This page has no microphone, so type here.');
    return { ok: true };
  }
  if (path === '/api/agent/steer') return hear(String(body?.text ?? '')), { ok: true };
  if (path === '/api/agent/live/say') return hear(String(body?.text ?? '')), { ok: true };
  if (path === '/api/agent/run') {
    const mode = (body?.mode as AgentTaskView['mode'] | undefined) ?? 'background';
    hear(String(body?.task ?? ''), mode);
    return task ?? {};
  }
  if (path === '/api/agent/stop') return finish('stopped', 'Stopped.'), { ok: true };
  if (path === '/api/agent/pause') return pause('you'), { ok: true };
  if (path === '/api/agent/continue') return go(), { ok: true };
  throw new Error('That part works in the app on your PC.');
}

const real = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const path = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
  if (!path.startsWith('/api/')) return real(input, init);
  if (path === '/api/events') {
    const enc = new TextEncoder();
    return new Response(
      new ReadableStream({
        start(c) {
          out.push((e) => c.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`)));
          c.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'hello' })}\n\n`));
        },
      }),
    );
  }
  try {
    return Response.json(answer(path.split('?')[0] ?? path, typeof init?.body === 'string' ? JSON.parse(init.body) : null));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 409 });
  }
};
sessionStorage.setItem('cmj.token', 'pretend-token-for-this-page');
// The frame keeps its own address, so nothing it does ends up in your browser's history.
history.pushState = () => {};
await import('./main.tsx');
await import('./try.css');
tell({ do: 'ready' });
