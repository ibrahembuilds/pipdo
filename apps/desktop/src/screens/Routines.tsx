import { useEffect, useState } from 'react';
import { IconRepeat } from '../icons.tsx';
import { MyRoutines, wantsYou } from '../routines.tsx';
import { useApp } from '../store.tsx';
import { Activity } from './Activity.tsx';
import { NeedsYou } from './NeedsYou.tsx';
import { Now } from './Now.tsx';

type Tab = 'mine' | 'report';
type Part = 'today' | 'needs' | 'history';

/** Jobs you saved, and the daily report that downloads, checks and files its numbers. */
export function Routines() {
  const { anchor, overview, routines, routineDraft, setRoutineDraft } = useApp();
  const onReport = anchor === 'needs' || anchor === 'history';
  const [tab, setTab] = useState<Tab>(onReport ? 'report' : 'mine');
  const [part, setPart] = useState<Part>(onReport ? anchor : 'today');
  useEffect(() => {
    if (anchor !== 'needs' && anchor !== 'history') return;
    setTab('report');
    setPart(anchor);
  }, [anchor]);
  const needs = overview?.needsYou.length ?? 0;
  const mine = routines?.routines.filter(wantsYou).length ?? 0;
  const practice = !!overview?.workflows.length && overview.workflows.every((w) => w.practice);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Routines</h1>
          <p className="page-lede">Save a task once. Run it again with one click, or at a time you choose.</p>
        </div>
        {tab === 'mine' && !routineDraft && routines?.routines.length ? (
          <button type="button" className="btn btn-primary" onClick={() => setRoutineDraft({ task: '', mode: 'drive', save: null })}>
            <IconRepeat /> New routine
          </button>
        ) : null}
      </div>
      <div className="tabs" role="tablist" aria-label="Routines">
        <button type="button" role="tab" aria-selected={tab === 'mine'} onClick={() => setTab('mine')}>
          My routines
          {mine ? <span className="nav-count">{mine}</span> : null}
        </button>
        {overview?.workflows.length || tab === 'report' ? (
          <button type="button" role="tab" aria-selected={tab === 'report'} onClick={() => setTab('report')}>
            {practice ? 'Practice report' : 'Daily report'}
            {needs ? <span className="nav-count">{needs}</span> : null}
          </button>
        ) : null}
      </div>
      <div role="tabpanel">
        {tab === 'mine' ? (
          <MyRoutines draft={routineDraft} onDraft={setRoutineDraft} />
        ) : (
          <>
            {practice ? (
              <p className="practice-note">
                <strong>This is an example with made-up numbers.</strong> It shows how a daily report is downloaded, checked and saved. When it asks you to sign in, use <code>demo</code> and <code>demo</code>.
              </p>
            ) : null}
            <div className="segmented report-parts" role="group" aria-label="Report">
              <button type="button" aria-pressed={part === 'today'} onClick={() => setPart('today')}>
                Today
              </button>
              <button type="button" aria-pressed={part === 'needs'} onClick={() => setPart('needs')}>
                Needs you{needs ? ` (${needs})` : ''}
              </button>
              <button type="button" aria-pressed={part === 'history'} onClick={() => setPart('history')}>
                History
              </button>
            </div>
            {part === 'today' ? <Now onTab={setPart} /> : part === 'needs' ? <NeedsYou /> : <Activity />}
          </>
        )}
      </div>
    </div>
  );
}
