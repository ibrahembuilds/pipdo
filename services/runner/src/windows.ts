import { spawn } from 'node:child_process';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dirname, '..', '..', '..', 'native', 'uia', 'notepad.ps1');

export interface UiaResult {
  ok: boolean;
  locked?: boolean;
  reason?: string;
  window?: string;
  pattern?: string;
  text?: string;
  closed?: string;
}

/** Run the UI Automation helper. It uses only what ships with Windows. */
export function runUia(action: 'show' | 'readback' | 'close', path: string, timeoutSec = 15): Promise<UiaResult> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, reason: 'Windows UI Automation is only available on Windows.' });
      return;
    }
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-Action', action, '-Path', path, '-TimeoutSec', String(timeoutSec)],
      { windowsHide: true },
    );
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
    const killer = setTimeout(() => child.kill(), (timeoutSec + 20) * 1000);
    child.on('error', (e) => {
      clearTimeout(killer);
      resolve({ ok: false, reason: `Could not start PowerShell: ${e.message}` });
    });
    child.on('close', () => {
      clearTimeout(killer);
      const line = out.trim().split(/\r?\n/).pop() ?? '';
      try {
        resolve(JSON.parse(line) as UiaResult);
      } catch {
        resolve({ ok: false, reason: `Helper gave no result. ${err.trim().split(/\r?\n/)[0] ?? ''}`.trim() });
      }
    });
  });
}

/** Compare text the way Notepad shows it (Rich Edit uses \r line breaks). */
export function sameText(a: string, b: string): boolean {
  const n = (s: string) => s.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  return n(a) === n(b);
}

export interface DisplayResult {
  verified: boolean;
  reason?: string;
  window?: string;
  pattern?: string;
}

/**
 * Show a deliverable in Notepad and prove, through UI Automation, that the window shows exactly the file's text.
 * The file on disk stays the deliverable; this only verifies what the user sees.
 */
export async function showInNotepad(path: string, expected: string): Promise<DisplayResult> {
  const shown = await runUia('show', path);
  if (!shown.ok) return { verified: false, reason: shown.reason ?? 'Notepad did not open.' };
  const read = await runUia('readback', path);
  if (!read.ok) return { verified: false, reason: read.reason ?? 'Could not read Notepad.', window: shown.window };
  if (!sameText(read.text ?? '', expected)) {
    return { verified: false, reason: 'Notepad shows different text than the saved file.', window: read.window, pattern: read.pattern };
  }
  return { verified: true, window: read.window, pattern: read.pattern };
}
