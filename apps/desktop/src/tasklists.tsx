import type { AgentListItem, AgentListView } from './api.ts';
import { duration } from './format.ts';
import { IconAlert, IconCheck, IconCopy, IconDot, IconEye, IconList, IconSkip, IconStop, IconX } from './icons.tsx';
import { readTaskList } from '../../../services/agent/src/tasklist.ts';
import { useApp } from './store.tsx';
import type { StampKind } from './ui.tsx';
import { Stamp } from './ui.tsx';

/** A list you uploaded, before it runs: you can untick or edit any task. */
export interface Draft {
  name: string;
  items: { id: string; text: string; on: boolean }[];
  /** Tasks past the first 50 in the file. */
  more: number;
}

/** Files that can only be a task list (never an example). */
export const LIST_ONLY = /\.(docx|xlsx|doc|xls)$/i;
export const LIST_ACCEPT = '.txt,.md,.markdown,.csv,.tsv,.docx,.xlsx';

export async function draftFrom(name: string, bytes: Uint8Array): Promise<Draft> {
  const l = await readTaskList(name, bytes);
  return { name, more: l.more, items: l.tasks.map((text) => ({ id: crypto.randomUUID(), text, on: true })) };
}

export const draftTasks = (d: Draft) => d.items.filter((i) => i.on && i.text.trim()).map((i) => i.text.trim());

export function ListDraft({ d, onChange, onClear, disabled }: { d: Draft; onChange: (d: Draft) => void; onClear: () => void; disabled?: boolean }) {
  const chosen = draftTasks(d).length;
  const all = d.items.every((i) => i.on);
  const set = (id: string, patch: Partial<Draft['items'][number]>) => onChange({ ...d, items: d.items.map((i) => (i.id === id ? { ...i, ...patch } : i)) });
  return (
    <section className="draft" aria-label={`Tasks from ${d.name}`}>
      <header className="draft-head">
        <IconList className="draft-icon" />
        <span className="draft-name" title={d.name}>
          {d.name}
        </span>
        <span className="draft-count figure">
          {chosen} of {d.items.length} {d.items.length === 1 ? 'task' : 'tasks'}
        </span>
        {d.items.length > 1 ? (
          <button type="button" className="link-btn" disabled={disabled} onClick={() => onChange({ ...d, items: d.items.map((i) => ({ ...i, on: !all })) })}>
            {all ? 'Untick all' : 'Tick all'}
          </button>
        ) : null}
        <button type="button" className="example-x" aria-label="Remove the list" title="Remove the list" onClick={onClear} disabled={disabled}>
          <IconX />
        </button>
      </header>
      <ol className="draft-items">
        {d.items.map((it, i) => (
          <li key={it.id} className="draft-item" data-off={!it.on || undefined}>
            <input type="checkbox" checked={it.on} disabled={disabled} aria-label={`Do task ${i + 1}`} onChange={(e) => set(it.id, { on: e.target.checked })} />
            <span className="draft-n figure" aria-hidden="true">
              {i + 1}
            </span>
            <textarea className="draft-text" rows={1} value={it.text} disabled={disabled} aria-label={`Task ${i + 1}`} maxLength={2000} spellCheck onChange={(e) => set(it.id, { text: e.target.value })} />
          </li>
        ))}
      </ol>
      {d.more ? <p className="draft-more">The file has {d.more} more. A list runs up to 50 tasks at a time; run the rest as a second list.</p> : null}
    </section>
  );
}

const ITEM: Record<AgentListItem['state'], { line: string; text: string }> = {
  waiting: { line: 'todo', text: 'waiting' },
  running: { line: 'running', text: 'now' },
  done: { line: 'done', text: 'done' },
  shown: { line: 'done', text: 'shown' },
  failed: { line: 'failed', text: 'didn’t finish' },
  asked: { line: 'failed', text: 'needs you' },
  limit: { line: 'failed', text: 'step limit' },
  stopped: { line: 'skipped', text: 'stopped' },
  takeover: { line: 'skipped', text: 'you took over' },
  mouse: { line: 'failed', text: 'needs the mouse' },
  skipped: { line: 'skipped', text: 'skipped' },
};

const finished = (i: AgentListItem) => i.state === 'done' || i.state === 'shown';

function ItemMark({ i }: { i: AgentListItem }) {
  if (i.state === 'running') return <span className="spinner" />;
  if (i.state === 'done') return <IconCheck />;
  if (i.state === 'shown') return <IconEye />;
  if (i.state === 'failed' || i.state === 'asked' || i.state === 'limit') return <IconAlert />;
  if (i.state === 'waiting') return <IconDot />;
  return <IconSkip />;
}

/** Plain text you can paste anywhere: what ran and how each task went. */
export function listReport(l: AgentListView): string {
  const ok = l.items.filter(finished).length;
  const when = new Date(l.startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return [
    `Task list: ${l.name} (${when})`,
    `${ok} of ${l.items.length} done${l.state === 'stopped' ? ', then stopped' : ''}.`,
    ...(l.shared ? [`For every task: ${l.shared}`] : []),
    '',
    ...l.items.map((it, n) => `${n + 1}. [${ITEM[it.state].text}] ${it.task.replace(/\n/g, ' ')}${it.summary && it.summary !== it.task ? ` — ${it.summary}` : ''}`),
  ].join('\n');
}

/** The list as it runs, then the report: one line per task. */
export function ListSlip({ l, onRedo }: { l: AgentListView; onRedo: (tasks: string[]) => void }) {
  const { stopTask, closeList, toast } = useApp();
  const live = l.state === 'running';
  const n = l.items.length;
  const ok = l.items.filter(finished).length;
  const open = l.items.filter((i) => !finished(i));
  const stamp: { kind: StampKind; text: string } = live
    ? { kind: 'running', text: l.mode === 'watch' ? 'Showing' : 'Working' }
    : l.state === 'stopped'
      ? { kind: 'stopped', text: 'Stopped' }
      : ok === n
        ? { kind: 'verified', text: 'All done' }
        : { kind: 'needs', text: 'Needs you' };
  const title = live ? `Task ${l.current + 1} of ${n}` : ok === n ? `All ${n} ${n === 1 ? 'task' : 'tasks'} done` : `${ok} of ${n} done`;
  const copy = () =>
    navigator.clipboard.writeText(listReport(l)).then(
      () => toast('Report copied. Paste it anywhere.', 'ok'),
      () => toast('Could not copy. Select the list and copy it instead.', 'error'),
    );
  return (
    <div className="slip-wrap">
      <article className="slip list-slip" aria-label={`Task list ${l.name}: ${title}`} aria-busy={live}>
        <Stamp kind={stamp.kind} text={stamp.text} />
        <header className="slip-head">
          <p className="slip-kicker task-kicker">
            <IconList className="kicker-icon" /> Task list · {l.name}
            {l.mode === 'watch' ? ' · Show me' : l.mode === 'background' ? ' · In the background' : ''}
          </p>
          <h2 className="task-title">{title}</h2>
          {l.shared ? <p className="slip-meta">For every task: {l.shared}</p> : null}
        </header>
        <div className="tally" role="img" aria-label={`${ok} of ${n} done`}>
          {l.items.map((it, i) => (
            <span key={i} className="tally-cell" data-state={ITEM[it.state].line} title={`${i + 1}. ${ITEM[it.state].text}`} />
          ))}
        </div>
        <ol className="slip-lines list-lines">
          {l.items.map((it, i) => (
            <li key={i} className="line" data-state={ITEM[it.state].line} aria-current={it.state === 'running' ? 'step' : undefined}>
              <span className="line-mark">
                <ItemMark i={it} />
              </span>
              <span className="line-label">
                <span className="list-n figure">{i + 1}.</span> {it.task}
              </span>
              <span className="line-leader" aria-hidden="true" />
              <span className="line-time">{it.state === 'done' && it.ms ? duration(it.ms) : ITEM[it.state].text}</span>
              {it.summary && it.state !== 'running' && it.summary !== it.task ? <span className="line-detail">{it.summary}</span> : null}
            </li>
          ))}
        </ol>
        <div className="slip-foot">
          {live ? (
            <>
              <p className="list-foot-note">Each task starts when the one before it ends. A task that can’t be done is noted, and the list goes on.</p>
              <button type="button" className="btn btn-stop" onClick={() => void stopTask()}>
                <IconStop /> Stop the list
              </button>
            </>
          ) : (
            <div className="actions">
              {open.length ? (
                <button type="button" className="btn btn-primary" onClick={() => onRedo(open.map((i) => i.task))}>
                  <IconList /> Put the {open.length} unfinished back
                </button>
              ) : null}
              <button type="button" className="btn" onClick={() => void copy()}>
                <IconCopy /> Copy report
              </button>
              <button type="button" className="btn btn-quiet" onClick={closeList}>
                Close
              </button>
            </div>
          )}
        </div>
      </article>
    </div>
  );
}
