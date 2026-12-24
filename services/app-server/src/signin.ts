import { spawn } from 'node:child_process';
import type { AccountSignIn } from './api-types.ts';

/** The official app's own sign-in, running in a small window of its own. */
export interface SignInWindow {
  /** It ended by itself, or you closed its window. */
  ended: Promise<void>;
  close(): void;
}

export interface SignInDeps {
  /** Signed in now? Asked again and again while you are busy in the browser. */
  ready(id: string): Promise<boolean>;
  /** Its program is on this PC now? */
  installed(id: string): boolean;
  /** Something to show changed. */
  changed(id: string): void;
  /** You are signed in: Pipdo comes back to the front. */
  done(id: string): void;
  everyMs?: number;
  maxMs?: number;
  /** How long "You're signed in" stays. */
  doneMs?: number;
}

export interface SignInKind {
  where: AccountSignIn['where'];
  title: string;
  /** You were signed in before, or its program can't tell: only the end of its window counts. */
  untilClosed: boolean;
}

/**
 * Open a console program in a window that really shows its text and takes yours. Node on its own can't:
 * its console window stays black, so a sign-in that asks for a code could never be finished.
 */
export function openConsole(tool: string, args: string[], title: string, show = false): SignInWindow {
  if (/["%]/.test(tool + title + args.join(''))) throw new Error('This program is in a folder whose name Pipdo can’t open.');
  const run = /\.(cmd|bat)$/i.test(tool) ? `"%ComSpec%" /d /c "${tool}"` : `"${tool}"`;
  const child = spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"start "${title}"${show ? '' : ' /min'} /wait ${run} ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}"`], {
    stdio: 'ignore',
    windowsHide: true,
    windowsVerbatimArguments: true,
  });
  const ended = new Promise<void>((r) => {
    child.on('exit', () => r());
    child.on('error', () => r());
  });
  return {
    ended,
    close: () => {
      if (child.pid && child.exitCode === null) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
    },
  };
}

/** Follows each sign-in from the first click to "you’re in", so nobody has to press Check again. */
export function createSignIns(d: SignInDeps) {
  const now = new Map<string, { view: AccountSignIn; window: SignInWindow | null; timer: ReturnType<typeof setTimeout> | null }>();
  const every = d.everyMs ?? 2500;
  const max = d.maxMs ?? 15 * 60_000;

  const set = (id: string, state: AccountSignIn['state']): void => {
    const x = now.get(id);
    if (!x || x.view.state === state) return;
    x.view = { ...x.view, state };
    d.changed(id);
  };

  function drop(id: string): void {
    const x = now.get(id);
    if (!x) return;
    now.delete(id);
    if (x.timer) clearTimeout(x.timer);
    x.window?.close();
  }

  function begin(id: string, state: AccountSignIn['state'], kind: Pick<SignInKind, 'where' | 'title'>, window: SignInWindow | null, look: () => Promise<boolean>): void {
    drop(id);
    const x = { view: { state, where: kind.where, title: kind.title, since: new Date().toISOString() }, window, timer: null as ReturnType<typeof setTimeout> | null };
    now.set(id, x);
    const end = Date.now() + max;
    const tick = async (): Promise<void> => {
      if (now.get(id) !== x || x.view.state !== state) return;
      const ok = await look().catch(() => false);
      if (now.get(id) !== x || x.view.state !== state) return;
      if (ok) return;
      if (Date.now() > end) return set(id, 'late');
      x.timer = setTimeout(() => void tick(), every);
      x.timer.unref?.();
    };
    x.timer = setTimeout(() => void tick(), every);
    x.timer.unref?.();
    d.changed(id);
  }

  return {
    view: (id: string): AccountSignIn | null => now.get(id)?.view ?? null,
    signIn(id: string, window: SignInWindow, kind: SignInKind): void {
      const finish = (): boolean => {
        const x = now.get(id);
        set(id, 'done');
        d.done(id);
        if (x) {
          x.timer = setTimeout(() => {
            if (now.get(id) !== x) return;
            now.delete(id);
            d.changed(id);
          }, d.doneMs ?? 60_000);
          x.timer.unref?.();
        }
        return true;
      };
      begin(id, 'waiting', kind, window, async () => (!kind.untilClosed && (await d.ready(id)) ? finish() : false));
      const mine = now.get(id);
      void window.ended.then(async () => {
        if (now.get(id) !== mine || mine?.view.state !== 'waiting') return;
        const ok = await d.ready(id).catch(() => false);
        if (now.get(id) !== mine || mine.view.state !== 'waiting') return;
        if (ok) finish();
        else set(id, 'closed');
      });
    },
    /** You went to get the program: notice when it is there. */
    getting(id: string): void {
      begin(id, 'getting', { where: 'browser', title: '' }, null, async () => {
        if (!d.installed(id)) return false;
        drop(id);
        d.changed(id);
        return true;
      });
    },
    cancel(id: string): void {
      drop(id);
      d.changed(id);
    },
    close: () => {
      for (const id of [...now.keys()]) drop(id);
    },
  };
}
