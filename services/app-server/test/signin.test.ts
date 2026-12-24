import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { ConnectionsView, ConnectionView } from '../src/api-types.ts';
import { createAppServer } from '../src/server.ts';
import type { AppServer } from '../src/server.ts';
import { createSignIns, openConsole } from '../src/signin.ts';

/** The official sign-in is played by the test: when its window opens, when you are in, when it closes. */
const TOKEN = 'signin-test-token-0123456789';
const home = mkdtempSync(join(tmpdir(), 'pipdo-signin-'));
let app: AppServer;
let signedIn = false;
let tool: string | null = 'C:\\tools\\claude.exe';
let opened: { tool: string; args: string[]; title: string; show: boolean; end: () => void; closed: boolean }[] = [];

const post = (path: string, body: object = {}) => fetch(`${app.url}${path}`, { method: 'POST', headers: { 'x-cmj-token': TOKEN, origin: app.url, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const card = async (id: string): Promise<ConnectionView> => {
  const v = (await (await fetch(`${app.url}/api/connections`, { headers: { 'x-cmj-token': TOKEN } })).json()) as ConnectionsView;
  return v.providers.find((p) => p.id === id) as ConnectionView;
};
const until = async (id: string, state: string | null): Promise<ConnectionView> => {
  const end = Date.now() + 8000;
  for (;;) {
    const c = await card(id);
    if ((c.signIn?.state ?? null) === state) return c;
    if (Date.now() > end) assert.fail(`${id} never became ${state}; it is ${JSON.stringify(c.signIn)}`);
    await new Promise((r) => setTimeout(r, 30));
  }
};

before(async () => {
  // No AI program of this PC may be found, let alone started.
  for (const k of ['PATH', 'Path']) if (process.env[k] !== undefined) process.env[k] = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  for (const k of ['USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA']) process.env[k] = home;

  const example = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', '..', '..', 'config', 'models.example.json'), 'utf8')) as Record<string, unknown>;
  writeFileSync(join(home, 'models.json'), JSON.stringify({ ...example, dataDir: join(home, 'data') }));
  app = await createAppServer({
    home,
    token: TOKEN,
    practice: false,
    uiDir: join(home, 'ui'),
    hubConfig: join(home, 'models.json'),
    agent: {
      warm: false,
      listModels: async () => [],
      startHelper: () => Promise.reject(new Error('no screen in this test')),
      signIn: {
        everyMs: 20,
        maxMs: 60_000,
        doneMs: 2000,
        tool: () => tool,
        ready: async () => signedIn,
        open: (t, args, title, show) => {
          let end = () => {};
          const ended = new Promise<void>((r) => {
            end = r;
          });
          const w = { tool: t, args, title, show: show === true, end, closed: false };
          opened.push(w);
          return {
            ended,
            close: () => {
              w.closed = true;
              end();
            },
          };
        },
      },
    },
  });
});
after(() => app?.close());
beforeEach(async () => {
  await post('/api/connections/claude/signin', { cancel: true });
  opened = [];
  signedIn = false;
  tool = 'C:\\tools\\claude.exe';
});

test('signing in: it opens the official program, waits, and notices by itself that you are in', async () => {
  assert.equal((await post('/api/connections/claude/signin')).status, 202);
  assert.deepEqual(
    opened.map((w) => [w.tool, w.args, w.title, w.show]),
    [['C:\\tools\\claude.exe', ['auth', 'login'], 'Sign in to Claude', false]],
  );
  const waiting = await until('claude', 'waiting');
  assert.equal(waiting.signIn?.where, 'browser');
  assert.equal(waiting.signIn?.title, 'Sign in to Claude');
  signedIn = true;
  await until('claude', 'done');
  await until('claude', null);
});

test('closing the window too early says so, and trying again works', async () => {
  await post('/api/connections/claude/signin');
  await until('claude', 'waiting');
  opened[0]?.end();
  await until('claude', 'closed');
  await post('/api/connections/claude/signin');
  await until('claude', 'waiting');
  signedIn = true;
  opened[1]?.end();
  await until('claude', 'done');
});

test('cancel closes the window; a second click closes the first one', async () => {
  await post('/api/connections/claude/signin');
  await post('/api/connections/claude/signin');
  assert.deepEqual(
    opened.map((w) => w.closed),
    [true, false],
  );
  await post('/api/connections/claude/signin', { cancel: true });
  assert.equal(opened[1]?.closed, true);
  assert.equal((await card('claude')).signIn, null);
});

test('it does not wait for ever', async () => {
  const never = new Promise<void>(() => {});
  let late: () => void = () => {};
  const said = new Promise<void>((r) => (late = r));
  const s = createSignIns({ everyMs: 5, maxMs: 40, ready: async () => false, installed: () => true, done: () => {}, changed: (id) => s.view(id)?.state === 'late' && late() });
  s.signIn('claude', { ended: never, close: () => {} }, { where: 'browser', title: 'Sign in to Claude', untilClosed: false });
  assert.equal(s.view('claude')?.state, 'waiting');
  await said;
  s.close();
  assert.equal(s.view('claude'), null);
});

test('OpenCode asks in its own window, so that window shows and only its end counts', async () => {
  signedIn = true;
  await post('/api/connections/opencode-free/signin');
  assert.equal(opened[0]?.show, true);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal((await until('opencode-free', 'waiting')).signIn?.where, 'window');
  opened[0]?.end();
  await until('opencode-free', 'done');
});

test('no program yet: it says so, then notices when you installed it', async () => {
  tool = null;
  assert.equal((await post('/api/connections/claude/signin')).status, 404);
  assert.equal((await post('/api/connections/claude/signin', { getting: true })).status, 202);
  assert.equal((await until('claude', 'getting')).installed, false);
  tool = 'C:\\tools\\claude.exe';
  assert.equal((await until('claude', null)).installed, true);
  assert.equal(opened.length, 0, 'installing alone signs nobody in');
});

test('the real window gives the program a real console, and ends with it', { skip: process.platform !== 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pipdo console '));
  const out = join(dir, 'tty.json');
  writeFileSync(join(dir, 'ask.cjs'), `require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify([process.stdin.isTTY, process.stdout.isTTY]))`);
  await openConsole(process.execPath, [join(dir, 'ask.cjs')], 'Pipdo test').ended.catch(() => {});
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), [true, true]);
});
