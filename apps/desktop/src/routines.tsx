import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { AgentTaskView, RoutineLast, RoutineView, RoutineWhen, SaveView } from './api.ts';
import { clock, duration } from './format.ts';
import { IconAlert, IconCheck, IconChevron, IconNow, IconPlay, IconRepeat } from './icons.tsx';
import { useApp } from './store.tsx';
import { Empty } from './ui.tsx';

/** What the editor starts from: a finished task, or nothing yet. */
export interface RoutineDraft {
  from?: string;
  task: string;
  mode: 'drive' | 'background';
  save: SaveView | null;
}

const DAYS = [1, 2, 3, 4, 5, 6, 0];
const DAY_NAME = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function whenText(w: RoutineWhen): string {
  const set = [...w.days].sort((a, b) => a - b).join('');
  const days = set === '0123456' ? 'Every day' : set === '12345' ? 'Weekdays' : set === '06' ? 'Weekends' : DAYS.filter((d) => w.days.includes(d)).map((d) => DAY_NAME[d]).join(', ');
  return `${days} at ${w.at}`;
}

/** "today 09:00", "tomorrow 09:00", "Tue 09:00", or with the date when it is not this week. */
export function dayText(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(d) - start(now)) / 86_400_000);
  const word = days === 0 ? 'today' : days === 1 ? 'tomorrow' : days === -1 ? 'yesterday' : Math.abs(days) < 7 ? DAY_NAME[d.getDay()] : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return `${word} ${clock(iso)}`;
}

const USED: Record<RoutineLast['used'], string> = { steps: 'no AI used', helped: 'the AI finished it', ai: 'with the AI', none: 'no AI needed' };
const LAST: Record<Exclude<RoutineLast['state'], 'running'>, string> = {
  done: 'Done',
  shown: 'Shown',
  stopped: 'Stopped',
  takeover: 'You took over',
  asked: 'Needs you',
  failed: 'Didn’t finish',
  limit: 'Step limit',
  mouse: 'Needs the mouse',
  missed: 'Missed',
  skipped: 'Skipped',
};
const WAITING: Record<NonNullable<RoutineView['waiting']>, string> = {
  busy: 'It’s time, but Pipdo is busy. It starts right after.',
  locked: 'It’s time, but the PC is locked. It starts when you unlock it.',
  using: 'It’s time. It starts as soon as you let go of the mouse and keyboard for a moment.',
};

/** Waiting for you: something went wrong while you were away, or new steps to accept. */
export const wantsYou = (r: RoutineView) => !!r.offer || (!!r.last && !r.last.seen && !r.running);

function Steps({ steps }: { steps: string[] }) {
  return (
    <ol className="steps-list saved-steps">
      {steps.map((s, i) => (
        <li key={i}>{s}</li>
      ))}
    </ol>
  );
}

function Pick({ name, value, onPick, options, disabled }: { name: string; value: string; onPick: (v: string) => void; options: { value: string; label: string; text: string; off?: boolean }[]; disabled?: boolean }) {
  return (
    <div className="choice-grid" data-count="2">
      {options.map((o) => (
        <label key={o.value} className="choice-card" data-off={o.off || undefined}>
          <input type="radio" name={name} value={o.value} checked={value === o.value} disabled={disabled || o.off} onChange={() => onPick(o.value)} />
          <span className="choice-label">{o.label}</span>
          <span className="choice-text">{o.text}</span>
        </label>
      ))}
    </div>
  );
}

/** Make a routine from a finished task or from words, or change one. */
export function RoutineEditor({ draft, routine, onClose }: { draft?: RoutineDraft; routine?: RoutineView; onClose: () => void }) {
  const { saveRoutine, removeRoutine, routines } = useApp();
  const steps = routine ? routine.steps : (draft?.save?.steps ?? []);
  const [task, setTask] = useState(routine?.task ?? draft?.task ?? '');
  const [name, setName] = useState(routine?.name ?? '');
  const [how, setHow] = useState<'steps' | 'ai'>(routine ? routine.how : steps.length && !draft?.save?.fresh ? 'steps' : 'ai');
  const [help, setHelp] = useState(routine?.help ?? true);
  const [timed, setTimed] = useState(!!routine?.when);
  const [days, setDays] = useState<number[]>(routine?.when?.days ?? [1, 2, 3, 4, 5]);
  const [at, setAt] = useState(routine?.when?.at ?? '09:00');
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const first = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLFormElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: 'nearest' });
    first.current?.focus({ preventScroll: true });
  }, []);

  const original = (routine?.task ?? draft?.task ?? '').trim();
  // The steps belong to the words they came from.
  const changed = task.trim() !== original;
  const canRepeat = steps.length > 0 && !changed;
  const useSteps = how === 'steps' && canRepeat;
  const fresh = draft?.save?.fresh ?? null;
  const noAi = !!draft?.save?.noAi || (!!routine?.noAi && routine.how === 'ai' && !changed);
  const ready = !!task.trim() && (!timed || (days.length > 0 && !!at)) && !busy;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    const when = timed ? { days, at } : null;
    const same = routine?.when && when && routine.when.at === when.at && routine.when.days.join() === [...when.days].sort((a, b) => a - b).join();
    const ok = await saveRoutine(routine?.id ?? null, {
      name: name.trim() || (task.trim().charAt(0).toUpperCase() + task.trim().slice(1)).slice(0, 80),
      ...(changed || !routine ? { task: task.trim() } : {}),
      how: useSteps ? 'steps' : 'ai',
      help,
      ...(same ? {} : { when }),
      ...(routine ? {} : { mode: draft?.mode ?? 'drive', from: canRepeat ? draft?.from : undefined }),
    });
    setBusy(false);
    if (ok) onClose();
  };

  return (
    <form className="panel routine-editor" onSubmit={(e) => void submit(e)} ref={box} aria-label={routine ? `Change ${routine.name}` : 'New routine'}>
      <h2 className="section-title">{routine ? 'Change routine' : 'New routine'}</h2>
      <div className="field">
        <label htmlFor="r-task">What should it do?</label>
        <textarea id="r-task" ref={first} className="input" rows={2} maxLength={2000} value={task} readOnly={(routine?.mode ?? draft?.mode) === 'background'} onChange={(e) => setTask(e.target.value)} placeholder="Open the sales sheet and save a copy as PDF" />
      </div>
      <div className="field">
        <label htmlFor="r-name">Name (optional)</label>
        <input id="r-name" className="input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder={task.trim().slice(0, 60) || 'Sales sheet to PDF'} autoComplete="off" />
      </div>

      {noAi && !steps.length ? (
        <p className="routine-line"><IconCheck /> This one is short enough to run without an AI.</p>
      ) : (
        <fieldset className="choice">
          <legend>How should it run?</legend>
          <Pick
            name="how"
            value={useSteps ? 'steps' : 'ai'}
            onPick={(v) => setHow(v as 'steps' | 'ai')}
            options={[
              {
                value: 'steps',
                label: 'Repeat the exact steps',
                text: canRepeat ? 'Fast, and uses none of your AI plan. Same clicks, same text, every time.' : changed && steps.length ? 'Not with new words: the saved steps belong to the old ones.' : draft?.save?.cannot ? `Not possible here: ${draft.save.cannot}.` : 'Run it once with the AI first. Pipdo then offers its steps.',
                off: !canRepeat,
              },
              { value: 'ai', label: 'Let the AI do it fresh', text: 'It looks at the screen each time. Best when something is different every day.' },
            ]}
          />
          {canRepeat && fresh ? <p className="set-warn"><IconAlert /> Letting the AI do it fresh fits better: {fresh.replace(/\.$/, '')}.</p> : null}
          {canRepeat ? (
            <details className="routine-steps" open={!routine && useSteps}>
              <summary>
                <IconChevron /> The {steps.length === 1 ? 'step' : `${steps.length} steps`} it saved
              </summary>
              <Steps steps={steps} />
              <p className="row-sub">Saved on this PC only, including any text it types. Pipdo never types into password boxes.</p>
            </details>
          ) : null}
          {useSteps ? (
            <div className="set-row routine-help">
              <div>
                <h3 id="r-help">If a step no longer fits, let the AI finish</h3>
                <p className="row-sub">Off: it stops there and tells you which step.</p>
              </div>
              <button type="button" role="switch" className="switch" aria-checked={help} aria-labelledby="r-help" onClick={() => setHelp(!help)}>
                <span className="switch-knob" />
              </button>
            </div>
          ) : null}
        </fieldset>
      )}

      <fieldset className="choice">
        <legend>When should it run?</legend>
        <Pick
          name="when"
          value={timed ? 'time' : 'click'}
          onPick={(v) => setTimed(v === 'time')}
          options={[
            { value: 'click', label: 'When I press Run', text: 'It waits here until you need it.' },
            { value: 'time', label: 'At a set time', text: 'Pipdo has to be open and the PC unlocked.', off: routines?.schedules === false },
          ]}
        />
        {timed ? (
          <div className="when">
            <div className="days" role="group" aria-label="Days">
              {DAYS.map((d) => (
                <button key={d} type="button" aria-pressed={days.includes(d)} aria-label={DAY_LONG[d]} onClick={() => setDays((x) => (x.includes(d) ? x.filter((y) => y !== d) : [...x, d]))}>
                  {DAY_NAME[d]}
                </button>
              ))}
            </div>
            <label className="when-at">
              <span>at</span>
              <input type="time" className="input" value={at} required onChange={(e) => setAt(e.target.value)} />
            </label>
            <p className="row-sub">
              {days.length ? 'You get 10 seconds to skip it before it starts. If the PC was off, it catches up within 6 hours.' : 'Choose at least one day.'}
            </p>
          </div>
        ) : null}
      </fieldset>

      <div className="slip-foot">
        <div className="actions">
          <button type="submit" className="btn btn-primary" disabled={!ready}>
            {routine ? 'Save changes' : 'Save routine'}
          </button>
          <button type="button" className="btn btn-quiet" onClick={onClose}>
            Cancel
          </button>
        </div>
        {routine ? (
          <button
            type="button"
            className="btn btn-quiet btn-danger"
            disabled={routine.running}
            onClick={() => {
              if (!sure) return setSure(true);
              void removeRoutine(routine.id).then((ok) => ok && onClose());
            }}
            onBlur={() => setSure(false)}
          >
            {sure ? 'Remove it for good?' : 'Remove routine'}
          </button>
        ) : null}
      </div>
    </form>
  );
}

function LastRun({ r }: { r: RoutineView }) {
  const { saveRoutine } = useApp();
  const l = r.last;
  if (!l || r.running) return null;
  const ok = l.state === 'done';
  const bad = !ok && !l.seen;
  const wrong = ['failed', 'missed', 'limit', 'asked', 'mouse'].includes(l.state);
  return (
    <p className="routine-last" data-look={ok ? 'ok' : bad || wrong ? 'wrong' : 'quiet'}>
      {ok ? <IconCheck /> : bad || wrong ? <IconAlert /> : <IconNow />}
      <span>
        <strong>{LAST[l.state as keyof typeof LAST]}</strong> {dayText(l.at)}
        {ok ? ` · ${USED[l.used]}` : ''}
        {l.ms && ok ? ` · ${duration(l.ms)}` : ''}
        {!ok && l.summary ? `. ${l.summary}` : ''}
        {ok && l.summary && (l.used === 'ai' || l.used === 'helped') ? <span className="routine-said">{l.summary}</span> : null}
      </span>
      {bad ? (
        <button type="button" className="link-btn" onClick={() => void saveRoutine(r.id, { seen: true }, true)}>
          Got it
        </button>
      ) : null}
    </p>
  );
}

function RoutineCard({ r, onEdit }: { r: RoutineView; onEdit: () => void }) {
  const { runRoutine, saveRoutine, stopTask, task, list } = useApp();
  const busy = task?.state === 'running' || list?.state === 'running';
  return (
    <li className="panel routine-card" data-running={r.running || undefined}>
      <div className="routine-main">
        <h3>{r.name}</h3>
        <p className="row-sub">
          {r.when ? whenText(r.when) : 'Runs when you press Run'}
          {r.when && !r.on ? ' · paused' : r.nextAt && !r.waiting ? ` · next ${dayText(r.nextAt)}` : ''}
        </p>
        <span className="routine-tags">
          <span className={`tag ${r.noAi ? 'tag-green' : ''}`}>{r.how === 'steps' ? `${r.steps.length} saved ${r.steps.length === 1 ? 'step' : 'steps'} · no AI` : r.noAi ? 'No AI needed' : 'Uses your AI'}</span>
          {r.mode === 'background' ? <span className="tag">In the background</span> : null}
        </span>
      </div>
      <div className="routine-side">
        {r.when ? (
          <button type="button" role="switch" className="switch" aria-checked={r.on} aria-label={`Run ${r.name} on its schedule`} title={r.on ? 'Pause the schedule' : 'Turn the schedule on'} onClick={() => void saveRoutine(r.id, { on: !r.on }, true)}>
            <span className="switch-knob" />
          </button>
        ) : null}
        <button type="button" className="btn btn-quiet btn-sm" onClick={onEdit}>
          Change
        </button>
        {r.running ? (
          <button type="button" className="btn btn-stop btn-sm" onClick={() => void stopTask()}>
            Stop
          </button>
        ) : (
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void runRoutine(r.id)}>
            <IconPlay /> Run
          </button>
        )}
      </div>
      {r.waiting ? <p className="routine-last" data-wait><IconNow /> <span>{WAITING[r.waiting]}</span></p> : null}
      {r.running ? <p className="routine-last"><span className="spinner" /> <span>Running now.</span></p> : <LastRun r={r} />}
      {r.offer && !r.running ? (
        <div className="routine-offer">
          <p>
            <strong>{r.offer.kind === 'learned' ? 'Pipdo learned the steps.' : 'A saved step did not fit any more, so the AI finished it.'}</strong>{' '}
            {r.offer.kind === 'learned' ? 'It can do this again without your AI.' : 'It can use these new steps from now on.'}
          </p>
          <Steps steps={r.offer.steps} />
          <div className="actions">
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void saveRoutine(r.id, { accept: true })}>
              Use these steps
            </button>
            <button type="button" className="btn btn-sm btn-quiet" onClick={() => void saveRoutine(r.id, { accept: false }, true)}>
              {r.offer.kind === 'learned' ? 'Keep using the AI' : 'Keep the old steps'}
            </button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

/** Off until you switch it on here; it is an entry in your own Windows startup list. */
export function StartWithWindows() {
  const { routines, setStartup } = useApp();
  const [busy, setBusy] = useState(false);
  if (!routines || routines.startsWithWindows === null) return null;
  return (
    <div className="set-row">
      <div>
        <h3 id="set-startup">Open Pipdo when you sign in to Windows</h3>
        <p className="row-sub">It waits on the taskbar, so routines can run at their time. You can also change this in Windows Settings, under Apps, Startup.</p>
      </div>
      <button
        type="button"
        role="switch"
        className="switch"
        aria-checked={routines.startsWithWindows}
        aria-labelledby="set-startup"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void setStartup(!routines.startsWithWindows).finally(() => setBusy(false));
        }}
      >
        <span className="switch-knob" />
      </button>
    </div>
  );
}

/** Routines you saved: run them, change them, and see how the last run went. */
export function MyRoutines({ draft, onDraft }: { draft: RoutineDraft | null; onDraft: (d: RoutineDraft | null) => void }) {
  const { routines } = useApp();
  const [editing, setEditing] = useState<string | null>(null);
  if (!routines) return <div aria-busy="true" />;
  const list = routines.routines;
  return (
    <div className="my-routines">
      {routines.damaged ? (
        <div className="banner">
          <IconAlert />
          <p>
            <strong>Your saved routines could not be read.</strong> Pipdo kept the file as <code>{routines.damaged}</code> and started a new list.
          </p>
        </div>
      ) : null}
      {draft ? <RoutineEditor key={draft.from ?? 'new'} draft={draft} onClose={() => onDraft(null)} /> : null}
      {list.length ? (
        <ul className="routine-list">
          {list.map((r) =>
            editing === r.id ? (
              <li key={r.id}>
                <RoutineEditor routine={r} onClose={() => setEditing(null)} />
              </li>
            ) : (
              <RoutineCard key={r.id} r={r} onEdit={() => setEditing(r.id)} />
            ),
          )}
        </ul>
      ) : !draft ? (
        <Empty icon={<IconRepeat />} title="No routines yet">
          <p>Do a task on Home, then press “Save as routine”. Pipdo keeps the steps and can repeat them without using your AI plan.</p>
          <button type="button" className="btn btn-primary" onClick={() => onDraft({ task: '', mode: 'drive', save: null })}>
            New routine
          </button>
        </Empty>
      ) : null}
      {list.some((r) => r.when) ? (
        <div className="panel settings-panel">
          <StartWithWindows />
        </div>
      ) : null}
    </div>
  );
}

/** Home: the routines you are most likely to want now. */
export function RoutineStrip({ busy }: { busy: boolean }) {
  const { routines, runRoutine, go } = useApp();
  const list = routines?.routines ?? [];
  if (!list.length) return null;
  const soon = (r: RoutineView) => (wantsYou(r) ? 0 : r.nextAt ? Date.parse(r.nextAt) : Infinity);
  const top = [...list].sort((a, b) => soon(a) - soon(b) || 0).slice(0, 3);
  return (
    <section className="section" aria-labelledby="home-routines">
      <div className="recent-head">
        <h2 className="section-title" id="home-routines"><IconRepeat /> Routines</h2>
        <button type="button" className="history-toggle" onClick={() => go('routines')}>
          {list.length > 3 ? `View all (${list.length})` : 'Open Routines'}
        </button>
      </div>
      <ul className="rows">
        {top.map((r) => (
          <li key={r.id}>
            <div>
              <div className="row-title">{r.name}</div>
              <div className="row-sub">{wantsYou(r) ? (r.offer ? 'New steps to look at' : `${LAST[r.last!.state as keyof typeof LAST]} ${dayText(r.last!.at)}`) : r.waiting ? 'Waiting to start' : r.nextAt ? `Next ${dayText(r.nextAt)}` : r.noAi ? 'Runs without AI' : 'Uses your AI'}</div>
            </div>
            <div className="row-side">
              {wantsYou(r) ? <span className="tag tag-amber">Needs you</span> : null}
              <button type="button" className="btn btn-sm" disabled={busy} aria-label={`Run ${r.name}`} onClick={() => void runRoutine(r.id)}>
                <IconPlay /> Run
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Save a finished task as a routine, or go to the one it became. */
export function SaveAsRoutine({ t, small }: { t: AgentTaskView; small?: boolean }) {
  const { agent, go, setRoutineDraft } = useApp();
  // The saved list knows it became a routine; the task card on screen may be older.
  const save = agent?.recent.find((r) => r.id === t.id)?.save ?? t.save;
  if (!save || t.state !== 'done') return null;
  if (save.routine) {
    return small ? null : (
      <button type="button" className="btn btn-quiet" onClick={() => go('routines')}>
        <IconRepeat /> Saved as “{save.routine.name.length > 32 ? `${save.routine.name.slice(0, 31)}…` : save.routine.name}”
      </button>
    );
  }
  const open = () => {
    setRoutineDraft({ from: t.id, task: t.task, mode: t.mode === 'background' ? 'background' : 'drive', save });
    go('routines');
  };
  // In the background it has to know the window, and only the steps say which one.
  if (t.mode === 'background' && !save.steps.length) return null;
  return small ? (
    <button type="button" className="row-save" onClick={open} aria-label={`Save “${t.task}” as a routine`} title="Save as a routine">
      <IconRepeat />
    </button>
  ) : (
    <button type="button" className="btn" onClick={open}>
      <IconRepeat /> Save as routine
    </button>
  );
}
