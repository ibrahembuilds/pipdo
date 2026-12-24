import { useEffect, useRef } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { IconCursor, IconPlug, IconRepeat, IconShield, IconTune, Mark } from './icons.tsx';
import { Sources } from './Sources.tsx';
import { Agent } from './screens/Agent.tsx';
import { Connections } from './screens/Connections.tsx';
import { Routines } from './screens/Routines.tsx';
import { Safety } from './screens/Safety.tsx';
import { Settings } from './screens/Settings.tsx';
import { wantsYou } from './routines.tsx';
import type { Route } from './store.tsx';
import { ROUTES, useApp } from './store.tsx';
import { Toasts } from './ui.tsx';
import { useShortcutListening } from './voice.tsx';

const NAV: { route: Route; label: string; icon: ReactNode }[] = [
  { route: 'agent', label: 'Home', icon: <IconCursor /> },
  { route: 'routines', label: 'Routines', icon: <IconRepeat /> },
  { route: 'connections', label: 'Connections', icon: <IconPlug /> },
  { route: 'safety', label: 'Safety & privacy', icon: <IconShield /> },
  { route: 'settings', label: 'Settings', icon: <IconTune /> },
];

const SCREENS: Record<Route, () => ReactNode> = {
  agent: () => <Agent />,
  routines: () => <Routines />,
  connections: () => <Connections />,
  safety: () => <Safety />,
  settings: () => <Settings />,
};

/** One line that always says what the app is doing, in words; the dot is only a second cue. */
function StateLine() {
  const { live, active, signIn, overview, task, routines, agent } = useApp();
  const hearing = useShortcutListening();
  const needs = (overview?.needsYou.length ?? 0) + (routines?.routines.filter(wantsYou).length ?? 0);
  const due = routines?.routines.find((r) => r.waiting);
  let tone = 'idle';
  let text = 'Ready';
  const together = agent?.live;
  if (!live) [tone, text] = ['error', 'Reconnecting to the app…'];
  else if (hearing) [tone, text] = ['working', 'Listening to you'];
  else if (task?.state === 'running') [tone, text] = ['working', task.mode === 'ask' ? 'Reading the screen' : task.mode === 'watch' ? 'Showing a task' : task.mode === 'background' ? 'Working in the background' : 'Working on your screen'];
  else if (together) [tone, text] = ['working', together.mic ? 'Live · listening' : 'Live · microphone off'];
  else if (active) {
    const step = active.steps.find((s) => s.state === 'running');
    [tone, text] = ['working', active.stopping ? 'Stopping…' : `Running · ${step?.label ?? 'starting'}`];
  } else if (signIn?.state === 'open') [tone, text] = ['needs', 'Waiting for your sign-in'];
  else if (due) [tone, text] = ['needs', `“${due.name.slice(0, 24)}” is waiting to start`];
  else if (needs) [tone, text] = ['needs', `${needs} ${needs === 1 ? 'routine needs' : 'routines need'} you`];
  return (
    <p className="state-line" role="status" aria-live="polite">
      <span className="dot" data-tone={tone} />
      <span>{text}</span>
    </p>
  );
}

export function App() {
  const { route, go, active, stop, toast, overview, task, stopTask, agent, updates, setUpdates, routines } = useApp();
  const working = task?.state === 'running';
  const lastEsc = useRef(0);
  const needs = (overview?.needsYou.length ?? 0) + (routines?.routines.filter(wantsYou).length ?? 0);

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
            {ws && !ws.practice ? <span className="brand-ws">Workspace {ws.workspace}</span> : null}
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
              {n.route === 'settings' && updates?.show ? <span className="nav-count" aria-label="Update available">1</span> : null}
            </a>
          ))}
        </nav>
        <Sources />
        {updates?.show && updates.latest ? (
          <div className="update-card" role="status">
            <strong>Pipdo {updates.latest.version} is out</strong>
            <div>
              <button type="button" onClick={() => go('settings', 'updates')}>See what’s new</button>
              <button type="button" onClick={() => void setUpdates({ hide: true })}>Not now</button>
            </div>
          </div>
        ) : null}
        <div className="side-foot">
          <StateLine />
          <div className="stop-tip"><kbd>Esc</kbd><kbd>Esc</kbd> Stop anytime</div>
          <div className="usage">
            <span>Tasks today <b className="figure">{agent?.tasksToday ?? 0}</b></span>
            <span>Used AI <b className="figure">{overview?.aiCallsToday ?? 0}</b></span>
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
        <h1>Open Pipdo from the Start menu</h1>
        <p className="row-sub">For your safety, Pipdo works only in the window it opens itself. Close this tab, then open Pipdo from the Start menu.</p>
      </div>
    </div>
  );
}
