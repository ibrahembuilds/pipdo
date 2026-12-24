import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { Brain, Shot, TurnOutput } from '../../agent/src/brains.ts';
import type { HelperEvent, WindowInfo } from '../../agent/src/helper.ts';
import { instantCommands, SPOKEN_PHRASES } from '../../agent/src/instant.ts';
import type { ScreenHelper } from '../src/agent-service.ts';
import type { AgentView, UpdateView } from '../src/api-types.ts';
import { createAppServer } from '../src/server.ts';
import type { AppServer } from '../src/server.ts';
import { isNewer, parseLatest } from '../src/updates.ts';
import { liveEnds, spokenMode, voiceControl, voicePatch } from '../src/voice.ts';

const NOTES: WindowInfo = { hwnd: 5, title: 'Notes', pid: 1, process: 'notepad', exe: '', x: 0, y: 0, w: 900, h: 600, minimized: false, foreground: true };
const dataDir = mkdtempSync(join(tmpdir(), 'pipdo-voice-'));
const TOKEN = 'voice-test-token-0123456789';

class FakeHelper extends EventEmitter implements ScreenHelper {
  alive = true;
  log: { cmd: string; args: Record<string, unknown> }[] = [];
  /** What the countdown does: run out, or be cancelled. */
  go = true;
  async capture() { return { image: 'AAAA', mime: 'image/jpeg' as const, w: 900, h: 600, x: 0, y: 0, screenW: 900, screenH: 600, screen: 0, cursorX: 1, cursorY: 1, ms: 1, window: NOTES }; }
  async elements() { return { elements: [], partial: false, window: NOTES }; }
  async windows() { return [NOTES]; }
  async call<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
    this.log.push({ cmd, args });
    if (cmd === 'voice') return { listen: true, language: 'English (United States)' } as T;
    if (cmd === 'listen') return { on: args.on } as T;
    if (cmd === 'shortcut') return { registered: true } as T;
    if (cmd === 'foreground') return { window: NOTES } as T;
    if (cmd === 'voiceBar' && args.state === 'count') setTimeout(() => this.emit('event', { event: 'countdown', go: this.go, by: 'time' }), 15);
    if (cmd === 'hold') setTimeout(() => this.emit('event', { event: 'pause', by: args.by }), 1);
    if (cmd === 'resume') setTimeout(() => this.emit('event', { event: 'resume', by: args.by }), 1);
    return {} as T;
  }
  async pill() { return {}; }
  async confirm() { return { allow: true, by: 'button' }; }
  async arm() { return {}; }
  async icon() { return ''; }
  close() { this.alive = false; }
  say(text: string, sure = 0.9) { this.emit('event', { event: 'spoken', text, sure, hwnd: 5 } satisfies HelperEvent); }
  last(cmd: string) { return this.log.filter((l) => l.cmd === cmd).at(-1)?.args; }
}
const helper = new FakeHelper();
let replies: string[] = [];
const prompts: string[] = [];
const brain = (id: string): Brain => ({
  id, model: 'test', stateful: true, close() {},
  async turn(text: string, _s: Shot, onText: (c: string) => void, signal: AbortSignal): Promise<TurnOutput> {
    prompts.push(text);
    await new Promise((r) => setTimeout(r, 25));
    if (signal.aborted) throw new Error('Stopped.');
    const r = replies.shift() ?? 'wait 300';
    onText(r);
    return { text: r, ms: 25 };
  },
});

let app: AppServer;
let latest: unknown = { version: '0.3.0', date: '2026-12-24', notes: ['Talk to Pipdo'], url: 'https://pipdo.site/#install' };
const asked: { url: string; init?: RequestInit }[] = [];
const get = async <T>(p: string) => (await (await fetch(app.url + p, { headers: { 'x-cmj-token': TOKEN } })).json()) as T;
const post = (p: string, body: object) => fetch(app.url + p, { method: 'POST', headers: { 'x-cmj-token': TOKEN, origin: app.url, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const view = () => get<AgentView>('/api/agent');
const until = async (what: string, ok: (v: AgentView) => boolean): Promise<AgentView> => {
  const end = Date.now() + 6000;
  while (Date.now() < end) {
    const v = await view();
    if (ok(v)) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`never happened: ${what}`);
};
const idle = () => until('idle', (v) => !v.running);

before(async () => {
  const hub = join(dataDir, 'models.json');
  writeFileSync(hub, JSON.stringify({ dataDir, policy: { mode: 'approved-cloud', allowPaid: false, allowMayTrain: true }, council: { seats: ['claude'], chairman: 'claude' }, providers: [{ id: 'claude', type: 'claude-code', billing: 'subscription' }] }));
  app = await createAppServer({
    home: dataDir, token: TOKEN, display: false, practice: false, shortcuts: true, workflowFiles: [], hubConfig: hub, mcpEndpointFile: join(dataDir, 'mcp.json'),
    agent: { startHelper: async () => helper, makeBrain: (pc) => brain(pc.id), warm: false, listModels: async () => [] },
    updates: { auto: false, version: '0.2.0', fetch: (async (url: string, init?: RequestInit) => { asked.push({ url, init }); return new Response(JSON.stringify(latest)); }) as unknown as typeof fetch },
  });
  await until('the helper is ready', (v) => v.voice?.canListen === true);
});
after(async () => app.close());

test('every phrase the recognizer listens for does something, with no AI', () => {
  for (const p of SPOKEN_PHRASES) assert.ok(voiceControl(p) || liveEnds(p) || instantCommands(p) || ['yes', 'no'].includes(p), p);
});

test('words that steer, ask or show are told apart from tasks', () => {
  for (const [t, want] of [['Stop.', 'stop'], ['okay pipdo please stop it', 'stop'], ['never mind', 'stop'], ['wait a minute', 'pause'], ['hold on', 'pause'], ['keep going', 'continue'], ['stop the music and open notes', null], ['pause the video', null], ['continue the letter', null]] as const) assert.equal(voiceControl(t), want, t);
  for (const [t, want] of [['what does this error mean', 'ask'], ['Is this email urgent?', 'ask'], ['can you explain this page', 'ask'], ['show me how to save this', 'watch'], ['what I need is a new folder', null], ['read this and write a reply', null], ['open notepad and write a note', null], ['do the dishes list', null], ['do I need to reply to this', 'ask']] as const) assert.equal(spokenMode(t), want, t);
});

test('a spoken task counts down, runs in the window you were in, and answers out loud', async () => {
  replies = ['say Hello.\ndone I renamed the invoice.'];
  helper.say('rename the latest in voice');
  const v = await until('it ran', (a) => a.recent[0]?.task === 'rename the latest in voice');
  assert.equal(v.recent[0]?.spoken, true);
  assert.equal(v.recent[0]?.state, 'done');
  assert.match(prompts.at(-1) ?? '', /misheard/, 'the AI knows the words were dictated');
  assert.match(String(helper.log.find((l) => l.cmd === 'voiceBar' && l.args.state === 'count')?.args.hint), /Claude/);
  assert.deepEqual(helper.log.filter((l) => l.cmd === 'speak').map((l) => l.args.text), ['I renamed the invoice.']);
});

test('cancelling the countdown runs nothing', async () => {
  await idle();
  const before = (await view()).recent.length;
  helper.go = false;
  helper.say('delete the old folder');
  await new Promise((r) => setTimeout(r, 120));
  helper.go = true;
  const v = await view();
  assert.equal(v.running, null);
  assert.equal(v.recent.length, before);
});

test('short commands skip the countdown and the AI; unsure words are checked first', async () => {
  const n = prompts.length;
  const counted = helper.log.filter((l) => l.args.state === 'count').length;
  helper.say('Scroll down');
  await until('it scrolled', (a) => a.recent[0]?.task === 'Scroll down');
  assert.equal(helper.log.filter((l) => l.args.state === 'count').length, counted);
  helper.say('what does lose your message we’re', 0.12);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(helper.last('quick')?.fill, 'what does lose your message we’re');
  assert.match(String(helper.last('quick')?.text), /misheard/);
  helper.say('stop');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal((await view()).running, null);
  assert.equal(prompts.length, n);
});

test('while it works, your voice pauses it, continues it, corrects it and stops it', async () => {
  replies = Array.from({ length: 60 }, () => 'wait 100');
  helper.say('sort my downloads folder');
  await until('it started', (a) => a.running?.task === 'sort my downloads folder');
  helper.emit('event', { event: 'talk', open: true });
  helper.say('pause');
  helper.emit('event', { event: 'talk', open: false });
  const paused = await until('paused', (a) => a.running?.paused === true && a.running.pausedBy === 'you');
  assert.equal(paused.running?.phase, 'paused');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await view()).running?.paused, true, 'it stays paused after you stop speaking');
  helper.say('continue');
  await until('working again', (a) => a.running?.paused === false);
  helper.say('only the pictures');
  await until('the note arrived', (a) => a.running?.notes.includes('only the pictures') === true);
  const end = Date.now() + 3000;
  while (!prompts.some((p) => p.includes('only the pictures (spoken')) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  assert.ok(prompts.some((p) => p.includes('only the pictures (spoken')), 'and reached the AI');
  helper.emit('event', { event: 'shortcut' });
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(helper.last('note'), 'a tap opens the box for telling it something');
  helper.say('stop');
  const v = await until('stopped', (a) => a.running === null);
  assert.equal(v.recent[0]?.state, 'stopped');
  assert.ok(!helper.log.some((l) => l.cmd === 'speak' && /Stopped/.test(String(l.args.text))), 'it does not talk back when you stop it');
});

test('voice settings are checked, saved and used', async () => {
  assert.equal((await post('/api/agent/voice', { how: 'shout' })).status, 400);
  assert.equal((await post('/api/agent/voice', { anything: 'go' })).status, 400);
  assert.throws(() => voicePatch({ how: 1 }));
  assert.equal((await post('/api/agent/voice', { how: 'press', after: 'check', replies: 'off', works: 'background' })).status, 200);
  assert.equal(helper.last('voice')?.how, 'press');
  const saved = JSON.parse(readFileSync(join(dataDir, 'agent', 'voice.json'), 'utf8')) as object;
  assert.deepEqual(saved, { how: 'press', after: 'check', replies: 'off', works: 'background' });
  const v = (await view()).voice;
  assert.equal(v?.works, 'background');
  assert.equal(v?.language, 'English (United States)');
  helper.say('tidy the table in this document');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(helper.last('quick')?.fill, 'tidy the table in this document', 'you check the words first');
  assert.equal((await post('/api/agent/voice', { how: 'type' })).status, 200);
  assert.equal(helper.last('voice')?.prepare, false, 'typing only never loads the recognizer');
  await post('/api/agent/voice', { how: 'hold', after: 'go', replies: 'all', works: 'drive' });
});

test('the Speak button needs the app token, and blocks a second task while it listens', async () => {
  assert.equal((await fetch(`${app.url}/api/agent/listen`, { method: 'POST' })).status, 401);
  assert.equal((await fetch(`${app.url}/api/agent/listen`, { method: 'POST', headers: { 'x-cmj-token': TOKEN, origin: 'https://example.com' }, body: '{}' })).status, 403);
  assert.equal((await post('/api/agent/listen', { on: true })).status, 200);
  helper.emit('event', { event: 'voice', state: 'listening', from: 'app', text: 'open', level: 20 });
  assert.equal((await post('/api/agent/listen', { on: true })).status, 409);
  assert.equal((await post('/api/agent/run', { task: 'open notepad' })).status, 409);
  helper.emit('event', { event: 'voice', state: 'done', from: 'app', text: 'open notepad', level: 0 });
  assert.equal((await post('/api/agent/listen', { on: false })).status, 200);
});

test('the window always hears when listening ends, even with no shortcut or when the helper dies', async () => {
  const ears = new FakeHelper();
  const other = await createAppServer({
    home: dataDir, token: TOKEN, display: false, practice: false, shortcuts: false, workflowFiles: [], hubConfig: join(dataDir, 'models.json'), mcpEndpointFile: join(dataDir, 'mcp2.json'),
    agent: { startHelper: async () => ears, makeBrain: (pc) => brain(pc.id), warm: false, listModels: async () => [] }, updates: { auto: false },
  });
  const quit = new AbortController();
  try {
    const events = await fetch(`${other.url}/api/events`, { headers: { 'x-cmj-token': TOKEN }, signal: quit.signal });
    let seen = '';
    void (async () => { for await (const c of events.body!) seen += Buffer.from(c).toString(); })().catch(() => {});
    const hears = async (re: RegExp) => {
      for (let i = 0; i < 150 && !re.test(seen); i++) await new Promise((r) => setTimeout(r, 20));
      assert.match(seen, re);
    };
    const r = await fetch(`${other.url}/api/agent/listen`, { method: 'POST', headers: { 'x-cmj-token': TOKEN, origin: other.url, 'content-type': 'application/json' }, body: '{"on":true}' });
    assert.equal(r.status, 200);
    ears.emit('event', { event: 'voice', state: 'listening', from: 'app', text: 'open', level: 20 });
    await hears(/"state":"listening"/);
    ears.emit('exit');
    await hears(/"state":"off".*Listening stopped/);
  } finally {
    quit.abort();
    await other.close();
  }
});

test('updates: a newer version shows a notice, and only a pipdo.site page is ever linked', async () => {
  assert.equal((await get<UpdateView>('/api/updates')).show, false);
  const v = (await (await post('/api/updates', { check: true })).json()) as UpdateView;
  assert.equal(v.newer && v.show, true);
  assert.equal(v.latest?.version, '0.3.0');
  assert.equal(asked[0]?.url, 'https://pipdo.site/latest.json');
  assert.equal(new Headers(asked[0]?.init?.headers).get('user-agent'), null);
  assert.equal(asked[0]?.init?.body, undefined, 'nothing is sent');
  const hidden = (await (await post('/api/updates', { hide: true })).json()) as UpdateView;
  assert.equal(hidden.newer, true);
  assert.equal(hidden.show, false);
  latest = { version: '0.4.0', url: 'https://evil.example/setup.exe' };
  const next = (await (await post('/api/updates', { check: true, auto: false })).json()) as UpdateView;
  assert.equal(next.show, true, 'hiding one version does not hide the next');
  assert.equal(next.latest?.url, 'https://pipdo.site/#install');
  assert.equal(next.auto, false);
  latest = '<html>parked</html>';
  const bad = (await (await post('/api/updates', { check: true })).json()) as UpdateView;
  assert.ok(bad.error);
  assert.equal(bad.latest?.version, '0.4.0');
  assert.ok(existsSync(join(dataDir, 'agent', 'updates.json')));
  assert.deepEqual([isNewer('0.10.0', '0.9.9'), isNewer('0.2.0', '0.2.0'), isNewer('0.1.9', '0.2.0')], [true, false, false]);
  assert.equal(parseLatest({ version: '1.0.0; rm' }), null);
});
