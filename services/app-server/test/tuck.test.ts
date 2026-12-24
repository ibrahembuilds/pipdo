import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WindowInfo } from '../../agent/src/helper.ts';
import { tuckAway } from '../src/tuck.ts';

const win = (hwnd: number, title: string): WindowInfo => ({ hwnd, title, pid: hwnd, process: 'x', exe: 'x', x: 0, y: 0, w: 900, h: 600, minimized: false });
const MAIL = win(1, 'Mail');
const CHAT = win(2, 'Chat');
const PIPDO = win(3, 'Pipdo');

/** A PC where Pipdo's window shows up after a few looks. next: what Windows puts in front once it is minimized. */
function pc(next: WindowInfo, looks = 2) {
  const s = {
    front: MAIL as WindowInfo,
    log: [] as string[],
    windows: async () => {
      if (looks-- === 0) s.front = PIPDO;
      return looks < 0 ? [PIPDO, MAIL, CHAT] : [MAIL, CHAT];
    },
    call: async <T>(cmd: string, a: Record<string, unknown> = {}): Promise<T> => {
      if (cmd === 'foreground') return { window: s.front } as T;
      s.log.push(`${cmd} ${a.hwnd}`);
      s.front = cmd === 'minimize' ? next : [MAIL, CHAT].find((w) => w.hwnd === a.hwnd)!;
      return {} as T;
    },
  };
  return s;
}
const o = { ours: (w: WindowInfo) => w.title === 'Pipdo', closed: () => false, everyMs: 1 };

test('opened by Windows: the window goes to the taskbar and yours stays in front', async () => {
  const a = pc(MAIL);
  await tuckAway(a, o);
  assert.deepEqual(a.log, ['minimize 3']);
  const b = pc(CHAT);
  await tuckAway(b, o);
  assert.deepEqual([b.log, b.front.title], [['minimize 3', 'activate 1'], 'Mail']);
});

test('its own window, in front before it has its title, is not taken for yours', async () => {
  const a = pc(CHAT, 3);
  const windows = a.windows;
  let look = 0;
  a.windows = async () => {
    if (++look === 3) a.front = { ...PIPDO, title: '127.0.0.1' };
    return windows();
  };
  await tuckAway(a, o);
  assert.deepEqual([a.log, a.front.title], [['minimize 3', 'activate 1'], 'Mail']);
});

test('it gives up when the window never comes or Pipdo closes', async () => {
  const never = pc(MAIL, 1e9);
  await tuckAway(never, { ...o, forMs: 20 });
  const closed = pc(MAIL, 0);
  await tuckAway(closed, { ...o, closed: () => true });
  assert.deepEqual([never.log, closed.log], [[], []]);
});
