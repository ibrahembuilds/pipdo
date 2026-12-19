import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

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
    '-r:' + join(win, 'Microsoft.NET/assembly/GAC_MSIL/System.Speech/v4.0_4.0.0.0__31bf3856ad364e35/System.Speech.dll'),
    '-win32icon:' + icon, '-out:' + exe, source,
  ], { windowsHide: true, encoding: 'utf8' });
  if (build.status !== 0) throw new Error('Could not build Pipdo. Close Pipdo and try again. ' + (build.stdout || build.stderr || build.error?.message));
  return exe;
}

export function dictate(signal: AbortSignal, onReady: (language: string) => void, test = false): Promise<string> {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') throw new Error('Voice input needs Windows speech recognition.');
    signal.throwIfAborted();
    const child = spawn(ensureDesktop(), [test ? '--test-voice' : '--dictate'], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], signal, timeout: 30_000,
    });
    const lines = createInterface({ input: child.stdout });
    let ready = false;
    let text = '';
    lines.on('line', line => {
      if (!ready && line.startsWith('ready ')) {
        ready = true;
        if (!signal.aborted) onReady(line.slice(6));
      } else if (ready) text += line;
    });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0 && text.trim()) resolve(text.trim());
      else if (code === 2) reject(new Error('Install a speech language in Windows Settings, then try again.'));
      else if (code === 3 || code === null) reject(new Error('No words detected. Try a shorter phrase or check your microphone.'));
      else reject(new Error('Check the default microphone, Windows speech language and microphone access for desktop apps.'));
    });
  });
}
