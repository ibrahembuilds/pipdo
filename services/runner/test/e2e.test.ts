import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startPortal } from '../fixtures/portal.ts';
import { openProfile } from '../src/browser.ts';
import { openStore, runWorkflow, workspaceDir } from '../src/runner.ts';
import type { Workflow } from '../src/workflow.ts';
import { loadWorkflow } from '../src/workflow.ts';

const REPO = join(import.meta.dirname, '..', '..', '..');
const home = mkdtempSync(join(tmpdir(), 'cmj-e2e-'));
let portal: Awaited<ReturnType<typeof startPortal>>;
let wfPath: string;
let wf: Workflow;

const exports = async () => ((await (await fetch(`${portal.url}/__admin/stats`)).json()) as { exports: number }).exports;
const admin = (patch: object) => fetch(`${portal.url}/__admin/state`, { method: 'POST', body: JSON.stringify(patch) });
const run = (date: string, extra: Partial<Parameters<typeof runWorkflow>[0]> = {}) => runWorkflow({ workflow: wf, date, mode: 'run', home, display: false, ...extra });

before(async () => {
  portal = await startPortal(0);
  const base = JSON.parse(readFileSync(join(REPO, 'workflows', 'campaign-daily.fixture.json'), 'utf8')) as Workflow;
  base.source.url = `${portal.url}/reports/campaigns`;
  base.permissions.origins = [portal.url];
  mkdirSync(join(home, 'workflows'), { recursive: true });
  wfPath = join(home, 'workflows', 'campaign.json');
  writeFileSync(wfPath, JSON.stringify(base, null, 2));
  wf = loadWorkflow(wfPath, home);
});

after(() => portal?.server.close());

test('1. signed out: the run parks in Needs You with signin_required', async () => {
  const out = await run('2026-12-10');
  assert.equal(out.needsYou?.code, 'signin_required');
  const store = openStore(home, wf.workspace);
  assert.equal(store.needsYou().length, 1);
  store.close();
});

test('2. after the user signs in, resuming verifies the run and writes every deliverable', async () => {
  const ctx = await openProfile(join(workspaceDir(home, wf.workspace), 'browser-profile'), { headless: true });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(`${portal.url}/login`); // the test plays the user signing in
  await page.getByLabel('Username').fill('demo');
  await page.getByLabel('Password').fill('demo');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/reports/);
  await ctx.close();

  const before = await exports();
  const out = await run('2026-12-10');
  assert.equal(out.needsYou, undefined, out.needsYou?.reason);
  assert.equal(out.resumed, true);
  assert.equal(out.run.state, 'verified');
  assert.equal((await exports()) - before, 1);
  const dir = join(home, 'output', 'demo-fixture');
  for (const f of ['campaign-report-2026-12-10.csv', 'campaign-report-2026-12-10.txt', 'client-update-2026-12-10.txt', 'receipt-2026-12-10.md']) assert.ok(existsSync(join(dir, f)), f);
  const receipt = readFileSync(out.receiptPath ?? '', 'utf8');
  assert.match(receipt, /AI calls: \*\*0\*\*/);
  assert.match(receipt, /Total matches the portal's on-screen total/);
  assert.match(readFileSync(join(dir, 'client-update-2026-12-10.txt'), 'utf8'), /never sends this/);
});

test('3. running a verified date again does nothing: no download, no rewritten file', async () => {
  const file = join(home, 'output', 'demo-fixture', 'campaign-report-2026-12-10.txt');
  const mtime = statSync(file).mtimeMs;
  const before = await exports();
  const out = await run('2026-12-10');
  assert.equal(out.already, true);
  assert.equal(await exports(), before);
  assert.equal(statSync(file).mtimeMs, mtime);
});

test('3b. an explicit --redo reopens a verified run and redoes only the named step', async () => {
  const before = await exports();
  const out = await run('2026-12-10', { redo: ['receipt'] });
  assert.equal(out.run.state, 'verified');
  assert.equal(out.resumed, true);
  assert.deepEqual(out.reusedSteps, ['export', 'verify', 'summary', 'draft', 'display']);
  assert.equal(await exports(), before, 'no download');
});

test('4. a real crash after the summary resumes from the checkpoint without downloading again', async () => {
  const before = await exports();
  // Async spawn: the fixture portal lives in this process, so blocking here would starve it.
  const child = await new Promise<{ status: number | null; output: string }>((resolve) => {
    const p = spawn(process.execPath, [join(REPO, 'services', 'runner', 'src', 'cli.ts'), 'run', wfPath, '--date', '2026-12-11', '--no-display'], {
      env: { ...process.env, CMJ_HOME: home, CMJ_CRASH_AFTER: 'summary' },
    });
    let output = '';
    p.stdout.on('data', (d) => (output += d));
    p.stderr.on('data', (d) => (output += d));
    p.on('close', (status) => resolve({ status, output }));
  });
  assert.equal(child.status, 86, child.output);
  assert.equal((await exports()) - before, 1);

  const out = await run('2026-12-11');
  assert.equal(out.run.state, 'verified', out.needsYou?.reason);
  assert.equal(out.resumed, true);
  assert.deepEqual(out.reusedSteps, ['export', 'verify', 'summary']);
  assert.equal((await exports()) - before, 1, 'no second download after the crash');
});

test('5. a renamed column parks the run; a new workflow revision with the mapping fixes it without re-downloading', async () => {
  await admin({ renameColumn: ['Leads', 'Conversions'] });
  const out = await run('2026-12-12');
  assert.equal(out.needsYou?.code, 'report_invalid');
  assert.match(out.needsYou?.reason ?? '', /"Leads" is missing.*Conversions/);
  assert.match(out.needsYou?.action ?? '', /column mapping/);
  await admin({ reset: true });

  const before = await exports();
  const fixed: Workflow = { ...wf, revision: wf.revision + 1, contract: { ...wf.contract, columns: { ...wf.contract.columns, leads: 'Conversions' } } };
  const again = await runWorkflow({ workflow: fixed, date: '2026-12-12', mode: 'run', home, display: false });
  assert.equal(again.run.state, 'verified', again.needsYou?.reason);
  assert.equal(await exports(), before, 'reused the downloaded CSV');
});

test('6. portal down parks the run; when it is back, resuming verifies', async () => {
  await admin({ down: true });
  assert.equal((await run('2026-12-13')).needsYou?.code, 'portal_unreachable');
  await admin({ reset: true });
  assert.equal((await run('2026-12-13')).run.state, 'verified');
});

test('7. CSV disagreeing with the on-screen total parks the run; --redo export fixes it', async () => {
  await admin({ totalOffset: '1.00' });
  const out = await run('2026-12-14');
  assert.equal(out.needsYou?.code, 'total_mismatch');
  await admin({ reset: true });
  const still = await run('2026-12-14');
  assert.equal(still.needsYou?.code, 'total_mismatch', 'the stale checkpoint still holds the old on-screen total');
  const redone = await run('2026-12-14', { redo: ['export'] });
  assert.equal(redone.run.state, 'verified', redone.needsYou?.reason);
});

test('8. rehearsal never touches the real run: separate key and separate folder', async () => {
  const out = await runWorkflow({ workflow: wf, date: '2026-12-10', mode: 'rehearsal', home });
  assert.equal(out.run.state, 'verified');
  assert.equal(out.already, false);
  assert.match(out.receiptPath ?? '', /rehearsal/);
  const rehearsalDirs = readdirSync(join(home, 'output', 'demo-fixture', 'rehearsal'));
  assert.equal(rehearsalDirs.length, 1);
  assert.match(readFileSync(out.receiptPath ?? '', 'utf8'), /Rehearsal: not shown/);
});
