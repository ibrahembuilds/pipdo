import { fixFor } from '../format.ts';
import { IconCheck } from '../icons.tsx';
import { useApp } from '../store.tsx';
import { Empty, RunSlip } from '../ui.tsx';

export function NeedsYou() {
  const { overview, run, signin, dismiss, active, signIn } = useApp();
  if (!overview) return <div aria-busy="true" />;
  const list = overview.needsYou;
  const busy = !!active || signIn?.state === 'open';

  return (
    <div>
      <p className="section-note">Runs that stopped at a step they could not verify. Finished steps are kept, so continuing never repeats them.</p>

      {!list.length ? (
        <Empty icon={<IconCheck />} title="Nothing needs you">
          When a run stops at something it can’t check, it shows up here with the reason and one way to continue.
        </Empty>
      ) : (
        list.map((r) => {
          const fix = fixFor(r.needs?.code ?? '');
          const step = r.steps.find((s) => s.state === 'failed');
          return (
            <RunSlip run={r} key={r.id}>
              <p className="slip-note">
                <strong>Stopped at:</strong> {step?.label ?? 'an unknown step'}
              </p>
              <div className="slip-foot">
                <div className="actions">
                  <button
                    type="button"
                    className="btn btn-amber"
                    disabled={busy}
                    onClick={() => void (fix.signIn ? signin(r.workflowId, r.id) : run({ workflowId: r.workflowId, resume: r.id, redo: fix.redo }))}
                  >
                    {fix.label}
                  </button>
                  <button type="button" className="btn btn-quiet btn-sm" onClick={() => void dismiss(r.id)} disabled={busy}>
                    Dismiss
                  </button>
                </div>
                <span className="muted">{fix.explain}</span>
              </div>
            </RunSlip>
          );
        })
      )}
    </div>
  );
}
