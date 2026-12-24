import { useCallback, useEffect, useState } from 'react';
import type { ConnectionsView, ConnectionView } from './api.ts';
import { get, post } from './api.ts';
import { IconCheck, IconExternal } from './icons.tsx';
import { useApp } from './store.tsx';
import { Logo } from './ui.tsx';

/** Which plan each service takes, in the words people know. */
const PLAN: Record<string, { name: string; how: string }> = {
  'claude-code': { name: 'Claude', how: 'Works through Claude Code, Anthropic’s own app' },
  codex: { name: 'ChatGPT', how: 'Works through Codex, OpenAI’s own app' },
};

function useSignIn(c: ConnectionView) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const send = async (body: object) => {
    setBusy(true);
    try {
      await post(`/api/connections/${c.id}/signin`, body);
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return { busy, send };
}

/** The one button that is next: get its app, or sign in. */
export function SignInButton({ c, label }: { c: ConnectionView; label?: string }) {
  const { busy, send } = useSignIn(c);
  if (c.signIn) return null;
  if (!c.installed && c.getUrl)
    return (
      <a className="btn btn-sm btn-primary" href={c.getUrl} target="_blank" rel="noopener noreferrer" onClick={() => void send({ getting: true })}>
        Get {c.getName} <IconExternal />
      </a>
    );
  return (
    <button type="button" className={`btn btn-sm ${c.status === 'not-ready' ? 'btn-primary' : ''}`} onClick={() => void send({})} disabled={busy}>
      {label ?? (c.status === 'ready' ? 'Change account' : `Sign in to ${c.name}`)}
    </button>
  );
}

/** Where you are in signing in. It moves on by itself. */
export function SignInSteps({ c }: { c: ConnectionView }) {
  const { busy, send } = useSignIn(c);
  const s = c.signIn;
  if (!s) return null;
  if (s.state === 'done')
    return (
      <p className="signin signin-done" role="status">
        <IconCheck /> You’re signed in. {c.name} is ready.
      </p>
    );
  const again = (
    <button type="button" className="btn btn-sm btn-primary" onClick={() => void send(c.installed ? {} : { getting: true })} disabled={busy}>
      Try again
    </button>
  );
  if (s.state === 'closed' || s.state === 'late')
    return (
      <div className="signin" role="status">
        <p>
          <strong>{s.state === 'closed' ? 'The sign-in was closed before it finished.' : 'Nothing happened for a while.'}</strong>
        </p>
        <div className="signin-actions">
          {again}
          <button type="button" className="btn btn-sm btn-quiet" onClick={() => void send({ cancel: true })} disabled={busy}>
            Not now
          </button>
        </div>
      </div>
    );
  const steps =
    s.state === 'getting'
      ? [
          <>Install {c.getName} from the page that opened in your browser.</>,
          <>Come back here. Pipdo notices when it is installed.</>,
        ]
      : s.where === 'window'
        ? [
            <>Answer the questions in the window called “{s.title}”.</>,
            <>Come back here when that window closes.</>,
          ]
        : [
            <>Sign in on the {c.name} page that opened in your browser.</>,
            <>Come back here. Pipdo notices when you’re done.</>,
          ];
  return (
    <div className="signin" role="status">
      <p className="signin-head">
        <span className="signin-spin" aria-hidden="true" />
        <strong>{s.state === 'getting' ? `Waiting for ${c.getName}` : `Waiting for you to sign in to ${c.name}`}</strong>
      </p>
      <ol>
        {steps.map((t, i) => (
          <li key={i}>{t}</li>
        ))}
      </ol>
      {s.state === 'waiting' && s.where === 'browser' ? <p className="signin-help">Asked for a code, or no page opened? Look for “{s.title}” in your taskbar.</p> : null}
      <div className="signin-actions">
        {s.state === 'getting' && c.getUrl ? (
          <a className="btn btn-sm" href={c.getUrl} target="_blank" rel="noopener noreferrer">
            Open the page again <IconExternal />
          </a>
        ) : (
          <button type="button" className="btn btn-sm" onClick={() => void send({})} disabled={busy}>
            Start over
          </button>
        )}
        <button type="button" className="btn btn-sm btn-quiet" onClick={() => void send({ cancel: true })} disabled={busy}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Home, before any AI is connected: pick the plan you have. */
export function ConnectFirst() {
  const { connVersion, go } = useApp();
  const [view, setView] = useState<ConnectionsView | null>(null);
  const load = useCallback(() => {
    void get<ConnectionsView>('/api/connections').then(setView, () => {});
  }, []);
  useEffect(load, [load, connVersion]);
  const choices = view?.providers.filter((p) => p.enabled && p.canDrive && PLAN[p.type]) ?? [];
  return (
    <section className="first" aria-labelledby="first-title">
      <h2 id="first-title">Which plan do you have?</h2>
      <p>Pipdo works with the plan you already pay for. You sign in on its own page, so Pipdo never sees your password.</p>
      <ul className="first-list" aria-busy={!view || undefined}>
        {choices.map((c) => (
          <li key={c.id}>
            <Logo logo={c.logo} name={c.name} size={30} />
            <div>
              <strong>{PLAN[c.type]?.name}</strong>
              <span>{PLAN[c.type]?.how}</span>
            </div>
            <SignInButton c={c} label="Sign in" />
            <SignInSteps c={c} />
          </li>
        ))}
        {view ? null : <li className="muted">Checking what is on this PC…</li>}
      </ul>
      <button type="button" className="link-btn" onClick={() => go('connections')}>
        No plan? Use a key, or an AI on this PC
      </button>
    </section>
  );
}
