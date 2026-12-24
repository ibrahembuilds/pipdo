import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';

export interface RunOptions {
  args: string[];
  stdin?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  ms: number;
  timedOut: boolean;
  aborted: boolean;
}

const MAX_OUTPUT = 20 * 1024 * 1024;

/** Kill a process and its children. Agent CLIs start helper processes, so a plain kill is not enough on Windows. */
function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
  } else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
}

/**
 * Run a program without a shell. The prompt goes in on stdin, so it never hits
 * command-line length limits or shell quoting.
 */
export function runProcess(command: string, opts: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    if (opts.signal?.aborted) {
      resolve({ code: null, stdout: '', stderr: '', ms: 0, timedOut: false, aborted: true });
      return;
    }
    const child = spawn(command, opts.args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      if (stdout.length < MAX_OUTPUT) stdout += d;
    });
    child.stderr.on('data', (d: string) => {
      if (stderr.length < MAX_OUTPUT) stderr += d;
    });
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          killTree(child.pid);
        }, opts.timeoutMs)
      : undefined;
    const onAbort = () => {
      aborted = true;
      killTree(child.pid);
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    };
    child.on('error', (err) => {
      cleanup();
      reject(err);
    });
    child.on('close', (code) => {
      cleanup();
      resolve({ code, stdout, stderr, ms: Date.now() - started, timedOut, aborted });
    });
    child.stdin.on('error', () => {
      // The child may exit before reading stdin; its exit code reports the real problem.
    });
    child.stdin.end(opts.stdin ?? '');
  });
}

/** A real CLI binary is megabytes. Anything this small is a stub or an unfinished install. */
export const MIN_EXE_BYTES = 100 * 1024;

/** Find the .exe an npm .cmd shim launches, e.g. "%dp0%\node_modules\pkg\bin\tool.exe". */
export function exeFromShim(cmdPath: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(cmdPath, 'utf8');
  } catch {
    return undefined;
  }
  const m = text.match(/"%dp0%\\([^"]+?\.exe)"/i);
  if (!m?.[1]) return undefined;
  return join(dirname(cmdPath), m[1]);
}

export interface Resolved {
  path?: string;
  notes: string[];
}

/** Where the official installers put these tools. An app opened before the install still has the old PATH. */
function installDirs(): string[] {
  if (process.platform !== 'win32') return [];
  const { APPDATA, LOCALAPPDATA, USERPROFILE } = process.env;
  return [
    ...(USERPROFILE ? [join(USERPROFILE, '.local', 'bin')] : []),
    ...(LOCALAPPDATA ? [join(LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin'), join(LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links')] : []),
    ...(APPDATA ? [join(APPDATA, 'npm')] : []),
  ];
}

function pathDirs(): string[] {
  return [...(process.env.PATH ?? process.env.Path ?? '').split(delimiter).filter(Boolean), ...installDirs()];
}

/**
 * Find a usable executable for `name`.
 * Order: explicit path, PATH .exe, npm .cmd shim targets, then fallbacks.
 * Skips stub files under MIN_EXE_BYTES and says why.
 */
export function resolveExecutable(name: string, opts: { explicit?: string; fallbacks?: string[]; dirs?: string[] } = {}): Resolved {
  const notes: string[] = [];
  const candidates: string[] = [];
  if (opts.explicit) candidates.push(opts.explicit);
  const dirs = opts.dirs ?? pathDirs();
  const isWin = process.platform === 'win32';
  for (const dir of dirs) {
    if (isWin) {
      candidates.push(join(dir, `${name}.exe`));
      const shim = join(dir, `${name}.cmd`);
      if (existsSync(shim)) {
        const target = exeFromShim(shim);
        if (target) candidates.push(target);
      }
    } else {
      candidates.push(join(dir, name));
    }
  }
  candidates.push(...(opts.fallbacks ?? []));

  const seen = new Set<string>();
  for (const c of candidates) {
    const key = c.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (!existsSync(c)) continue;
    const size = statSync(c).size;
    if (size < MIN_EXE_BYTES) {
      notes.push(`skipped ${c}: only ${size} bytes, looks like an unfinished install`);
      continue;
    }
    return { path: c, notes };
  }
  return { notes };
}

/** Newest match for <root>/<prefix>*<rest>, comparing the folder names with numeric-aware sorting. */
export function newestInFolders(root: string, prefix: string, rest: string[]): string[] {
  if (!existsSync(root)) return [];
  const folders = readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith(prefix))
    .map((d) => d.name)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  return folders.map((f) => join(root, f, ...rest));
}
