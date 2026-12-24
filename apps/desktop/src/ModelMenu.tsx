import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { AgentView, BrainChoice, ModelOption } from './api.ts';
import { post } from './api.ts';
import { IconCheck, IconChevron, IconRefresh } from './icons.tsx';
import { useApp } from './store.tsx';
import { effortName } from './tune.tsx';
import { Logo } from './ui.tsx';

const TIER: Record<string, string> = {
  subscription: 'Your plan',
  'per-token': 'Pay per use',
  free: 'Free',
  local: 'On this PC',
};

/** Lists longer than this get a search box. */
const SEARCH_FROM = 12;
/** Ask again when the menu opens and the list is older than this. */
const STALE_MINUTES = 60;

export function ago(iso: string | null): string {
  if (!iso) return '';
  const min = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}

function autoNote(b: BrainChoice): string {
  const name = b.models.find((m) => m.id === b.defaultModel)?.name ?? b.defaultModel;
  if (b.defaultModel === 'openrouter/auto') return 'OpenRouter picks one for each step';
  if (!name) return 'The service picks';
  if (b.logo === 'claude') return `Always the newest Sonnet · now ${name}`;
  if (b.logo === 'codex' || b.logo === 'gemini') return `Always the newest · now ${name}`;
  return `Now ${name}`;
}

/** One place to pick the AI, its model and its effort. The choice is saved and used everywhere, the shortcut included. */
export function ModelMenu({ brains, value, disabled }: { brains: BrainChoice[]; value: string | null; disabled?: boolean }) {
  const { refreshAgent, toast, go } = useApp();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [older, setOlder] = useState(false);
  const [find, setFind] = useState('');
  const [place, setPlace] = useState<{ up: boolean; max: number; left: number }>({ up: false, max: 420, left: 0 });
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const cur = brains.find((b) => b.id === value) ?? brains[0];

  const check = async (maxAgeMinutes: number, say: boolean) => {
    setChecking(true);
    try {
      const a = await post<AgentView>('/api/connections/models', { maxAgeMinutes });
      await refreshAgent();
      if (say) {
        const now = a.brains.find((b) => b.id === cur?.id);
        const fresh = now?.models.filter((m) => m.isNew && !cur?.models.some((x) => x.id === m.id)).map((m) => m.name) ?? [];
        toast(fresh.length ? `New: ${fresh.join(', ')}.` : 'You have the newest list.', 'ok');
      }
    } catch (e) {
      if (say) toast((e as Error).message, 'error');
    } finally {
      setChecking(false);
    }
  };

  const save = async (id: string, change: object, done?: string) => {
    setBusy(true);
    try {
      await post(`/api/connections/${encodeURIComponent(id)}`, change);
      await refreshAgent();
      if (done) toast(done, 'ok');
      return true;
    } catch (e) {
      toast((e as Error).message, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };

  // Open towards the side with more room, and never taller than that room.
  useLayoutEffect(() => {
    if (!open) return;
    const fit = () => {
      const b = button.current?.getBoundingClientRect();
      if (!b) return;
      // The page scrolls inside .main; anything above or beside it is hidden behind the navigation.
      const page = document.querySelector('.main')?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight, left: 0, right: window.innerWidth };
      const below = page.bottom - b.bottom - 20;
      const above = b.top - page.top - 20;
      const up = below < 340 && above > below;
      const width = panel.current?.offsetWidth ?? 0;
      const left = Math.max(page.left + 12 - b.left, Math.min(0, page.right - 16 - (b.left + width)));
      setPlace({ up, max: Math.max(260, Math.min(480, up ? above : below)), left });
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', off);
    panel.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
    if (brains.some((b) => !b.checkedAt || Date.now() - Date.parse(b.checkedAt) > STALE_MINUTES * 60_000)) void check(STALE_MINUTES, false);
    return () => window.removeEventListener('mousedown', off);
    // Only when it opens; the list itself refreshes while it is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    setFind('');
    setOlder(!!cur?.models.find((m) => m.id === cur.model)?.older);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, cur?.id]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);

  if (!cur) return null;

  const q = find.trim().toLowerCase();
  const match = (m: ModelOption) => !q || `${m.name} ${m.id}`.toLowerCase().includes(q);
  const current = cur.models.filter((m) => !m.older && match(m));
  const earlier = cur.models.filter((m) => m.older && match(m));
  const showOlder = older || !!q;

  /** Connected, but one switch away from working: say which one and go there. */
  const choose = (b: BrainChoice) => {
    if (b.id === cur.id) return;
    if (b.blocked) {
      toast(b.blocked === 'paid' ? `${b.name} charges per use. Turn on “Allow pay-per-use services” first.` : `${b.name} is a free tier that may train on what it sees. Agree to that first.`, 'needs');
      setOpen(false);
      return go('connections');
    }
    void save(b.id, { useForAgent: true });
  };

  const pick = async (id: string | null, name: string) => {
    if (id === cur.model) return setOpen(false);
    if (await save(cur.id, { agentModel: id }, id ? `${cur.name} now uses ${name}.` : `${cur.name} now uses the newest model on its own.`)) {
      setOpen(false);
      button.current?.focus();
    }
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = [...(panel.current?.querySelectorAll<HTMLElement>('.mm-row') ?? [])];
    if (!rows.length) return;
    e.preventDefault();
    const i = rows.indexOf(document.activeElement as HTMLElement);
    rows[(i + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus();
  };

  const row = (m: ModelOption) => (
    <button key={m.id} type="button" role="menuitemradio" aria-checked={cur.model === m.id} className="mm-row" disabled={busy} onClick={() => void pick(m.id, m.name)}>
      <span className="mm-name">
        {m.name}
        {m.isNew ? <span className="mm-tag mm-new">New</span> : null}
        {m.free && cur.billing === 'per-token' ? <span className="mm-tag">Free</span> : null}
      </span>
      {m.note ? <span className="mm-note">{m.note}</span> : null}
      <IconCheck className="mm-tick" />
    </button>
  );

  return (
    <div className="picker" ref={root} onKeyDown={onKey} data-open={open || undefined}>
      <button ref={button} type="button" className="picker-btn" aria-haspopup="menu" aria-expanded={open} title="Choose the AI and its model" onClick={() => setOpen((v) => !v)} disabled={disabled}>
        <Logo logo={cur.logo} name={cur.name} size={22} />
        <span className="picker-now">
          {cur.name}
          {cur.modelName ? <span className="picker-model">{cur.modelName}</span> : null}
        </span>
        <IconChevron className="picker-caret" />
      </button>
      {open ? (
        <div ref={panel} className="model-menu" role="menu" aria-label="AI and model" data-up={place.up || undefined} style={{ maxHeight: place.max, left: place.left }}>
          <div className="mm-ais" role="group" aria-label="AI">
            {brains.map((b) => (
              <button key={b.id} type="button" role="menuitemradio" aria-checked={b.id === cur.id} disabled={busy} data-blocked={b.blocked ?? undefined} onClick={() => choose(b)}>
                <Logo logo={b.logo} name={b.name} size={22} />
                <span>
                  {b.name}
                  <small>{b.blocked === 'paid' ? 'Pay per use, off' : b.blocked === 'consent' ? 'Free, ask first' : (TIER[b.billing] ?? b.billing)}</small>
                </span>
              </button>
            ))}
          </div>
          <div className="mm-main">
          {cur.models.filter((m) => !m.older).length > SEARCH_FROM ? <input className="input mm-find" type="search" placeholder={`Search ${cur.models.length} models`} aria-label="Search models" value={find} onChange={(e) => setFind(e.target.value)} spellCheck={false} /> : null}
          <div className="mm-list" role="group" aria-label={`${cur.name} model`}>
            {!q ? (
              <button type="button" role="menuitemradio" aria-checked={cur.model === null} className="mm-row" disabled={busy} onClick={() => void pick(null, '')}>
                <span className="mm-name">Automatic</span>
                <span className="mm-note">{autoNote(cur)}</span>
                <IconCheck className="mm-tick" />
              </button>
            ) : null}
            {current.map(row)}
            {earlier.length && !q ? (
              <button type="button" className="mm-more" aria-expanded={showOlder} onClick={() => setOlder((v) => !v)}>
                Earlier versions <span>{earlier.length}</span>
                <IconChevron />
              </button>
            ) : null}
            {showOlder ? earlier.map(row) : null}
            {q && !current.length && !earlier.length ? <p className="mm-none">No model matches “{find.trim()}”.</p> : null}
          </div>
          {cur.efforts.length ? (
            <div className="mm-effort" role="group" aria-label="Effort">
              <span title="Higher effort thinks longer before each step: steadier on hard screens, slower on easy ones.">Effort</span>
              <div>
                {[null, ...cur.efforts].map((e) => (
                  <button key={e ?? 'auto'} type="button" aria-pressed={cur.effort === e} disabled={busy} title={e === null ? (cur.defaultEffort ? `The service’s own: ${effortName(cur.defaultEffort)}` : 'The service decides') : undefined} onClick={() => cur.effort !== e && void save(cur.id, { agentEffort: e })}>
                    {e === null ? 'Auto' : effortName(e)}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <div className="mm-foot">
            <span>{checking ? 'Asking for the newest models…' : cur.checkedAt ? `From ${cur.name} · ${ago(cur.checkedAt)}` : 'The full list appears once the service answers.'}</span>
            <button type="button" onClick={() => void check(0, true)} disabled={checking}>
              <IconRefresh /> Check now
            </button>
          </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
