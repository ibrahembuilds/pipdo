import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { LiveView } from './api.ts';
import { post } from './api.ts';
import { elapsed } from './format.ts';
import { IconAlert, IconCursor, IconLayers, IconMic, IconMicOff, IconPause, IconPlay, IconSpeaker, IconStop, IconX } from './icons.tsx';
import { useApp } from './store.tsx';
import { useVoice, Wave } from './voice.tsx';

// On pipdo.site the same screen works on a pretend poster.
const TRY =
  import.meta.env.MODE === 'site'
    ? ['Call it Winter Market', 'Make it green', 'What is on my screen?']
    : ['What is on my screen?', 'Open Notepad and write a short thank-you note', 'Show me where to change the font size'];

/** On Home: one button, and you and Pipdo work together. */
export function LiveStart({ disabled }: { disabled: boolean }) {
  const { agent, toast } = useApp();
  const [busy, setBusy] = useState(false);
  const canTalk = agent?.voice?.canListen !== false;
  const start = async () => {
    setBusy(true);
    try {
      await post('/api/agent/live', { on: true });
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="live-start" aria-labelledby="live-title">
      <span className="live-orb" aria-hidden="true">
        <Wave level={34} bars={5} />
      </span>
      <div>
        <h2 id="live-title">Work with me live</h2>
        <p>{canTalk ? 'Press Start once, then just talk. I answer while I work, and you can change your mind at any moment.' : 'Press Start once, then type as we go. I answer while I work, and you can change your mind at any moment.'}</p>
      </div>
      <button type="button" className="btn live-go" disabled={disabled || busy} onClick={() => void start()}>
        {canTalk ? <IconMic /> : <IconPlay />} {busy ? 'Starting…' : 'Start Live'}
      </button>
    </section>
  );
}

/** The conversation while Live is on. */
export function LivePanel({ live }: { live: LiveView }) {
  const { agent, task, toast, pauseTask, stopTask } = useApp();
  const heard = useVoice();
  const [text, setText] = useState('');
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const hearing = live.mic && heard?.from === 'live' ? heard : null;
  const working = task?.state === 'running' ? task : null;
  const brain = agent?.brains.find((b) => b.id === agent.brain)?.name ?? 'your AI';
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, []);
  const lastId = live.lines.at(-1)?.id;
  const partial = hearing?.text ?? '';
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [lastId, partial]);

  const act = async (path: string, body: object) => {
    setBusy(true);
    try {
      await post(path, body);
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const say = (v: string) => {
    if (v.trim()) void act('/api/agent/live/say', { text: v.trim() });
  };
  const send = (e: FormEvent) => {
    e.preventDefault();
    say(text);
    setText('');
  };
  const step = working ? [...working.steps].reverse().find((s) => s.status === 'running') : undefined;
  const state = working
    ? working.paused
      ? working.pausedBy === 'mouse' ? 'Your turn. I go on when you stop.' : 'Paused. Say “continue” or press Continue.'
      : working.phase === 'confirm' ? 'I need your click: Allow or Cancel, on the bar at the top.' : working.question ? (live.mic ? 'Your answer? Say it or type it.' : 'Your answer? Type it below.') : working.phase === 'thinking' ? 'Thinking…' : step ? `${step.text}…` : 'Working…'
    : live.mic ? 'Listening. What should we do?' : 'Microphone off. Type what we should do.';

  return (
    <section className="live-panel" aria-label="Live with Pipdo" data-mic={live.mic || undefined}>
      <header className="live-head">
        <span className="live-badge"><span aria-hidden="true" /> Live <span className="figure">{elapsed(live.startedAt, now)}</span></span>
        <p role="status" aria-live="polite">{state}</p>
        <button type="button" className="btn live-end" onClick={() => void act('/api/agent/live', { on: false })}>
          <IconX /> End
        </button>
      </header>

      {live.problem ? (
        <p className="live-problem">
          <IconAlert /> {live.problem}
        </p>
      ) : null}

      <ol className="live-lines" ref={list} aria-label="Conversation" tabIndex={0}>
        {!live.lines.length ? (
          <li className="live-empty">
            <p>{live.mic ? 'Say it, or try one of these:' : 'Type below, or try one of these:'}</p>
            <div>
              {TRY.map((t) => (
                <button key={t} type="button" disabled={busy} onClick={() => say(t)}>
                  {t}
                </button>
              ))}
            </div>
          </li>
        ) : null}
        {live.lines.map((l) => (
          <li key={l.id} data-who={l.from} data-kind={l.kind}>
            <span className="visually-hidden">{l.from === 'you' ? 'You: ' : 'Pipdo: '}</span>
            {l.kind === 'unsure' && l.from === 'you' ? <span className="live-unsure">Not sure I heard this right, so I did nothing:</span> : null}
            {l.text}
            {l.kind === 'unsure' && l.from === 'you' ? (
              <button type="button" className="link-btn" disabled={busy} onClick={() => say(l.text)}>
                Yes, do that
              </button>
            ) : null}
          </li>
        ))}
        {partial ? (
          <li data-who="you" data-kind="hearing" aria-hidden="true">
            {partial}
          </li>
        ) : null}
      </ol>

      <form className="live-say" onSubmit={send}>
        <button type="button" className="live-mic" aria-pressed={live.mic} disabled={busy} onClick={() => void act('/api/agent/live', { mic: !live.mic })}
          title={live.mic ? 'Turn the microphone off. You can still type.' : 'Turn the microphone on'}>
          {live.mic ? <><Wave level={hearing?.level ?? 0} bars={6} /> Mute</> : <><IconMicOff /> Unmute</>}
        </button>
        <label htmlFor="live-text" className="visually-hidden">Say something to Pipdo</label>
        <input id="live-text" className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder={live.mic ? 'Talk, or type here' : 'Type here'} autoComplete="off" maxLength={1000} />
        <button type="submit" className="btn btn-primary" disabled={!text.trim()}>
          Send
        </button>
      </form>

      <footer className="live-foot">
        <div className="live-tools" role="group" aria-label="How it works with you">
          <button type="button" aria-pressed={live.mode === 'drive'} disabled={busy} onClick={() => void act('/api/agent/live', { mode: 'drive' })} title="You watch it work. When you use the mouse, it waits and then goes on.">
            <IconCursor /> With the mouse
          </button>
          <button type="button" aria-pressed={live.mode === 'background'} disabled={busy} onClick={() => void act('/api/agent/live', { mode: 'background' })} title="It works inside one window. Your mouse and keyboard stay yours.">
            <IconLayers /> In the background
          </button>
          <button type="button" aria-pressed={live.speak} disabled={busy} onClick={() => void act('/api/agent/live', { speak: !live.speak })} title="Read my answers aloud">
            <IconSpeaker /> Speak answers
          </button>
        </div>
        {working ? (
          <div className="run-controls" role="group" aria-label="Task controls">
            {working.paused ? (
              <button type="button" className="btn btn-go" onClick={() => void pauseTask(false)}><IconPlay /> Continue</button>
            ) : (
              <button type="button" className="btn btn-pause" onClick={() => void pauseTask(true)}><IconPause /> Pause</button>
            )}
            <button type="button" className="btn btn-stop" onClick={() => void stopTask()} title="Or say “stop”, or press Esc twice"><IconStop /> Stop</button>
          </div>
        ) : null}
        <p className="row-sub">
          {live.mic ? 'The microphone stays open until you mute it, end Live or lock the PC. ' : ''}Windows turns speech into words on this PC. Each sentence goes to {brain} with a picture of your screen; nothing goes out while you’re quiet.
        </p>
      </footer>
    </section>
  );
}
