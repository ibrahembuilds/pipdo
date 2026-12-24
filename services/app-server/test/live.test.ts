import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { Brain, Shot, TurnOutput } from '../../agent/src/brains.ts';
import type { HelperEvent, UiElement, WindowInfo } from '../../agent/src/helper.ts';
import type { ScreenHelper } from '../src/agent-service.ts';
import type { AgentView, LiveView } from '../src/api-types.ts';
import { asHeard } from '../src/live.ts';
import { createAppServer } from '../src/server.ts';
import type { AppServer } from '../src/server.ts';
import { liveEnds, voiceControl } from '../src/voice.ts';

const NOTES: WindowInfo = { hwnd: 5, title: 'Notes', pid: 1, process: 'notepad', exe: '', x: 0, y: 0, w: 900, h: 600, minimized: false, foreground: true };
const OURS: WindowInfo = { hwnd: 9, title: 'Pipdo', pid: 2, process: 'msedge', exe: '', x: 0, y: 0, w: 900, h: 600, minimized: false };
const dataDir = mkdtempSync(join(tmpdir(), 'pipdo-live-'));
const TOKEN = 'live-test-token-0123456789';

class FakeHelper extends EventEmitter implements ScreenHelper {
  alive = true;
  log: { cmd: string; args: Record<string, unknown> }[] = [];
  els: UiElement[] = [{ i: 1, role: 'button', name: 'Send', x: 100, y: 100, w: 60, h: 30 }];
  canListen = true;
  answers: Record<string, object> = {};
  locked = false;
  arms: unknown[][] = [];
  asked: ((a: { allow: boolean; by: string }) => void) | null = null;
  async capture() { return { image: 'AAAA', mime: 'image/jpeg' as const, w: 900, h: 600, x: 0, y: 0, screenW: 900, screenH: 600, screen: 0, cursorX: 1, cursorY: 1, ms: 1, window: NOTES }; }
  async elements() { return { elements: this.els, partial: false, window: NOTES }; }
  async windows() { return [NOTES, OURS]; }
  async call<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
    this.log.push({ cmd, args });
    if (cmd === 'voice') return { listen: this.canListen, language: 'English (United States)' } as T;
    if (cmd === 'live') return { mic: args.on === true && args.mic === true } as T;
    if (cmd === 'shortcut') return { registered: true } as T;
    if (cmd === 'session') return { locked: this.locked, idleMs: 0 } as T;
    if (cmd === 'foreground') return { window: NOTES } as T;
    if (cmd === 'fromPoint') return { role: 'button', name: 'Send' } as T;
    if (cmd === 'element') return { exists: true, ...this.els[0] } as T;
    if (this.answers[cmd]) return { ...this.answers[cmd], ok: true } as T;
    if (cmd === 'cancelAsk') this.asked?.({ allow: false, by: String(args.by) });
    if (cmd === 'hold') setTimeout(() => this.emit('event', { event: 'pause', by: args.by }), 1);
    if (cmd === 'resume') setTimeout(() => this.emit('event', { event: 'resume', by: args.by }), 1);
    return {} as T;
  }
  async pill() { return {}; }
  confirm() {
    return new Promise<{ allow: boolean; by: string }>((r) => { this.asked = r; });
  }
  async arm(...a: unknown[]) { this.arms.push(a); return {}; }
  async icon() { return ''; }
  close() { this.alive = false; }
  fire(e: HelperEvent) { this.emit('event', e); }
  say(text: string, sure = 0.9, also: string[] = []) { this.fire({ event: 'spoken', text, sure, hwnd: 5, also, live: true }); }
  all(cmd: string) { return this.log.filter((l) => l.cmd === cmd).map((l) => l.args); }
}

const helper = new FakeHelper();
let replies: string[] = [];
let slow = 25;
const prompts: string[] = [];
const brain = (id: string): Brain => ({
  id, model: 'test', stateful: true, close() {},
  async turn(text: string, _s: Shot, onText: (c: string) => void, signal: AbortSignal): Promise<TurnOutput> {
    prompts.push(text);
    await new Promise((r) => setTimeout(r, slow));
    if (signal.aborted) throw new Error('Stopped.');
    const r = replies.shift() ?? 'wait 200';
    onText(r);
    return { text: r, ms: slow };
  },
});

let app: AppServer;
const get = async <T>(p: string) => (await (await fetch(app.url + p, { headers: { 'x-cmj-token': TOKEN } })).json()) as T;
const post = (p: string, body: object) => fetch(app.url + p, { method: 'POST', headers: { 'x-cmj-token': TOKEN, origin: app.url, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const view = () => get<AgentView>('/api/agent');
const until = async (what: string, ok: (v: AgentView) => boolean, ms = 5000): Promise<AgentView> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await view();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`never happened: ${what}\n${JSON.stringify({ live: v.live, running: v.running?.state }, null, 1).slice(0, 1500)}`);
    await new Promise((r) => setTimeout(r, 15));
  }
};
const lines = (v: AgentView) => (v.live as LiveView).lines.map((l) => `${l.from}/${l.kind}: ${l.text}`);
const said = (v: AgentView, text: string) => !!v.live?.lines.some((l) => l.text === text);

before(async () => {
  const hub = join(dataDir, 'models.json');
  writeFileSync(hub, JSON.stringify({ dataDir, policy: { mode: 'approved-cloud', allowPaid: false, allowMayTrain: true }, council: { seats: ['claude'], chairman: 'claude' }, providers: [{ id: 'claude', type: 'claude-code', billing: 'subscription' }] }));
  app = await createAppServer({
    home: dataDir, token: TOKEN, display: false, practice: false, shortcuts: true, workflowFiles: [], hubConfig: hub, mcpEndpointFile: join(dataDir, 'mcp.json'),
    agent: { startHelper: async () => helper, makeBrain: (pc) => brain(pc.id), warm: false, listModels: async () => [], live: { quietMs: 700, tickMs: 60 } },
    updates: { auto: false, version: '0.4.0', fetch: (async () => new Response('{}')) as unknown as typeof fetch },
  });
  await until('the helper is ready', (v) => v.voice?.canListen === true);
});
after(async () => app.close());

beforeEach(async () => {
  await post('/api/agent/live', { on: false });
  await until('all quiet', (v) => !v.running && !v.live);
  replies = [];
  slow = 25;
  helper.log.length = prompts.length = helper.arms.length = 0;
  helper.locked = false;
  helper.canListen = true;
  helper.answers = {};
});
const start = async (body: object = {}) => {
  const r = await post('/api/agent/live', { on: true, ...body });
  assert.equal(r.status, 201, await r.clone().text());
  return (await r.json()) as LiveView;
};

test('one press opens the microphone, and no AI is asked anything until you speak', async () => {
  const l = await start();
  assert.deepEqual([l.mic, l.mode, l.speak, l.taskId], [true, 'drive', true, null]);
  assert.deepEqual(helper.all('live').at(-1), { on: true, mic: true });
  assert.equal(helper.all('voice').at(-1)?.prepare, true, 'the short commands are known before it opens');
  assert.equal((await post('/api/agent/live', { on: true })).status, 409, 'only once');
  assert.equal((await post('/api/agent/listen', { on: true })).status, 409, 'the Speak button would fight over the microphone');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(prompts.length, 0);
});

test('you say something, it answers while it works, and the conversation goes on', async () => {
  await start();
  replies = ['say "Sure, shortening the title."\nclick 10 10', 'done "The title is shorter now."', 'done "Three words."'];
  helper.els = [{ i: 1, role: 'button', name: 'Title', x: 0, y: 0, w: 60, h: 30 }];
  const fromPoint = helper.call.bind(helper);
  helper.call = async <T,>(cmd: string, args: Record<string, unknown> = {}) => (cmd === 'fromPoint' ? ({ role: 'button', name: 'Title' } as T) : fromPoint<T>(cmd, args));
  helper.say('and only the title shorter pleased', 0.3, ['make the title shorter please']);
  let v = await until('the result', (a) => said(a, 'The title is shorter now.'));
  assert.deepEqual(lines(v), ['you/say: and only the title shorter pleased', 'pipdo/say: Sure, shortening the title.', 'pipdo/result: The title is shorter now.']);
  assert.equal(v.live?.lines[0]?.spoken, true);
  assert.match(prompts[0]!, /^LIVE MODE\. The user works with you/);
  assert.match(prompts[0]!, /could also be: “make the title shorter please”/, 'the AI sees the other ways it could be heard');
  assert.match(prompts[1]!, /^LIVE MODE\.\n/, 'and is only reminded after that');
  assert.deepEqual(helper.all('speak').map((a) => [a.text, a.queue]), [['Sure, shortening the title.', true], ['The title is shorter now.', true]]);
  assert.deepEqual(helper.arms[0], [true, true], 'you may use the mouse too');
  assert.ok(!helper.all('activate').some((a) => a.hwnd === OURS.hwnd), 'Pipdo does not jump in front of your work');
  assert.equal(v.live?.taskId, null);
  assert.equal(v.recent[0]?.live, true);
  helper.say('how long is it');
  v = await until('the next answer', (a) => said(a, 'Three words.'));
  assert.match(prompts[2]!, /Earlier in this conversation:\nUser: and only the title shorter pleased\nYou: Sure, shortening the title\.\nYou: The title is shorter now\.\n\nThe user now says: how long is it/);
  helper.call = fromPoint;
});

test('talking to it does not pause it: the new words reach the AI at its next look, and old steps are dropped', async () => {
  await start();
  replies = ['say "Starting."\nwait 3000\nclick 10 10', 'say "Only the last page, then."\ndone "Did the last page."'];
  helper.say('print the report');
  await until('it is working', (a) => said(a, 'Starting.'));
  const t0 = Date.now();
  helper.say('only the last page');
  const v = await until('it followed', (a) => said(a, 'Did the last page.'));
  assert.ok(Date.now() - t0 < 1500, `it did not sit out the wait (${Date.now() - t0} ms)`);
  assert.equal(helper.all('click').length, 0, 'the click chosen before you spoke is not made');
  assert.equal(helper.all('hold').length, 0, 'nothing was paused');
  assert.match(prompts[1]!, /The user says: only the last page\. Follow this from now on/);
  assert.ok(!lines(v).some((l) => /Got it:/.test(l)), 'it answers in its own words');
  assert.equal(v.recent[0]?.notes[0], 'only the last page');
});

test('stop ends the task and not the conversation; end live ends both', async () => {
  await start();
  helper.say('sort my downloads');
  await until('it runs', (a) => !!a.live?.taskId);
  helper.say('stop');
  let v = await until('it stopped', (a) => said(a, 'Stopped.'));
  assert.equal(v.running, null);
  assert.equal(v.live?.mic, true);
  helper.say('sort my downloads again');
  await until('it runs again', (a) => !!a.running);
  helper.say('end live');
  v = await until('Live is off', (a) => !a.live && !a.running);
  assert.deepEqual(helper.all('live').at(-1), { on: false });
  helper.say('open the calculator');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal((await view()).running, null, 'words after the end do nothing');
  for (const [t, want] of [['stop listening', true], ['Turn off the microphone.', true], ['stop', false], ['stop the music', false]] as const) assert.equal(liveEnds(t), want, t);
  assert.equal(voiceControl('end live'), null);
});

test('two sentences in a row are one job, not an error', async () => {
  await start();
  replies = ['wait 300', 'done "Both done."'];
  helper.say('write to the team');
  helper.say('and keep it short');
  await until('both reached it', (a) => said(a, 'Both done.'));
  assert.ok(prompts.some((p) => /The user says: and keep it short/.test(p)));
  assert.equal((await view()).live?.lines.filter((l) => l.kind === 'error').length, 0);
});

test('noise asks no AI; words that were not for it change nothing', async () => {
  await start();
  helper.say('uh the of', 0.1);
  let v = await until('it shows what it heard', (a) => (a.live?.lines.length ?? 0) > 0);
  assert.deepEqual(lines(v), ['you/unsure: uh the of']);
  assert.equal(prompts.length, 0);
  replies = ['done ""'];
  helper.say('and now the weather for tomorrow');
  v = await until('it did nothing', (a) => !!a.live?.lines.some((l) => /I did nothing/.test(l.text)));
  assert.equal(helper.all('click').length + helper.all('type').length + helper.all('speak').length, 0);
});

test('a risky step needs your click: a spoken yes is not enough, a spoken no is', async () => {
  await start();
  replies = ['click 110 110', 'done "I did not send it."'];
  helper.say('send the mail');
  await until('it asks', (a) => a.running?.phase === 'confirm');
  helper.say('yes');
  await until('it explains', (a) => !!a.live?.lines.some((l) => /I need your click/.test(l.text)));
  assert.equal(helper.all('click').length, 0);
  assert.equal(helper.all('cancelAsk').length, 0);
  helper.say('no');
  await until('it went on without it', (a) => said(a, 'I did not send it.'));
  assert.equal(helper.all('click').length, 0);
  assert.match(prompts[1]!, /declined \(you said no\)/);
});

test('changing your mind while it asks is not a no for good', async () => {
  await start();
  replies = ['click 110 110', 'click 110 110', 'done "Sent."'];
  helper.say('send the mail');
  await until('it asks', (a) => a.running?.phase === 'confirm');
  helper.say('change the subject first');
  await until('it looks again and asks again', (a) => prompts.length === 2 && a.running?.phase === 'confirm');
  assert.match(prompts[1]!, /The user says: change the subject first/);
  helper.asked?.({ allow: true, by: 'button' });
  await until('sent', (a) => said(a, 'Sent.'));
  assert.equal(helper.all('click').length, 1);
});

test('when you use the mouse it waits, then looks at what you did', async () => {
  await start();
  slow = 60;
  replies = ['wait 100', 'wait 100', 'done "Finished."'];
  helper.say('tidy the slide');
  await until('it runs', () => prompts.length === 1);
  helper.fire({ event: 'pause', by: 'mouse' });
  await until('it waits', (a) => a.running?.paused === true && a.running.pausedBy === 'mouse');
  const n = prompts.length;
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(prompts.length, n, 'no AI call while you work');
  helper.fire({ event: 'resume', by: 'still' });
  await until('it finished', (a) => said(a, 'Finished.'));
  assert.ok(prompts.some((p) => /The user just used the mouse or keyboard themselves/.test(p)));
});

test('its questions are answered by just talking', async () => {
  await start();
  replies = ['ask "Which folder?"', 'done "Saved in Work."'];
  helper.say('put the invoice away');
  await until('it asks', (a) => a.running?.question === 'Which folder?');
  assert.equal(helper.all('question')[0]?.speak, true);
  helper.say('work');
  const v = await until('it used the answer', (a) => said(a, 'Saved in Work.'));
  assert.deepEqual(lines(v), ['you/say: put the invoice away', 'pipdo/question: Which folder?', 'you/say: work', 'pipdo/result: Saved in Work.']);
  assert.match(prompts[1]!, /The user answered: “work”/);
});

test('mute, typing, silence and settings', async () => {
  await start({ mode: 'background' });
  helper.fire({ event: 'live', action: 'mute' });
  await until('muted', (a) => a.live?.mic === false);
  assert.deepEqual(helper.all('live').at(-1), { on: true, mic: false });
  replies = ['done "Typed works too."'];
  assert.equal((await post('/api/agent/live/say', { text: 'what is this' })).status, 200);
  let v = await until('typed works', (a) => said(a, 'Typed works too.'));
  assert.equal(v.recent[0]?.mode, 'background');
  assert.equal(v.recent[0]?.spoken, undefined);
  await post('/api/agent/live', { speak: false, mode: 'drive' });
  v = await view();
  assert.deepEqual([v.live?.speak, v.live?.mode], [false, 'drive']);
  helper.log.length = 0;
  replies = ['done "Quietly."'];
  helper.fire({ event: 'note', text: 'from the box on the screen' });
  await until('the box works', (a) => said(a, 'Quietly.'));
  assert.equal(helper.all('speak').length, 0);
  await post('/api/agent/live', { on: false });
  assert.equal((await post('/api/agent/live/say', { text: 'hello' })).status, 409);
});

test('the microphone closes after a quiet time, when the PC is locked and when Windows loses it', async () => {
  await start();
  let v = await until('quiet for long', (a) => a.live?.mic === false, 3000);
  assert.match(v.live?.problem ?? '', /quiet minutes/);
  await post('/api/agent/live', { mic: true });
  await until('open again', (a) => a.live?.mic === true && a.live.problem === null);
  helper.locked = true;
  v = await until('locked', (a) => a.live?.mic === false);
  assert.match(v.live?.problem ?? '', /locked/);
  helper.locked = false;
  await post('/api/agent/live', { mic: true });
  helper.fire({ event: 'voice', state: 'off', from: 'live', text: '', level: 0, problem: 'The microphone stopped. Press Unmute to try again.' });
  v = await until('unplugged', (a) => a.live?.mic === false);
  assert.match(v.live?.problem ?? '', /microphone stopped/);
});

test('stuck in the background, it asks for the mouse and a yes goes on with it', async () => {
  await post('/api/agent/live', { on: true, mic: false, mode: 'background' });
  helper.answers = { act: { did: false, why: 'x' }, postClick: { did: false, why: 'this app only takes clicks from the mouse' } };
  replies = ['click #1', 'click #1'];
  helper.say('press the send button for me');
  let v = await until('it asks', (x) => !x.running && !!x.live?.lines.some((l) => l.kind === 'question' && /mouse/.test(l.text)));
  assert.equal(v.live?.mode, 'background');
  prompts.length = 0;
  replies = ['done "Carried on."'];
  helper.say('yes please');
  v = await until('it goes on', (x) => said(x, 'Carried on.'));
  assert.equal(v.live?.mode, 'drive');
  assert.match(prompts[0]!, /press the send button for me/);
  replies = ['done "Nothing to do."'];
  helper.say('yes');
  await until('a later yes is just words', (x) => said(x, 'Nothing to do.'));
  assert.ok(!/now with the mouse/.test(prompts.at(-1)!));
});

test('short commands need no AI', async () => {
  await start();
  helper.say('save this');
  await until('it saved', (a) => said(a, 'Done: press Ctrl+S'));
  assert.deepEqual(helper.all('key'), [{ keys: ['ctrl', 's'] }]);
  assert.equal(prompts.length + helper.all('speak').length, 0);
});

test('without speech in Windows it starts anyway, for typing', async () => {
  helper.canListen = false;
  const l = await start();
  assert.equal(l.mic, false);
  assert.match(l.problem ?? '', /no speech language/);
});

test('the shortcut can start and end Live, and otherwise opens the typing box', async () => {
  assert.equal((await post('/api/agent/voice', { how: 'live' })).status, 200);
  helper.fire({ event: 'shortcut' });
  await until('started', (a) => a.live?.mic === true);
  helper.fire({ event: 'shortcut' });
  await until('ended', (a) => !a.live);
  await post('/api/agent/voice', { how: 'hold' });
  await start();
  helper.fire({ event: 'shortcut' });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(helper.all('note').length, 1);
});

test('what the AI is told depends on how sure Windows was', () => {
  assert.equal(asHeard('open it', {}), 'open it');
  assert.equal(asHeard('open it', { spoken: true, sure: 0.9, also: ['hope in it'] }), 'open it');
  assert.match(asHeard('open it', { spoken: true, sure: 0.5 }), /may be misheard/);
  assert.doesNotMatch(asHeard('open it', { spoken: true, sure: 0.5 }), /was unsure/);
  assert.match(asHeard('open it', { spoken: true, sure: 0.3 }), /ask before you act/);
});
