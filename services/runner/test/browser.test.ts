import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { BrowserContext } from 'playwright-core';
import { fixtureRows, startPortal } from '../fixtures/portal.ts';
import { exportReport, openProfile } from '../src/browser.ts';
import type { PortalSource } from '../src/browser.ts';
import { verifyReport } from '../src/contract.ts';
import { StepError } from '../src/errors.ts';
import { formatUnits } from '../src/decimal.ts';
import { summarize } from '../src/summary.ts';

const DATE = '2026-12-14';
const contract = { columns: { date: 'Date', campaign: 'Campaign', spend: 'Spend', leads: 'Leads' }, minRows: 1 };
let portal: Awaited<ReturnType<typeof startPortal>>;
let context: BrowserContext;
let source: PortalSource;
const dir = mkdtempSync(join(tmpdir(), 'cmj-browser-'));

const admin = (patch: object) => fetch(`${portal.url}/__admin/state`, { method: 'POST', body: JSON.stringify(patch) }).then((r) => r.json());
const run = (name: string, allowed = [portal.url]) => exportReport(context, { source, reportDate: DATE, allowedOrigins: allowed, downloadTo: join(dir, `${name}.csv`), timeoutMs: 15_000 });
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'no error';
  } catch (e) {
    return e instanceof StepError ? e.code : `unexpected: ${(e as Error).message}`;
  }
};

before(async () => {
  portal = await startPortal(0);
  source = { url: `${portal.url}/reports/campaigns`, dateLabel: 'Report date', applyButton: 'Apply', exportButton: 'Export CSV', totalTestId: 'total-spend', signInPath: '/login' };
  context = await openProfile(join(dir, 'profile'), { headless: true });
});

after(async () => {
  await context?.close();
  portal?.server.close();
});

test('signed out: the step stops with signin_required and types no password', async () => {
  assert.equal(await code(run('signed-out')), 'signin_required');
});

test('after the user signs in, the export downloads, verifies and matches the on-screen total', async () => {
  // The test plays the user here; the runner itself never fills the sign-in form.
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(`${portal.url}/login`);
  await page.getByLabel('Username').fill('demo');
  await page.getByLabel('Password').fill('demo');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/reports\/campaigns/);

  const r = await run('good');
  assert.ok(existsSync(r.csvPath));
  assert.equal(r.sha256.length, 64);
  const v = verifyReport(readFileSync(r.csvPath, 'utf8'), contract, DATE);
  assert.equal(v.ok, true, JSON.stringify(v.problems));
  assert.equal(v.rows.length, fixtureRows(DATE).length);
  assert.equal(formatUnits(summarize(v.rows).spend).replace(/,/g, ''), r.displayedTotal);
});

test('a renamed column downloads fine but fails verification', async () => {
  await admin({ renameColumn: ['Leads', 'Conversions'] });
  const r = await run('renamed');
  const v = verifyReport(readFileSync(r.csvPath, 'utf8'), contract, DATE);
  assert.equal(v.problems[0]?.code, 'missing_column');
  await admin({ reset: true });
});

test('portal down gives portal_unreachable', async () => {
  await admin({ down: true });
  assert.equal(await code(run('down')), 'portal_unreachable');
  await admin({ reset: true });
});

test('a site outside the allow-list is refused before any request', async () => {
  assert.equal(await code(run('blocked', ['https://example.com'])), 'origin_not_allowed');
});
