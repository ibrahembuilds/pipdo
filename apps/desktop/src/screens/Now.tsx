import { useEffect, useState } from 'react';
import type { RunView, WorkflowView } from '../api.ts';
import { duration, elapsed, fixFor, MODE_TEXT, money, reportDay, stateText } from '../format.ts';
import { IconAlert, IconPlay, IconStop } from '../icons.tsx';
import { useApp } from '../store.tsx';
import { FileButtons, RunSlip, Slip } from '../ui.tsx';

const MODE_NOTE = {
  run: 'Does the day’s real job: downloads, checks, saves the files and shows the summary in Notepad. Never sends anything.',
  rehearsal: 'Does every step in a separate rehearsal folder. It doesn’t count as the day’s run, and nothing opens in Notepad.',
} as const;

function ModeSwitch() {
  const { mode, setMode } = useApp();
  return (
    <div className="mode">
      <div className="segmented" role="group" aria-label="How to run">
        <button type="button" aria-pressed={mode === 'rehearsal'} onClick={() => setMode('rehearsal')}>
          Rehearse
        </button>
        <button type="button" aria-pressed={mode === 'run'} onClick={() => setMode('run')}>
          Run for real
        </button>
      </div>
      <p className="mode-note">{MODE_NOTE[mode]}</p>
    </div>
  );
}

function LiveSlip() {
  const { active, stop } = useApp();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!active) return null;
  const current = active.steps.find((s) => s.state === 'running');
  return (
    <Slip
      kicker={active.workflowName}
      title={reportDay(active.reportDate, true)}
      meta={`${MODE_TEXT[active.mode]}${active.resumed ? ' · continuing where it stopped' : ''}`}
      steps={active.steps}
      stamp="running"
      label={`Running now: ${active.workflowName} for ${reportDay(active.reportDate, true)}${current ? `, ${current.label}` : ''}`}
    >
      <div className="slip-foot">
        <span className="elapsed" aria-label="Time so far">
          {elapsed(active.startedAt, now)}
        </span>
        <button type="button" className="btn btn-stop" onClick={() => void stop()} disabled={active.stopping}>
          <IconStop /> {active.stopping ? 'Stopping…' : 'Stop'}
          {!active.stopping ? <kbd>Esc Esc</kbd> : null}
        </button>
      </div>
    </Slip>
  );
}

function ResultActions({ run, wf }: { run: RunView; wf: WorkflowView }) {
  const { run: start, signin, go } = useApp();
  const day = reportDay(run.reportDate);
  if (run.state === 'needs_you' && run.needs) {
    const fix = fixFor(run.needs.code);
    return (
      <div className="slip-foot">
        <div className="actions">
          <button
            type="button"
            className="btn btn-amber"
            onClick={() => void (fix.signIn ? signin(wf.id, run.id) : start({ workflowId: wf.id, resume: run.id, redo: fix.redo }))}
          >
            {fix.label}
          </button>
          <button type="button" className="btn btn-quiet" onClick={() => go('routines', 'needs')}>
            Open Needs you
          </button>
        </div>
      </div>
    );
  }
  if (run.state === 'cancelled') {
    return (
      <div className="slip-foot">
        <button type="button" className="btn btn-primary" onClick={() => void start({ workflowId: wf.id, resume: run.id })}>
          <IconPlay /> Continue {day}
        </button>
      </div>
    );
  }
  if (run.state === 'verified' && run.mode === 'rehearsal') {
    return (
      <div className="slip-foot">
        <button type="button" className="btn btn-primary" onClick={() => void start({ workflowId: wf.id, date: run.reportDate, mode: 'run' })}>
          <IconPlay /> Run {day} for real
        </button>
        <span className="muted">Rehearsal files are in a separate folder.</span>
      </div>
    );
  }
  return (
    <div className="slip-foot">
      <FileButtons run={run} />
      <button type="button" className="btn btn-quiet btn-sm" onClick={() => void start({ workflowId: wf.id, date: run.reportDate, mode: 'rehearsal' })}>
        Rehearse {day} again
      </button>
    </div>
  );
}

function PlannedSlip({ wf }: { wf: WorkflowView }) {
  const { mode, run } = useApp();
  const [date, setDate] = useState(wf.yesterday);
  const [picking, setPicking] = useState(false);
  const verb = mode === 'run' ? 'Run' : 'Rehearse';
  const last = wf.lastVerified;
  return (
    <Slip
      kicker={wf.name}
      title={reportDay(date, true)}
      meta={
        <>
          Not run yet · {MODE_TEXT[mode]} · revision {wf.revision} {wf.practice ? <span className="tag">practice portal, test data</span> : null}
        </>
      }
      steps={wf.steps.map((s) => ({ ...s, state: 'todo', ms: null }))}
      showDetails
    >
      {last ? (
        <p className="slip-note">
          <strong>Last verified:</strong> {reportDay(last.reportDate)} · {money(last.currency, last.totals?.spend)} · {last.totals?.leads ?? '?'} leads
          {last.ms ? ` · took ${duration(last.ms)}` : ''}
        </p>
      ) : null}
      <div className="slip-foot">
        <div className="actions">
          <button type="button" className="btn btn-primary" onClick={() => void run({ workflowId: wf.id, date, mode })}>
            <IconPlay /> {verb} {reportDay(date)}
          </button>
          {picking ? (
            <label className="actions">
              <span className="visually-hidden">Report date</span>
              <input
                type="date"
                className="btn btn-sm"
                value={date}
                max={wf.today}
                onChange={(e) => e.target.value && setDate(e.target.value)}
              />
            </label>
          ) : (
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => setPicking(true)}>
              Pick another date
            </button>
          )}
        </div>
      </div>
    </Slip>
  );
}

export function Now({ onTab }: { onTab: (t: 'needs' | 'history') => void }) {
  const { overview, active, signIn, lastFinished } = useApp();
  const [chosen, setChosen] = useState<string | null>(null);
  if (!overview) return <div aria-busy="true" />;
  const wf = overview.workflows.find((w) => w.id === chosen) ?? overview.workflows[0];

  let body;
  let shownId: string | null = null;
  if (active) body = <LiveSlip />;
  else if (!wf) body = <p className="slip-note">No workflows yet. Add one to the workflows folder.</p>;
  else {
    // The run that just finished here (read fresh from the overview), else yesterday's verified run.
    const finished = lastFinished && lastFinished.run.workflowId === wf.id && lastFinished.outcome !== 'already' ? lastFinished.run : null;
    const shown =
      (finished ? (overview.recent.find((r) => r.id === finished.id) ?? finished) : null) ??
      (wf.lastVerified && wf.lastVerified.reportDate === wf.yesterday ? wf.lastVerified : null);
    shownId = shown?.id ?? null;
    body = shown ? (
      <RunSlip run={shown}>
        <ResultActions run={shown} wf={wf} />
      </RunSlip>
    ) : (
      <PlannedSlip wf={wf} key={wf.id} />
    );
  }

  // Runs that need you and are not already the slip on screen.
  const elsewhere = overview.needsYou.filter((r) => r.id !== shownId);
  const needs = elsewhere.length;
  return (
    <div>
      <div className="routine-bar">
        <ModeSwitch />
        {overview.workflows.length > 1 ? (
          <label>
            <span className="visually-hidden">Workflow</span>
            <select className="btn" value={wf?.id} onChange={(e) => setChosen(e.target.value)}>
              {overview.workflows.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>

      {signIn?.state === 'open' ? (
        <div className="banner" role="status">
          <IconAlert />
          <p>
            <strong>Waiting for you to sign in.</strong> A browser window is open on the portal. Sign in there; it closes by itself when you’re in.
          </p>
        </div>
      ) : needs && !active ? (
        <div className="banner">
          <IconAlert />
          <p>
            <strong>
              {needs} {needs === 1 ? 'run needs' : 'runs need'} you.
            </strong>{' '}
            {elsewhere[0]?.needs?.reason}
          </p>
          <button type="button" className="btn btn-sm" onClick={() => onTab('needs')}>
            Open Needs you
          </button>
        </div>
      ) : null}

      {body}

      {overview.recent.length ? (
        <section className="section" aria-labelledby="recent">
          <h2 className="section-title" id="recent">
            Recent
          </h2>
          <ul className="rows">
            {overview.recent.slice(0, 3).map((r) => (
              <li key={r.id}>
                <div>
                  <div className="row-title">
                    {reportDay(r.reportDate)} <span className={`tag ${r.state === 'needs_you' ? 'tag-amber' : r.state === 'verified' ? 'tag-green' : ''}`}>{stateText(r)}</span>
                    {r.mode === 'rehearsal' ? <span className="tag">Rehearsal</span> : null}
                  </div>
                  <div className="row-sub">{r.workflowName}</div>
                </div>
                <div className="row-side figure">{r.totals ? money(r.currency, r.totals.spend) : <span className="muted">no totals</span>}</div>
              </li>
            ))}
          </ul>
          <p style={{ marginTop: 10 }}>
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => onTab('history')}>
              See every run in History
            </button>
          </p>
        </section>
      ) : null}
    </div>
  );
}
