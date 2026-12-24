import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import type { AgentMode, AgentStepView, AgentTaskView, AppWindowView } from '../api.ts';
import { predictTask } from '../../../../services/agent/src/predict.ts';
import { ModelMenu } from '../ModelMenu.tsx';
import { VoiceInput } from '../VoiceInput.tsx';
import { get, post } from '../api.ts';
import { clock, duration, elapsed } from '../format.ts';
import { IconAlert, IconAsk, IconCalculator, IconFile, IconFolder, IconPin, IconCheck, IconChevron, IconClip, IconCursor, IconDot, IconEye, IconLayers, IconList, IconMic, IconNow, IconPause, IconPlay, IconSkip, IconStop, IconWindow } from '../icons.tsx';
import type { Attached } from '../examples.tsx';
import { ExampleChips, EXAMPLES_MAX, readExample } from '../examples.tsx';
import type { StampKind } from '../ui.tsx';
import { Logo, Stamp } from '../ui.tsx';
import { LivePanel, LiveStart } from '../live.tsx';
import { RoutineStrip, SaveAsRoutine } from '../routines.tsx';
import { ConnectFirst } from '../signin.tsx';
import { useApp } from '../store.tsx';
import { modelLine, modelShort } from '../tune.tsx';
import type { Draft } from '../tasklists.tsx';
import { draftFrom, draftTasks, LIST_ACCEPT, LIST_ONLY, ListDraft, ListSlip } from '../tasklists.tsx';

const MODE_NOTE: Record<AgentMode, string> = {
  drive: 'Moves the pointer and types, so you can watch. Move your mouse to pause.',
  background: 'Works inside one window. Your pointer and keyboard stay yours.',
  ask: 'Reads the screen and answers. It won’t click or type.',
  watch: 'Points at each step without clicking or typing.',
};

const MODE_NAME: Record<AgentMode, string> = { drive: 'With the mouse', background: 'In the background', watch: 'Show me', ask: 'Ask' };

const QUICK = [
  { text: 'Open Notepad', icon: <IconFile /> },
  { text: 'Open Calculator', icon: <IconCalculator /> },
  { text: 'Open File Explorer', icon: <IconFolder /> },
];

const OUTCOME: Record<Exclude<AgentTaskView['state'], 'running'>, { kind: StampKind; text: string }> = {
  done: { kind: 'verified', text: 'Done' },
  shown: { kind: 'rehearsal', text: 'Shown' },
  stopped: { kind: 'stopped', text: 'Stopped' },
  takeover: { kind: 'stopped', text: 'You took over' },
  asked: { kind: 'needs', text: 'Needs you' },
  failed: { kind: 'needs', text: 'Didn’t finish' },
  limit: { kind: 'stopped', text: 'Step limit' },
  mouse: { kind: 'needs', text: 'Needs the mouse' },
};

const STEP_STATE: Record<AgentStepView['status'], { line: string; time: string }> = {
  running: { line: 'running', time: 'now' },
  done: { line: 'done', time: '' },
  shown: { line: 'done', time: 'shown' },
  skipped: { line: 'skipped', time: 'skipped' },
  declined: { line: 'skipped', time: 'you said no' },
  blocked: { line: 'failed', time: 'blocked' },
  failed: { line: 'failed', time: 'failed' },
};

function StepMark({ s }: { s: AgentStepView }) {
  if (s.status === 'running') return <span className="spinner" />;
  if (s.status === 'done') return <IconCheck />;
  if (s.status === 'shown') return <IconEye />;
  if (s.status === 'blocked' || s.status === 'failed') return <IconAlert />;
  if (s.status === 'skipped' || s.status === 'declined') return <IconSkip />;
  return <IconDot />;
}

function StepLine({ s }: { s: AgentStepView }) {
  const st = STEP_STATE[s.status];
  const time = s.status === 'done' ? duration(s.ms ?? null) : st.time;
  return (
    <li className="line" data-state={st.line} aria-current={s.status === 'running' ? 'step' : undefined}>
      <span className="line-mark">
        <StepMark s={s} />
      </span>
      <span className="line-label">{s.text}</span>
      <span className="line-leader" aria-hidden="true" />
      <span className="line-time">{time}</span>
      {s.note ? <span className="line-detail">{s.note}</span> : null}
    </li>
  );
}

function phaseText(t: AgentTaskView): string {
  const app = t.app?.title ? `“${t.app.title.length > 48 ? `${t.app.title.slice(0, 47)}…` : t.app.title}”` : 'the screen';
  switch (t.phase) {
    case 'starting':
      return 'Getting ready…';
    case 'looking':
      return `Looking at ${app}…`;
    case 'thinking':
      return `${t.brainLabel ?? 'The AI'} is choosing the next step…`;
    case 'confirm':
      return 'Waiting for you: press Allow or Cancel on the screen.';
    case 'paused':
      return t.pausedBy === 'you' ? 'Paused. It goes on from here when you press Continue.' : 'Paused because you moved the mouse. Press Continue when you’re ready.';
    case 'asking':
      return 'It asked you something. Answer here or in the box on the screen.';
    case 'acting': {
      const now = [...t.steps].reverse().find((s) => s.status === 'running');
      return now ? `${now.text}…` : 'Working…';
    }
    default:
      return t.summary ?? '';
  }
}

/** The running task, live; afterwards, what happened. */
function TaskSlip({ t, onAgain }: { t: AgentTaskView; onAgain: (mode: AgentMode) => void }) {
  const { stopTask, pauseTask, steer, agent } = useApp();
  const [now, setNow] = useState(Date.now());
  const [note, setNote] = useState('');
  const [reply, setReply] = useState('');
  const live = t.state === 'running';
  useEffect(() => {
    if (!live) return;
    const i = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, [live]);

  const send = (e: FormEvent) => {
    e.preventDefault();
    const v = note.trim();
    if (!v) return;
    setNote('');
    void steer(v);
  };

  const answer = (e: FormEvent) => {
    e.preventDefault();
    const v = reply.trim();
    if (!v) return;
    setReply('');
    void steer(v);
  };

  const chat = t.chat ?? [...t.notes.map((text) => ({ from: 'you' as const, kind: 'note' as const, text, at: '' })), ...t.said.map((text) => ({ from: 'ai' as const, kind: 'say' as const, text, at: '' }))];
  const outcome = live ? null : OUTCOME[t.state as Exclude<AgentTaskView['state'], 'running'>];
  return (
    <div className="slip-wrap">
      <article className="slip task-slip" aria-label={`${live ? 'Working on' : 'Finished'}: ${t.task}`} aria-busy={live}>
        {outcome ? <Stamp kind={outcome.kind} text={t.mode === 'ask' && t.state === 'done' ? 'Answered' : outcome.text} /> : <Stamp kind="running" text={t.paused ? 'Paused' : t.mode === 'ask' ? 'Reading' : t.mode === 'watch' ? 'Showing' : 'Working'} />}
        <header className="slip-head">
          <p className="slip-kicker task-kicker">
            {t.brainLogo ? <Logo logo={t.brainLogo} name={t.brainLabel ?? '?'} size={14} /> : <IconCursor className="kicker-icon" />}
            {t.list ? `Task ${t.list.index + 1} of ${t.list.total} · ` : ''}
            {t.routine ? `${t.routine.name.slice(0, 60)} · ` : ''}
            {t.repeat === 'steps' ? 'Saved steps · no AI' : t.instant ? 'Instant · no AI needed' : [t.brainLabel ?? 'AI', modelLine(t.model, t.effort)].filter(Boolean).join(' · ')} · {MODE_NAME[t.mode] ?? t.mode}
            {t.live ? ' · Live' : t.spoken ? ' · You said' : ''}
            {t.via ? ` · Asked by ${t.via}` : ''}
          </p>
          <h2 className="task-title">{t.task}</h2>
          <p className="slip-meta">
            {t.app ? (
              <>
                <IconWindow className="meta-icon" /> {t.app.process}
                {t.turns ? ` · look ${t.turns}` : ''}
                {' · '}
              </>
            ) : null}
            <span className="figure">{live ? elapsed(t.startedAt, now) : duration(t.ms)}</span>
            {t.firstMs && live ? <span className="muted"> · answers in {(t.firstMs / 1000).toFixed(1)} s</span> : null}
            {t.examples?.length ? (
              <span className="muted">
                {' · '}
                {t.examples.length === 1 ? `example: ${t.examples[0]}` : `${t.examples.length} examples`}
              </span>
            ) : null}
          </p>
        </header>

        {live ? (
          <p className="phase" role="status" aria-live="polite" data-phase={t.phase}>
            <span className="phase-dot" aria-hidden="true" />
            {phaseText(t)}
          </p>
        ) : t.summary ? (
          <p className="slip-note task-summary" data-answer={t.mode === 'ask' || undefined}>{t.summary}</p>
        ) : null}

        {t.steps.length ? (
          <ol className="slip-lines">
            {t.steps.map((s) => (
              <StepLine key={s.id} s={s} />
            ))}
          </ol>
        ) : null}

        {chat.length && !(t.live && agent?.live) ? (
          <ul className="said" aria-label="Conversation">
            {chat.map((c, i) => (
              <li key={i} data-who={c.from} data-kind={c.kind}>
                <span className="said-who">{c.from === 'you' ? 'You' : (t.brainLabel ?? 'It')}</span> {c.text}
              </li>
            ))}
          </ul>
        ) : null}

        {live && t.question && !agent?.live ? (
          <form className="ask-card" onSubmit={answer} aria-label="Answer its question">
            <p className="ask-q">
              <IconAsk className="ask-icon" /> {t.question}
            </p>
            <div className="ask-row">
              <label htmlFor="reply" className="visually-hidden">
                Your answer
              </label>
              <input id="reply" className="input" value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Your answer" autoComplete="off" maxLength={1000} autoFocus />
              <button type="submit" className="btn btn-primary" disabled={!reply.trim()}>
                Send answer
              </button>
            </div>
          </form>
        ) : null}

        {/* In Live the conversation above has the text box and the controls. */}
        {live && agent?.live ? null : <div className="slip-foot">
          {live ? (
            <>
              <form className="steer" onSubmit={send}>
                <label htmlFor="steer" className="visually-hidden">
                  Tell it something while it works
                </label>
                <input id="steer" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Tell it something while it works" autoComplete="off" maxLength={1000} />
              </form>
              <div className="run-controls" role="group" aria-label="Task controls">
                {t.mode !== 'ask' ? (
                  t.paused ? (
                    <button type="button" className="btn btn-go" onClick={() => void pauseTask(false)}>
                      <IconPlay /> Continue
                    </button>
                  ) : (
                    <button type="button" className="btn btn-pause" onClick={() => void pauseTask(true)}>
                      <IconPause /> Pause
                    </button>
                  )
                ) : null}
                <button type="button" className="btn btn-stop" onClick={() => void stopTask()} title={t.mode === 'drive' ? 'Or press Esc twice' : undefined}>
                  <IconStop /> Stop
                </button>
              </div>
            </>
          ) : (
            <div className="actions">
              {t.state === 'mouse' ? (
                <button type="button" className="btn btn-primary" onClick={() => onAgain('drive')}>
                  <IconCursor /> Continue with the mouse
                </button>
              ) : null}
              {t.mode === 'watch' && t.state === 'shown' ? (
                <button type="button" className="btn btn-primary" onClick={() => onAgain('drive')}>
                  <IconCursor /> Do it for real
                </button>
              ) : null}
              {agent?.live ? null : <button type="button" className={`btn ${t.mode === 'watch' && t.state === 'shown' ? 'btn-quiet' : ''}`} onClick={() => onAgain(t.mode)}>
                {t.mode === 'ask' ? 'Ask again' : 'Run it again'}
              </button>}
              <SaveAsRoutine t={t} />
            </div>
          )}
        </div>}
      </article>
    </div>
  );
}

function AppStrip({ value, onChange, paused, background }: { value: number | null; onChange: (hwnd: number | null) => void; paused: boolean; background?: boolean }) {
  const [apps, setApps] = useState<AppWindowView[] | null>(null);
  const load = useCallback(() => {
    get<{ apps: AppWindowView[] }>('/api/apps').then(
      (r) => setApps(r.apps),
      () => setApps([]),
    );
  }, []);
  useEffect(() => {
    if (paused) return;
    load();
    const i = setInterval(load, 10_000);
    window.addEventListener('focus', load);
    return () => {
      clearInterval(i);
      window.removeEventListener('focus', load);
    };
  }, [load, paused]);
  useEffect(() => {
    if (value !== null && apps && !apps.some((a) => a.hwnd === value)) onChange(null);
  }, [apps, value, onChange]);
  const chosen = apps?.find(a => a.hwnd === value);
  return (
    <label className="window-select" data-want={background && value === null ? true : undefined} title={chosen?.title ?? (background ? 'Pick the window to work in, or Pipdo uses the top one' : 'Use the window in front when Pipdo steps aside')}>
      {chosen?.icon ? <img src={chosen.icon} alt="" width="19" height="19" /> : <IconWindow />}
      <span>{chosen?.process ?? (background ? 'Top window' : 'Front window')}</span><IconChevron />
      <select aria-label="Work in" disabled={paused} value={value ?? ''} onChange={e => onChange(e.target.value ? Number(e.target.value) : null)}>
        <option value="">{background ? 'Top window' : 'Front window'}</option>
        {apps?.map(a => <option key={a.hwnd} value={a.hwnd}>{a.process} — {a.title}</option>)}
      </select>
    </label>
  );
}

function RecentTasks({ list, onPick }: { list: AgentTaskView[]; onPick: (t: AgentTaskView) => void }) {
  const [expanded, setExpanded] = useState(false);
  if (!list.length) return null;
  return (
    <section className="section" aria-labelledby="recent-tasks">
      <div className="recent-head">
        <h2 className="section-title" id="recent-tasks"><IconNow /> Recent tasks</h2>
        {list.length > 3 && <button type="button" className="history-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show less' : 'View all (' + list.length + ')'}
        </button>}
      </div>
      <ul className="rows task-rows">
        {list.slice(0, expanded ? list.length : 3).map((t) => {
          const o = t.state === 'running' ? null : OUTCOME[t.state];
          const logo = t.brainLogo;
          return (
            <li key={t.id}>
              <button type="button" className="task-row" onClick={() => onPick(t)} title="Put this task back in the box">
                <span className="task-row-icon">{logo ? <Logo logo={logo} name={t.brainLabel ?? '?'} size={23} /> : <IconCursor />}</span>
                <span className="task-row-text">
                  <span className="row-title">{t.task}</span>
                  <span className="row-sub">{t.summary || (t.mode === 'ask' ? 'Screen question' : t.instant ? 'Local task' : modelShort(t.model, t.effort))}</span>
                </span>
                <span className="row-side">
                  {o ? <span className={`tag ${o.kind === 'verified' ? 'tag-green' : o.kind === 'needs' ? 'tag-amber' : t.state === 'shown' ? 'tag-preview' : ''}`}>{t.state === 'done' ? <IconCheck /> : t.state === 'shown' ? <IconEye /> : null}{o.text}</span> : null}
                  <span className="figure muted">{clock(t.startedAt)}</span>
                </span>
              </button>
              <SaveAsRoutine t={t} small />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function Agent() {
  const { agent, task, startTask, list, startList, go, refreshAgent, toast, runRoutine } = useApp();
  const [text, setText] = useState('');
  const [mode, setMode] = useState<AgentMode>(() => {
    const saved = localStorage.getItem('cmj.agentMode');
    return saved === 'watch' || saved === 'ask' || saved === 'background' ? saved : 'drive';
  });
  const [hwnd, setHwnd] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [live, setLive] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const pins = agent?.pins ?? [];
  const pinned = pins.includes(text.trim());
  const togglePin = async () => {
    setPinBusy(true);
    try {
      await post('/api/agent/pin', { task: text.trim(), pinned: !pinned });
      await refreshAgent();
      toast(pinned ? 'Task unpinned.' : 'Task text pinned on this PC.', 'ok');
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally { setPinBusy(false); }
  };
  const [examples, setExamples] = useState<Attached[]>([]);
  const [dragging, setDragging] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const listInput = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const running = task?.state === 'running' || list?.state === 'running';
  const brains = agent?.brains ?? [];
  const chosen = agent?.brain ?? null;

  const fill = (value: string) => {
    setText(value);
    box.current?.focus();
    document.querySelector('.main')?.scrollTo({ top: 0 });
  };

  const openList = async (f: File) => {
    try {
      const d = await draftFrom(f.name, new Uint8Array(await f.arrayBuffer()));
      if (mode === 'ask') pickMode('watch');
      setDraft(d);
      if (d.more) toast(`${f.name} has ${d.items.length + d.more} tasks. The first 50 are ready to run.`, 'needs');
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  /** A text example that is really a list of tasks. */
  const exampleToList = async (e: Attached) => {
    try {
      setDraft(await draftFrom(e.name, new TextEncoder().encode(e.data)));
      if (mode === 'ask') pickMode('watch');
      setExamples((x) => x.filter((y) => y.id !== e.id));
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  const attach = async (files: Iterable<File>) => {
    const all = [...files];
    // Word and Excel files are task lists, never examples.
    const sheet = all.find((f) => LIST_ONLY.test(f.name));
    if (sheet) await openList(sheet);
    const list = all.filter((f) => !LIST_ONLY.test(f.name));
    if (!list.length) return;
    const room = EXAMPLES_MAX - examples.length;
    if (room <= 0) return toast(`Attach up to ${EXAMPLES_MAX} examples.`, 'error');
    if (list.length > room) toast(`Only the first ${room} were attached. Up to ${EXAMPLES_MAX} examples.`, 'error');
    const added: Attached[] = [];
    for (const f of list.slice(0, room)) {
      try {
        added.push(await readExample(f));
      } catch (e) {
        toast((e as Error).message, 'error');
      }
    }
    if (added.length) setExamples((x) => [...x, ...added].slice(0, EXAMPLES_MAX));
  };

  const pickMode = (m: AgentMode) => {
    setMode(m);
    localStorage.setItem('cmj.agentMode', m);
  };

  const start = async (value: string, m: AgentMode = mode) => {
    const v = value.trim();
    if (!v || busy || running || listening) return;
    setBusy(true);
    const ok = await startTask({ task: v, mode: m, brain: chosen, hwnd, examples: examples.map(({ name, kind, data }) => ({ name, kind, data })) });
    setBusy(false);
    if (ok) {
      setText('');
      setExamples([]);
    }
  };

  const startDraft = async (m: AgentMode) => {
    if (!draft || busy || running || listening) return;
    const tasks = draftTasks(draft);
    if (!tasks.length) return toast('Tick at least one task.', 'error');
    setBusy(true);
    const ok = await startList({ name: draft.name, tasks, shared: text.trim() || undefined, mode: m, brain: chosen, hwnd, examples: examples.map(({ name, kind, data }) => ({ name, kind, data })) });
    setBusy(false);
    if (ok) {
      setDraft(null);
      setText('');
      setExamples([]);
    }
  };

  const suggestion = agent && !draft && !examples.length && !running && !listening && !hwnd && (mode === 'drive' || mode === 'background')
    ? predictTask(agent.recent, pins, text) : null;
  const ready = draft ? draftTasks(draft).length : 0;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void (draft ? startDraft(mode) : start(text));
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab' && !e.shiftKey && text.trim() && suggestion && e.currentTarget.selectionStart === text.length) {
      e.preventDefault();
      fill(suggestion.text);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void (draft ? startDraft(mode) : start(text));
    }
  };

  if (!agent) return <div className="page" aria-busy="true" />;
  return (
    <div className="page agent-page">
      <div className="page-head agent-head">
        <div>
          <h1 className="page-title">What should Pipdo do?</h1>
          <p className="page-lede">{agent.live ? 'We’re working together. Say “stop” to stop me, or “end live” when you’re done.' : 'Type or speak. Pause, continue or stop it any time.'}</p>
        </div>
        {agent.quickKey && !agent.live && <button type="button" className="quick-hint" onClick={() => go('settings')} title="Works in every app. Click to change it.">
          {agent.voice?.canListen && agent.voice.how !== 'type' ? <IconMic /> : null}
          <span>{!agent.voice?.canListen || agent.voice.how === 'type' ? 'From any app' : agent.voice.how === 'hold' ? 'Hold and talk' : agent.voice.how === 'live' ? 'Start Live' : 'Press and talk'}</span>
          {agent.shortcut?.split('+').map(key => <kbd key={key}>{key}</kbd>)}
        </button>}
      </div>

      {!agent.available ? (
        <div className="banner">
          <IconAlert />
          <p>
            <strong>The screen agent can’t start.</strong> {agent.detail}
          </p>
        </div>
      ) : !brains.length ? (
        <ConnectFirst />
      ) : null}

      {agent.live ? <LivePanel live={agent.live} /> : brains.length ? <LiveStart disabled={!agent.available || running || listening || busy} /> : null}

      {agent.live ? null : <form
        className="composer"
        onSubmit={submit}
        aria-label="New task"
        data-dragging={dragging || undefined}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void attach(e.dataTransfer.files);
        }}
      >
        <label htmlFor="ask" className="visually-hidden">
          Describe the task
        </label>
        <div className="composer-mode" role="group" aria-label="How it works">
          <button type="button" disabled={running} aria-pressed={mode === 'background'} onClick={() => pickMode('background')}>
            <IconLayers /> Background
          </button>
          <button type="button" disabled={running} aria-pressed={mode === 'drive'} onClick={() => pickMode('drive')}>
            <IconCursor /> With the mouse
          </button>
          <button type="button" disabled={running} aria-pressed={mode === 'watch'} onClick={() => pickMode('watch')}>
            <IconEye /> Show me
          </button>
          {!draft && <button type="button" disabled={running} aria-pressed={mode === 'ask'} onClick={() => pickMode('ask')}>
            <IconAsk /> Ask
          </button>}
        </div>
        <p className="mode-note composer-note" id="mode-description" aria-live="polite">{MODE_NOTE[mode]}</p>
        <div className="prompt">
          <textarea
            id="ask"
            aria-describedby="mode-description"
            ref={box}
            rows={2}
            value={live ? [text.trimEnd(), live].filter(Boolean).join(' ') : text}
            data-live={!!live || undefined}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
            onPaste={(e) => {
              const pics = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
              if (!pics.length) return;
              e.preventDefault();
              void attach(pics);
            }}
            placeholder={draft ? 'Anything to keep in mind for every task (optional). For example: use Chrome, and save files to Documents' : mode === 'ask' ? 'What does this window mean?' : mode === 'watch' ? 'Show me where to save this file' : 'What would you like Pipdo to do?'}
            autoComplete="off"
            spellCheck
            maxLength={2000}
            disabled={running || listening}
          />
          <VoiceInput disabled={running || busy} onBusy={setListening} onLive={setLive} onText={phrase => {
            const next = [text.trimEnd(), phrase].filter(Boolean).join(' ');
            if (next.length > 2000) return toast('That would exceed 2,000 characters. Shorten the task and try again.', 'error');
            setText(next);
            requestAnimationFrame(() => box.current?.focus());
          }} />
        </div>
        {suggestion && <button type="button" className="prediction" onClick={() => fill(suggestion.text)}>
          <span>{suggestion.reason}</span> <strong>{suggestion.text}</strong> {text.trim() && <kbd>Tab</kbd>}
        </button>}
        {draft ? <ListDraft d={draft} onChange={setDraft} onClear={() => setDraft(null)} disabled={running} /> : null}
        <ExampleChips list={examples} onRemove={(id) => setExamples((x) => x.filter((e) => e.id !== id))} onList={draft ? undefined : (e) => void exampleToList(e)} />
        <div className="composer-bar">
          <input
            ref={fileInput}
            type="file"
            className="visually-hidden"
            tabIndex={-1}
            aria-hidden="true"
            multiple
            accept="image/png,image/jpeg,image/webp,image/gif,.txt,.md,.csv,.tsv,.json,.html,.xml,.eml,.log,.docx,.xlsx"
            onChange={(e) => {
              const files = e.target.files ? [...e.target.files] : [];
              e.target.value = '';
              void attach(files);
            }}
          />
          <button
            type="button"
            className="attach-btn"
            onClick={() => fileInput.current?.click()}
            disabled={running || examples.length >= EXAMPLES_MAX}
            title="Attach examples: pictures or text files that show what you want. You can also paste or drop them here."
            aria-label="Attach examples"
          >
            <IconClip />
          </button>
          <input
            ref={listInput}
            type="file"
            className="visually-hidden"
            tabIndex={-1}
            aria-hidden="true"
            accept={LIST_ACCEPT}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void openList(f);
            }}
          />
          <button
            type="button"
            className="attach-btn"
            onClick={() => listInput.current?.click()}
            disabled={running}
            title="Upload a task list: a text, CSV, Word or Excel file with one task per line or row. It does them one by one."
            aria-label="Task list upload"
            aria-pressed={!!draft}
          >
            <IconList />
          </button>
          {!draft && text.trim() && <button type="button" className="attach-btn pin-btn" aria-pressed={pinned} disabled={pinBusy || listening || running}
            title="Save this task’s text on this PC" onClick={() => void togglePin()}>
            <IconPin /> {pinned ? 'Unpin' : 'Pin'}
          </button>}
          <span className="composer-sep" aria-hidden="true" />
          <ModelMenu brains={brains} value={chosen} disabled={running} />
          <AppStrip value={hwnd} onChange={setHwnd} paused={running} background={mode === 'background'} />
          <div className="composer-actions">
            <button type="submit" className="btn btn-primary composer-go" disabled={(draft ? !ready : !text.trim()) || busy || running || listening || !agent.available}>
              {draft ? <IconList /> : <IconPlay />} {busy ? 'Starting…' : draft ? `${mode === 'watch' ? 'Show' : 'Do'} all ${ready}` : mode === 'ask' ? 'Ask' : mode === 'watch' ? 'Show me' : 'Start'}
              <kbd>Enter</kbd>
            </button>
          </div>
        </div>
      </form>}

      {list && !agent.live ? (
        <details key={list.id} className="last-list" open={list.state === 'running' || task?.list?.id === list.id}>
          <summary>{list.state === 'running' ? 'Running list' : 'Last task list'} · {list.name}</summary>
          <ListSlip
            l={list}
            onRedo={(tasks) => {
              if (mode === 'ask') pickMode('watch');
              setDraft({ name: list.name, more: 0, items: tasks.map((t) => ({ id: crypto.randomUUID(), text: t, on: true })) });
              document.querySelector('.main')?.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        </details>
      ) : null}

      {task && (!agent.live || task.live) ? <TaskSlip t={task} onAgain={(m) => void (task.routine && m === task.mode ? runRoutine(task.routine.id) : start(task.task, m))} /> : null}

      {!agent.live && !running && !draft && mode !== 'ask' && (
        <section className="quick-section" aria-labelledby="quick-title">
          <h2 className="section-title" id="quick-title">{pins.length ? 'Pinned tasks' : 'Quick tasks'}</h2>
          <div className="quick-grid">
            {(pins.length ? pins.map(t => ({ text: t, icon: <IconPin /> })) : QUICK).map(q => (
              <button key={q.text} type="button" disabled={listening} title={q.text} onClick={() => fill(q.text)}>
                {q.icon}<span>{q.text}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {!draft && !agent.live && <RoutineStrip busy={running || listening} />}

      {agent.live ? null : <RecentTasks
        list={agent.recent.filter((r) => r.id !== task?.id)}
        onPick={(t) => {
          if (listening || running) return;
          if (!draft) pickMode(t.mode);
          fill(t.task);
        }}
      />}
    </div>
  );
}
