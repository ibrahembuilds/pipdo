import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const HELPER_SOURCE = resolve(here, '../../../native/win/cmj-helper.cs');

export interface WindowInfo {
  hwnd: number;
  title: string;
  pid: number;
  process: string;
  exe: string;
  x: number;
  y: number;
  w: number;
  h: number;
  minimized: boolean;
  foreground?: boolean;
}

export interface Capture {
  image: string; // base64 JPEG
  mime: 'image/jpeg';
  w: number;
  h: number;
  x: number;
  y: number;
  screenW: number;
  screenH: number;
  screen: number;
  cursorX: number;
  cursorY: number;
  ms: number;
  window: WindowInfo | null;
}

export interface UiElement {
  i: number;
  role: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  disabled?: boolean;
  password?: boolean;
  focus?: boolean;
  value?: string;
}

export interface PointInfo {
  role?: string;
  name?: string;
  password?: boolean;
  disabled?: boolean;
  pid?: number;
  context?: string;
  contextRole?: string;
  /** The field with the keyboard has text in it. Absent when Windows cannot tell. */
  filled?: boolean;
  unknown?: boolean;
}

export type HelperEvent =
  | { event: 'shortcut' }
  | { event: 'quick'; text: string; mode: 'drive' | 'watch' | 'ask'; hwnd: number }
  | { event: 'stop'; by: string }
  | { event: 'takeover'; by: string }
  /** You moved the mouse: the agent waits until you press Resume, Talk, or stop it. */
  | { event: 'pause'; by: string }
  | { event: 'resume'; by: string }
  /** The answer box opened or closed for you to tell it something. */
  | { event: 'talk'; open: boolean }
  /** What you typed or said in the answer box. */
  | { event: 'note'; text: string }
  | { event: 'answer'; text: string; by: string }
  /** Live, about ten times a second while the microphone is open; then "done" (words for the app) or "off". */
  | { event: 'voice'; state: 'listening' | 'done' | 'off'; from: string; text: string; level: number; problem?: string }
  /** A whole sentence: said with the shortcut, or in Live. sure runs from 0 to 1; also: other ways to hear it. */
  | { event: 'spoken'; text: string; sure: number; hwnd: number; also?: string[]; live?: boolean }
  /** You pressed a button on the live bar. */
  | { event: 'live'; action: 'end' | 'mute' | 'unmute' }
  /** The countdown before a spoken task ended: start it, or not. */
  | { event: 'countdown'; go: boolean; by: string };

const FRAMEWORK = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319';
const GAC = 'C:\\Windows\\Microsoft.NET\\assembly\\GAC_MSIL';

/**
 * Build the helper with the C# compiler that ships with Windows, once, into .data/bin.
 * Rebuilt when the source is newer than the program.
 */
export function ensureHelper(home: string): string {
  const exe = join(home, '.data', 'bin', 'pipdo-helper.exe');
  // The downloaded app brings its helper along and never builds a program on your PC.
  if (existsSync(exe) && existsSync(join(home, 'runtime', 'node.exe'))) return exe;
  if (existsSync(exe) && statSync(exe).mtimeMs >= statSync(HELPER_SOURCE).mtimeMs) return exe;
  const csc = join(FRAMEWORK, 'csc.exe');
  if (!existsSync(csc)) throw new Error('The .NET Framework C# compiler is missing from Windows, so the screen helper cannot be built.');
  mkdirSync(dirname(exe), { recursive: true });
  const ref = (name: string) => `-r:${join(GAC, name, 'v4.0_4.0.0.0__31bf3856ad364e35', `${name}.dll`)}`;
  const args = [
    '-nologo', '-target:winexe', '-optimize+', `-out:${exe}`,
    '-r:System.dll', '-r:System.Core.dll', '-r:System.Drawing.dll', '-r:System.Windows.Forms.dll',
    `-r:${join(FRAMEWORK, 'System.Web.Extensions.dll')}`,
    ref('UIAutomationClient'), ref('UIAutomationTypes'), ref('WindowsBase'), ref('System.Speech'),
    '-define:HELPER', HELPER_SOURCE, join(dirname(HELPER_SOURCE), 'version.cs'),
  ];
  const r = spawnSync(csc, args, { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  if (r.status !== 0 || !existsSync(exe)) {
    throw new Error(`Building the screen helper failed: ${(r.stdout || r.stderr || String(r.error)).trim().slice(0, 1500)}`);
  }
  return exe;
}

interface Pending {
  resolve: (v: Record<string, unknown>) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
  cmd: string;
}

/** The running helper process: one JSON command per line in, one reply per line out. */
export class Helper extends EventEmitter {
  private child: ChildProcessWithoutNullStreams;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private closed = false;
  readonly ready: Promise<void>;

  private constructor(exe: string) {
    super();
    this.child = spawn(exe, [], { cwd: dirname(exe), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stdin.on('error', () => {});
    let onReady: () => void = () => {};
    let onFail: (e: Error) => void = () => {};
    this.ready = new Promise<void>((res, rej) => {
      onReady = res;
      onFail = rej;
    });
    const readyTimer = setTimeout(() => onFail(new Error('The screen helper did not start within 10 s.')), 10_000);
    const rl = createInterface({ input: this.child.stdout });
    rl.on('line', (line) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      if (typeof msg.event === 'string') {
        if (msg.event === 'ready') {
          clearTimeout(readyTimer);
          onReady();
        } else this.emit('event', msg as unknown as HelperEvent);
        return;
      }
      const id = typeof msg.id === 'number' ? msg.id : -1;
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      clearTimeout(p.timer);
      if (msg.ok === true) p.resolve(msg);
      else p.reject(new Error(String(msg.error ?? `${p.cmd} failed`)));
    });
    this.child.stderr.on('data', () => {});
    this.child.on('exit', (code) => {
      clearTimeout(readyTimer);
      this.closed = true;
      onFail(new Error(`The screen helper exited (code ${code}).`));
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('The screen helper stopped.'));
      }
      this.pending.clear();
      this.emit('exit', code);
    });
    this.child.on('error', (e) => onFail(e));
  }

  static async start(home: string): Promise<Helper> {
    if (process.platform !== 'win32') throw new Error('The screen agent runs on Windows only.');
    const h = new Helper(ensureHelper(home));
    await h.ready;
    return h;
  }

  get alive(): boolean {
    return !this.closed;
  }

  call<T = Record<string, unknown>>(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<T> {
    if (this.closed) return Promise.reject(new Error('The screen helper is not running.'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${cmd} took longer than ${Math.round(timeoutMs / 1000)} s`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: Record<string, unknown>) => void, reject, timer, cmd });
      this.child.stdin.write(`${JSON.stringify({ ...args, id, cmd })}\n`);
    });
  }

  capture(opts: { maxEdge?: number; maxTokens?: number; quality?: number; screen?: number } = {}): Promise<Capture> {
    return this.call<Capture>('capture', opts, 10_000);
  }

  async elements(opts: { hwnd?: number; max?: number; timeoutMs?: number } = {}): Promise<{ elements: UiElement[]; partial: boolean; window: WindowInfo | null; ms: number }> {
    return this.call('elements', opts, (opts.timeoutMs ?? 1200) + 3000);
  }

  async windows(): Promise<WindowInfo[]> {
    const r = await this.call<{ windows: WindowInfo[] }>('windows');
    return r.windows;
  }

  async icon(exe: string): Promise<string> {
    const r = await this.call<{ png: string }>('icon', { exe });
    return r.png;
  }

  pill(state: 'working' | 'done' | 'error' | 'hidden', text = '', screen?: number): Promise<unknown> {
    return this.call('pill', { state, text, ...(screen === undefined ? {} : { screen }) });
  }

  async confirm(text: string, timeoutMs = 20_000): Promise<{ allow: boolean; by: string }> {
    return this.call('confirm', { text, timeoutMs }, timeoutMs + 5000);
  }

  arm(on: boolean, together = false): Promise<unknown> {
    return this.call('arm', { on, together });
  }

  close(): void {
    if (this.closed) return;
    try {
      this.child.stdin.end();
    } catch {
      // already closed
    }
    const pid = this.child.pid;
    setTimeout(() => {
      if (!this.closed && pid) spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
    }, 1500).unref();
  }
}
