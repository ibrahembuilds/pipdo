import { useEffect, useState } from 'react';
import { useApp } from '../store.tsx';
import { Activity } from './Activity.tsx';
import { NeedsYou } from './NeedsYou.tsx';
import { Now } from './Now.tsx';

type Tab = 'today' | 'needs' | 'history';

/** Saved jobs that run the same checked way every day: today's run, the ones that stopped, and the history. */
export function Routines() {
  const { anchor, overview } = useApp();
  const [tab, setTab] = useState<Tab>(anchor === 'needs' || anchor === 'history' ? anchor : 'today');
  useEffect(() => {
    if (anchor === 'needs' || anchor === 'history') setTab(anchor);
  }, [anchor]);
  const needs = overview?.needsYou.length ?? 0;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Routines</h1>
          <p className="page-lede">Saved jobs with fixed steps. Each step is checked before the next one starts, and each day runs once.</p>
        </div>
      </div>
      <div className="tabs" role="tablist" aria-label="Routines">
        <button type="button" role="tab" aria-selected={tab === 'today'} onClick={() => setTab('today')}>
          Today
        </button>
        <button type="button" role="tab" aria-selected={tab === 'needs'} onClick={() => setTab('needs')}>
          Needs you
          {needs ? <span className="nav-count">{needs}</span> : null}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'history'} onClick={() => setTab('history')}>
          History
        </button>
      </div>
      <div role="tabpanel">{tab === 'today' ? <Now onTab={setTab} /> : tab === 'needs' ? <NeedsYou /> : <Activity />}</div>
    </div>
  );
}
