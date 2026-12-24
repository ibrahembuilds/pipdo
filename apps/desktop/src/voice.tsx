import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ServerEvent } from './api.ts';
import { post } from './api.ts';

export type VoiceNow = Extract<ServerEvent, { type: 'voice' }>;

/** Voice events come ten times a second, so they stay out of the app store: only what shows them redraws. */
let now: VoiceNow | null = null;
const watchers = new Set<() => void>();
export function voiceHeard(e: VoiceNow): void {
  now = e;
  for (const w of watchers) w();
}
const watch = (f: () => void) => {
  watchers.add(f);
  return () => void watchers.delete(f);
};
const current = () => now;

/** What the microphone hears now, or null while it is closed. */
export function useVoice(): VoiceNow | null {
  const v = useSyncExternalStore(watch, current);
  return v?.state === 'listening' ? v : null;
}

/** Only true or false, for places that do not show the words. */
export function useShortcutListening(): boolean {
  return useSyncExternalStore(watch, () => now?.state === 'listening' && now.from !== 'app' && now.from !== 'live');
}

export type ListenPhase = 'off' | 'starting' | 'on' | 'ending';

/** While the microphone is open a message comes ten times a second. This long without one means it is gone. */
const SILENT_MS = 5000;

/** The microphone button in this window: live words while you speak, then the whole sentence. */
export function useListen(onText: (text: string) => void, onLive?: (text: string) => void) {
  const [phase, setPhase] = useState<ListenPhase>('off');
  const [error, setError] = useState('');
  const state = useRef<ListenPhase>('off');
  const cb = useRef({ onText, onLive });
  cb.current = { onText, onLive };
  const timer = useRef(0);
  const to = useCallback((p: ListenPhase) => {
    state.current = p;
    setPhase(p);
    if (p === 'off') window.clearTimeout(timer.current);
  }, []);
  /** Closes it here at once, whatever the microphone does: the task box never stays locked. */
  const drop = useCallback((problem = '') => {
    if (state.current === 'off') return;
    to('off');
    cb.current.onLive?.('');
    if (problem) setError(problem);
    void post('/api/agent/listen', { on: false }).catch(() => {});
  }, [to]);
  const expect = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => drop('The microphone stopped answering. Try again.'), SILENT_MS);
  }, [drop]);

  useEffect(() => {
    const stop = watch(() => {
      if (!now || now.from !== 'app' || state.current === 'off') return;
      if (now.state === 'listening') {
        if (state.current === 'starting') to('on');
        expect();
        cb.current.onLive?.(now.text);
        return;
      }
      to('off');
      cb.current.onLive?.('');
      if (now.state === 'done') cb.current.onText(now.text);
      else if (now.problem) setError(now.problem);
    });
    const cancel = () => drop();
    window.addEventListener('blur', cancel);
    window.addEventListener('pagehide', cancel);
    return () => {
      stop();
      cancel();
      window.removeEventListener('blur', cancel);
      window.removeEventListener('pagehide', cancel);
    };
  }, [to, drop, expect]);

  const start = useCallback(async () => {
    if (state.current !== 'off') return;
    setError('');
    to('starting');
    try {
      await post('/api/agent/listen', { on: true });
      // The sentence can already be over by the time this answer arrives.
      if ((state.current as ListenPhase) === 'starting') expect();
      else if ((state.current as ListenPhase) === 'off') void post('/api/agent/listen', { on: false }).catch(() => {});
    } catch (e) {
      if ((state.current as ListenPhase) === 'off') return;
      to('off');
      setError((e as Error).message);
    }
  }, [to, expect]);
  const finish = useCallback(() => {
    if (state.current !== 'on') return;
    to('ending');
    void post('/api/agent/listen', { on: false, keep: true }).catch(() => to('off'));
  }, [to]);
  const cancel = useCallback(() => drop(), [drop]);
  return { phase, error, start, finish, cancel };
}

const SHAPE = [0.35, 0.6, 0.85, 1, 0.8, 0.95, 0.65, 0.4];

/** Bars that move with your voice. */
export function Wave({ level, bars = 8 }: { level: number; bars?: number }) {
  const v = Math.min(1, level / 55);
  return (
    <span className="wave" data-quiet={v < 0.06 || undefined} aria-hidden="true">
      {Array.from({ length: bars }, (_, i) => (
        <span key={i} style={{ transform: `scaleY(${0.16 + 0.84 * v * (SHAPE[i % SHAPE.length] ?? 1)})` }} />
      ))}
    </span>
  );
}
