import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { ConnectionsView, ConnectionView, ModelOption } from '../api.ts';
import { get, post } from '../api.ts';
import { IconCheck, IconCursor, IconExternal, IconKey, IconRefresh } from '../icons.tsx';
import { useApp } from '../store.tsx';
import { Logo } from '../ui.tsx';
import { McpPanel } from '../mcp.tsx';
import { effortName, ModelEffort, modelLine, ModelOptions } from '../tune.tsx';

const GROUPS: { how: ConnectionView['how']; title: string; note: string }[] = [
  {
    how: 'signin',
    title: 'Sign in with your plan',
    note: 'Uses the official app for each service. You sign in there; this app never sees your password or sign-in tokens.',
  },
  {
    how: 'key',
    title: 'API keys',
    note: 'Paste a key once. It is encrypted for your Windows account and never shown again, not even here.',
  },
  {
    how: 'local',
    title: 'On this PC',
    note: 'Models you run yourself. Nothing leaves your PC.',
  },
];

const STATUS: Record<ConnectionView['status'], { text: string; cls: string }> = {
  ready: { text: 'Ready', cls: 'tag-green' },
  'not-ready': { text: 'Not connected', cls: 'tag-amber' },
  blocked: { text: 'Not allowed', cls: 'tag-amber' },
  off: { text: 'Off', cls: '' },
};

const BILLING: Record<ConnectionView['billing'], string> = {
  subscription: 'Your plan',
  'per-token': 'Pay per use',
  free: 'Free',
  local: 'On this PC',
};

const sentence = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

type TestResult = {
  ok: boolean;
  ms?: number;
  text?: string;
  model?: string;
  error?: string;
};

function Switch({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} className="switch" onClick={() => onChange(!on)} disabled={disabled}>
      <span className="switch-knob" />
    </button>
  );
}

function ModelField({ id, label, field, value, placeholder, options = [], onSaved, onClose }: { id: string; label: string; field: 'model' | 'agentModel'; value: string; placeholder: string; options?: ModelOption[]; onSaved: () => void; onClose?: () => void }) {
  const { toast } = useApp();
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (v.trim() === value) return onClose?.();
    try {
      await post(`/api/connections/${id}`, { [field]: v.trim() || null });
      toast(`${label} saved.`, 'ok');
      onSaved();
      onClose?.();
    } catch (err) {
      toast((err as Error).message, 'error');
      setV(value);
    }
  };
  return (
    <form className="field" onSubmit={save}>
      <label htmlFor={`${id}-${field}`}>{label}</label>
      <input id={`${id}-${field}`} className="input figure" value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={() => void save()} spellCheck={false} autoComplete="off" list={options.length ? `${id}-${field}-list` : undefined} />
      {options.length ? (
        <datalist id={`${id}-${field}-list`}>
          {options.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </datalist>
      ) : null}
    </form>
  );
}

/** The live list for the screen. A name that is not on it can still be typed. */
function ScreenModelField({ c, onSaved }: { c: ConnectionView; onSaved: () => void }) {
  const { toast } = useApp();
  const [typing, setTyping] = useState(false);
  const s = c.screen;
  if (typing || !s.models.length) return <ModelField id={c.id} label="Model for the screen" field="agentModel" value={s.model ?? ''} placeholder="A model that sees images" onSaved={onSaved} onClose={() => setTyping(false)} />;
  const change = async (v: string) => {
    if (v === '?') return setTyping(true);
    try {
      await post(`/api/connections/${c.id}`, { agentModel: v || null });
      toast(v ? `${c.name} will use ${s.models.find((m) => m.id === v)?.name ?? v} on the screen.` : `${c.name} will use the newest model on its own.`, 'ok');
      onSaved();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  return (
    <div className="field">
      <label htmlFor={`${c.id}-screen`}>Model for the screen</label>
      <select id={`${c.id}-screen`} className="input figure" value={s.model ?? ''} onChange={(e) => void change(e.target.value)}>
        <option value="">Automatic{s.defaultModel ? ` · ${s.models.find((m) => m.id === s.defaultModel)?.name ?? s.defaultModel}` : ''}</option>
        <ModelOptions models={s.models} />
        <option value="?">Another model…</option>
      </select>
    </div>
  );
}

function EffortField({ c, onSaved }: { c: ConnectionView; onSaved: () => void }) {
  const { toast } = useApp();
  const s = c.screen;
  const change = async (v: string) => {
    try {
      await post(`/api/connections/${c.id}`, { agentEffort: v || null });
      toast(v ? `${c.name} will put ${effortName(v).toLowerCase()} effort into each step.` : `${c.name} will use its default effort.`, 'ok');
      onSaved();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  return (
    <div className="field">
      <label htmlFor={`${c.id}-effort`}>Effort on the screen</label>
      <select id={`${c.id}-effort`} className="input figure" value={s.effort ?? ''} onChange={(e) => void change(e.target.value)}>
        <option value="">{s.defaultEffort ? `${effortName(s.defaultEffort)} (default)` : 'Service default'}</option>
        {s.efforts.map((e) => (
          <option key={e} value={e}>
            {effortName(e)}
          </option>
        ))}
      </select>
    </div>
  );
}

function Card({ c, isAgent, reload }: { c: ConnectionView; isAgent: boolean; reload: () => void }) {
  const { toast } = useApp();
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);

  const call = async (what: string, path: string, body: object, done?: string) => {
    setBusy(what);
    try {
      const r = await post<Record<string, unknown>>(path, body);
      if (done) toast(done, 'ok');
      reload();
      return r;
    } catch (e) {
      toast((e as Error).message, 'error');
      return null;
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    setResult(null);
    const r = (await call('test', `/api/connections/${c.id}/test`, {})) as TestResult | null;
    if (r) setResult(r);
  };

  const saveKey = async (e: FormEvent) => {
    e.preventDefault();
    if (!key.trim()) return;
    const ok = await call('key', `/api/connections/${c.id}`, { key: key.trim(), enabled: true }, `${c.name} key saved, encrypted for your Windows account.`);
    if (ok) setKey('');
  };

  const st = STATUS[c.status];
  const needsKey = c.how === 'key' && !c.hasKey && !c.keyFromEnv;
  const missing = c.how === 'signin' && !c.installed;
  return (
    <li className="conn" data-status={c.status} data-agent={isAgent || undefined}>
      <div className="conn-logo">
        <Logo logo={c.logo} name={c.name} size={30} />
      </div>
      <div className="conn-body">
        <div className="conn-head">
          <h3 className="conn-name">{c.name}</h3>
          <span className={`tag ${st.cls}`}>{st.text}</span>
          {isAgent ? (
            <span className="tag tag-agent">
              <IconCursor /> Drives the screen
            </span>
          ) : null}
          <Switch on={c.enabled} label={`Use ${c.name}`} onChange={(on) => void call('enable', `/api/connections/${c.id}`, { enabled: on }, on ? `${c.name} is on.` : `${c.name} is off.`)} disabled={!!busy} />
        </div>
        <p className="conn-sub">
          {BILLING[c.billing]}
          {c.dataUse === 'may-train' ? ' · may train on what it’s sent' : ''}
          {c.billing === 'local' ? '' : ` · ${c.destination}`}
          {c.usageToday.calls ? (
            <>
              {' · '}
              <span className="figure">{c.usageToday.calls}</span> {c.usageToday.calls === 1 ? 'use' : 'uses'} today
            </>
          ) : null}
        </p>
        {c.enabled && c.status !== 'ready' && !needsKey ? (
          <p className="conn-detail row-detail" title={c.detail}>
            {sentence(c.detail)}
          </p>
        ) : null}

        {c.how === 'key' && c.enabled ? (
          c.hasKey || c.keyFromEnv ? (
            <p className="conn-key">
              <IconKey /> {c.keyFromEnv ? `Key from ${c.keyEnv}` : 'Key saved, encrypted'}
              {c.hasKey ? (
                <button type="button" className="link-btn" onClick={() => void call('key', `/api/connections/${c.id}`, { removeKey: true }, 'Key removed.')} disabled={!!busy}>
                  Remove
                </button>
              ) : null}
            </p>
          ) : (
            <form className="conn-keyform" onSubmit={saveKey}>
              <label htmlFor={`${c.id}-key`} className="visually-hidden">
                {c.name} API key
              </label>
              <input id={`${c.id}-key`} className="input" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={`Paste your ${c.name} key`} autoComplete="off" spellCheck={false} />
              <button type="submit" className="btn btn-sm btn-primary" disabled={!key.trim() || busy === 'key'}>
                {busy === 'key' ? 'Saving…' : 'Save key'}
              </button>
              {c.getUrl ? (
                <a className="btn btn-sm btn-quiet" href={c.getUrl} target="_blank" rel="noopener noreferrer">
                  Get a key <IconExternal />
                </a>
              ) : null}
            </form>
          )
        ) : null}

        {c.enabled && c.canDrive && c.dataUse === 'may-train' ? (
          <label className="consent">
            <input
              type="checkbox"
              checked={!!c.consentAt}
              onChange={(e) =>
                void call('consent', `/api/connections/${c.id}`, {
                  consent: e.target.checked,
                })
              }
              disabled={!!busy}
            />
            <span>Let it see screenshots. This free tier may keep and train on them, so use it only with test data on screen.</span>
          </label>
        ) : null}

        {c.enabled && !needsKey ? (
          <div className="conn-actions">
            {missing && c.getUrl ? (
              <a className="btn btn-sm btn-primary" href={c.getUrl} target="_blank" rel="noopener noreferrer">
                Get {c.getName} <IconExternal />
              </a>
            ) : null}
            {c.how === 'local' && c.status === 'not-ready' && c.getUrl ? (
              <a className="btn btn-sm" href={c.getUrl} target="_blank" rel="noopener noreferrer">
                Get {c.getName} <IconExternal />
              </a>
            ) : null}
            {c.how === 'signin' && !missing ? (
              <button
                type="button"
                className={`btn btn-sm ${c.status === 'not-ready' ? 'btn-primary' : ''}`}
                onClick={() => void call('signin', `/api/connections/${c.id}/signin`, {}, `A ${c.name} window opened. Finish signing in there, then press Check again.`)}
                disabled={!!busy}
              >
                Sign in
              </button>
            ) : null}
            {missing ? null : (
              <button type="button" className="btn btn-sm" onClick={() => void test()} disabled={!!busy || c.status === 'blocked'}>
                {busy === 'test' ? 'Testing…' : 'Test'}
              </button>
            )}
            {missing ? null : c.canDrive ? (
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                aria-pressed={isAgent}
                onClick={() => void call('agent', `/api/connections/${c.id}`, { useForAgent: true }, `${c.name} now drives the screen.`)}
                disabled={!!busy || isAgent || c.needsConsent}
                title={c.needsConsent ? 'Agree to screenshots first' : undefined}
              >
                {isAgent ? (
                  <>
                    <IconCheck /> Used for the screen
                  </>
                ) : (
                  'Use for the screen'
                )}
              </button>
            ) : (
              <span className="muted conn-textonly">Text only: set a screen model that sees images to let it drive.</span>
            )}
          </div>
        ) : null}

        {result ? (
          <p className={`conn-result ${result.ok ? 'ok' : 'bad'}`} role="status">
            {result.ok ? (
              <>
                Answered “{result.text}” in <span className="figure">{((result.ms ?? 0) / 1000).toFixed(1)} s</span>
                {result.model ? <> with {result.model}</> : null}.
              </>
            ) : (
              sentence(result.error ?? 'It did not answer.')
            )}
          </p>
        ) : null}

        {c.enabled ? (
          <details className="conn-more">
            <summary>
              Model and effort
              {c.canDrive ? <span className="conn-more-now figure">{modelLine(c.screen.modelName ?? c.model, c.screen.effort ?? c.screen.defaultEffort) || 'default'}</span> : null}
            </summary>
            <div className="conn-fields">
              <ModelField id={c.id} label="Model for questions" field="model" value={c.model === 'default' ? '' : c.model} placeholder="Service default" options={c.screen.models} onSaved={reload} />
              <ScreenModelField c={c} onSaved={reload} />
              {c.screen.efforts.length ? <EffortField c={c} onSaved={reload} /> : null}
            </div>
          </details>
        ) : null}
      </div>
    </li>
  );
}

export function Connections() {
  const { connVersion, toast } = useApp();
  const [view, setView] = useState<ConnectionsView | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (refresh = false) => {
      setLoading(true);
      try {
        setView(await get<ConnectionsView>(`/api/connections${refresh ? '?refresh=1' : ''}`));
      } catch (e) {
        toast((e as Error).message, 'error');
      } finally {
        setLoading(false);
      }
    },
    [toast],
  );

  useEffect(() => {
    void load();
  }, [load, connVersion]);

  const agent = view?.providers.find((p) => p.id === view.agentBrain);
  const ready = view?.providers.filter((p) => p.status === 'ready').length ?? 0;
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Connections</h1>
          <p className="page-lede">The AI services it can use. Sign in or add a key, test it, and pick which one looks at the screen.</p>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => void load(true)} disabled={loading}>
          <IconRefresh /> {loading ? 'Checking…' : 'Check again'}
        </button>
      </div>

      {!view ? (
        <p className="muted" aria-busy="true">
          Checking each service…
        </p>
      ) : (
        <>
          <div className="conn-summary panel">
            <div className="conn-summary-main">
              <span className="apps-label">Drives the screen</span>
              {agent ? (
                <span className="conn-summary-agent">
                  <Logo logo={agent.logo} name={agent.name} size={22} />
                  <strong>{agent.name}</strong>
                  <ModelEffort id={agent.id} name={agent.name} s={agent.screen} onSaved={() => void load()} />
                </span>
              ) : (
                <span className="muted">Nothing yet. Connect one AI below. Claude is the easiest to start with.</span>
              )}
            </div>
            <div className="conn-summary-side">
              <span className="muted">
                <span className="figure">{ready}</span> of <span className="figure">{view.providers.length}</span> ready
              </span>
              <label className="paid">
                <Switch
                  on={view.allowPaid}
                  label="Allow pay-per-use services"
                  onChange={(on) =>
                    void post('/api/connections/paid', { on }).then(
                      () => toast(on ? 'Pay-per-use services can be used now.' : 'Pay-per-use services are off.', 'ok'),
                      (e: Error) => toast(e.message, 'error'),
                    )
                  }
                />
                <span>Allow pay-per-use services</span>
              </label>
            </div>
          </div>

          {GROUPS.map((g) => {
            const list = view.providers.filter((p) => p.how === g.how);
            if (!list.length) return null;
            return (
              <section className="section" key={g.how} aria-labelledby={`g-${g.how}`}>
                <h2 className="section-title" id={`g-${g.how}`}>
                  {g.title}
                </h2>
                <p className="section-note">{g.note}</p>
                <ul className="conns">
                  {list.map((c) => (
                    <Card key={c.id} c={c} isAgent={c.id === view.agentBrain} reload={() => void load(true)} />
                  ))}
                </ul>
              </section>
            );
          })}

          <McpPanel m={view.mcp} onChanged={() => void load()} />
        </>
      )}
    </div>
  );
}
