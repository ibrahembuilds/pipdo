import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../../..');

export function ensureDesktop() {
  if (existsSync(join(root, 'runtime', 'node.exe')) && existsSync(join(root, 'Pipdo.exe'))) return join(root, 'Pipdo.exe');
  const bin = join(root, '.data', 'bin');
  const exe = join(bin, 'Pipdo.exe');
  const source = join(root, 'native', 'win', 'Pipdo.cs');
  const icon = join(root, 'apps', 'desktop', 'public', 'pipdo.ico');
  if (existsSync(exe) && statSync(exe).mtimeMs >= Math.max(statSync(source).mtimeMs, statSync(icon).mtimeMs)) return exe;
  const win = process.env.SystemRoot ?? 'C:\\Windows';
  mkdirSync(bin, { recursive: true });
  const build = spawnSync(join(win, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'), [
    '-nologo', '-target:winexe', '-optimize+', '-r:System.Windows.Forms.dll',
    '-win32icon:' + icon, '-out:' + exe, source,
  ], { windowsHide: true, encoding: 'utf8' });
  if (build.status !== 0) throw new Error('Could not build Pipdo. Close Pipdo and try again. ' + (build.stdout || build.stderr || build.error?.message));
  return exe;
}
