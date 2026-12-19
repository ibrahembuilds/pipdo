import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { ActiveView, AgentListView, AgentMode, AgentTaskView, AgentView, FileKind, Overview, RunMode, RunView, ServerEvent, SignInView } from './api.ts';
import { ApiError, get, post, subscribe } from './api.ts';
import { money, reportDay } from './format.ts';

export type Route = 'agent' | 'routines' | 'connections' | 'safety';

export const ROUTES: Record<Route, string> = {
  agent: '/',
  routines: '/routines',
  connections: '/connections',
  safety: '/safety',
};

/** Older addresses still land somewhere sensible. */
const OLD: Record<string, [Route, string?]> = {
  '/now': ['routines'],
  '/workflows': ['routines'],
  '/needs-you': ['routines', 'needs'],
  '/activity': ['routines', 'history'],
  '/models': ['connections'],
  '/trust': ['safety'],
};

const fromPath = (p: string): [Route, string?] => {
  const hit = Object.entries(ROUTES).find(([, path]) => path === p)?.[0] as Route | undefined;
  return hit ? [hit] : (OLD[p] ?? ['agent']);
};

export interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'ok' | 'needs' | 'error';
}

export interface RunRequest {
  workflowId: string;
  date?: string;
  mode?: RunMode;
  resume?: string;
  redo?: string[];
}

export interface TaskRequest {
  task: string;
  mode: AgentMode;
  brain?: string | null;
  hwnd?: number | null;
  /** Pictures (data URLs) or texts that show what you want. */
  examples?: { name: string; kind: 'image' | 'text'; data: string }[];
  /** Read its questions aloud. */
  speak?: boolean;
}

export interface ListRequest extends Omit<TaskRequest, 'task'> {
  /** File name the list came from. */
  name: string;
  tasks: string[];
  /** Kept in mind for every task. */
  shared?: string;
}

interface AppState {
  overview: Overview | null;
  agent: AgentView | null;
  /** The running task, or the last one that ran in this window. */
  task: AgentTaskView | null;
  /** Changes whenever a connection changed, so screens reload. */
  connVersion: number;
  refreshAgent: () => Promise<void>;
  startTask: (r: TaskRequest) => Promise<boolean>;
  /** The task list running now, or the last one. */
  list: AgentListView | null;
  startList: (r: ListRequest) => Promise<boolean>;
  closeList: () => void;
  stopTask: () => Promise<void>;
  steer: (text: string) => Promise<void>;
  active: ActiveView | null;
  signIn: SignInView | null;
  live: boolean;
  lastFinished: { outcome: string; run: RunView } | null;
  mode: RunMode;
  setMode: (m: RunMode) => void;
  route: Route;
  anchor: string | null;
  go: (r: Route, anchor?: string) => void;
  run: (r: RunRequest) => Promise<void>;
  stop: () => Promise<void>;
  signin: (workflowId: string, resumeRunId?: string) => Promise<void>;
  open: (runId: string, kind: FileKind | 'folder') => Promise<void>;
  dismiss: (runId: string) => Promise<void>;
  toast: (text: string, tone?: Toast['tone']) => void;
  toasts: Toast[];
  refresh: () => Promise<void>;
}

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside AppProvider');
  return v;
}

const messageOf = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : String(e));

export function AppProvider({ children }: { children: ReactNode }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [active, setActive] = useState<ActiveView | null>(null);
  const [signIn, setSignIn] = useState<SignInView | null>(null);
  const [live, setLive] = useState(false);
  const [lastFinished, setLastFinished] = useState<AppState['lastFinished']>(null);
  const [mode, setModeState] = useState<RunMode>(() => (localStorage.getItem('cmj.mode') === 'rehearsal' ? 'rehearsal' : 'run'));
  const [route, setRoute] = useState<Route>(() => fromPath(location.pathname)[0]);
  const [anchor, setAnchor] = useState<string | null>(() => fromPath(location.pathname)[1] ?? null);
  const [agent, setAgent] = useState<AgentView | null>(null);
  const [task, setTask] = useState<AgentTaskView | null>(null);
  const [list, setList] = useState<AgentListView | null>(null);
  /** A list you closed stays closed until another one runs. */
  const closedList = useRef<string | null>(localStorage.getItem('cmj.closedList'));
  const [connVersion, setConnVersion] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const toast = useCallback((text: string, tone: Toast['tone'] = 'info') => {
    const id = nextId.current++;
    setToasts((t) => [...t.slice(-2), { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'error' ? 7000 : 4200);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const o = await get<Overview>('/api/overview');
      setOverview(o);
      setActive(o.active);
      setSignIn(o.signIn);
    } catch (e) {
      toast(messageOf(e), 'error');
    }
  }, [toast]);

  const refreshAgent = useCallback(async () => {
    try {
      const a = await get<AgentView>('/api/agent');
      setAgent(a);
      if (a.running) setTask(a.running);
      if (a.list && (a.list.state === 'running' || a.list.id !== closedList.current)) setList(a.list);
    } catch {
      setAgent(null);
    }
  }, []);

  const setMode = useCallback((m: RunMode) => {
    setModeState(m);
    localStorage.setItem('cmj.mode', m);
  }, []);

  const go = useCallback((r: Route, a?: string) => {
    if (location.pathname !== ROUTES[r]) history.pushState(null, '', ROUTES[r]);
    setRoute(r);
    setAnchor(a ?? null);
    document.querySelector('.main')?.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    const onPop = () => {
      const [r, a] = fromPath(location.pathname);
      setRoute(r);
      setAnchor(a ?? null);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    void refresh();
    void refreshAgent();
    const onEvent = (e: ServerEvent) => {
      if (e.type === 'agent') {
        setTask(e.task);
        if (e.task.mode === 'ask' && e.task.state !== 'running') go('agent');
        if (e.task.state !== 'running') {
          void refreshAgent();
          const t = e.task;
          // In a list, the list reports at the end instead of a toast per task.
          if (t.list || (t.mode === 'ask' && t.state === 'done')) return;
          if (t.state === 'done' || t.state === 'shown') toast(t.summary || 'Done.', 'ok');
          else if (t.state === 'asked') toast(t.summary || 'It needs you.', 'needs');
          else if (t.state === 'failed') toast(t.summary || 'It could not finish.', 'error');
        }
        return;
      }
      if (e.type === 'list') {
        setList(e.list);
        if (e.list.state !== 'running') {
          const l = e.list;
          const ok = l.items.filter((i) => i.state === 'done' || i.state === 'shown').length;
          const n = l.items.length;
          toast(
            l.state === 'stopped' ? `List stopped: ${ok} of ${n} done.` : ok === n ? `All ${n} tasks done.` : `List finished: ${ok} of ${n} done. See which need you.`,
            ok === n ? 'ok' : l.state === 'stopped' ? 'info' : 'needs',
          );
        }
        return;
      }
      if (e.type === 'connections') {
        setConnVersion((v) => v + 1);
        void refreshAgent();
        return;
      }
      if (e.type === 'active') setActive(e.active);
      else if (e.type === 'signin') {
        setSignIn(e.signIn);
        if (e.signIn?.state === 'done') toast('Signed in. The workflow’s browser profile is ready.', 'ok');
        if (e.signIn?.state === 'timeout' || e.signIn?.state === 'failed') toast(`Sign-in did not finish. ${e.signIn.detail ?? ''}`, 'error');
      } else if (e.type === 'finished') {
        setLastFinished({ outcome: e.outcome, run: e.run });
        const r = e.run;
        const day = reportDay(r.reportDate);
        if (e.outcome === 'verified') toast(r.mode === 'rehearsal' ? `Rehearsal for ${day} passed every check.` : `Verified ${day}: ${money(r.currency, r.totals?.spend)} from ${r.totals?.leads ?? '?'} leads.`, 'ok');
        else if (e.outcome === 'needs_you') toast(`${day} needs you: ${r.needs?.reason ?? 'see Needs you'}`, 'needs');
        else if (e.outcome === 'cancelled') toast('Stopped. Finished steps are kept.', 'info');
        else toast(`${day} was already verified. Nothing ran twice.`, 'info');
      } else if (e.type === 'error') toast(e.message, 'error');
      if (e.type === 'changed' || e.type === 'finished' || e.type === 'signin' || e.type === 'hello') void refresh();
      if (e.type === 'hello') void refreshAgent();
    };
    return subscribe(onEvent, setLive);
  }, [refresh, refreshAgent, toast, go]);

  const act = useCallback(
    async (fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (e) {
        toast(messageOf(e), 'error');
      }
    },
    [toast],
  );

  const value = useMemo<AppState>(
    () => ({
      overview,
      agent,
      task,
      connVersion,
      refreshAgent,
      startTask: async (r) => {
        try {
          const t = await post<AgentTaskView>('/api/agent/run', r);
          setTask(t);
          return true;
        } catch (e) {
          toast(messageOf(e), 'error');
          return false;
        }
      },
      list,
      startList: async (r) => {
        try {
          const l = await post<AgentListView>('/api/agent/list', r);
          setList(l);
          return true;
        } catch (e) {
          toast(messageOf(e), 'error');
          return false;
        }
      },
      closeList: () => {
        if (!list || list.state === 'running') return;
        closedList.current = list.id;
        localStorage.setItem('cmj.closedList', list.id);
        setList(null);
      },
      stopTask: () =>
        act(async () => {
          await post('/api/agent/stop');
        }),
      steer: (text) =>
        act(async () => {
          await post('/api/agent/steer', { text });
          toast('Sent. It reads your note before its next step.', 'ok');
        }),
      active,
      signIn,
      live,
      lastFinished,
      mode,
      setMode,
      route,
      anchor,
      go,
      toasts,
      toast,
      refresh,
      run: (r) => act(() => post('/api/runs', { mode, ...r })),
      stop: () =>
        act(async () => {
          await post('/api/stop');
          toast('Stopping after the current step…');
        }),
      signin: (workflowId, resumeRunId) =>
        act(async () => {
          await post('/api/signin', { workflowId, resumeRunId });
          toast('A browser window opened for the portal. Sign in there yourself.');
        }),
      open: (runId, kind) => act(() => post('/api/open', { runId, kind })),
      dismiss: (runId) =>
        act(async () => {
          await post(`/api/runs/${runId}/dismiss`);
          toast('Dismissed. It stays in Activity as stopped.');
        }),
    }),
    [overview, agent, task, list, connVersion, refreshAgent, active, signIn, live, lastFinished, mode, setMode, route, anchor, go, toasts, toast, refresh, act],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
