import assert from 'node:assert/strict';
import { test } from 'node:test';
import { predictTask } from '../src/predict.ts';

const now = Date.now();
const runs = (...names: string[]) => names.map((task, i) => ({
  task, startedAt: new Date(now - 60000 * i).toISOString(), mode: 'drive', state: 'done',
}));

test('suggest the usual follow-up only after two consistent transitions', () => {
  const history = runs('Open Notes', 'New tab', 'Open Notes', 'New tab', 'Open Notes');
  assert.equal(predictTask(history, [], '')?.text, 'New tab');
  assert.equal(predictTask(history.slice(0, 3), [], ''), null);
  assert.equal(predictTask(history, [], '', now + 3600000), null);
  assert.equal(predictTask(runs('a','b','a','c','a','b','a','c','a'), [], ''), null);
});

test('completion favours pins, ignores preview runs, attachments and sensitive tasks', () => {
  const history = runs('Open Notes', 'Open mail', 'Open password manager', 'Open this attachment');
  history[1]!.mode = 'watch';
  Object.assign(history[3]!, { examples: ['note.txt'] });
  assert.equal(predictTask(history, ['Open VLC'], 'ope')?.text, 'Open VLC');
  assert.equal(predictTask(history, [], 'open N')?.text, 'Open Notes');
  for (const typed of ['op', 'Open ma', 'Open password', 'Open this']) assert.equal(predictTask(history, [], typed), null);
});
