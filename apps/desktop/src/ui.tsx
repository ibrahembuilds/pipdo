import type { ReactNode } from 'react';
import type { LogoKey, RunView, StepView, Totals } from './api.ts';
import { logoUrl } from './logos.ts';
import { clock, duration, MODE_TEXT, money, reportDay } from './format.ts';
import { IconAlert, IconCheck, IconDot, IconFile, IconFolder, IconReuse, IconSkip } from './icons.tsx';
import { useApp } from './store.tsx';

export type StampKind = 'verified' | 'rehearsal' | 'needs' | 'stopped' | 'running';

const STAMP_TEXT: Record<StampKind, string> = {
  verified: 'Verified',
  rehearsal: 'Rehearsed',
  needs: 'Needs you',
  stopped: 'Stopped',
  running: 'In progress',
};

export function Stamp({ kind, text }: { kind: StampKind; text?: string }) {
  // key: a new outcome replays the stamp landing
  return (
    <div className="stamp" data-kind={kind} key={`${kind}${text ?? ''}`} aria-hidden="true">
      {text ?? STAMP_TEXT[kind]}
    </div>
  );
}

/** A service's logo, or its first letter when there is no logo file. */
export function Logo({ logo, name, size = 20 }: { logo: LogoKey; name: string; size?: number }) {
  const url = logoUrl(logo);
  return url ? (
    <img className="logo" src={url} alt="" width={size} height={size} draggable={false} />
  ) : (
    <span className="logo logo-letter" style={{ width: size, height: size, fontSize: Math.round(size * 0.55) }} aria-hidden="true">
      {name.slice(0, 1)}
    </span>
  );
}

function Mark({ s }: { s: StepView }) {
  switch (s.state) {
    case 'done':
      return <IconCheck />;
    case 'reused':
      return <IconReuse />;
    case 'running':
      return <span className="spinner" />;
    case 'failed':
      return <IconAlert />;
    case 'skipped':
      return <IconSkip />;
    default:
      return <IconDot />;
  }
}

const TIME_TEXT: Partial<Record<StepView['state'], string>> = {
  running: 'running',
  reused: 'kept',
  failed: 'stopped here',
  skipped: 'skipped',
};

const STATE_WORD: Record<StepView['state'], string> = {
  todo: 'not started',
  running: 'running now',
  done: 'done',
  reused: 'kept from before',
  skipped: 'skipped',
  failed: 'stopped here',
};

export function StepLine({ s, showDetail }: { s: StepView; showDetail?: boolean }) {
  const time = s.state === 'done' ? duration(s.ms) : (TIME_TEXT[s.state] ?? '');
  const detail = showDetail || s.state === 'running' || s.state === 'failed' || s.state === 'skipped';
  return (
    <li className="line" data-state={s.state} aria-current={s.state === 'running' ? 'step' : undefined}>
      <span className="line-mark">
        <Mark s={s} />
      </span>
      <span className="line-label">
        {s.label}
        <span className="visually-hidden">, {STATE_WORD[s.state]}</span>
      </span>
      <span className="line-leader" aria-hidden="true" />
      <span className="line-time" aria-hidden={s.state !== 'done'}>
        {time}
      </span>
      {detail && s.detail ? <span className="line-detail">{s.detail}</span> : null}
    </li>
  );
}

export function TotalsBlock({ totals, currency }: { totals: Totals; currency: string }) {
  return (
    <dl className="slip-totals">
      <div>
        <dt>Total spend</dt>
        <dd>{money(currency, totals.spend)}</dd>
      </div>
      <div>
        <dt>Leads</dt>
        <dd>{totals.leads}</dd>
      </div>
      <div>
        <dt>Cost per lead</dt>
        <dd>{totals.cpl === null ? 'N/A' : money(currency, totals.cpl)}</dd>
      </div>
    </dl>
  );
}

export function Slip(props: {
  kicker: string;
  title: string;
  meta?: ReactNode;
  steps: StepView[];
  stamp?: StampKind | null;
  showDetails?: boolean;
  children?: ReactNode;
  label?: string;
}) {
  return (
    <div className="slip-wrap">
      <article className="slip" aria-label={props.label ?? `${props.kicker}, ${props.title}`}>
        {props.stamp ? <Stamp kind={props.stamp} /> : null}
        <header className="slip-head">
          <p className="slip-kicker">{props.kicker}</p>
          <h2 className="slip-date">{props.title}</h2>
          {props.meta ? <p className="slip-meta">{props.meta}</p> : null}
        </header>
        <ol className="slip-lines">
          {props.steps.map((s) => (
            <StepLine key={s.id} s={s} showDetail={props.showDetails} />
          ))}
        </ol>
        {props.children}
      </article>
    </div>
  );
}

export function stampFor(run: Pick<RunView, 'state' | 'mode'>): StampKind | null {
  if (run.state === 'verified') return run.mode === 'rehearsal' ? 'rehearsal' : 'verified';
  if (run.state === 'needs_you') return 'needs';
  if (run.state === 'cancelled') return 'stopped';
  return null;
}

export function FileButtons({ run }: { run: RunView }) {
  const { open } = useApp();
  const has = (k: string) => run.files.some((f) => f.kind === k);
  if (!run.files.length) return null;
  return (
    <div className="actions">
      {has('summary') ? (
        <button type="button" className="btn btn-sm" onClick={() => void open(run.id, 'summary')}>
          <IconFile /> Open the summary
        </button>
      ) : null}
      {has('draft') ? (
        <button type="button" className="btn btn-sm" onClick={() => void open(run.id, 'draft')}>
          <IconFile /> Open the draft
        </button>
      ) : null}
      <button type="button" className="btn btn-sm btn-quiet" onClick={() => void open(run.id, 'folder')}>
        <IconFolder /> Show in folder
      </button>
    </div>
  );
}

export function RunSlip({ run, children }: { run: RunView; children?: ReactNode }) {
  const meta = [MODE_TEXT[run.mode], `last change ${clock(run.updatedAt)}`, run.ms ? `took ${duration(run.ms)}` : null].filter(Boolean).join(' · ');
  return (
    <Slip kicker={run.workflowName} title={reportDay(run.reportDate, true)} meta={meta} steps={run.steps} stamp={stampFor(run)}>
      {run.totals ? <TotalsBlock totals={run.totals} currency={run.currency} /> : null}
      {run.flagged.length ? (
        <p className="slip-note">
          <strong>Flagged:</strong> {run.flagged.join(' · ')}
        </p>
      ) : run.totals ? (
        <p className="slip-note">Nothing flagged.</p>
      ) : null}
      {run.needs ? (
        <p className="slip-note">
          <strong>What happened:</strong> {run.needs.reason}
        </p>
      ) : null}
      {run.state === 'cancelled' ? (
        <p className="slip-note">
          <strong>Stopped by you.</strong> Finished steps are kept; continuing starts at “{run.steps.find((s) => s.state !== 'done' && s.state !== 'skipped')?.label ?? 'the receipt'}”.
        </p>
      ) : null}
      {children}
    </Slip>
  );
}

export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon}
      <h3>{title}</h3>
      {children}
    </div>
  );
}

export function Toasts() {
  const { toasts } = useApp();
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div className="toast" data-tone={t.tone} key={t.id}>
          <span className="dot" />
          {t.text}
        </div>
      ))}
    </div>
  );
}
