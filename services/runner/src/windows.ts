import { APP_ROOT, helperOnce } from '../../../packages/model-hub/src/helper-exe.ts';

export interface UiaResult {
  ok: boolean;
  locked?: boolean;
  reason?: string;
  window?: string;
  pattern?: string;
  text?: string;
  closed?: string;
}

/** Look at Notepad through UI Automation, with the helper that comes with Pipdo (native/win/once.cs). */
export async function runUia(action: 'show' | 'readback' | 'close', path: string, timeoutSec = 15): Promise<UiaResult> {
  if (process.platform !== 'win32') return { ok: false, reason: 'Windows UI Automation is only available on Windows.' };
  try {
    return JSON.parse(await helperOnce(APP_ROOT, ['notepad', action, path, String(timeoutSec)], '', (timeoutSec + 20) * 1000)) as UiaResult;
  } catch (e) {
    return { ok: false, reason: `Helper gave no result. ${(e as Error).message.split(/\r?\n/)[0] ?? ''}`.trim() };
  }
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
