import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDate, parseIntent } from '../src/intent.ts';

const wfs = [{ id: 'campaign-daily', name: 'Campaign daily report', today: '2026-12-16' }];

test('dates: relative words, ISO, day-month both ways, future month-day means last year, impossible dates rejected', () => {
  assert.equal(parseDate('run yesterday', '2026-12-16'), 'yesterday');
  assert.equal(parseDate("today's report", '2026-12-16'), 'today');
  assert.equal(parseDate('for 2026-12-14 please', '2026-12-16'), '2026-12-14');
  assert.equal(parseDate('14 dec', '2026-12-16'), '2026-12-14');
  assert.equal(parseDate('Dec 3rd', '2026-12-16'), '2026-12-03');
  assert.equal(parseDate('the 20th of december', '2026-12-16'), '2025-12-20');
  assert.equal(parseDate('31 feb', '2026-12-16'), null);
  assert.equal(parseDate('2026-02-30', '2026-12-16'), null);
  assert.equal(parseDate('no date here', '2026-12-16'), null);
});

test('run intents pick the mode only when the words say so', () => {
  assert.deepEqual(parseIntent('run yesterday', wfs), { kind: 'run', workflowId: 'campaign-daily', date: 'yesterday', mode: null });
  assert.deepEqual(parseIntent('Rehearse 14 Dec', wfs), { kind: 'run', workflowId: 'campaign-daily', date: '2026-12-14', mode: 'rehearsal' });
  assert.deepEqual(parseIntent('do the campaign report for real', wfs), { kind: 'run', workflowId: 'campaign-daily', date: 'yesterday', mode: 'run' });
  assert.deepEqual(parseIntent("yesterday's report", wfs), { kind: 'run', workflowId: 'campaign-daily', date: 'yesterday', mode: null });
});

test('other instant commands, and unknown text stays unknown', () => {
  assert.deepEqual(parseIntent('stop', wfs), { kind: 'stop' });
  assert.deepEqual(parseIntent('sign in to the portal', wfs), { kind: 'signin', workflowId: 'campaign-daily' });
  assert.deepEqual(parseIntent('what needs me?', wfs), { kind: 'go', to: 'needs' });
  assert.deepEqual(parseIntent('show past runs', wfs), { kind: 'go', to: 'activity' });
  assert.deepEqual(parseIntent('which models are ready', wfs), { kind: 'go', to: 'models' });
  assert.deepEqual(parseIntent('check the workspace', wfs), { kind: 'go', to: 'check' });
  assert.deepEqual(parseIntent('book me a flight to Penang', wfs), { kind: 'unknown', text: 'book me a flight to Penang' });
  assert.deepEqual(parseIntent('   ', wfs), { kind: 'unknown', text: '   ' });
});

test('with several workflows, the words choose one', () => {
  const two = [...wfs, { id: 'invoice-weekly', name: 'Weekly invoice export', today: '2026-12-16' }];
  assert.equal((parseIntent('run the invoice export', two) as { workflowId: string }).workflowId, 'invoice-weekly');
  assert.equal((parseIntent('run campaign yesterday', two) as { workflowId: string }).workflowId, 'campaign-daily');
});
