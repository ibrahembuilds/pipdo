import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import type { Server } from 'node:net';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { signedOut } from '../../../packages/model-hub/src/providers/claude-code.ts';
import type { ProviderConfig } from '../../../packages/model-hub/src/config.ts';
import { plainError } from '../src/agent-service.ts';
import type { AgentView, ConnectionsView } from '../src/api-types.ts';
import type { AppServer } from '../src/server.ts';
import { createAppServer } from '../src/server.ts';

/** A brand-new PC: no AI app installed, no key saved, and another program already on the practice port. */
const home = mkdtempSync(join(tmpdir(), 'pipdo-first-'));
const TOKEN = 'first-run-token-0123456789';
let app: AppServer;
let blocker: Server;

const api = (path: string, body?: object) =>
  fetch(`${app.url}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-cmj-token': TOKEN, ...(body ? { 'content-type': 'application/json', origin: app.url } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
const errorOf = async (r: Response) => ((await r.json()) as { error: string }).error;

before(async () => {
  for (const k of ['PATH', 'Path']) if (process.env[k] !== undefined) process.env[k] = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  for (const k of ['USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA']) process.env[k] = home;
  for (const k of ['OPENROUTER_API_KEY', 'GEMINI_API_KEY']) delete process.env[k];

  // Holds the port, and hangs up on anyone who tries to talk to it.
  blocker = createServer((s) => s.destroy());
  await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r));
  const port = (blocker.address() as { port: number }).port;
  mkdirSync(join(home, 'workflows'), { recursive: true });
  const wf = JSON.parse(
    (await import('node:fs')).readFileSync(resolve(import.meta.dirname, '..', '..', '..', 'workflows', 'campaign-daily.fixture.json'), 'utf8').replaceAll('127.0.0.1:4777', `127.0.0.1:${port}`),
  );
  writeFileSync(join(home, 'workflows', 'practice.json'), JSON.stringify(wf));

  const example = JSON.parse((await import('node:fs')).readFileSync(resolve(import.meta.dirname, '..', '..', '..', 'config', 'models.example.json'), 'utf8')) as Record<string, unknown>;
  writeFileSync(join(home, 'models.json'), JSON.stringify({ ...example, dataDir: join(home, 'data') }));
  app = await createAppServer({ home, token: TOKEN, practice: true, uiDir: join(home, 'ui'), hubConfig: join(home, 'models.json'), agent: { warm: false } });
});

after(async () => {
  await app?.close();
  blocker?.close();
});

test('another program on the practice port does not stop Pipdo from opening', async () => {
  assert.equal(app.practiceUrl, null);
  assert.equal((await api('/api/overview')).status, 200);
});

test('with nothing connected, no AI is offered or picked, and a task says what to do', async () => {
  const v = (await (await api('/api/agent')).json()) as AgentView;
  assert.deepEqual(v.brains, []);
  assert.equal(v.brain, null);
  const r = await api('/api/agent/run', { task: 'rename my invoices by date', mode: 'drive' });
  assert.equal(r.status, 409);
  assert.match(await errorOf(r), /Connect an AI first/);
  const picked = await api('/api/agent/run', { task: 'rename my invoices by date', mode: 'drive', brain: 'claude' });
  assert.equal(picked.status, 409);
  assert.match(await errorOf(picked), /Claude is not connected yet/);
});

test('Connections names the right app, links to its official page and never shows raw errors', async () => {
  const v = (await (await api('/api/connections?refresh=1')).json()) as ConnectionsView;
  assert.equal(v.agentBrain, null, 'nothing drives the screen yet');
  const by = Object.fromEntries(v.providers.map((p) => [p.id, p]));
  assert.equal(by.claude?.installed, false);
  assert.equal(by.claude?.getUrl, 'https://claude.com/product/claude-code');
  assert.match(by.claude?.detail ?? '', /^Claude Code isn’t on this PC yet/);
  assert.match(by['gemma-free']?.detail ?? '', /^OpenCode isn’t on this PC yet/, 'Gemma runs through OpenCode');
  assert.equal(by.gemini?.installed, true, 'a key needs no program');
  for (const p of v.providers) assert.doesNotMatch(p.detail, /^\[|fetch failed|not found/);

  const signin = await api('/api/connections/opencode-free/signin', {});
  assert.equal(signin.status, 404);
  assert.match(await errorOf(signin), /^OpenCode isn’t on this PC yet/);
  const tried = (await (await api('/api/connections/claude/test', {})).json()) as { ok: boolean; error: string };
  assert.equal(tried.ok, false);
  assert.match(tried.error, /^Claude Code isn’t on this PC yet/);
  const after = (await (await api('/api/connections?refresh=1')).json()) as ConnectionsView;
  assert.equal(after.providers.find((p) => p.id === 'claude')?.usageToday.calls, 0, 'a test that never ran is not counted');
});

test('raw service errors become plain words', () => {
  const claude: ProviderConfig = { id: 'claude', type: 'claude-code' };
  const ollama: ProviderConfig = { id: 'ollama', type: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1', model: 'gemma3:4b', local: true };
  const router: ProviderConfig = { id: 'openrouter', type: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1', apiKeyEnv: 'X', model: 'openrouter/auto' };
  assert.match(plainError(claude, '[claude] Claude Code not found'), /isn’t on this PC yet/);
  assert.match(plainError(claude, 'found Claude Code but not logged in'), /not signed in/);
  assert.match(plainError(ollama, '[ollama] request failed: fetch failed'), /^Ollama isn’t running/);
  assert.match(plainError(router, '[openrouter] request failed: fetch failed'), /internet connection/);
  assert.match(plainError(router, '[openrouter] HTTP 401'), /refused the key/);
  assert.match(plainError(router, '[openrouter] HTTP 429'), /Try again later/);
  assert.equal(plainError(router, '[openrouter] empty answer'), 'empty answer', 'unknown errors keep their words');
});

test('Claude Code counts as signed out only when it says so', () => {
  assert.equal(signedOut('{"loggedIn": false}'), true);
  assert.equal(signedOut('{"loggedIn": true, "email": "x"}'), false);
  assert.equal(signedOut('error: unknown command auth'), false);
});
