import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { StepError } from '../src/errors.ts';
import { assertInside, writeFileAtomic } from '../src/files.ts';
import { runUia, sameText, showInNotepad } from '../src/windows.ts';

const root = mkdtempSync(join(tmpdir(), 'cmj-files-'));

test('atomic write lands inside the approved folder and returns its hash', () => {
  const out = join(root, 'output');
  const r = writeFileAtomic(join(out, 'a', 'summary.txt'), 'hello\r\n', [out]);
  assert.equal(readFileSync(r.path, 'utf8'), 'hello\r\n');
  assert.equal(r.sha256.length, 64);
});

test('writes outside approved folders are refused, including via ..', () => {
  const out = join(root, 'output2');
  mkdirSync(out, { recursive: true });
  assert.throws(() => assertInside(join(out, '..', 'escape.txt'), [out]), (e: unknown) => e instanceof StepError && e.code === 'folder_not_allowed');
  assert.throws(() => writeFileAtomic(join(root, 'elsewhere.txt'), 'x', [out]), /outside this workflow's approved folders/);
});

test('Notepad text comparison ignores \\r vs \\r\\n and a trailing newline', () => {
  assert.ok(sameText('a\rb\r', 'a\r\nb\r\n'));
  assert.ok(!sameText('a\rb', 'a\nc'));
});

// Opens a real Notepad tab for a moment, then closes only that tab. Set CMJ_SKIP_DESKTOP=1 to skip.
test('Notepad shows the file and UI Automation reads back the same text', { skip: process.platform !== 'win32' || process.env.CMJ_SKIP_DESKTOP === '1' }, async () => {
  // Non-ASCII on purpose: the first live run failed read-back on "·" (PowerShell console code page).
  const text = `Copy My Job desktop test · ${Date.now()} — café\r\nTotal spend: RM 1,234.50\r\n`;
  const { path } = writeFileAtomic(join(root, 'output3', `cmj-native-test-${process.pid}.txt`), text, [join(root, 'output3')]);
  try {
    const r = await showInNotepad(path, text);
    assert.equal(r.verified, true, r.reason);
    assert.equal(r.pattern, 'TextPattern');
  } finally {
    const c = await runUia('close', path);
    assert.equal(c.ok, true, c.reason);
  }
});
