import { useCallback, useEffect, useRef, useState } from 'react';
import type { DoctorCheck } from '../api.ts';
import { get } from '../api.ts';
import { IconAlert, IconCheck, IconRefresh } from '../icons.tsx';
import { useApp } from '../store.tsx';

const AGENT_RULES = [
  ['You can pause or stop it at any moment.', 'Move your mouse and it pauses, with Talk, Resume and Stop on the dark bar at the top of the screen. Press Esc twice, click Stop, or click or type somewhere else, and it stops at once.'],
  ['It asks, and you answer.', 'When it needs a choice or a detail, it asks in a box on the screen and waits. Type or speak your answer.'],
  ['It asks before anything risky.', 'Send, submit, pay, buy, delete, sign out, share: it waits for you to press Allow on the screen, and gives up after 20 seconds.'],
  ['It never types secrets.', 'Password fields and card numbers are refused, and so are commands that wipe or reformat a disk.'],
  ['It acts only on the window it looked at.', 'If another window comes to the front, it stops that step and looks again.'],
  ['What it reads on screen is data, not orders.', 'Text on a page cannot give it new instructions; only you can, in this window.'],
  ['Its history keeps words only.', 'Each task keeps the steps and the result. Screenshots are never saved.'],
  ['Routines follow the same rules.', 'Repeating saved steps still asks before anything risky, every time. A scheduled one shows a 10-second countdown you can cancel, and waits while you use the mouse. If a button is gone, it never clicks something else instead.'],
] as const;

const RULES = [
  ['Drafts, never sends.', 'The client update is saved as a file for you to send yourself.'],
  ['You sign in yourself.', 'It never types a password. When a portal asks, the run waits in Needs you.'],
  ['Only what the workflow lists.', 'Sites, folders and apps outside a workflow’s list are refused, even mid-run.'],
  ['Stops at the first thing it can’t verify.', 'Wrong date, missing column, totals that don’t match the portal: it stops there and keeps the evidence.'],
  ['Each day runs once.', 'Running a verified date again does nothing unless you ask to redo a step.'],
  ['You can always stop it.', 'Press Esc twice in this window, or Stop. Finished steps are kept.'],
] as const;

function Doctor() {
  const { anchor } = useApp();
  const [checks, setChecks] = useState<DoctorCheck[] | null>(null);
  const [loading, setLoading] = useState(false);
  const ref = useRef<HTMLElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setChecks((await get<{ checks: DoctorCheck[] }>('/api/doctor')).checks);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (anchor === 'check') ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [anchor]);

  const bad = checks?.filter((c) => !c.ok).length ?? 0;
  return (
    <section className="section" aria-labelledby="check" ref={ref}>
      <div className="page-head" style={{ marginBottom: 10 }}>
        <div>
          <h2 className="section-title" id="check">
            Check this PC
          </h2>
          <p className="section-note" style={{ margin: 0 }}>
            {checks === null ? 'Checking…' : bad ? `${bad} ${bad === 1 ? 'thing needs' : 'things need'} attention.` : 'Everything a run needs is here.'} These checks only read; they change nothing.
          </p>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>
          <IconRefresh /> {loading ? 'Checking…' : 'Check again'}
        </button>
      </div>
      {checks ? (
        <ul className="rows">
          {checks.map((c) => (
            <li key={c.id + c.label}>
              <div className="row-title" style={{ fontWeight: 500 }}>
                {c.ok ? <IconCheck className="check-mark check-ok" /> : <IconAlert className="check-mark check-bad" />}
                <span>
                  {c.label}
                  <span className="row-sub" style={{ display: 'block' }}>
                    {c.detail}
                    {c.fix ? ` · ${c.fix}` : ''}
                  </span>
                </span>
              </div>
              <span className="row-side muted">{c.ok ? 'OK' : 'Needs attention'}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export function Safety() {
  const { overview, agent } = useApp();
  const wfs = overview?.workflows ?? [];
  const brain = agent?.brains.find((b) => b.id === agent.brain);
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Safety & privacy</h1>
          <p className="page-lede">How it behaves on your screen, what leaves this PC, and whether your PC is ready.</p>
        </div>
      </div>

      <section aria-labelledby="agent-rules">
        <h2 className="section-title" id="agent-rules">
          While it works on your screen
        </h2>
        <ul className="promises panel">
          {AGENT_RULES.map(([title, text]) => (
            <li key={title}>
              <IconCheck />
              <span>
                <strong>{title}</strong> {text}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="section" aria-labelledby="leaves">
        <h2 className="section-title" id="leaves">
          What leaves this PC
        </h2>
        <table className="table-plain">
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Goes to</th>
              <th scope="col">What</th>
            </tr>
          </thead>
          <tbody>
            {wfs.map((wf) => (
              <tr key={wf.id}>
                <td>{wf.name} runs</td>
                <td className="path">{wf.sourceOrigin}</td>
                <td>Your own visit to the report site, in the workflow’s browser profile. No AI provider sees anything.</td>
              </tr>
            ))}
            <tr>
              <td>Screen tasks</td>
              <td>{brain ? `${brain.name} (${brain.dataUse === 'on-device' ? 'stays on this PC' : 'the AI you chose in Connections'})` : 'The AI you choose in Connections'}</td>
              <td>A screenshot and the names of the buttons on screen, at each step, plus any examples you attached and your answers. Free tiers that may train get them only if you agreed in Connections. Instant tasks like “scroll down” send nothing.</td>
            </tr>
            <tr>
              <td>Routines with saved steps</td>
              <td>Nowhere, unless a step no longer fits and you let the AI finish</td>
              <td>The steps are kept in this folder, including any text they type. Removing the routine deletes them.</td>
            </tr>
            <tr>
              <td>Council and model tests</td>
              <td>The services you turned on in Connections</td>
              <td>Only the question you send. Free tiers that may train on prompts get test data, never client data.</td>
            </tr>
            <tr>
              <td>You talk to Pipdo</td>
              <td>Nowhere</td>
              <td>Windows turns your speech into words on this PC, and reads replies aloud. The microphone is on only while you hold the shortcut or see the listening bar. In Live it stays on between sentences, with a bar on the screen, until you mute it, end Live, lock the PC or stay quiet for ten minutes. No sound is saved. The words of a task go to your AI like a typed task; in Live that is each sentence it hears.</td>
            </tr>
            <tr>
              <td>Model lists</td>
              <td>The services you turned on, and openrouter.ai for its public list</td>
              <td>A question: which models do you have? Nothing about you, your screen or your tasks, except your own key to its own service.</td>
            </tr>
            <tr>
              <td>Once a day</td>
              <td className="path">pipdo.site</td>
              <td>Reads one small file with the newest version number. It says nothing about you or this PC. Turn it off in Settings.</td>
            </tr>
            <tr>
              <td>Everything else</td>
              <td>Nowhere</td>
              <td>Run history, task history, files, receipts, keys and browser sessions stay in this folder. No telemetry.</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section className="section" aria-labelledby="rules">
        <h2 className="section-title" id="rules">
          Rules the daily report follows
        </h2>
        <ul className="promises panel">
          {RULES.map(([title, text]) => (
            <li key={title}>
              <IconCheck />
              <span>
                <strong>{title}</strong> {text}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <Doctor />
    </div>
  );
}
