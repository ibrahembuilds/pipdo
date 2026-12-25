import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { APP_ROOT, helperOnce, helperOnceSync } from '../src/helper-exe.ts';
import { deleteSecret, hasSecret, loadSecret, readSecret, saveSecret } from '../src/secrets.ts';

const skip = process.platform !== 'win32';
const dir = mkdtempSync(join(tmpdir(), 'pipdo-secrets-'));
const KEY = 'test-key-ü·€-0123456789';

test('a saved key is encrypted on disk and Windows opens it again', { skip }, async () => {
  await saveSecret(dir, 'gemini', `  ${KEY}\n`);
  const kept = readFileSync(join(dir, 'secrets', 'gemini.dpapi'), 'utf8');
  assert.match(kept, /^[A-Za-z0-9+/]+={0,2}$/);
  assert.ok(!Buffer.from(kept, 'base64').includes(Buffer.from('0123456789')));
  // The same bytes under another name: not in memory yet, so both of these ask Windows.
  writeFileSync(join(dir, 'secrets', 'one.dpapi'), kept);
  writeFileSync(join(dir, 'secrets', 'two.dpapi'), `${kept}\r\n`);
  assert.equal(readSecret(dir, 'one'), KEY);
  assert.equal(await loadSecret(dir, 'two'), KEY);
  deleteSecret(dir, 'gemini');
  assert.equal(hasSecret(dir, 'gemini'), false);
  assert.equal(readSecret(dir, 'gemini'), undefined);
});

test('a damaged key says so and never comes back half', { skip }, async () => {
  writeFileSync(join(dir, 'secrets', 'bad.dpapi'), Buffer.from('not encrypted').toString('base64'));
  assert.equal(readSecret(dir, 'bad'), undefined);
  await assert.rejects(loadSecret(dir, 'bad'), /could not decrypt the key/);
});

test('the helper does its small jobs and ends; it knows no others', { skip }, async () => {
  assert.equal(helperOnceSync(APP_ROOT, ['check']), 'uia-ok');
  await assert.rejects(helperOnce(APP_ROOT, ['anything-else']), /Unknown job/);
  assert.ok(existsSync(APP_ROOT));
});
