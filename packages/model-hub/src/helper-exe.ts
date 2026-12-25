import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** The folder Pipdo is in: a source checkout or the installed app. */
export const APP_ROOT = resolve(import.meta.dirname, '../../..');
const NATIVE = join(APP_ROOT, 'native', 'win');
export const HELPER_SOURCES = ['cmj-helper.cs', 'once.cs', 'version.cs'].map((f) => join(NATIVE, f));

const FRAMEWORK = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319';
const GAC = 'C:\\Windows\\Microsoft.NET\\assembly\\GAC_MSIL';

/**
 * Where the Windows helper is. The downloaded app brings it along, next to Pipdo.exe, and never
 * builds a program on your PC. A source checkout builds it once into .data/bin with the C# compiler
 * that ships with Windows, and again when the source is newer.
 */
export function ensureHelper(home: string): string {
  if (existsSync(join(home, 'runtime', 'node.exe'))) {
    const shipped = join(home, 'pipdo-helper.exe');
    if (existsSync(shipped)) return shipped;
    throw new Error('A part of Pipdo is missing: pipdo-helper.exe. Install Pipdo again from pipdo.site.');
  }
  const exe = join(home, '.data', 'bin', 'pipdo-helper.exe');
  if (!existsSync(exe) || HELPER_SOURCES.some((f) => statSync(f).mtimeMs > statSync(exe).mtimeMs)) buildHelper(exe);
  return exe;
}

export function buildHelper(exe: string): void {
  const csc = join(FRAMEWORK, 'csc.exe');
  if (!existsSync(csc)) throw new Error('The .NET Framework C# compiler is missing from Windows, so the screen helper cannot be built.');
  mkdirSync(dirname(exe), { recursive: true });
  const ref = (name: string) => `-r:${join(GAC, name, 'v4.0_4.0.0.0__31bf3856ad364e35', `${name}.dll`)}`;
  const args = [
    '-nologo', '-target:winexe', '-optimize+', `-out:${exe}`,
    '-r:System.dll', '-r:System.Core.dll', '-r:System.Drawing.dll', '-r:System.Windows.Forms.dll', '-r:System.Security.dll',
    `-r:${join(FRAMEWORK, 'System.Web.Extensions.dll')}`,
    ref('UIAutomationClient'), ref('UIAutomationTypes'), ref('WindowsBase'), ref('System.Speech'),
    '-define:HELPER', ...HELPER_SOURCES,
  ];
  const r = spawnSync(csc, args, { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  if (r.status !== 0 || !existsSync(exe)) {
    throw new Error(`Building the screen helper failed: ${(r.stdout || r.stderr || String(r.error)).trim().slice(0, 1500)}`);
  }
}

/** One small job (native/win/once.cs): starts the helper, gives it input, and returns what it prints. */
export function helperOnce(home: string, args: string[], input = '', timeoutMs = 30_000): Promise<string> {
  return new Promise((done, fail) => {
    const child = execFile(ensureHelper(home), args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 1 << 24, encoding: 'utf8' }, (e, out, err) => {
      if (e) fail(new Error(err.trim() || e.message));
      else done(out);
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

/** The same, for the few places that need the answer right now. Undefined when it failed. */
export function helperOnceSync(home: string, args: string[], input = '', timeoutMs = 30_000): string | undefined {
  const r = spawnSync(ensureHelper(home), args, { input, encoding: 'utf8', windowsHide: true, timeout: timeoutMs });
  return r.status === 0 ? r.stdout : undefined;
}
