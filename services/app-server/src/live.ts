import { randomUUID } from 'node:crypto';
import type { AgentEvent } from '../../agent/src/agent.ts';
import type { AgentTaskView, LiveLine, LiveView } from './api-types.ts';
import { HttpError } from './http-error.ts';
import { liveEnds, spokenMode, voiceControl } from './voice.ts';
import type { VoiceSettings } from './voice.ts';

/** What a task from Live reports back: every event while it runs, and any words that came too late for it. */
export interface LiveTask {
  onEvent(e: AgentEvent): void;
  ended(v: AgentTaskView, leftover: string[]): void;
}

export interface LiveDeps {
  call<T = Record<string, unknown>>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  /** Windows can hear you, and knows the short commands. Asked once, when Live starts with the microphone. */
  hear(): Promise<boolean>;
  /** Why Live cannot start now; null when it can. */
  refuse(): string | null;
  run(task: string, o: { mode: 'drive' | 'background' | 'watch'; prompt: string; hwnd: number | null; speak: boolean; spoken: boolean; live: LiveTask }): Promise<AgentTaskView>;
  running(): AgentTaskView | null;
  /** shown: what the conversation shows; tell: what the AI is told. */
  steer(shown: string, tell: string): void;
  stop(): void;
  pause(on: boolean): Promise<void>;
  voice: VoiceSettings;
  changed(v: LiveView | null): void;
  now?: () => number;
  quietMs?: number;
  tickMs?: number;
}

export interface Heard {
  spoken?: boolean;
  /** 0 to 1: how sure Windows was. */
  sure?: number;
  /** Other ways it could be heard. */
  also?: string[];
  /** The window you were in. */
  hwnd?: number | null;
}

const LINES_MAX = 200;
const QUIET_MS = 10 * 60_000;
/** Below this Windows only made a noise into words. */
const NOISE = 0.15;
const SURE = 0.75;

const short = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);

/** What the AI is told with words that were spoken: they may not be exactly what you said. */
export function asHeard(text: string, x: Heard): string {
  if (!x.spoken || (x.sure ?? 1) >= SURE) return text;
  const also = (x.also ?? []).slice(0, 3).map((t) => `“${t}”`);
  return `${text}\n(Spoken, so some words may be misheard.${also.length ? ` It could also be: ${also.join(', ')}.` : ''} Go by what makes sense on this screen and in this conversation.${(x.sure ?? 1) < 0.4 ? ' Speech recognition was unsure: if you cannot tell what they mean, ask before you act.' : ''})`;
}

/**
 * Live: you press Start once and then talk or type, and Pipdo answers while it works. Each thing you say
 * starts a task, or steers the one that is running. The microphone stays open until you mute it, end Live,
 * lock the PC or say nothing for ten minutes. No AI is asked anything until you say something.
 */
export function createLive(d: LiveDeps) {
  const now = d.now ?? Date.now;
  let state: LiveView | null = null;
  let last = 0;
  let starting = false;
  /** You said stop before the task had even begun. */
  let dropped = false;
  let opening = false;
  let queued: { text: string; x: Heard }[] = [];
  let nextId = 1;
  /** A background task that got stuck without the mouse: a yes goes on with it. */
  let offer: string | null = null;

  const view = (): LiveView | null => (state ? { ...state, lines: [...state.lines] } : null);
  const publish = () => d.changed(view());
  const quietly = (p: Promise<unknown>) => void p.catch(() => {});

  /** The bar on the screen: what Pipdo said last, and what you said before it. */
  const bar = (text: string) => {
    const you = state?.lines.findLast((l) => l.from === 'you')?.text ?? '';
    quietly(d.call('liveText', { text: short(text, 220), sub: you ? `You: ${short(you, 90)}` : '' }));
  };

  const add = (from: LiveLine['from'], kind: LiveLine['kind'], text: string, spoken?: boolean): void => {
    if (!state || !text.trim()) return;
    state.lines.push({ id: nextId++, from, kind, text: text.trim().slice(0, 1000), at: new Date(now()).toISOString(), spoken: spoken || undefined });
    if (state.lines.length > LINES_MAX) state.lines.splice(0, state.lines.length - LINES_MAX);
  };

  const reply = (kind: LiveLine['kind'], text: string, aloud = true): void => {
    if (!state || !text.trim()) return;
    const before = state.lines.at(-1);
    // "Opening Notepad." as it starts and again as the result is one thing said twice.
    if (before?.from === 'pipdo' && before.text === text.trim().slice(0, 1000)) return;
    add('pipdo', kind, text);
    bar(text);
    if (aloud && state.speak) quietly(d.call('speak', { text: short(text, 220), queue: true }));
    publish();
  };

  /** What was said before, so "do the same for the next one" makes sense. */
  const sofar = (): string => {
    const lines = (state?.lines ?? []).slice(0, -1).filter((l) => l.kind !== 'unsure').slice(-12).map((l) => `${l.from === 'you' ? 'User' : 'You'}: ${short(l.text, 240)}`);
    return lines.length ? `Earlier in this conversation:\n${lines.join('\n')}\n\nThe user now says: ` : '';
  };

  const follow: LiveTask = {
    onEvent(e) {
      if (!state) return;
      if (e.type === 'say') reply('say', e.text);
      // The question box reads the question aloud itself.
      else if (e.type === 'question') reply('question', e.text, false);
      else if (e.type === 'answer' && e.by !== 'app') add('you', 'say', e.text);
      else if (e.type === 'heard') {
        last = now();
        add('you', 'say', e.text);
        bar('Got it…');
      } else if (e.type === 'confirm') reply('confirm', `${e.text} Press Allow or Cancel on the bar at the top.`);
      else return;
      publish();
    },
    ended(v, leftover) {
      if (!state) return;
      state.taskId = null;
      last = now();
      if (v.state === 'stopped') reply('result', 'Stopped.', false);
      else if (v.state === 'mouse') {
        offer = v.task;
        reply('question', 'That app only listens to the real mouse and keyboard. Shall I use them? Say or type “yes”.');
      }
      else if (v.instant && v.state === 'done') reply('result', `Done: ${v.summary?.charAt(0).toLowerCase()}${v.summary?.slice(1)}`, false);
      else if (v.summary) reply('result', v.summary);
      else {
        bar('I’m listening.');
        add('pipdo', 'unsure', 'That didn’t sound like it was for me, so I did nothing.');
      }
      publish();
      // Said just as it finished: that is the next thing to do.
      if (leftover.length && v.state !== 'stopped') void begin(leftover.join(' / '), leftover.join('\n'), {});
    },
  };

  async function begin(text: string, tell: string, x: Heard): Promise<void> {
    if (!state) return;
    starting = true;
    dropped = false;
    bar('On it…');
    publish();
    try {
      const v = await d.run(text, {
        mode: spokenMode(text) === 'watch' ? 'watch' : state.mode,
        prompt: `${sofar()}${tell}`,
        hwnd: x.hwnd ?? null,
        speak: state.speak,
        spoken: !!x.spoken,
        live: follow,
      });
      if (state && v.state === 'running') state.taskId = v.id;
      if (dropped || !state) d.stop();
    } catch (e) {
      reply('error', (e as Error).message, false);
    } finally {
      starting = false;
    }
    publish();
    const wait = queued;
    queued = [];
    for (const q of wait) said(q.text, q.x, true);
  }

  /** You said or typed something. */
  function said(raw: string, x: Heard = {}, known = false): void {
    const text = raw.trim().replace(/\s+/g, ' ').slice(0, 1000);
    if (!state || !text) return;
    last = now();
    if (x.spoken && (x.sure ?? 1) < NOISE) {
      add('you', 'unsure', text, true);
      bar('I didn’t catch that. Say it once more?');
      return publish();
    }
    if (liveEnds(text)) return void end();
    const control = voiceControl(text);
    const t = d.running();
    const wanted = offer;
    offer = null;
    if (!known) add('you', 'say', text, x.spoken);
    if (control === 'stop') {
      quietly(d.call('hush'));
      queued = [];
      if (t) d.stop();
      else if (starting) dropped = true;
      else reply('say', 'Nothing is running. Say “end live” when you’re done.', false);
      return publish();
    }
    if (!t && starting) {
      queued.push({ text, x });
      return publish();
    }
    if (!t && wanted && (control === 'continue' || /^(yes|yeah|yep|ok|okay|sure|please|go ahead|do it|use (it|them|the mouse))\b/i.test(text)) && text.split(' ').length <= 6) {
      state.mode = 'drive';
      return void begin(wanted, `${text}\n(Go on with “${wanted}”, now with the mouse. Look at what is already done.)`, x);
    }
    if (!t) {
      if (control) return publish();
      return void begin(text, asHeard(text, x), x);
    }
    if (control) {
      d.pause(control === 'pause').then(
        () => reply('say', control === 'pause' ? 'Paused. Say “continue” when you’re ready.' : 'Going on.', false),
        () => {},
      );
      return publish();
    }
    if (t.phase === 'confirm') {
      const yes = /^(yes|yeah|yep|ok|okay|sure|allow|do it|go ahead)\b/i.test(text);
      if (yes) {
        // Anyone near the microphone can say yes, so this one stays a click.
        reply('say', 'Press Allow on the bar at the top. For this I need your click.');
        return;
      }
      const no = /^(no|nope|don.t|do not)\b/i.test(text) && text.split(' ').length <= 3;
      if (!no) d.steer(text, asHeard(text, x));
      quietly(d.call('cancelAsk', { by: no ? 'voice' : 'changed' }));
      return publish();
    }
    try {
      d.steer(text, t.question ? text : asHeard(text, x));
      bar(t.question ? 'Thanks…' : 'Got it…');
      publish();
    } catch {
      // It ended this very moment.
      void begin(text, asHeard(text, x), x);
    }
  }

  async function start(body: Record<string, unknown>): Promise<LiveView> {
    if (state || opening) throw new HttpError(409, 'Live is already on.');
    const why = d.refuse();
    if (why) throw new HttpError(409, why);
    opening = true;
    try {
      const wants = body.mic !== false;
      const can = wants && (await d.hear());
      const r = await d.call<{ mic?: boolean }>('live', { on: true, mic: can });
      state = {
        id: randomUUID(),
        startedAt: new Date(now()).toISOString(),
        mode: body.mode === 'background' || body.mode === 'drive' ? body.mode : d.voice.works,
        mic: r.mic === true,
        speak: d.voice.replies === 'all',
        problem: wants && !can ? 'Windows has no speech language on this PC, so type instead. You can add one in Windows Settings, under Time & language, Speech.' : wants && r.mic !== true ? 'The microphone is busy. Press Unmute to try again, or type.' : null,
        taskId: null,
        lines: [],
      };
      last = now();
    } finally {
      opening = false;
    }
    publish();
    return view()!;
  }

  async function mic(on: boolean, because: string | null = null): Promise<void> {
    if (!state) throw new HttpError(409, 'Live is off.');
    if (on && !(await d.hear())) throw new HttpError(503, 'Install a speech language in Windows Settings, then try again.');
    const r = await d.call<{ mic?: boolean }>('live', { on: true, mic: on });
    if (!state) return;
    last = now();
    state.mic = r.mic === true;
    state.problem = on && !state.mic ? 'The microphone is busy. Try again in a moment.' : because;
    if (because) bar(because);
    publish();
  }

  async function change(body: Record<string, unknown>): Promise<void> {
    if (!state) throw new HttpError(409, 'Live is off.');
    if (typeof body.mic === 'boolean') await mic(body.mic);
    if (!state) return;
    if (body.mode === 'drive' || body.mode === 'background') state.mode = body.mode;
    if (typeof body.speak === 'boolean') {
      state.speak = body.speak;
      if (!body.speak) quietly(d.call('hush'));
    }
    publish();
  }

  /** Ends the conversation and closes the microphone. A task that is running stops too: nobody is steering it any more. */
  function end(gone = false): void {
    if (!state) return;
    state = null;
    queued = [];
    if (d.running()?.live) d.stop();
    if (!gone) quietly(d.call('live', { on: false }));
    publish();
  }

  /** The microphone closed on its own, for example because it was unplugged. */
  function micClosed(problem: string): void {
    if (!state?.mic) return;
    state.mic = false;
    if (problem) {
      state.problem = problem;
      quietly(d.call('live', { on: true, mic: false }).then(() => bar(problem)));
    }
    publish();
  }

  const timer = setInterval(() => {
    if (!state?.mic) return;
    if (!d.running() && now() - last > (d.quietMs ?? QUIET_MS)) return quietly(mic(false, 'I turned the microphone off after ten quiet minutes. Press Unmute to go on.'));
    quietly(
      d.call<{ locked?: boolean }>('session').then((s) => {
        if (s.locked && state?.mic) return mic(false, 'I turned the microphone off when the PC was locked. Press Unmute to go on.');
      }),
    );
  }, d.tickMs ?? 15_000);
  timer.unref?.();

  return {
    view,
    on: () => !!state,
    start,
    change,
    said,
    end,
    micClosed,
    /** The words so far; they count as not being quiet. */
    hearing: (words: string) => {
      if (words) last = now();
    },
    close: () => {
      clearInterval(timer);
      state = null;
    },
  };
}

export type Live = ReturnType<typeof createLive>;
