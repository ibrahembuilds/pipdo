import { Fragment, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { RunDetail, RunView } from '../api.ts';
import { get } from '../api.ts';
import { clock, dayGroup, duration, money, reportDay, stateText } from '../format.ts';
import { IconActivity, IconCopy, IconSearch } from '../icons.tsx';
import { useApp } from '../store.tsx';
import { Empty, FileButtons, RunSlip } from '../ui.tsx';

function Detail({ run }: { run: RunView }) {
  const { run: start, toast } = useApp();
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [showReceipt, setShowReceipt] = useState(false);
  useEffect(() => {
    let alive = true;
    get<RunDetail>(`/api/runs/${run.id}`).then(
      (d) => alive && setDetail(d),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [run.id, run.updatedAt]);

  const copy = async () => {
    if (!detail?.receipt) return;
    await navigator.clipboard.writeText(detail.receipt);
    toast('Receipt copied.', 'ok');
  };

  return (
    <RunSlip run={run}>
      <div className="slip-foot">
        <FileButtons run={run} />
        <div className="actions">
          {detail?.receipt ? (
            <>
              <button type="button" className="btn btn-sm btn-quiet" onClick={() => setShowReceipt((v) => !v)} aria-expanded={showReceipt}>
                {showReceipt ? 'Hide the receipt' : 'Read the receipt'}
              </button>
              <button type="button" className="btn btn-sm btn-quiet" onClick={() => void copy()}>
                <IconCopy /> Copy receipt
              </button>
            </>
          ) : null}
          <button type="button" className="btn btn-sm" onClick={() => void start({ workflowId: run.workflowId, date: run.reportDate, mode: 'rehearsal' })}>
            Rehearse this date
          </button>
        </div>
      </div>
      {showReceipt && detail?.receipt ? <pre className="receipt-md">{detail.receipt}</pre> : null}
    </RunSlip>
  );
}

export function Activity() {
  const { overview } = useApp();
  const [runs, setRuns] = useState<RunView[] | null>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  // Refetch whenever the overview changes (a run finished, something was dismissed).
  useEffect(() => {
    get<{ runs: RunView[] }>('/api/runs?limit=300').then(
      (r) => setRuns(r.runs),
      () => setRuns([]),
    );
  }, [overview]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (runs ?? []).filter(
      (r) => !q || [r.workflowName, r.reportDate, reportDay(r.reportDate), stateText(r), r.mode === 'rehearsal' ? 'rehearsal' : 'run'].join(' ').toLowerCase().includes(q),
    );
    const out: { name: string; runs: RunView[] }[] = [];
    for (const r of list) {
      const name = dayGroup(r.updatedAt);
      const g = out.find((x) => x.name === name) ?? out[out.push({ name, runs: [] }) - 1];
      g?.runs.push(r);
    }
    return out;
  }, [runs, query]);

  return (
    <div>
      <p className="section-note">Every run, newest first. Totals appear only once the numbers pass every check.</p>

      <div className="toolbar">
        <label className="search">
          <IconSearch />
          <span className="visually-hidden">Search runs</span>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by date, workflow or result" />
        </label>
      </div>

      {runs === null ? null : !runs.length ? (
        <Empty icon={<IconActivity />} title="No runs yet">
          Run or rehearse a routine from Today. Each run lands here with its receipt.
        </Empty>
      ) : !groups.length ? (
        <Empty icon={<IconSearch />} title="No runs match">
          Try a date like “14 Dec” or a word like “rehearsal”.
        </Empty>
      ) : (
        <table className="ledger">
          <thead>
            <tr>
              <th scope="col">Report date</th>
              <th scope="col" className="hide-narrow">
                Workflow
              </th>
              <th scope="col">Result</th>
              <th scope="col" className="num">
                Spend
              </th>
              <th scope="col" className="num hide-narrow">
                Leads
              </th>
              <th scope="col" className="num hide-narrow">
                Cost per lead
              </th>
              <th scope="col" className="num hide-narrow">
                Took
              </th>
              <th scope="col" className="num">
                At
              </th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <Fragment key={g.name}>
                <tr className="group">
                  <td colSpan={8}>{g.name}</td>
                </tr>
                {g.runs.map((r) => {
                  const isOpen = open === r.id;
                  const toggle = () => setOpen(isOpen ? null : r.id);
                  const cell = (content: ReactNode, cls?: string) => (
                    <td className={cls}>
                      <button type="button" className="row-btn" onClick={toggle} tabIndex={-1}>
                        {content}
                      </button>
                    </td>
                  );
                  return (
                    <Fragment key={r.id}>
                      <tr className="row" aria-expanded={isOpen}>
                        <td>
                          <button type="button" className="row-btn" onClick={toggle} aria-expanded={isOpen} aria-label={`${reportDay(r.reportDate, true)}, ${stateText(r)}. Show the run`}>
                            <strong>{reportDay(r.reportDate)}</strong>
                          </button>
                        </td>
                        {cell(r.workflowName, 'hide-narrow')}
                        {cell(
                          <span className="state-text">
                            <span className={`tag ${r.state === 'needs_you' ? 'tag-amber' : r.state === 'verified' ? 'tag-green' : ''}`}>{stateText(r)}</span>
                            {r.mode === 'rehearsal' ? <span className="tag">Rehearsal</span> : null}
                          </span>,
                        )}
                        {cell(r.totals ? money(r.currency, r.totals.spend) : '—', 'num')}
                        {cell(r.totals?.leads ?? '—', 'num hide-narrow')}
                        {cell(r.totals ? (r.totals.cpl === null ? 'N/A' : money(r.currency, r.totals.cpl)) : '—', 'num hide-narrow')}
                        {cell(duration(r.ms) || '—', 'num hide-narrow')}
                        {cell(clock(r.updatedAt), 'num')}
                      </tr>
                      {isOpen ? (
                        <tr className="open-row">
                          <td colSpan={8}>
                            <Detail run={r} />
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
