import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startPortal } from '../../runner/fixtures/portal.ts';
import { openProfile } from '../../runner/src/browser.ts';
import { workspaceDir } from '../../runner/src/runner.ts';
import type { Workflow } from '../../runner/src/workflow.ts';
import type { Overview, RunDetail, ServerEvent } from '../src/api-types.ts';
import type { AppServer } from '../src/server.ts';
import { createAppServer } from '../src/server.ts';

const REPO = join(import.meta.dirname, '..', '..', '..');
const TOKEN = 'test-token-0123456789abcdef';
const home = mkdtempSync(join(tmpdir(), 'cmj-app-'));
let portal: Awaited<ReturnType<typeof startPortal>>;
let app: AppServer;
let wf: Workflow;
const events: ServerEvent[] = [];
const opened: string[] = [];
let stream: AbortController;

const api = (path: string, init: RequestInit = {}) =>
  fetch(`${app.url}${path}`, {
    ...init,
    headers: { 'x-cmj-token': TOKEN, ...(init.body ? { 'content-type': 'application/json', origin: app.url } : {}), ...(init.headers as Record<string, string>) },
  });
const post = (path: string, body: object) => api(path, { method: 'POST', body: JSON.stringify(body) });

/** Raw request, so the test can send headers fetch would not (Host) or paths fetch would normalize. */
function raw(path: string, headers: Record<string, string>): Promise<{ status: number; headers: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: app.port, path, headers }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function listen(): Promise<void> {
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
      /* stream closed */
    }
  })();
}

async function waitFor<T extends ServerEvent>(pred: (e: ServerEvent) => e is T, from: number, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const hit = events.slice(from).find(pred);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out waiting for an event');
}
const finished = (e: ServerEvent): e is Extract<ServerEvent, { type: 'finished' }> => e.type === 'finished';

before(async () => {
  portal = await startPortal(0);
  wf = JSON.parse(readFileSync(join(REPO, 'workflows', 'campaign-daily.fixture.json'), 'utf8')) as Workflow;
  wf.source.url = `${portal.url}/reports/campaigns`;
  wf.permissions.origins = [portal.url];
  mkdirSync(join(home, 'workflows'), { recursive: true });
  writeFileSync(join(home, 'workflows', 'campaign.json'), JSON.stringify(wf, null, 2));
  const ui = join(home, 'ui');
  mkdirSync(join(ui, 'assets'), { recursive: true });
  writeFileSync(join(ui, 'index.html'), '<!doctype html><title>t</title>');
  writeFileSync(join(ui, 'assets', 'a.js'), 'export {}');
  app = await createAppServer({ home, token: TOKEN, display: false, uiDir: ui, openFolder: async (folder) => { opened.push(folder); } });
  await listen();
});

after(async () => {
  stream?.abort();
  await app?.close();
  portal?.server.close();
});

test('security: token, host, origin and content type are all required', async () => {
  assert.equal((await fetch(`${app.url}/api/overview`)).status, 401);
  assert.equal((await fetch(`${app.url}/api/overview`, { headers: { 'x-cmj-token': 'wrong' } })).status, 401);
  assert.equal((await raw('/api/overview', { 'x-cmj-token': TOKEN, host: 'evil.example:80' })).status, 403);
  const noOrigin = await fetch(`${app.url}/api/runs`, { method: 'POST', headers: { 'x-cmj-token': TOKEN, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(noOrigin.status, 403);
  const evil = await fetch(`${app.url}/api/runs`, { method: 'POST', headers: { 'x-cmj-token': TOKEN, 'content-type': 'application/json', origin: 'http://evil.example' }, body: '{}' });
  assert.equal(evil.status, 403);
  const text = await fetch(`${app.url}/api/runs`, { method: 'POST', headers: { 'x-cmj-token': TOKEN, 'content-type': 'text/plain', origin: app.url }, body: '{}' });
  assert.equal(text.status, 415);
});

test('static UI: page has a strict CSP, app routes fall back to it, no path escapes the UI folder', async () => {
  const page = await fetch(`${app.url}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'self'/);
  assert.equal((await fetch(`${app.url}/activity`)).status, 200);
  assert.equal((await raw('/%2e%2e/%2e%2e/package.json', {})).status, 404);
  assert.equal((await raw('/assets/..%5c..%5cindex.html', {})).status, 404); // backslashes climb out on Windows: refused
  assert.equal((await fetch(`${app.url}/assets/missing.js`)).status, 404);
});

test('overview lists the workflow as practice, and the ask bar understands instant commands', async () => {
  const o = (await (await api('/api/overview')).json()) as Overview;
  assert.equal(o.workflows.length, 1);
  assert.equal(o.workflows[0]?.practice, true);
  assert.deepEqual(o.workflows[0]?.steps.map((s) => s.id), ['export', 'verify', 'summary', 'draft', 'display', 'receipt']);
  const intent = await (await post('/api/intent', { text: 'rehearse 2026-12-09' })).json();
  assert.deepEqual(intent, { kind: 'run', workflowId: wf.id, date: '2026-12-09', mode: 'rehearsal' });
});

test('a run through the API parks on sign-in, then resumes by id to verified with live step events', async () => {
  let from = events.length;
  assert.equal((await post('/api/runs', { workflowId: wf.id, date: '2026-12-10', mode: 'run' })).status, 202);
  assert.equal((await post('/api/runs', { workflowId: wf.id, date: '2026-12-11' })).status, 409, 'one run at a time');
  const parked = await waitFor(finished, from);
  assert.equal(parked.outcome, 'needs_you');
  assert.equal(parked.run.needs?.code, 'signin_required');
  assert.equal(parked.run.needs?.step, 'export');

  const o = (await (await api('/api/overview')).json()) as Overview;
  assert.equal(o.needsYou.length, 1);

  // The test plays the user signing in, in the workflow's own profile.
  const ctx = await openProfile(join(workspaceDir(home, wf.workspace), 'browser-profile'), { headless: true });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(`${portal.url}/login`);
  await page.getByLabel('Username').fill('demo');
  await page.getByLabel('Password').fill('demo');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/reports/);
  await ctx.close();

  from = events.length;
  assert.equal((await post('/api/runs', { workflowId: wf.id, resume: parked.run.id })).status, 202);
  const done = await waitFor(finished, from);
  assert.equal(done.outcome, 'verified', JSON.stringify(done.run.needs));
  assert.equal(done.run.id, parked.run.id);
  assert.match(done.run.totals?.spend ?? '', /^\d{1,3}(,\d{3})*\.\d{2}$/, 'spend is formatted money');
  const stepEvents = events.slice(from).filter((e) => e.type === 'active' && e.active).map((e) => (e as { active: { steps: { id: string; state: string }[] } }).active.steps.find((s) => s.state === 'running')?.id);
  assert.ok(stepEvents.includes('export') && stepEvents.includes('verify'), 'saw steps running live');

  const detail = (await (await api(`/api/runs/${done.run.id}`)).json()) as RunDetail;
  assert.match(detail.receipt ?? '', /AI calls: \*\*0\*\*/);
  assert.deepEqual(detail.files.map((f) => f.kind).sort(), ['csv', 'draft', 'receipt', 'summary']);
  assert.equal(detail.steps.find((s) => s.id === 'display')?.state, 'skipped');
});

test('Stop cancels a running rehearsal; the run is kept as cancelled, not parked', async () => {
  const from = events.length;
  assert.equal((await post('/api/runs', { workflowId: wf.id, date: '2026-12-12', mode: 'rehearsal' })).status, 202);
  assert.equal((await post('/api/stop', {})).status, 202);
  const end = await waitFor(finished, from);
  assert.equal(end.outcome, 'cancelled');
  assert.equal(end.run.state, 'cancelled');
  assert.equal((await post('/api/stop', {})).status, 409, 'nothing left to stop');
});

test('bad input is refused with a plain message', async () => {
  assert.equal((await post('/api/runs', { workflowId: 'nope' })).status, 404);
  assert.equal((await post('/api/runs', { workflowId: wf.id, date: 'next week' })).status, 400);
  assert.equal((await post('/api/runs', { workflowId: wf.id, redo: ['format-disk'] })).status, 400);
  assert.equal((await post('/api/open', { runId: '00000000-0000-0000-0000-000000000000', kind: 'csv' })).status, 404);
});

test('Open Pipdo folder shows the folder Pipdo runs from, whatever the page sends', async () => {
  assert.equal((await post('/api/source-folder', { folder: 'C:\\Windows' })).status, 200);
  assert.deepEqual(opened, [REPO]);
});
