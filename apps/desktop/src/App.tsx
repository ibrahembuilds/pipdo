import { useEffect, useRef } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { IconCursor, IconPlug, IconRepeat, IconShield, Mark } from './icons.tsx';
import { Sources } from './Sources.tsx';
import { Agent } from './screens/Agent.tsx';
import { Connections } from './screens/Connections.tsx';
import { Routines } from './screens/Routines.tsx';
import { Safety } from './screens/Safety.tsx';
import type { Route } from './store.tsx';
import { ROUTES, useApp } from './store.tsx';
import { Toasts } from './ui.tsx';

const NAV: { route: Route; label: string; icon: ReactNode }[] = [
  { route: 'agent', label: 'Home', icon: <IconCursor /> },
  { route: 'routines', label: 'Routines', icon: <IconRepeat /> },
  { route: 'connections', label: 'Connections', icon: <IconPlug /> },
  { route: 'safety', label: 'Safety & privacy', icon: <IconShield /> },
];

const SCREENS: Record<Route, () => ReactNode> = {
  agent: () => <Agent />,
  routines: () => <Routines />,
  connections: () => <Connections />,
  safety: () => <Safety />,
};

/** One line that always says what the app is doing, in words; the dot is only a second cue. */
function StateLine() {
  const { live, active, signIn, overview, task } = useApp();
  const needs = overview?.needsYou.length ?? 0;
  let tone = 'idle';
  let text = 'Ready';
  if (!live) [tone, text] = ['error', 'Reconnecting to the app…'];
  else if (task?.state === 'running') [tone, text] = ['working', task.mode === 'ask' ? 'Reading the screen' : task.mode === 'watch' ? 'Showing a task' : 'Working on your screen'];
  else if (active) {
    const step = active.steps.find((s) => s.state === 'running');
    [tone, text] = ['working', active.stopping ? 'Stopping…' : `Running · ${step?.label ?? 'starting'}`];
  } else if (signIn?.state === 'open') [tone, text] = ['needs', 'Waiting for your sign-in'];
  else if (needs) [tone, text] = ['needs', `${needs} ${needs === 1 ? 'run needs' : 'runs need'} you`];
  return (
    <p className="state-line" role="status" aria-live="polite">
      <span className="dot" data-tone={tone} />
      <span>{text}</span>
    </p>
  );
}

export function App() {
  const { route, go, active, stop, toast, overview, task, stopTask, agent } = useApp();
  const working = task?.state === 'running';
  const lastEsc = useRef(0);
  const needs = overview?.needsYou.length ?? 0;

  // Esc twice within a second stops a task or a run; Ctrl+K jumps to the task box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (working || (active && !active.stopping))) {
        const now = Date.now();
        if (now - lastEsc.current < 1000) {
          lastEsc.current = 0;
          void (working ? stopTask() : stop());
        } else {
          lastEsc.current = now;
          toast(working ? 'Press Esc again to stop the task.' : 'Press Esc again to stop the run.');
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (route !== 'agent') go('agent');
        setTimeout(() => document.getElementById('ask')?.focus(), 0);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, working, stop, stopTask, toast, route, go]);

  useEffect(() => {
    document.title = working ? 'Working · Pipdo' : active ? 'Running · Pipdo' : needs ? `${needs} needs you · Pipdo` : 'Pipdo';
  }, [active, working, needs]);

  const nav = (r: Route) => (e: MouseEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    go(r);
  };

  const ws = overview?.workflows[0];
  return (
    <div className="shell">
      <aside className="side">
        <div className="brand">
          <Mark className="brand-mark" />
          <div>
            <div className="brand-name">Pipdo</div>
            {ws ? <span className="brand-ws">{ws.practice ? 'Practice workspace' : `Workspace ${ws.workspace}`}</span> : null}
          </div>
        </div>
        <nav className="nav" aria-label="Main">
          {NAV.map((n) => (
            <a key={n.route} href={ROUTES[n.route]} aria-current={route === n.route ? 'page' : undefined} onClick={nav(n.route)}>
              {n.icon}
              {n.label}
              {n.route === 'routines' && needs ? (
                <span className="nav-count" aria-label={`${needs} waiting`}>
                  {needs}
                </span>
              ) : null}
            </a>
          ))}
        </nav>
        <Sources />
        <div className="side-foot">
          <StateLine />
          <div className="stop-tip"><kbd>Esc</kbd><kbd>Esc</kbd> Stop anytime</div>
          <div className="usage">
            <span>Tasks today <b className="figure">{agent?.tasksToday ?? 0}</b></span>
            <span>AI calls <b className="figure">{overview?.aiCallsToday ?? 0}</b></span>
          </div>
        </div>
      </aside>
      <main className="main" id="main">
        {SCREENS[route]()}
      </main>
      <Toasts />
    </div>
  );
}

export function Gate() {
  return (
    <div className="gate">
      <div className="panel">
        <h1>Open Pipdo from its launcher</h1>
        <p className="row-sub">
          This window needs the key the launcher gives it. In the project folder, run <code className="path">npm run app</code>. It opens the app in its own window.
        </p>
      </div>
    </div>
  );
}
