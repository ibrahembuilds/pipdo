import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { VoiceSettings, VoiceView } from '../api.ts';
import { post } from '../api.ts';
import { IconAlert, IconCheck, IconExternal, IconMic, IconRefresh } from '../icons.tsx';
import { StartWithWindows } from '../routines.tsx';
import { useApp } from '../store.tsx';
import { useListen, useVoice, Wave } from '../voice.tsx';

function Keys({ value }: { value: string }) {
  return (
    <span className="keys">
      {value.split('+').map((k) => (
        <kbd key={k}>{k}</kbd>
      ))}
    </span>
  );
}

function Shortcut({ current, active }: { current: string; active: boolean }) {
  const { refreshAgent, toast } = useApp();
  const [value, setValue] = useState(current);
  const [busy, setBusy] = useState(false);
  const prefix = value === 'Off' ? 'Off' : value.split('+').slice(0, 2).join('+');
  const key = value.split('+')[2] ?? 'Space';
  const save = async (next: string) => {
    setBusy(true);
    try {
      await post('/api/agent/shortcut', { shortcut: next });
      await refreshAgent();
      toast(next === 'Off' ? 'Shortcut turned off.' : 'Shortcut saved.', 'ok');
    } catch (e) {
      setValue(current);
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const pick = (next: string) => {
    setValue(next);
    void save(next);
  };
  return (
    <div className="set-row">
      <div>
        <h3 id="set-shortcut">Shortcut</h3>
        <p className="row-sub">Works in every app while Pipdo is open.</p>
        {!active && current !== 'Off' && <p className="set-warn"><IconAlert /> Another app is using this shortcut. Pick a different one.</p>}
      </div>
      <fieldset className="hotkey" disabled={busy} aria-labelledby="set-shortcut">
        <select aria-label="Shortcut modifiers" value={prefix} onChange={(e) => pick(e.target.value === 'Off' ? 'Off' : `${e.target.value}+${e.target.value === 'Ctrl+Alt' && key === 'P' ? 'Space' : key}`)}>
          <option value="Ctrl+Shift">Ctrl + Shift</option>
          <option value="Ctrl+Alt">Ctrl + Alt</option>
          <option>Off</option>
        </select>
        {prefix !== 'Off' && (
          <select aria-label="Shortcut key" value={key} onChange={(e) => pick(`${prefix}+${e.target.value}`)}>
            {['Space', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'].map((k) => (
              <option disabled={prefix === 'Ctrl+Alt' && k === 'P'} key={k}>
                {k}
              </option>
            ))}
          </select>
        )}
      </fieldset>
    </div>
  );
}

function Choice<K extends keyof VoiceSettings>({ name, title, note, value, options, onPick }: {
  name: K;
  title: string;
  note?: ReactNode;
  value: VoiceSettings[K];
  options: { value: VoiceSettings[K]; label: string; text: string }[];
  onPick: (name: K, value: VoiceSettings[K]) => void;
}) {
  return (
    <fieldset className="choice">
      <legend>{title}</legend>
      {note ? <p className="row-sub">{note}</p> : null}
      <div className="choice-grid" data-count={options.length}>
        {options.map((o) => (
          <label key={o.value} className="choice-card">
            <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onPick(name, o.value)} />
            <span className="choice-label">{o.label}</span>
            <span className="choice-text">{o.text}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function TryIt({ voice }: { voice: VoiceView }) {
  const [live, setLive] = useState('');
  const [said, setSaid] = useState('');
  const { phase, error, start, finish } = useListen(setSaid, setLive);
  const now = useVoice();
  const busy = phase !== 'off';
  return (
    <div className="try-voice" data-on={busy || undefined}>
      <button type="button" className="btn" onClick={() => { if (phase === 'on') finish(); else { setSaid(''); void start(); } }} disabled={!voice.canListen || phase === 'starting' || phase === 'ending'}>
        {busy ? <Wave level={phase === 'on' ? (now?.level ?? 0) : 0} /> : <IconMic />} {busy ? (phase === 'on' ? 'Done' : 'One moment…') : 'Test the microphone'}
      </button>
      <p aria-live="polite" data-words={!!(live || said) || undefined}>
        {error ? error : live || said || (busy ? 'Say something, like “open notepad”.' : 'See what Pipdo hears. Nothing runs.')}
      </p>
    </div>
  );
}

function ago(iso: string): string {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return min < 1 ? 'just now' : min < 60 ? `${min} min ago` : min < 48 * 60 ? `${Math.round(min / 60)} h ago` : `${Math.round(min / 1440)} days ago`;
}

function UpdatesPanel() {
  const { updates, setUpdates } = useApp();
  const [busy, setBusy] = useState(false);
  if (!updates) return null;
  const { latest, newer } = updates;
  const run = async (body: object) => {
    setBusy(true);
    await setUpdates(body);
    setBusy(false);
  };
  return (
    <div className="panel settings-panel">
      <div className="set-row">
        <div>
          <h3>{newer && latest ? `Pipdo ${latest.version} is out` : `Pipdo ${updates.version}`}</h3>
          <p className="row-sub">
            {updates.error ?? (newer ? `You have ${updates.version}. Your settings and history stay when you install it.` : updates.checkedAt ? `This is the newest version. Checked ${ago(updates.checkedAt)}.` : 'Not checked yet.')}
          </p>
        </div>
        <div className="set-actions">
          {newer && latest ? (
            <a className="btn btn-primary" href={latest.url} target="_blank" rel="noreferrer">
              Get the update <IconExternal />
            </a>
          ) : null}
          <button type="button" className="btn" disabled={busy} onClick={() => void run({ check: true })}>
            <IconRefresh /> {busy ? 'Checking…' : 'Check now'}
          </button>
        </div>
      </div>
      {newer && latest?.notes.length ? (
        <ul className="update-notes">
          {latest.notes.map((n) => (
            <li key={n}>
              <IconCheck /> {n}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="set-row">
        <div>
          <h3 id="set-auto">Look for a new version every day</h3>
          <p className="row-sub">Reads one small file from pipdo.site. It sends nothing about you or this PC, and never installs anything by itself.</p>
        </div>
        <button type="button" role="switch" className="switch" aria-checked={updates.auto} aria-labelledby="set-auto" disabled={busy} onClick={() => void run({ auto: !updates.auto })}>
          <span className="switch-knob" />
        </button>
      </div>
      <div className="set-row">
        <div>
          <h3>New AI models</h3>
          <p className="row-sub">They need no Pipdo update. Each service tells Pipdo its models, so a new one shows up in the model menu on Home by itself.</p>
        </div>
      </div>
    </div>
  );
}

export function Settings() {
  const { agent, refreshAgent, toast, anchor, routines } = useApp();
  /** What you just picked shows at once; saving catches up behind it. */
  const [picked, setPicked] = useState<Partial<VoiceSettings>>({});
  const updatesRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (anchor === 'updates') updatesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [anchor]);
  const save = async (body: Partial<VoiceSettings>) => {
    setPicked((p) => ({ ...p, ...body }));
    try {
      await post('/api/agent/voice', body);
      await refreshAgent();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setPicked({});
    }
  };
  const pick = (name: keyof VoiceSettings, value: string) => void save({ [name]: value });
  if (!agent) return <div className="page" aria-busy="true" />;
  const v = agent.voice && { ...agent.voice, ...picked };
  const keys = agent.shortcut && agent.shortcut !== 'Off' ? agent.shortcut : null;
  return (
    <div className="page settings-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-lede">Talk to Pipdo from any app, and keep it up to date.</p>
        </div>
      </div>

      <section aria-labelledby="set-talk">
        <h2 className="section-title" id="set-talk">
          Talk to Pipdo
        </h2>
        {v && agent.shortcut ? (
          <div className="panel settings-panel">
            {keys && v.canListen ? (
              <p className="talk-now">
                <IconMic />
                <span>
                  {v.how === 'hold' ? <>Hold <Keys value={keys} /> in any app, say what you want, and let go.</> : v.how === 'press' ? <>Press <Keys value={keys} /> in any app and say what you want.</> : v.how === 'live' ? <>Press <Keys value={keys} /> in any app to start Live, then just talk.</> : <>Press <Keys value={keys} /> in any app to type a task.</>}
                </span>
              </p>
            ) : null}
            {!v.canListen ? (
              <p className="set-warn">
                <IconAlert /> Windows has no speech language on this PC. Add one in Windows Settings, under Time & language, Speech, then open Pipdo again. Until then the shortcut opens the typing panel.
              </p>
            ) : null}
            <Shortcut key={agent.shortcut} current={agent.shortcut} active={agent.quickKey} />
            <Choice
              name="how"
              title="What the shortcut does"
              value={v.how}
              onPick={pick}
              options={[
                { value: 'hold', label: 'Hold to talk', text: 'Speak while you hold it. A quick tap opens the typing panel.' },
                { value: 'press', label: 'Press to talk', text: 'Press once, speak, then pause or press again to send.' },
                { value: 'live', label: 'Start Live', text: 'Press once to work together, talking as you go. Press again to end it.' },
                { value: 'type', label: 'Typing only', text: 'Opens the typing panel. The microphone stays off.' },
              ]}
            />
            {v.how === 'hold' || v.how === 'press' ? (
              <>
                <Choice
                  name="after"
                  title="When you finish speaking"
                  value={v.after}
                  onPick={pick}
                  options={[
                    { value: 'go', label: 'Start after 2 seconds', text: 'You see your words and can cancel. If it isn’t sure it heard you, it asks first.' },
                    { value: 'check', label: 'Let me check first', text: 'Your words open in the typing panel. Press Enter to start.' },
                  ]}
                />
                <Choice
                  name="works"
                  title="Where spoken tasks work"
                  note="Questions like “what does this error mean?” only read the screen."
                  value={v.works}
                  onPick={pick}
                  options={[
                    { value: 'drive', label: 'With the mouse', text: 'You watch it work. Move your mouse to pause it.' },
                    { value: 'background', label: 'In the background', text: 'It works in the window you were in. Your mouse stays yours.' },
                  ]}
                />
              </>
            ) : null}
            <Choice
              name="replies"
              title="What it says out loud"
              value={v.replies}
              onPick={pick}
              options={[
                { value: 'all', label: 'Questions and results', text: 'Results are read for tasks you asked for by voice, and in Live.' },
                { value: 'questions', label: 'Questions only', text: 'When it needs an answer from you.' },
                { value: 'off', label: 'Nothing', text: 'It stays silent and writes on the screen.' },
              ]}
            />
            <TryIt voice={v} />
            <p className="row-sub set-foot">
              Windows recognises your speech on this PC{v.language ? `, in ${v.language}` : ''}. The microphone is on only while you hold the shortcut or see the listening bar; in Live it stays on until you mute it, end Live or lock the PC. No sound is saved or sent. Short, clear sentences work best. While a task runs you can say “pause”, “continue” or “stop”, or tell it what to change.
            </p>
          </div>
        ) : (
          <p className="row-sub">Open Pipdo from the Start menu to use the shortcut and your voice.</p>
        )}
      </section>

      {routines && routines.startsWithWindows !== null ? (
        <section className="section" aria-labelledby="set-start">
          <h2 className="section-title" id="set-start">
            Starting up
          </h2>
          <div className="panel settings-panel">
            <StartWithWindows />
          </div>
        </section>
      ) : null}

      <section className="section" aria-labelledby="set-updates" ref={updatesRef}>
        <h2 className="section-title" id="set-updates">
          Updates
        </h2>
        <UpdatesPanel />
      </section>
    </div>
  );
}
