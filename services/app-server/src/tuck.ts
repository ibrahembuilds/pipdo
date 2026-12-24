import type { HelperLike } from '../../agent/src/agent.ts';
import type { WindowInfo } from '../../agent/src/helper.ts';

export interface TuckOptions {
  ours(w: WindowInfo): boolean;
  closed(): boolean;
  everyMs?: number;
  forMs?: number;
}

/**
 * Windows opened Pipdo when you signed in: put its window on the taskbar as soon as it shows up,
 * and give the front back to the window you were using.
 */
export async function tuckAway(h: Pick<HelperLike, 'call' | 'windows'>, o: TuckOptions): Promise<void> {
  const front = async () => (await h.call<{ window: WindowInfo | null }>('foreground')).window ?? null;
  const until = Date.now() + (o.forMs ?? 30_000);
  /** What was in front, newest last. */
  const fronts: number[] = [];
  while (!o.closed() && Date.now() < until) {
    const all = await h.windows();
    const open = all.filter((w) => o.ours(w) && !w.minimized);
    if (open.length) {
      for (const w of open) await h.call('minimize', { hwnd: w.hwnd });
      // While it opens, Pipdo's window is in front without its title yet, so it can be on the list too.
      const others = all.filter((w) => !o.ours(w) && !w.minimized).map((w) => w.hwnd);
      const yours = fronts.findLast((hwnd) => others.includes(hwnd));
      if (yours !== undefined && (await front())?.hwnd !== yours) await h.call('activate', { hwnd: yours });
      return;
    }
    const now = await front();
    if (now && now.hwnd !== fronts.at(-1)) fronts.push(now.hwnd);
    await new Promise((r) => setTimeout(r, o.everyMs ?? 150));
  }
}
