import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { APP_ROOT, helperOnce, helperOnceSync } from './helper-exe.ts';

/**
 * API keys pasted in the app, encrypted with Windows DPAPI for the signed-in Windows user.
 * Another Windows account, or a copy of the file on another computer, cannot read them.
 * Keys never go back to the browser window; the app only learns whether one is saved.
 * The helper that comes with Pipdo does the encrypting (native/win/once.cs).
 */

const cache = new Map<string, string>();

function file(dataDir: string, id: string): string {
  if (!/^[a-z0-9][a-z0-9_-]{0,40}$/i.test(id)) throw new Error(`bad secret name: ${id}`);
  return join(dataDir, 'secrets', `${id}.dpapi`);
}

export async function saveSecret(dataDir: string, id: string, value: string): Promise<void> {
  const v = value.trim();
  if (!v) throw new Error('The key is empty.');
  if (v.length > 4096) throw new Error('That is too long to be an API key.');
  if (process.platform !== 'win32') throw new Error('Saving keys needs Windows.');
  const enc = await helperOnce(APP_ROOT, ['protect'], Buffer.from(v, 'utf8').toString('base64')).catch((e: Error) => {
    throw new Error(`Windows could not encrypt the key: ${e.message.slice(0, 300)}`);
  });
  const f = file(dataDir, id);
  mkdirSync(join(dataDir, 'secrets'), { recursive: true });
  writeFileSync(f, enc, { mode: 0o600 });
  cache.set(f, v);
}

export function hasSecret(dataDir: string, id: string): boolean {
  return existsSync(file(dataDir, id));
}

export function deleteSecret(dataDir: string, id: string): void {
  const f = file(dataDir, id);
  cache.delete(f);
  rmSync(f, { force: true });
}

/** Decrypt into memory ahead of time so later calls do not wait. */
export async function loadSecret(dataDir: string, id: string): Promise<string | undefined> {
  const f = file(dataDir, id);
  if (cache.has(f)) return cache.get(f);
  if (!existsSync(f)) return undefined;
  const out = await helperOnce(APP_ROOT, ['unprotect'], readFileSync(f, 'utf8')).catch((e: Error) => {
    throw new Error(`Windows could not decrypt the key: ${e.message.slice(0, 300)}`);
  });
  const v = Buffer.from(out, 'base64').toString('utf8');
  cache.set(f, v);
  return v;
}

/** Synchronous read for adapters that need the key right now. Cached after the first call. */
export function readSecret(dataDir: string, id: string): string | undefined {
  const f = file(dataDir, id);
  if (cache.has(f)) return cache.get(f);
  if (!existsSync(f) || process.platform !== 'win32') return undefined;
  const out = helperOnceSync(APP_ROOT, ['unprotect'], readFileSync(f, 'utf8'));
  if (out === undefined) return undefined;
  const v = Buffer.from(out, 'base64').toString('utf8');
  cache.set(f, v);
  return v;
}
