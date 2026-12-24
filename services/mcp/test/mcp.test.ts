import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { Brain, Shot, TurnOutput } from '../../agent/src/brains.ts';
import type { Capture, PointInfo, UiElement, WindowInfo } from '../../agent/src/helper.ts';
import type { ScreenHelper } from '../../app-server/src/agent-service.ts';
import type { AgentView, ConnectionsView } from '../../app-server/src/api-types.ts';
import type { AppServer } from '../../app-server/src/server.ts';
import { createAppServer } from '../../app-server/src/server.ts';
import { readEndpoint } from '../src/endpoint.ts';
import { createPipdoMcp, PROTOCOLS, TOOLS } from '../src/server.ts';

const TOKEN = 'test-token-mcp-window-0123456789';
const home = mkdtempSync(join(tmpdir(), 'pipdo-mcp-'));
const endpoint = join(home, 'local', 'Pipdo', 'mcp-endpoint.json');
const NOTEPAD: WindowInfo = { hwnd: 42, title: 'Untitled - Notepad', pid: 7, process: 'Notepad', exe: 'C:\\Windows\\notepad.exe', x: 0, y: 0, w: 900, h: 600, minimized: false, foreground: true };

class FakeHelper extends EventEmitter implements ScreenHelper {
  alive = true;
  els: UiElement[] = [{ i: 1, role: 'button', name: 'Export', x: 100, y: 100, w: 60, h: 30 }];
  async capture(): Promise<Capture> {
    return { image: 'AAAA', mime: 'image/jpeg', w: 1366, h: 768, x: 0, y: 0, screenW: 1366, screenH: 768, screen: 0, cursorX: 1, cursorY: 1, ms: 1, window: NOTEPAD };
  }
  async elements() {
    return { elements: this.els, partial: false, window: NOTEPAD };
  }
  async windows() {
    return [NOTEPAD];
  }
  async call<T>(cmd: string): Promise<T> {
    if (cmd === 'foreground') return { window: NOTEPAD } as T;
    if (cmd === 'fromPoint' || cmd === 'focused') return { role: 'button', name: 'Export' } as PointInfo as T;
    if (cmd === 'element') return { exists: true, name: 'Export', x: 100, y: 100, w: 60, h: 30 } as T;
    return {} as T;
  }
  async pill() {
    return {};
  }
  async confirm() {
    return { allow: false, by: 'timeout' };
  }
  async arm() {
    return {};
  }
  async icon() {
    return null as unknown as string;
  }
  close() {
    this.alive = false;
  }
}

let script: string[] = [];
class FakeBrain implements Brain {
  readonly id = 'claude';
  readonly model = 'test';
  readonly stateful = true;
  async turn(_text: string, _shot: Shot, onText: (c: string) => void, signal: AbortSignal): Promise<TurnOutput> {
    const r = script.shift() ?? 'wait 2000';
    await new Promise((res) => setTimeout(res, 20));
    if (signal.aborted) throw new Error('Stopped.');
    onText(r);
    return { text: r, ms: 20 };
  }
  close() {}
}

let app: AppServer;
const window = (path: string, body?: object) =>
  fetch(`${app.url}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-cmj-token': TOKEN, ...(body ? { 'content-type': 'application/json', origin: app.url } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });

let nextId = 1;
const mcp = createPipdoMcp({ endpointFile: endpoint, pollMs: 25 });
const rpc = (method: string, params?: object) => mcp.handle({ jsonrpc: '2.0', id: nextId++, method, params: params as Record<string, unknown> });
async function callTool(name: string, args: object = {}) {
  const r = (await rpc('tools/call', { name, arguments: args })) as { result: { content: { text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean } };
  return { text: r.result.content.map((c) => c.text).join('\n'), data: r.result.structuredContent, isError: r.result.isError === true };
}

before(async () => {
  const dataDir = join(home, 'data');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(
    join(home, 'models.json'),
    JSON.stringify({
      dataDir,
      policy: { mode: 'approved-cloud', allowPaid: false, allowMayTrain: false },
      council: { seats: ['claude'], chairman: 'claude' },
      providers: [{ id: 'claude', type: 'claude-code', billing: 'subscription', command: join(home, 'no-claude.exe') }],
    }),
  );
  app = await createAppServer({
    home,
    token: TOKEN,
    display: false,
    uiDir: join(home, 'ui'),
    workflowFiles: [],
    hubConfig: join(home, 'models.json'),
    mcpEndpointFile: endpoint,
    agent: { startHelper: async () => new FakeHelper(), makeBrain: () => new FakeBrain(), warm: false },
  });
});

after(async () => {
  await app?.close();
});

test('initialize, tools/list, ping and unknown methods follow MCP', async () => {
  const init = (await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test-client', version: '1' } })) as { result: { protocolVersion: string; serverInfo: { name: string }; capabilities: { tools: object } } };
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(init.result.serverInfo.name, 'pipdo');
  assert.ok(init.result.capabilities.tools);
  const future = (await mcp.handle({ jsonrpc: '2.0', id: 'x', method: 'initialize', params: { protocolVersion: '2099-01-01', clientInfo: { name: 'test-client' } } })) as { result: { protocolVersion: string } };
  assert.equal(future.result.protocolVersion, PROTOCOLS[0], 'unknown versions get the newest one we speak');

  const list = (await rpc('tools/list')) as { result: { tools: typeof TOOLS } };
  assert.deepEqual(
    list.result.tools.map((t) => t.name),
    ['pipdo_do_task', 'pipdo_show_me', 'pipdo_ask_screen', 'pipdo_status', 'pipdo_reply', 'pipdo_pause', 'pipdo_stop'],
  );
  for (const t of list.result.tools) assert.equal(t.inputSchema.type, 'object');

  assert.deepEqual(((await rpc('ping')) as { result: object }).result, {});
  assert.equal(((await rpc('resources/list')) as { error: { code: number } }).error.code, -32601);
  assert.equal(await mcp.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null, 'notifications get no reply');
  const unknown = (await rpc('tools/call', { name: 'pipdo_format_disk', arguments: {} })) as { error: { code: number } };
  assert.equal(unknown.error.code, -32602);
});

test('with the switch off there is no endpoint and tools explain how to turn it on', async () => {
  assert.equal(existsSync(endpoint), false);
  const r = await callTool('pipdo_status');
  assert.equal(r.isError, true);
  assert.match(r.text, /Connections/);
  const view = (await (await window('/api/connections')).json()) as ConnectionsView;
  assert.equal(view.mcp.on, false);
  assert.match(view.mcp.script, /services[\\/]mcp[\\/]src[\\/]server\.ts$/);
});

test('switched on, Claude Code can run a task and Pipdo records who asked', async () => {
  const on = await window('/api/connections/mcp', { on: true });
  assert.equal(on.status, 200, await on.clone().text());
  const ep = readEndpoint(endpoint);
  assert.ok(ep, 'the endpoint is published');
  assert.equal(ep.url, app.url);
  assert.notEqual(ep.token, TOKEN, 'MCP gets its own secret, never the window token');

  script = ['click #1', 'done "Trimmed the video and exported it."'];
  const r = await callTool('pipdo_do_task', { task: 'In Clipchamp, trim interview.mp4 to one minute and export it', wait_seconds: 20 });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /: Done\./);
  assert.match(r.text, /Trimmed the video/);
  assert.equal(r.data?.state, 'done');

  const v = (await (await window('/api/agent')).json()) as AgentView;
  assert.equal(v.recent[0]?.via, 'test-client');
});

test('a question comes back to the caller, and pipdo_reply answers it', async () => {
  script = ['ask "Which video: launch-final.mp4 or launch-v2.mp4?"', 'done "Cut launch-final.mp4 to one minute."'];
  const asked = await callTool('pipdo_do_task', { task: 'Cut the launch video to one minute', wait_seconds: 20 });
  assert.equal(asked.isError, false, asked.text);
  assert.match(asked.text, /Pipdo asks: “Which video/);
  assert.match(asked.text, /never guess/);
  const id = String(asked.data?.id);

  const sent = await callTool('pipdo_reply', { text: 'launch-final.mp4' });
  assert.equal(sent.isError, false, sent.text);
  const done = await callTool('pipdo_status', { task_id: id, wait_seconds: 20 });
  assert.match(done.text, /: Done\./);
  assert.match(done.text, /launch-final/);
});

test('the caller can choose background, and pause and continue the task', async () => {
  script = ['wait 300', 'done "Filled in the form."'];
  const started = await callTool('pipdo_do_task', { task: 'Fill in the expense form', how: 'background', wait_seconds: 0 });
  assert.equal(started.isError, false, started.text);
  assert.equal(started.data?.mode, 'background');
  const paused = await callTool('pipdo_pause', { on: true });
  assert.equal(paused.isError, false, paused.text);
  const now = await callTool('pipdo_status', {});
  assert.match(now.text, /Paused by the user/);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(((await (await window('/api/agent')).json()) as AgentView).running?.state, 'running', 'it waits while paused');
  assert.equal((await callTool('pipdo_pause', { on: false })).isError, false);
  const done = await callTool('pipdo_status', { task_id: String(started.data?.id), wait_seconds: 20 });
  assert.match(done.text, /: Done\./);
  const bad = await callTool('pipdo_do_task', { task: 'x', how: 'sideways' });
  assert.equal(bad.isError, true);
});

test('the MCP secret reaches only the task routes, never from a web page', async () => {
  const ep = readEndpoint(endpoint);
  assert.ok(ep);
  const asMcp = (path: string, init: RequestInit = {}) => fetch(`${app.url}${path}`, { ...init, headers: { 'x-pipdo-mcp': ep.token, 'content-type': 'application/json', ...(init.headers as Record<string, string>) } });

  assert.equal((await asMcp('/api/agent')).status, 200);
  assert.equal((await asMcp('/api/connections')).status, 403, 'cannot read connections');
  assert.equal((await asMcp('/api/connections/paid', { method: 'POST', body: '{"on":true}' })).status, 403, 'cannot switch on paid services');
  assert.equal((await asMcp('/api/connections/mcp', { method: 'POST', body: '{"on":true}' })).status, 403, 'cannot change its own switch');
  assert.equal((await asMcp('/api/agent', { headers: { origin: 'https://evil.example' } })).status, 403, 'never from a web page');
  assert.equal((await fetch(`${app.url}/api/agent`, { headers: { 'x-pipdo-mcp': TOKEN } })).status, 401, 'the window token is not an MCP token');
  assert.equal((await asMcp('/api/agent/run', { method: 'POST', body: JSON.stringify({ task: 'x', via: 'someone else' }), headers: { 'content-type': 'text/plain' } })).status, 415);
});

test('switching off removes the endpoint and locks the door; closing the app does too', async () => {
  const ep = readEndpoint(endpoint);
  assert.ok(ep);
  assert.equal((await window('/api/connections/mcp', { on: false })).status, 200);
  assert.equal(existsSync(endpoint), false);
  assert.equal((await fetch(`${app.url}/api/agent`, { headers: { 'x-pipdo-mcp': ep.token } })).status, 401);
  assert.equal((await callTool('pipdo_status')).isError, true);

  assert.equal((await window('/api/connections/mcp', { on: true })).status, 200);
  assert.ok(existsSync(endpoint));
  const saved = JSON.parse(readFileSync(join(home, 'data', 'connections.json'), 'utf8')) as { mcpAccess?: boolean };
  assert.equal(saved.mcpAccess, true, 'the choice is kept for the next launch');
  await app.close();
  assert.equal(existsSync(endpoint), false, 'quitting Pipdo removes the endpoint');
  const gone = await callTool('pipdo_status');
  assert.equal(gone.isError, true);
});
