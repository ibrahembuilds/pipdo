import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * API keys pasted in the app, encrypted with Windows DPAPI for the signed-in Windows user.
 * Another Windows account, or a copy of the file on another computer, cannot read them.
 * Keys never go back to the browser window; the app only learns whether one is saved.
 */

const ENTROPY = 'copy-my-job/secrets/v1';
const cache = new Map<string, string>();

function file(dataDir: string, id: string): string {
  if (!/^[a-z0-9][a-z0-9_-]{0,40}$/i.test(id)) throw new Error(`bad secret name: ${id}`);
  return join(dataDir, 'secrets', `${id}.dpapi`);
}

// Input and output go through base64 so PowerShell's console code page cannot mangle them.
const PROTECT = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $in=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); $e=[Text.Encoding]::UTF8.GetBytes('${ENTROPY}'); [Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($in,$e,'CurrentUser')))`;
const UNPROTECT = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $in=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); $e=[Text.Encoding]::UTF8.GetBytes('${ENTROPY}'); [Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($in,$e,'CurrentUser')))`;
const PS_ARGS = (script: string) => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script];

function runPs(script: string, inputB64: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('powershell.exe', PS_ARGS(script), { windowsHide: true, timeout: 30_000, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`Windows could not ${script === PROTECT ? 'encrypt' : 'decrypt'} the key: ${(stderr || err.message).trim().slice(0, 300)}`));
      else resolve(stdout.trim());
    });
    child.stdin?.end(inputB64);
  });
}

export async function saveSecret(dataDir: string, id: string, value: string): Promise<void> {
  const v = value.trim();
  if (!v) throw new Error('The key is empty.');
  if (v.length > 4096) throw new Error('That is too long to be an API key.');
  if (process.platform !== 'win32') throw new Error('Saving keys needs Windows.');
  const enc = await runPs(PROTECT, Buffer.from(v, 'utf8').toString('base64'));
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

/** Decrypt into memory ahead of time so later calls do not wait for PowerShell. */
export async function loadSecret(dataDir: string, id: string): Promise<string | undefined> {
  const f = file(dataDir, id);
  if (cache.has(f)) return cache.get(f);
  if (!existsSync(f)) return undefined;
  const out = await runPs(UNPROTECT, readFileSync(f, 'utf8').trim());
  const v = Buffer.from(out, 'base64').toString('utf8');
  cache.set(f, v);
  return v;
}

/** Synchronous read for adapters that need the key right now. Cached after the first call. */
export function readSecret(dataDir: string, id: string): string | undefined {
  const f = file(dataDir, id);
  if (cache.has(f)) return cache.get(f);
  if (!existsSync(f) || process.platform !== 'win32') return undefined;
  const r = spawnSync('powershell.exe', PS_ARGS(UNPROTECT), { input: readFileSync(f, 'utf8').trim(), encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  if (r.status !== 0) return undefined;
  const v = Buffer.from(r.stdout.trim(), 'base64').toString('utf8');
  cache.set(f, v);
  return v;
}
