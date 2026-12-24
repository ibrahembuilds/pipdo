import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { resolveHome } from '../../runner/src/workflow.ts';
import type { Workflow } from '../../runner/src/workflow.ts';
import type { DoctorCheck } from './api-types.ts';

/** The installed Microsoft Edge, which the runner drives (no browser download). */
export function findEdge(): string | null {
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean) as string[];
  for (const r of roots) {
    const exe = join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
    if (existsSync(exe)) return exe;
  }
  return null;
}

function powershell(command: string, timeoutMs = 20_000): Promise<string> {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { timeout: timeoutMs, windowsHide: true }, (err, stdout) => resolve(err ? '' : String(stdout)));
  });
}

function writableFolder(path: string): boolean {
  let p = path;
  for (;;) {
    if (existsSync(p)) {
      try {
        accessSync(p, constants.W_OK);
        return true;
      } catch {
        return false;
      }
    }
    const up = dirname(p);
    if (up === p) return false;
    p = up;
  }
}

async function reachable(url: string): Promise<boolean> {
  try {
    await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
    return true;
  } catch {
    return false;
  }
}

const isLoopback = (url: string) => ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname);

/** Read-only health checks, in plain words, each with what to do when it fails. Nothing here changes the PC. */
export async function runDoctor(o: { home: string; workflows: Workflow[]; loadErrors: string[] }): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  const major = Number(process.versions.node.split('.')[0]);
  checks.push({ id: 'node', label: 'Node.js', ok: major >= 24, detail: `Version ${process.versions.node}`, fix: major >= 24 ? undefined : 'Install the latest Pipdo from pipdo.site. It brings the right version.' });

  const edge = findEdge();
  checks.push({ id: 'edge', label: 'Microsoft Edge', ok: !!edge, detail: edge ?? 'Not found', fix: edge ? undefined : 'Install Microsoft Edge. Downloads use its own separate profile.' });

  let sqliteOk = false;
  try {
    new DatabaseSync(':memory:').close();
    sqliteOk = true;
  } catch {
    /* reported below */
  }
  checks.push({ id: 'sqlite', label: 'Run history store', ok: sqliteOk, detail: sqliteOk ? 'Built-in SQLite works' : 'SQLite is not available', fix: sqliteOk ? undefined : 'Install the latest Pipdo from pipdo.site.' });

  const windir = process.env.WINDIR ?? 'C:\\Windows';
  const notepad = existsSync(join(windir, 'notepad.exe')) || existsSync(join(windir, 'System32', 'notepad.exe'));
  const uia = (await powershell("Add-Type -AssemblyName UIAutomationClient; 'uia-ok'")).includes('uia-ok');
  checks.push({
    id: 'notepad',
    label: 'Notepad and UI Automation',
    ok: notepad && uia,
    detail: !notepad ? 'Notepad not found' : uia ? 'Notepad found; UI Automation loads' : 'UI Automation did not load',
    fix: notepad && uia ? undefined : 'Turn Notepad back on in Settings > Apps > Optional features.',
  });

  for (const err of o.loadErrors) checks.push({ id: 'workflow-load', label: 'A workflow file', ok: false, detail: err, fix: 'Fix the file in the workflows folder, then reopen the app.' });

  for (const wf of o.workflows) {
    const up = await reachable(wf.source.url);
    const practice = isLoopback(wf.source.url);
    checks.push({
      id: `portal:${wf.id}`,
      label: `${wf.name}: report site`,
      ok: up,
      detail: up ? `${new URL(wf.source.url).origin} answers` : `${new URL(wf.source.url).origin} does not answer`,
      fix: up ? undefined : practice ? 'The practice site is off. Close Pipdo and open it again. If it stays off, another program is using its port.' : 'Check the internet connection and the portal address.',
    });
    const out = resolveHome(o.home, wf.output.folder);
    const w = writableFolder(out);
    checks.push({ id: `output:${wf.id}`, label: `${wf.name}: output folder`, ok: w, detail: out, fix: w ? undefined : 'Pick an output folder you can write to.' });
  }
  return checks;
}
