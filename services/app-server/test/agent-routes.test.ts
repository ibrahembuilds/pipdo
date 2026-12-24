import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { ProviderConfig } from '../../../packages/model-hub/src/config.ts';
import type { Brain, Shot, TurnOutput } from '../../agent/src/brains.ts';
import type { Capture, HelperEvent, PointInfo, UiElement, WindowInfo } from '../../agent/src/helper.ts';
import type { ScreenHelper } from '../src/agent-service.ts';
import { logoFor, seesImages } from '../src/agent-service.ts';
import type { AgentListView, AgentTaskView, AgentView, ConnectionsView, ServerEvent } from '../src/api-types.ts';
import type { AppServer } from '../src/server.ts';
import { createAppServer } from '../src/server.ts';

const TOKEN = 'test-token-agent-0123456789';
const home = mkdtempSync(join(tmpdir(), 'cmj-agent-'));
const dataDir = join(home, 'data');
const NOTEPAD: WindowInfo = { hwnd: 42, title: 'Untitled - Notepad', pid: 7, process: 'Notepad', exe: 'C:\\Windows\\notepad.exe', x: 0, y: 0, w: 900, h: 600, minimized: false, foreground: true };
const OURS: WindowInfo = { hwnd: 77, title: 'Pipdo', pid: 8, process: 'msedge', exe: 'C:\\edge\\msedge.exe', x: 0, y: 0, w: 1200, h: 800, minimized: false };

class FakeHelper extends EventEmitter implements ScreenHelper {
  log: string[] = [];
  alive = true;
  els: UiElement[] = [{ i: 1, role: 'button', name: 'Save', x: 100, y: 100, w: 60, h: 30 }];
  async capture(): Promise<Capture> {
    return { image: 'AAAA', mime: 'image/jpeg', w: 1366, h: 768, x: 0, y: 0, screenW: 1366, screenH: 768, screen: 0, cursorX: 1, cursorY: 1, ms: 1, window: NOTEPAD };
  }
  async elements() {
    return { elements: this.els, partial: false, window: NOTEPAD };
  }
  async windows() {
    return [OURS, NOTEPAD];
  }
  async call<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
    if (cmd === 'shortcut') return { registered: args.key !== 90 } as T;
    if (cmd === 'session') return { locked: false, idleMs: 60_000 } as T;
    if (cmd === 'foreground') return { window: NOTEPAD } as T;
    if (cmd === 'fromPoint') return { role: 'button', name: this.els[0]?.name ?? '' } as PointInfo as T;
    if (cmd === 'focused') return { role: 'edit', name: 'Text editor' } as PointInfo as T;
    if (cmd === 'element') {
      const e = this.els.find((x) => x.i === args.i);
      return (e ? { exists: true, ...e } : { exists: false }) as T;
    }
    this.log.push(`${cmd} ${JSON.stringify(args)}`);
    return {} as T;
  }
  async pill() {
    return {};
  }
  async confirm() {
    return { allow: true, by: 'button' };
  }
  async arm() {
    return {};
  }
  async icon() {
    return 'iVBORw0KGgo=';
  }
  close() {
    this.alive = false;
  }
  fire(e: HelperEvent) {
    this.emit('event', e);
  }
}

class FakeBrain implements Brain {
  readonly id: string;
  readonly model = 'test';
  readonly stateful = true;
  replies: string[];
  closed = false;
  /** What it was told each turn. */
  seen: string[] = [];
  constructor(id: string, replies: string[]) {
    this.id = id;
    this.replies = replies;
  }
  async turn(text: string, _shot: Shot, onText: (c: string) => void, signal: AbortSignal): Promise<TurnOutput> {
    this.seen.push(text);
    const r = this.replies.shift() ?? 'wait 2000';
    await new Promise((res) => setTimeout(res, 20));
    if (signal.aborted) throw new Error('Stopped.');
    onText(r);
    return { text: r, ms: 20 };
  }
  close() {
    this.closed = true;
  }
}

const helper = new FakeHelper();
const brains: FakeBrain[] = [];
/** The connection settings each AI was started with. */
const made: ProviderConfig[] = [];
let script: string[] = [];
let app: AppServer;
const events: ServerEvent[] = [];
let stream: AbortController;

const api = (path: string, init: RequestInit = {}) =>
  fetch(`${app.url}${path}`, {
    ...init,
    headers: { 'x-cmj-token': TOKEN, ...(init.body ? { 'content-type': 'application/json', origin: app.url } : {}), ...(init.headers as Record<string, string>) },
  });
const post = (path: string, body: object) => api(path, { method: 'POST', body: JSON.stringify(body) });

async function ended(id: string, ms = 15_000): Promise<AgentTaskView> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const hit = events.find((e): e is Extract<ServerEvent, { type: 'agent' }> => e.type === 'agent' && e.task.id === id && e.task.state !== 'running');
    if (hit) return hit.task;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error('task did not end');
}

async function listEnded(id: string, ms = 20_000): Promise<AgentListView> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const hit = events.find((e): e is Extract<ServerEvent, { type: 'list' }> => e.type === 'list' && e.list.id === id && e.list.state !== 'running');
    if (hit) return hit.list;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error('list did not end');
}

before(async () => {
  const config = {
    dataDir,
    policy: { mode: 'approved-cloud', allowPaid: false, allowMayTrain: true, subscriptionDailyCap: 2 },
    council: { seats: ['claude'], chairman: 'claude' },
    providers: [
      { id: 'claude', type: 'claude-code', billing: 'subscription', command: join(home, 'no-claude.exe') },
      { id: 'gemma-free', type: 'opencode', model: 'openrouter/google/gemma-4-31b-it:free', billing: 'free', dataUse: 'may-train', command: join(home, 'no-opencode.exe') },
      { id: 'ollama', type: 'openai-compatible', baseUrl: 'http://127.0.0.1:9/v1', model: 'qwen3:4b', local: true },
      { id: 'openrouter', type: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1', apiKeyEnv: 'CMJ_TEST_UNSET_KEY', model: 'openrouter/auto', billing: 'per-token' },
    ],
  };
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'models.json'), JSON.stringify(config));
  app = await createAppServer({
    home,
    token: TOKEN,
    display: false,
    shortcuts: true,
    uiDir: join(home, 'ui'),
    workflowFiles: [],
    hubConfig: join(home, 'models.json'),
    agent: {
      startHelper: async () => helper,
      makeBrain: (pc) => {
        made.push(pc);
        const b = new FakeBrain(pc.id, script);
        brains.push(b);
        return b;
      },
      warm: false,
      listGapMs: 10,
    },
  });
  stream = new AbortController();
  const res = await api('/api/events', { signal: stream.signal });
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const dec = new TextDecoder();
  let buf = '';
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          for (const line of chunk.split('\n')) if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)) as ServerEvent);
        }
      }
    } catch {
      /* closed */
    }
  })();
});

after(async () => {
  stream?.abort();
  await app?.close();
});

test('which models can see the screen, and which logo each gets', () => {
  assert.equal(seesImages({ id: 'c', type: 'claude-code' }, null), true);
  assert.equal(seesImages({ id: 'o', type: 'openai-compatible' }, 'qwen3:4b'), false);
  assert.equal(seesImages({ id: 'o', type: 'openai-compatible' }, 'qwen2.5vl:7b'), true);
  assert.equal(seesImages({ id: 'g', type: 'openai-compatible' }, 'gemini-flash-latest'), true);
  assert.equal(logoFor({ id: 'x', type: 'openai-compatible', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' }), 'gemini');
  assert.equal(logoFor({ id: 'x', type: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1' }), 'ollama');
  assert.equal(logoFor({ id: 'x', type: 'opencode', model: 'openrouter/google/gemma-4-31b-it:free' }), 'gemma');
});

test('a task runs end to end: hides the app, clicks, finishes, and is kept without screenshots', async () => {
  script = ['click #1', 'done "Saved it"'];
  const r = await post('/api/agent/run', { task: 'save the file in notepad', mode: 'drive' });
  assert.equal(r.status, 202, await r.clone().text());
  const started = (await r.json()) as AgentTaskView;
  assert.equal(started.brain, 'claude');
  assert.equal(started.brainLabel, 'Claude');
  const t = await ended(started.id);
  assert.equal(t.state, 'done', JSON.stringify(t));
  assert.equal(t.summary, 'Saved it');
  assert.equal(t.app?.process, 'Notepad');
  assert.ok(
    t.steps.some((s) => s.text.includes('Save') && s.status === 'done'),
    JSON.stringify(t.steps),
  );
  assert.ok(helper.log.includes('minimize {"hwnd":77}'), 'the app window gets out of the way');
  assert.ok(
    helper.log.some((l) => l.startsWith('click {"x":130,"y":115')),
    helper.log.join('\n'),
  );
  assert.ok(brains[0]?.closed, 'the AI session is closed after the task');
  const kept = readFileSync(join(dataDir, 'agent', 'tasks.json'), 'utf8');
  assert.ok(!kept.includes('AAAA'), 'no screenshot data in the task log');
  const view = (await (await api('/api/agent')).json()) as AgentView;
  assert.equal(view.running, null);
  assert.equal(view.recent[0]?.id, t.id);
  assert.equal(events.filter(e => e.type === 'agent' && e.task.id === t.id && e.task.state !== 'running').length, 1);
  const usage = JSON.parse(readFileSync(join(dataDir, 'usage.json'), 'utf8')) as Record<string, Record<string, { calls: number }>>;
  assert.equal(Object.values(usage)[0]?.claude?.calls, 1, 'one task is one use of the subscription');
});

test('a routine: saved from a finished task, repeated without AI, kept on this PC, and changed only by you', async () => {
  type R = import('../src/api-types.ts').RoutineView;
  const mine = async () => ((await (await api('/api/routines')).json()) as import('../src/api-types.ts').RoutinesView).routines;
  const before = ((await (await api('/api/agent')).json()) as AgentView).recent[0]!;
  assert.deepEqual([before.save?.steps, before.save?.routine], [['Click “Save”'], null]);
  assert.ok(!readFileSync(join(dataDir, 'agent', 'tasks.json'), 'utf8').includes('"save"'), 'steps are not written down until you save them');
  assert.equal((await api('/api/routines', { method: 'POST', body: '{}', headers: { origin: 'https://evil.example' } })).status, 403);
  const made = await post('/api/routines', { from: before.id, task: before.task, name: 'Save the note', how: 'steps' });
  assert.equal(made.status, 201, await made.clone().text());
  const r = (await made.json()) as R;
  assert.deepEqual([r.how, r.noAi, r.steps, r.when], ['steps', true, ['Click “Save”'], null]);
  assert.equal(((await (await api('/api/agent')).json()) as AgentView).recent[0]!.save?.routine?.name, 'Save the note');
  const calls = () => (Object.values(JSON.parse(readFileSync(join(dataDir, 'usage.json'), 'utf8')) as Record<string, Record<string, { calls: number }>>)[0]?.claude?.calls ?? 0);
  const used = calls();
  const ais = brains.length;
  helper.log.length = 0;
  const go = (await (await post(`/api/routines/${r.id}/run`, {})).json()) as AgentTaskView;
  const t = await ended(go.id);
  assert.deepEqual([t.state, t.repeat, t.brain, t.routine?.name], ['done', 'steps', null, 'Save the note'], JSON.stringify(t));
  assert.ok(helper.log.some((l) => l.startsWith('click {"x":130,"y":115')), helper.log.join('\n'));
  assert.deepEqual([calls(), brains.length], [used, ais], 'no AI started, nothing counted');
  await new Promise((res) => setTimeout(res, 50));
  assert.deepEqual([(await mine())[0]?.last?.state, (await mine())[0]?.last?.used], ['done', 'steps']);

  // The button has another name now: the AI finishes, and its steps are offered.
  helper.els = [{ i: 1, role: 'button', name: 'Store', x: 100, y: 100, w: 60, h: 30 }];
  script = ['click #1', 'done "Stored it"'];
  const second = await ended(((await (await post(`/api/routines/${r.id}/run`, {})).json()) as AgentTaskView).id);
  helper.els = [{ i: 1, role: 'button', name: 'Save', x: 100, y: 100, w: 60, h: 30 }];
  assert.deepEqual([second.state, second.repeat, second.brainLabel], ['done', 'helped', 'Claude'], JSON.stringify(second));
  assert.ok(second.chat.some((c) => /“Save” is not there. Claude is finishing/.test(c.text)), JSON.stringify(second.chat));
  assert.equal(calls(), used + 1);
  assert.ok(brains.at(-1)?.closed, 'its AI session is closed too');
  await new Promise((res) => setTimeout(res, 50));
  assert.deepEqual([(await mine())[0]?.offer?.kind, (await mine())[0]?.steps], ['changed', ['Click “Save”']]);

  assert.equal((await post(`/api/routines/${r.id}`, { when: { days: [], at: '09:00' } })).status, 400);
  assert.equal((await post(`/api/routines/${r.id}`, { when: { days: [1], at: '09:00' } })).status, 200);
  assert.ok((await mine())[0]?.nextAt);
  assert.equal((await post(`/api/routines/${r.id}/remove`, {})).status, 200);
  assert.equal((await post(`/api/routines/${r.id}/run`, {})).status, 404);
  // Give the daily count back to the tests after this one.
  const usage = JSON.parse(readFileSync(join(dataDir, 'usage.json'), 'utf8')) as Record<string, Record<string, { calls: number }>>;
  Object.values(usage)[0]!.claude!.calls = used;
  writeFileSync(join(dataDir, 'usage.json'), JSON.stringify(usage));
});

test('Stop ends a running task, notes reach it, and only one task runs at a time', async () => {
  script = ['wait 2000', 'wait 2000', 'wait 2000'];
  const r = await post('/api/agent/run', { task: 'keep looking at the window', mode: 'drive' });
  const t = (await r.json()) as AgentTaskView;
  assert.equal((await post('/api/agent/run', { task: 'another', mode: 'drive' })).status, 409);
  assert.equal((await post('/api/agent/steer', { text: 'use the other window' })).status, 200);
  await new Promise((res) => setTimeout(res, 100));
  assert.equal((await post('/api/agent/stop', {})).status, 202);
  const done = await ended(t.id);
  assert.equal(done.state, 'stopped');
  assert.deepEqual(done.notes, ['use the other window']);
  assert.equal((await post('/api/agent/stop', {})).status, 409);
});

test('instant tasks need no AI; the daily cap and free-tier consent are enforced', async () => {
  const before = brains.length;
  const r = await post('/api/agent/run', { task: 'scroll down', mode: 'drive' });
  const t = await ended(((await r.json()) as AgentTaskView).id);
  assert.equal(t.instant, true);
  assert.equal(t.brain, null);
  assert.equal(brains.length, before, 'no AI was started');
  // Cap of 2: the first test used one, the Stop test another.
  const capped = await post('/api/agent/run', { task: 'fill in the form', mode: 'drive' });
  assert.equal(capped.status, 429);
  assert.match(((await capped.json()) as { error: string }).error, /for 2 tasks today/);
  const noConsent = await post('/api/agent/run', { task: 'fill in the form', mode: 'drive', brain: 'gemma-free' });
  assert.equal(noConsent.status, 403);
  assert.match(((await noConsent.json()) as { error: string }).error, /may train/);
  assert.equal((await post('/api/connections/gemma-free', { consent: true })).status, 200);
  script = ['done "ok"'];
  const ok = await post('/api/agent/run', { task: 'fill in the form', mode: 'watch', brain: 'gemma-free' });
  assert.equal(ok.status, 202, await ok.clone().text());
  const w = await ended(((await ok.json()) as AgentTaskView).id);
  assert.equal(w.brain, 'gemma-free');
  const textOnly = await post('/api/agent/run', { task: 'fill in the form', mode: 'drive', brain: 'ollama' });
  assert.equal(textOnly.status, 409);
  assert.match(((await textOnly.json()) as { error: string }).error, /cannot look at the screen/);
});

test('model and effort: checked against what each AI takes, shown, and used for the next task', async () => {
  assert.equal((await post('/api/connections/claude', { agentEffort: 'extreme' })).status, 400);
  const wrong = await post('/api/connections/gemma-free', { agentEffort: 'low' });
  assert.equal(wrong.status, 400, 'OpenCode takes minimal, high or max');
  assert.match(((await wrong.json()) as { error: string }).error, /minimal, high, max/);
  assert.equal((await post('/api/connections/claude', { agentModel: 'sonnet', agentEffort: 'low' })).status, 200);
  assert.equal((await post('/api/connections/gemma-free', { agentEffort: 'high' })).status, 200);
  const saved = JSON.parse(readFileSync(join(dataDir, 'connections.json'), 'utf8')) as { providers: Record<string, { agentModel?: string; agentEffort?: string }> };
  assert.equal(saved.providers.claude?.agentModel, 'sonnet');
  assert.equal(saved.providers.claude?.agentEffort, 'low');

  const view = (await (await api('/api/agent')).json()) as AgentView;
  const claude = view.brains.find((b) => b.id === 'claude');
  assert.equal(claude?.model, 'sonnet');
  assert.equal(claude?.effort, 'low');
  assert.deepEqual(claude?.efforts, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.ok(['opus', 'sonnet'].every((id) => claude?.models.some((m) => m.id === id)));
  assert.deepEqual(view.brains.find((b) => b.id === 'gemma-free')?.efforts, ['minimal', 'high', 'max']);

  script = ['done "ok"'];
  const r = await post('/api/agent/run', { task: 'look at the window', mode: 'watch', brain: 'gemma-free' });
  assert.equal(r.status, 202, await r.clone().text());
  const t = await ended(((await r.json()) as AgentTaskView).id);
  assert.equal(t.effort, 'high', 'the task shows the effort it ran with');
  assert.equal(made.at(-1)?.agentEffort, 'high', 'the AI was started with it');

  const conns = (await (await api('/api/connections')).json()) as ConnectionsView;
  const gemma = conns.providers.find((p) => p.id === 'gemma-free');
  assert.equal(gemma?.screen.effort, 'high');
  assert.equal(conns.providers.find((p) => p.id === 'ollama')?.screen.efforts.length, 3);

  assert.equal((await post('/api/connections/claude', { agentModel: null, agentEffort: '' })).status, 200, 'back to the defaults');
  const back = ((await (await api('/api/agent')).json()) as AgentView).brains.find((b) => b.id === 'claude');
  assert.equal(back?.model, null);
  assert.equal(back?.effort, null);
  assert.equal(back?.defaultModel, 'sonnet', 'the picker says what runs by default');
});

test('examples: checked, sent to the AI, and never kept; a question is answered from the app', async () => {
  const gif = `data:image/png;base64,${Buffer.from('GIF89a-not-a-png').toString('base64')}`;
  const bad = await post('/api/agent/run', { task: 'x', mode: 'watch', brain: 'gemma-free', examples: [{ name: 'a.png', kind: 'image', data: gif }] });
  assert.equal(bad.status, 400);
  assert.match(((await bad.json()) as { error: string }).error, /PNG or JPEG/);
  const tooMany = await post('/api/agent/run', { task: 'x', mode: 'watch', brain: 'gemma-free', examples: Array.from({ length: 7 }, () => ({ kind: 'text', data: 'x' })) });
  assert.equal(tooMany.status, 400);

  const png = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]).toString('base64')}`;
  script = ['ask "Which greeting?"', 'done "Wrote it"'];
  const before = made.length;
  // "write …" alone runs with no AI; with examples it goes to the AI, which must read them.
  const r = await post('/api/agent/run', {
    task: 'write a greeting like these',
    mode: 'drive',
    brain: 'gemma-free',
    speak: true,
    examples: [
      { name: 'greeting.txt', kind: 'text', data: 'SECRET-EXAMPLE-TEXT Dear all,' },
      { name: 'card.png', kind: 'image', data: png },
    ],
  });
  assert.equal(r.status, 202, await r.clone().text());
  const started = (await r.json()) as AgentTaskView;
  assert.equal(started.instant, false);
  assert.deepEqual(started.examples, ['greeting.txt', 'card.png']);
  assert.equal(made.length, before + 1, 'an AI was started');
  for (let i = 0; i < 100; i++) {
    const v = (await (await api('/api/agent')).json()) as AgentView;
    if (v.running?.question) break;
    await new Promise((res) => setTimeout(res, 30));
  }
  assert.ok(
    helper.log.some((l) => l.startsWith('question {"text":"Which greeting?","speak":true')),
    helper.log.join('\n'),
  );
  assert.equal((await post('/api/agent/steer', { text: 'the friendly one' })).status, 200);
  const t = await ended(started.id);
  assert.equal(t.state, 'done', JSON.stringify(t));
  assert.deepEqual(
    t.chat.map((c) => `${c.from}:${c.kind}:${c.text}`),
    ['ai:question:Which greeting?', 'you:answer:the friendly one'],
  );
  assert.deepEqual(t.notes, [], 'an answer is not also a note');
  assert.ok(helper.log.includes('closeTalk {"by":"app"}'));
  const kept = readFileSync(join(dataDir, 'agent', 'tasks.json'), 'utf8');
  assert.ok(!kept.includes('SECRET-EXAMPLE-TEXT') && !kept.includes(png.slice(30)), 'examples are not kept');
  assert.ok(kept.includes('greeting.txt'), 'their names are');
});

test('a task list: tasks run in turn, one that cannot be done does not stop the rest, and each is told its place', async () => {
  for (const [body, why] of [
    [{ tasks: [] }, /no tasks/],
    [{ tasks: 'open notepad' }, /as a list/],
    [{ tasks: Array.from({ length: 51 }, (_, i) => `task ${i}`) }, /Up to 50/],
    [{ tasks: ['ok', '  '] }, /Missing task 2/],
  ] as const) {
    const bad = await post('/api/agent/list', { mode: 'drive', brain: 'gemma-free', ...body });
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { error: string }).error, why);
  }

  script = ['done "Opened it"', 'done "Could not: there is no printer"', 'done "Closed it"'];
  const before = brains.length;
  const r = await post('/api/agent/list', { name: 'jobs.docx', tasks: ['open the report', 'print it', 'close it'], shared: 'use Notepad', mode: 'drive', brain: 'gemma-free' });
  assert.equal(r.status, 202, await r.clone().text());
  const started = (await r.json()) as AgentListView;
  assert.equal(started.state, 'running');
  assert.deepEqual(
    started.items.map((i) => i.task),
    ['open the report', 'print it', 'close it'],
  );
  assert.equal((await post('/api/agent/run', { task: 'scroll down', mode: 'drive' })).status, 409, 'nothing else runs during a list');
  const l = await listEnded(started.id);
  assert.equal(l.state, 'done');
  assert.deepEqual(
    l.items.map((i) => `${i.state}:${i.summary}`),
    ['done:Opened it', 'failed:Could not: there is no printer', 'done:Closed it'],
  );
  assert.equal(brains.length, before + 3, 'each task gets a fresh AI session');
  const told = brains[before + 1]?.seen[0] ?? '';
  assert.match(told, /print it/);
  assert.match(told, /For every task in this list: use Notepad/);
  assert.match(told, /task 2 of 3 from the list “jobs\.docx”\. Do only this task/);
  const view = (await (await api('/api/agent')).json()) as AgentView;
  assert.equal(view.list?.id, started.id);
  const second = view.recent.find((t) => t.id === l.items[1]?.taskId);
  assert.equal(second?.task, 'print it', 'the task shows the item, not the whole prompt');
  assert.deepEqual(second?.list, { id: started.id, name: 'jobs.docx', index: 1, total: 3 });
  assert.equal(JSON.parse(readFileSync(join(dataDir, 'agent', 'list.json'), 'utf8')).id, started.id, 'the last list is kept');
});

test('a task list: Stop ends the list and the rest are skipped', async () => {
  script = ['wait 2000', 'wait 2000', 'wait 2000'];
  const before = brains.length;
  const r = await post('/api/agent/list', { name: 'list.txt', tasks: ['look at the window', 'open paint', 'close paint'], mode: 'drive', brain: 'gemma-free' });
  assert.equal(r.status, 202, await r.clone().text());
  const started = (await r.json()) as AgentListView;
  await new Promise((res) => setTimeout(res, 150));
  assert.equal((await post('/api/agent/stop', {})).status, 202);
  const l = await listEnded(started.id);
  assert.equal(l.state, 'stopped');
  assert.deepEqual(
    l.items.map((i) => i.state),
    ['stopped', 'skipped', 'skipped'],
  );
  assert.equal(brains.length, before + 1, 'the skipped tasks never started');
  assert.equal((await post('/api/agent/stop', {})).status, 409);
});

test('connections: choices are saved apart from the config, checked, and shown with logos', async () => {
  assert.equal((await post('/api/connections/ollama', { model: 'bad name; rm' })).status, 400);
  assert.equal((await post('/api/connections/ollama', { baseUrl: 'http://example.com:11434/v1' })).status, 400);
  assert.equal((await post('/api/connections/claude', { key: 'sk-or-1234567890' })).status, 400, 'Claude signs in; it takes no key');
  assert.equal((await post('/api/connections/ollama', { useForAgent: true })).status, 400, 'a text-only model cannot drive');
  assert.equal((await post('/api/connections/ollama', { agentModel: 'qwen2.5vl:7b', useForAgent: true })).status, 200);
  assert.equal((await post('/api/connections/paid', { on: true })).status, 200);
  const saved = JSON.parse(readFileSync(join(dataDir, 'connections.json'), 'utf8')) as Record<string, unknown>;
  assert.equal(saved.agentBrain, 'ollama');
  assert.equal(saved.allowPaid, true);
  const v = (await (await api('/api/connections?refresh=1')).json()) as ConnectionsView;
  assert.equal(v.agentBrain, 'ollama');
  assert.equal(v.allowPaid, true);
  const by = Object.fromEntries(v.providers.map((p) => [p.id, p]));
  assert.equal(by.ollama?.logo, 'ollama');
  assert.equal(by.ollama?.how, 'local');
  assert.equal(by.ollama?.canDrive, true);
  assert.equal(by.openrouter?.how, 'key');
  assert.equal(by.openrouter?.status, 'not-ready', 'no key yet');
  assert.equal(by.claude?.how, 'signin');
  assert.equal(by['gemma-free']?.needsConsent, false);
  assert.ok(by['gemma-free']?.consentAt);
  assert.ok(events.some((e) => e.type === 'connections'));
});

test('a pasted key is stored encrypted for this Windows user and never sent back', { skip: process.platform !== 'win32' }, async () => {
  const key = 'sk-or-v1-test-0123456789abcdef';
  assert.equal((await post('/api/connections/openrouter', { key })).status, 200);
  const f = join(dataDir, 'secrets', 'openrouter.dpapi');
  assert.ok(existsSync(f));
  assert.ok(!readFileSync(f, 'utf8').includes('test-0123456789'), 'not stored in plain text');
  const v = await (await api('/api/connections?refresh=1')).text();
  assert.ok(!v.includes('0123456789abcdef'), 'the key never goes back to the window');
  assert.equal((JSON.parse(v) as ConnectionsView).providers.find((p) => p.id === 'openrouter')?.hasKey, true);
  assert.equal((await post('/api/connections/openrouter', { removeKey: true })).status, 200);
  assert.ok(!existsSync(f));
});

test('the open-apps strip lists other windows with icons, never the app itself', async () => {
  const r = (await (await api('/api/apps')).json()) as { apps: { hwnd: number; icon: string | null }[] };
  assert.deepEqual(
    r.apps.map((a) => a.hwnd),
    [42],
  );
  assert.match(r.apps[0]?.icon ?? '', /^data:image\/png;base64,/);
});

test('pinned phrases are local, unique, removable and never trigger a run', async () => {
  const task = 'Open Notepad';
  const before = (await (await api('/api/agent')).json()) as AgentView;
  for (let i = 0; i < 2; i++) {
    const res = await post('/api/agent/pin', { task, pinned: true, examples: ['excluded'] });
    assert.deepEqual(await res.json(), { pins: [task] });
  }
  assert.deepEqual(JSON.parse(readFileSync(join(dataDir, 'agent', 'pins.json'), 'utf8')), [task]);
  const after = (await (await api('/api/agent')).json()) as AgentView;
  assert.deepEqual(after.pins, [task]);
  assert.deepEqual(after.recent, before.recent);
  assert.equal(after.running, null);
  assert.equal((await post('/api/agent/pin', { task: ' ', pinned: true })).status, 400);
  assert.equal((await post('/api/agent/pin', { task, pinned: 0 })).status, 400);
  assert.deepEqual(await (await post('/api/agent/pin', { task, pinned: false })).json(), { pins: [] });
});

test('voice input requires the app token and an approved origin', async () => {
  const url = app.url + '/api/agent/dictate';
  assert.equal((await fetch(url, { method: 'POST' })).status, 401);
  assert.equal((await api('/api/agent/dictate', { method: 'POST' })).status, 403);
});

test('the global shortcut dispatches a local launch even from the Windows desktop', async () => {
  const state = (await (await api('/api/agent')).json()) as AgentView;
  assert.equal(state.quickKey, true);
  const oldLog = helper.log.length;
  const count = brains.length;
  helper.fire({ event: 'shortcut' });
  assert.ok(helper.log.slice(oldLog).some(l => l.startsWith('quick ')));
  helper.fire({ event: 'quick', text: 'Open Calculator', mode: 'drive', hwnd: 9999 });
  for (let i = 0; i < 80; i++) {
    await new Promise(resolve => setTimeout(resolve, 25));
    const task = ((await (await api('/api/agent')).json()) as AgentView).recent[0];
    if (task?.task !== 'Open Calculator' || task.id === state.recent[0]?.id) continue;
    assert.equal(task.state, 'done');
    assert.equal(task.instant, true);
    assert.equal(brains.length, count);
    assert.ok(helper.log.slice(oldLog).some(l => l.startsWith('open ')));
    return;
  }
  assert.fail('Quick task never finished');
});

test('shortcut conflicts preserve the last working key and reserved launch key', async () => {
  const save = (shortcut:string) => post('/api/agent/shortcut', { shortcut });
  const state = async () => (await (await api('/api/agent')).json()) as AgentView;
  assert.equal((await save('Ctrl+Alt+K')).status, 200);
  assert.equal((await save('Ctrl+Alt+Z')).status, 409);
  assert.equal((await save('Ctrl+Alt+P')).status, 400);
  assert.equal((await save('Ctrl+A')).status, 400);
  assert.equal((await state()).shortcut, 'Ctrl+Alt+K');
  assert.equal(JSON.parse(readFileSync(join(dataDir,'agent','shortcut.json'),'utf8')), 'Ctrl+Alt+K');
  assert.equal((await save('Off')).status, 200);
  assert.equal((await state()).quickKey, false);
  assert.equal((await save('Ctrl+Shift+Space')).status, 200);
  assert.equal((await state()).quickKey, true);
});
