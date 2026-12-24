import { useState } from 'react';
import type { ModelOption, ModelSettings } from './api.ts';
import { post } from './api.ts';
import { useApp } from './store.tsx';

const EFFORT_NAME: Record<string, string> = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

export const effortName = (e: string): string => EFFORT_NAME[e] ?? e;

/** "sonnet · high effort": what a task ran with, for kickers and summaries. */
export function modelLine(model: string | null | undefined, effort: string | null | undefined): string {
  return [model, effort ? `${effortName(effort).toLowerCase()} effort` : null].filter(Boolean).join(' · ');
}

/** "sonnet · high": the short form for list rows. */
export function modelShort(model: string | null | undefined, effort: string | null | undefined): string {
  return [model, effort ? effortName(effort).toLowerCase() : null].filter(Boolean).join(' · ');
}

/** Rising bars, one per level the service takes; the chosen level and those below it are filled. */
export function EffortMeter({ effort, efforts }: { effort: string | null; efforts: string[] }) {
  const n = effort ? efforts.indexOf(effort) + 1 : 0;
  return (
    <span className="meter" aria-hidden="true">
      {efforts.map((e, i) => (
        <span key={e} className={i < n ? 'on' : undefined} />
      ))}
    </span>
  );
}

/** The live list as <option>s, earlier versions in a group of their own. */
export function ModelOptions({ models }: { models: ModelOption[] }) {
  const older = models.filter((m) => m.older);
  const line = (m: ModelOption) => (
    <option key={m.id} value={m.id}>
      {m.name}
      {m.isNew ? ' · new' : ''}
    </option>
  );
  return (
    <>
      {models.filter((m) => !m.older).map(line)}
      {older.length ? <optgroup label="Earlier versions">{older.map(line)}</optgroup> : null}
    </>
  );
}

/**
 * Model and effort pickers for the AI that looks at the screen. Each change is saved to that
 * connection straight away and used from the next task.
 */
export function ModelEffort({ id, name, s, disabled, onSaved }: { id: string; name: string; s: ModelSettings; disabled?: boolean; onSaved: () => void }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const save = async (field: 'agentModel' | 'agentEffort', value: string) => {
    setBusy(true);
    try {
      await post(`/api/connections/${encodeURIComponent(id)}`, {
        [field]: value || null,
      });
      onSaved();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const off = disabled || busy;
  return (
    <>
      <label className="tune">
        <span className="tune-label">Model</span>
        <select aria-label={`Model ${name} uses on the screen`} value={s.model ?? ''} onChange={(e) => void save('agentModel', e.target.value)} disabled={off}>
          <option value="">{s.defaultModel ? `Automatic · ${s.models.find((m) => m.id === s.defaultModel)?.name ?? s.defaultModel}` : 'Automatic'}</option>
          <ModelOptions models={s.models} />
        </select>
      </label>
      {s.efforts.length ? (
        <label className="tune" title="Higher effort thinks longer before each step: steadier on hard screens, slower on easy ones.">
          <span className="tune-label">Effort</span>
          <EffortMeter effort={s.effort ?? s.defaultEffort} efforts={s.efforts} />
          <select aria-label={`Effort ${name} puts into each step`} value={s.effort ?? ''} onChange={(e) => void save('agentEffort', e.target.value)} disabled={off}>
            <option value="">{s.defaultEffort ? `${effortName(s.defaultEffort)} (default)` : 'Default'}</option>
            {s.efforts.map((e) => (
              <option key={e} value={e}>
                {effortName(e)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </>
  );
}
