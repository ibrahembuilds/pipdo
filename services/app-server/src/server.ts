import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { checkPolicy } from '../../../packages/model-hub/src/policy.ts';
import { buildHub, loadConfig, resolveDataDir } from '../../../packages/model-hub/src/config.ts';
import type { ProviderConfig } from '../../../packages/model-hub/src/config.ts';
import { readConnections } from '../../../packages/model-hub/src/connections.ts';
import { localDay, UsageLedger } from '../../../packages/model-hub/src/ledger.ts';
import { endpointFile, readEndpoint } from '../../mcp/src/endpoint.ts';
import { interactiveSignIn } from '../../runner/src/browser.ts';
import { isIsoDate, resolveDate } from '../../runner/src/dates.ts';
import { assertInside } from '../../runner/src/files.ts';
import { openStore, RUN_STEPS, runWorkflow, workspaceDir } from '../../runner/src/runner.ts';
import type { RunEvent } from '../../runner/src/runner.ts';
import type { RunRecord, RunStore } from '../../runner/src/store.ts';
import { loadWorkflow, resolveHome } from '../../runner/src/workflow.ts';
import type { Workflow } from '../../runner/src/workflow.ts';
import type { ActiveView, DoctorCheck, FileKind, ModelsView, Overview, ProviderView, RunDetail, RunMode, RunView, ServerEvent, SignInView, StepView, WorkflowView } from './api-types.ts';
import { STEP_TEXT } from './api-types.ts';
import { createAgentService, HttpError } from './agent-service.ts';
import type { ScreenHelper } from './agent-service.ts';
import type { Brain } from '../../agent/src/brains.ts';
import { runDoctor } from './doctor.ts';
import type { AgentServiceOptions } from './agent-service.ts';
import { parseIntent } from './intent.ts';
import { Updates } from './updates.ts';

export { findEdge } from './doctor.ts';

export interface AppServerOptions {
  /** Repo or install folder: workflows/, .data/ and relative output folders live here. */
  home: string;
  /** Tests answer for the website and pick the version. */
  updates?: { fetch?: typeof fetch; version?: string; auto?: boolean };
  /** Per-launch secret. Every /api call must send it in the x-cmj-token header. */
  token: string;
  /** 0 picks a free port. The server only ever listens on 127.0.0.1. */
  port?: number;
  /** Default: every .json in <home>/workflows. */
  workflowFiles?: string[];
  /** Start the built-in practice portal for workflows that point at it. */
  practice?: boolean;
  shortcuts?: boolean;
  /** Windows opened it at sign-in: keep the window on the taskbar. */
  quiet?: boolean;
  /** Built UI. Default: apps/desktop/dist next to this package. */
  uiDir?: string;
  /** Extra page origins allowed to change state (the Vite dev server). */
  devOrigins?: string[];
  /** Show the browser while exporting (debugging). */
  headed?: boolean;
  /** Tests watch which folder would open. Default: File Explorer. */
  openFolder?: (folder: string) => Promise<void>;
  /** Force the Notepad step on or off (tests turn it off). */
  display?: boolean;
  /** Model Hub config file. */
  hubConfig?: string;
  /** Screen agent: tests pass fakes, or false to leave it out. */
  agent?: false | Omit<AgentServiceOptions, 'home' | 'hubConfig' | 'broadcast' | 'canOpenQuick'>;
  /** Where to publish the MCP endpoint while MCP access is on. Default: %LOCALAPPDATA%\Pipdo\mcp-endpoint.json. */
  mcpEndpointFile?: string;
}

/** The only routes an MCP client (Claude Code, Codex) may call: follow, start, answer and stop a screen task. */
const MCP_ROUTES = new Set(['GET /api/agent', 'POST /api/agent/run', 'POST /api/agent/steer', 'POST /api/agent/stop', 'POST /api/agent/pause', 'POST /api/agent/continue']);

export interface AppServer {
  url: string;
  port: number;
  practiceUrl: string | null;
  close(): Promise<void>;
}

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const MAX_BODY = 64 * 1024;
/** Starting a screen task can carry example pictures. */
const MAX_TASK_BODY = 24 * 1024 * 1024;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
};

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'x-frame-options': 'DENY',
};
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const NOT_BUILT = `<!doctype html><meta charset="utf-8"><title>Pipdo</title>
<body style="font:15px 'Segoe UI',system-ui;padding:48px;color:#1c1f1d;background:#f7f6f2">
<h1 style="font-size:20px">The app window is not built yet</h1>
<p>Run <code>npm run app:build</code> once, then <code>npm run app</code>.</p></body>`;

/** What people call the AI app that sent a task; MCP clients introduce themselves by package name. */
const clientName = (said: string) => (/^claude[-_ ]?code/i.test(said) ? 'Claude Code' : /^claude/i.test(said) ? 'Claude' : /^codex/i.test(said) ? 'Codex' : said || 'an AI app');

const isLoopbackUrl = (url: string) => ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname);

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage, max = MAX_BODY): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) throw new HttpError(413, max > MAX_BODY ? 'The examples are too large together. Attach smaller pictures.' : 'Request too large.');
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    return v as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'Send a JSON object.');
  }
}

const str = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || !v) throw new HttpError(400, `Missing ${name}.`);
  return v;
};

function safeJson(s: string): Record<string, unknown> | null {
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function stepText(id: string, wf: Workflow | undefined): { label: string; detail: string } {
  const t = STEP_TEXT[id] ?? { label: id, detail: '' };
  const origin = wf ? new URL(wf.source.url).origin : 'the portal';
  return { label: t.label, detail: t.detail.replace('{origin}', origin) };
}

function providerDestination(pc: ProviderConfig): string {
  switch (pc.type) {
    case 'claude-code':
      return 'Anthropic, through your Claude plan';
    case 'codex':
      return 'OpenAI, through your ChatGPT plan';
    case 'opencode':
      return (pc.model ?? '').startsWith('openrouter/') ? 'OpenRouter, through OpenCode' : 'OpenCode Zen, through OpenCode';
    case 'openai-compatible': {
      if (pc.local) return 'this PC';
      const host = pc.baseUrl ? new URL(pc.baseUrl).hostname : '';
      if (host.includes('openrouter')) return 'OpenRouter';
      if (host.includes('googleapis')) return 'Google, Gemini API';
      return host || 'Unknown';
    }
    default:
      return 'Unknown';
  }
}

function showInExplorer(folder: string): Promise<void> {
  if (process.platform !== 'win32') throw new HttpError(404, 'This needs File Explorer, which is only on Windows.');
  return new Promise((done, reject) => {
    const child = spawn('explorer.exe', [folder], { detached: true, stdio: 'ignore' });
    child.once('error', () => reject(new HttpError(500, 'Could not open File Explorer.')));
    child.once('spawn', () => { child.unref(); done(); });
  });
}

export async function createAppServer(o: AppServerOptions): Promise<AppServer> {
  const home = resolve(o.home);
  const openFolder = o.openFolder ?? showInExplorer;
  const uiDir = resolve(o.uiDir ?? join(REPO, 'apps', 'desktop', 'dist'));
  const tokenBuf = Buffer.from(o.token);

  // ---- workflows ----
  const workflows = new Map<string, Workflow>();
  const loadErrors: string[] = [];
  const wfDir = join(home, 'workflows');
  const files =
    o.workflowFiles ??
    (existsSync(wfDir)
      ? readdirSync(wfDir)
          .filter((f) => f.endsWith('.json'))
          .map((f) => join(wfDir, f))
      : []);
  for (const f of files) {
    try {
      const wf = loadWorkflow(f, home);
      workflows.set(wf.id, wf);
    } catch (e) {
      loadErrors.push(`${relative(home, f)}: ${(e as Error).message}`);
    }
  }
  const workspaces = () => [...new Set([...workflows.values()].map((w) => w.workspace))];

  // ---- live state ----
  const clients = new Set<ServerResponse>();
  let active: { view: ActiveView; controller: AbortController } | null = null;
  let signIn: SignInView | null = null;
  let modelsCache: { at: number; view: ModelsView } | null = null;
  const testing = new Set<string>();
  let practice: { url: string; server: Server } | null = null;

  const broadcast = (e: ServerEvent) => {
    const line = `data: ${JSON.stringify(e)}\n\n`;
    for (const c of clients) c.write(line);
  };

  // ---- screen agent and connections ----
  const agent =
    o.agent === false ? null : createAgentService({ ...o.agent, home, canOpenQuick: o.shortcuts ? () => !active && signIn?.state !== 'open' : undefined, hubConfig: o.hubConfig, broadcast });
  const updates = new Updates(join(resolveDataDir(loadConfig(o.hubConfig).config), 'agent', 'updates.json'), () => broadcast({ type: 'updates' }), o.updates?.fetch, o.updates?.version);
  if (o.updates?.auto !== false && o.shortcuts) updates.start();
  if (o.quiet) void agent?.tuckAway().catch(() => {});
  const needAgent = () => {
    if (!agent) throw new HttpError(503, 'The screen agent is off in this build.');
    return agent;
  };

  // ---- run views ----
  function runView(rec: RunRecord, store: RunStore): RunView {
    const wf = workflows.get(rec.workflow_id);
    const records = store.steps(rec.id);
    const byId = new Map(records.map((r) => [r.step_id, r]));
    const out = (id: string) => {
      const r = byId.get(id);
      return r ? safeJson(r.outcome) : null;
    };
    let failedMarked = false;
    let total = 0;
    const steps: StepView[] = RUN_STEPS.map((id) => {
      const text = stepText(id, wf);
      const r = byId.get(id);
      if (r) {
        const ms = Math.max(0, Date.parse(r.finished_at) - Date.parse(r.started_at));
        total += ms;
        const o2 = safeJson(r.outcome);
        if (id === 'display' && o2?.skipped) return { id, label: text.label, detail: String(o2.reason ?? 'Skipped'), state: 'skipped', ms };
        return { id, ...text, state: 'done', ms };
      }
      if ((rec.state === 'needs_you' || rec.state === 'failed') && !failedMarked) {
        failedMarked = true;
        return { id, ...text, state: 'failed', ms: null };
      }
      return { id, ...text, state: 'todo', ms: null };
    });
    const verify = out('verify') as { rows?: number; totals?: RunView['totals']; flagged?: string[]; reconciledWithScreen?: boolean } | null;
    const exp = out('export') as { csv?: { path: string } } | null;
    const files: RunView['files'] = [];
    if (exp?.csv?.path) files.push({ kind: 'csv', path: exp.csv.path });
    for (const k of ['summary', 'draft', 'receipt'] as const) {
      const p = (out(k) as { path?: string } | null)?.path;
      if (p) files.push({ kind: k, path: p });
    }
    const display = out('display') as { verified?: boolean; skipped?: boolean } | null;
    return {
      id: rec.id,
      workflowId: rec.workflow_id,
      workflowName: wf?.name ?? rec.workflow_id,
      currency: wf?.currency ?? '',
      reportDate: rec.report_date,
      mode: rec.mode,
      state: rec.state,
      createdAt: rec.created_at,
      updatedAt: rec.updated_at,
      ms: records.length ? total : null,
      steps,
      totals: verify?.totals ?? null,
      flagged: verify?.flagged ?? [],
      rows: verify?.rows ?? null,
      reconciled: verify?.reconciledWithScreen ?? null,
      displayVerified: display ? (display.skipped ? null : !!display.verified) : null,
      needs: rec.state === 'needs_you' ? { code: rec.needs_code ?? 'unknown', reason: rec.needs_reason ?? '', action: rec.needs_action, step: steps.find((s) => s.state === 'failed')?.id ?? null } : null,
      files,
    };
  }

  function withStores<T>(fn: (store: RunStore) => T[]): T[] {
    const out: T[] = [];
    for (const ws of workspaces()) {
      if (!existsSync(join(workspaceDir(home, ws), 'runs.sqlite'))) continue;
      const store = openStore(home, ws);
      try {
        out.push(...fn(store));
      } finally {
        store.close();
      }
    }
    return out;
  }

  const byRecent = (a: RunView, b: RunView) => b.updatedAt.localeCompare(a.updatedAt);
  const recentRuns = (limit: number) =>
    withStores((s) => s.list(limit).map((r) => runView(r, s)))
      .sort(byRecent)
      .slice(0, limit);
  const needsYouRuns = () => withStores((s) => s.needsYou().map((r) => runView(r, s))).sort(byRecent);

  function findRun(id: string): { view: RunView; detail: () => RunDetail } | null {
    for (const ws of workspaces()) {
      if (!existsSync(join(workspaceDir(home, ws), 'runs.sqlite'))) continue;
      const store = openStore(home, ws);
      try {
        const rec = store.get(id);
        if (!rec) continue;
        const view = runView(rec, store);
        const events = store.events(id);
        return {
          view,
          detail: () => {
            const receipt = view.files.find((f) => f.kind === 'receipt');
            let text: string | null = null;
            if (receipt && existsSync(receipt.path) && insideWorkflow(view.workflowId, receipt.path)) text = readFileSync(receipt.path, 'utf8');
            return { ...view, receipt: text, events };
          },
        };
      } finally {
        store.close();
      }
    }
    return null;
  }

  function insideWorkflow(workflowId: string, path: string): boolean {
    const wf = workflows.get(workflowId);
    if (!wf) return false;
    try {
      assertInside(
        path,
        wf.permissions.folders.map((f) => resolveHome(home, f)),
      );
      return true;
    } catch {
      return false;
    }
  }

  function workflowView(wf: Workflow, runs: RunView[]): WorkflowView {
    const origin = new URL(wf.source.url).origin;
    return {
      id: wf.id,
      name: wf.name,
      revision: wf.revision,
      workspace: wf.workspace,
      timezone: wf.timezone,
      currency: wf.currency,
      sourceUrl: wf.source.url,
      sourceOrigin: origin,
      permissions: wf.permissions,
      steps: RUN_STEPS.map((id) => ({ id, ...stepText(id, wf) })),
      outputFolder: wf.output.folder,
      notepad: wf.display.notepad,
      practice: isLoopbackUrl(wf.source.url),
      today: resolveDate('today', wf.timezone),
      yesterday: resolveDate('yesterday', wf.timezone),
      lastVerified: runs.filter((r) => r.workflowId === wf.id && r.state === 'verified' && r.mode === 'run').sort((a, b) => b.reportDate.localeCompare(a.reportDate))[0] ?? null,
      cplAbove: wf.rules?.cplAbove ?? null,
    };
  }

  function aiCallsToday(): number {
    try {
      const { config } = loadConfig(o.hubConfig);
      const ledger = new UsageLedger(join(resolveDataDir(config), 'usage.json'));
      return Object.values(ledger.data[localDay()] ?? {}).reduce((n, e) => n + e.calls, 0);
    } catch {
      return 0;
    }
  }

  function overview(): Overview {
    const recent = recentRuns(60);
    return {
      home,
      workflows: [...workflows.values()].map((wf) => workflowView(wf, recent)),
      active: active?.view ?? null,
      needsYou: needsYouRuns(),
      recent,
      practicePortal: practice ? { url: practice.url } : null,
      signIn,
      aiCallsToday: aiCallsToday(),
    };
  }

  // ---- actions ----
  function startRun(b: Record<string, unknown>): void {
    const wf = workflows.get(str(b.workflowId, 'workflowId'));
    if (!wf) throw new HttpError(404, 'No such workflow.');
    if (active) throw new HttpError(409, 'A run is already going. Stop it or let it finish first.');
    if (signIn?.state === 'open') throw new HttpError(409, 'Finish signing in first; the sign-in window uses the same browser profile.');
    const mode: RunMode = b.mode === 'rehearsal' ? 'rehearsal' : 'run';
    const date = typeof b.date === 'string' ? b.date : 'yesterday';
    if (date !== 'yesterday' && date !== 'today' && !isIsoDate(date)) throw new HttpError(400, 'Use yesterday, today or a date like 2026-12-14.');
    const redo = Array.isArray(b.redo) ? b.redo.map(String) : [];
    for (const s of redo) if (!(RUN_STEPS as readonly string[]).includes(s)) throw new HttpError(400, `Unknown step "${s}".`);
    const resume = typeof b.resume === 'string' ? b.resume : undefined;
    const controller = new AbortController();
    const view: ActiveView = {
      runId: resume ?? null,
      workflowId: wf.id,
      workflowName: wf.name,
      mode,
      reportDate: resolveDate(date, wf.timezone),
      startedAt: new Date().toISOString(),
      resumed: !!resume,
      steps: RUN_STEPS.map((id) => ({ id, ...stepText(id, wf), state: 'todo', ms: null })),
      stopping: false,
    };
    active = { view, controller };
    broadcast({ type: 'active', active: view });

    const onEvent = (e: RunEvent) => {
      if (!active) return;
      if (e.type === 'claimed') {
        Object.assign(active.view, { runId: e.run.id, reportDate: e.run.report_date, mode: e.run.mode, resumed: e.resumed });
      } else {
        const s = active.view.steps.find((x) => x.id === e.step);
        if (s) {
          s.state = e.phase === 'start' ? 'running' : e.phase === 'reused' ? 'reused' : 'done';
          if (e.ms !== undefined) s.ms = e.ms;
        }
      }
      broadcast({ type: 'active', active: active.view });
    };

    runWorkflow({ workflow: wf, date, mode, home, headless: !o.headed, display: o.display, redo, resume, signal: controller.signal, onEvent })
      .then((out) => {
        active = null;
        const found = findRun(out.run.id);
        broadcast({ type: 'active', active: null });
        if (found) broadcast({ type: 'finished', outcome: out.already ? 'already' : out.cancelled ? 'cancelled' : out.needsYou ? 'needs_you' : 'verified', run: found.view });
        broadcast({ type: 'changed' });
      })
      .catch((e: Error) => {
        active = null;
        broadcast({ type: 'active', active: null });
        broadcast({ type: 'error', message: e.message });
        broadcast({ type: 'changed' });
      });
  }

  function startSignIn(b: Record<string, unknown>): void {
    const wf = workflows.get(str(b.workflowId, 'workflowId'));
    if (!wf) throw new HttpError(404, 'No such workflow.');
    if (active) throw new HttpError(409, 'Wait for the current run to finish; it uses the same browser profile.');
    if (signIn?.state === 'open') throw new HttpError(409, 'The sign-in window is already open.');
    const resumeRunId = typeof b.resumeRunId === 'string' ? b.resumeRunId : undefined;
    signIn = { workflowId: wf.id, state: 'open' };
    broadcast({ type: 'signin', signIn });
    interactiveSignIn(join(workspaceDir(home, wf.workspace), 'browser-profile'), wf.source)
      .then((ok) => {
        signIn = { workflowId: wf.id, state: ok ? 'done' : 'timeout', detail: ok ? undefined : 'No sign-in within 10 minutes.' };
        broadcast({ type: 'signin', signIn });
        if (ok && resumeRunId) {
          try {
            startRun({ workflowId: wf.id, resume: resumeRunId });
          } catch (e) {
            broadcast({ type: 'error', message: (e as Error).message });
          }
        }
      })
      .catch((e: Error) => {
        signIn = { workflowId: wf.id, state: 'failed', detail: e.message };
        broadcast({ type: 'signin', signIn });
      });
  }

  function openFile(b: Record<string, unknown>): void {
    const found = findRun(str(b.runId, 'runId'));
    if (!found) throw new HttpError(404, 'No such run.');
    const kind = str(b.kind, 'kind') as FileKind | 'folder';
    const file = kind === 'folder' ? (found.view.files.find((f) => f.kind === 'receipt') ?? found.view.files.at(-1)) : found.view.files.find((f) => f.kind === kind);
    if (!file) throw new HttpError(404, 'This run has no such file yet.');
    if (!existsSync(file.path)) throw new HttpError(410, 'The file is no longer there.');
    if (!insideWorkflow(found.view.workflowId, file.path)) throw new HttpError(403, 'That file is outside this workflow’s folders.');
    // Paths come from our own run store and are checked above; Windows paths cannot contain quotes.
    const child =
      kind === 'folder' ? spawn('explorer.exe', [`/select,"${file.path}"`], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' }) : spawn('notepad.exe', [file.path], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  }

  function dismiss(id: string): void {
    const found = findRun(id);
    if (!found) throw new HttpError(404, 'No such run.');
    if (found.view.state !== 'needs_you') throw new HttpError(409, 'Only runs that need you can be dismissed.');
    const wf = workflows.get(found.view.workflowId);
    if (!wf) throw new HttpError(404, 'No such workflow.');
    const store = openStore(home, wf.workspace);
    try {
      store.finish(id, 'cancelled');
    } finally {
      store.close();
    }
    broadcast({ type: 'changed' });
  }

  async function models(refresh: boolean): Promise<ModelsView> {
    if (!refresh && modelsCache && Date.now() - modelsCache.at < 60_000) return modelsCache.view;
    const { config, path } = loadConfig(o.hubConfig);
    const { providers, ledger } = buildHub(config);
    const role = (id: string): ProviderView['councilRole'] => (config.council.chairman === id ? 'chairman' : config.council.seats.includes(id) ? 'seat' : null);
    const rows = await Promise.all(
      config.providers.map(async (pc): Promise<ProviderView> => {
        const p = providers.get(pc.id);
        const u = ledger.get(pc.id);
        const base = {
          id: pc.id,
          label: p?.label ?? pc.label ?? pc.id,
          model: p?.model ?? pc.model ?? 'default',
          billing: p?.billing ?? pc.billing ?? (pc.local ? 'local' : 'per-token'),
          dataUse: p?.dataUse ?? pc.dataUse ?? (pc.local ? 'on-device' : 'standard'),
          leavesDevice: p?.leavesDevice ?? !pc.local,
          destination: providerDestination(pc),
          usageToday: { calls: u.calls, failures: u.failures, ms: u.ms },
          councilRole: role(pc.id),
        };
        if (!p) return { ...base, status: 'off', detail: 'Turned off in the model settings.' };
        const a = await Promise.race([
          p.available().catch((e: Error) => ({ ok: false, detail: e.message })),
          new Promise<{ ok: boolean; detail: string }>((r) => setTimeout(() => r({ ok: false, detail: 'Did not answer within 20 s.' }), 20_000)),
        ]);
        const pol = checkPolicy(p, config.policy);
        if (!a.ok) return { ...base, status: 'not-ready', detail: a.detail };
        if (!pol.ok) return { ...base, status: 'blocked', detail: `Not allowed here: ${pol.reason}.` };
        return { ...base, status: 'ready', detail: a.detail };
      }),
    );
    const view: ModelsView = {
      policy: config.policy,
      council: { seats: config.council.seats, chairman: config.council.chairman },
      providers: rows,
      configFile: relative(home, path) || path,
      checkedAt: new Date().toISOString(),
    };
    modelsCache = { at: Date.now(), view };
    return view;
  }

  async function testModel(id: string): Promise<{ ok: boolean; ms?: number; text?: string; model?: string; error?: string }> {
    const { config } = loadConfig(o.hubConfig);
    const { providers } = buildHub(config);
    const p = providers.get(id);
    if (!p) throw new HttpError(404, 'That model is not turned on.');
    const pol = checkPolicy(p, config.policy);
    if (!pol.ok) throw new HttpError(403, `Not allowed here: ${pol.reason}.`);
    if (testing.has(id)) throw new HttpError(409, 'Already testing this one.');
    testing.add(id);
    try {
      const r = await p.ask({ prompt: 'Reply with exactly one word: READY', timeoutMs: 180_000 });
      return { ok: true, ms: r.ms, text: r.text.trim().slice(0, 80), model: r.model };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    } finally {
      testing.delete(id);
      modelsCache = null;
    }
  }

  async function doctor(): Promise<DoctorCheck[]> {
    return runDoctor({ home, workflows: [...workflows.values()], loadErrors });
  }

  // ---- HTTP ----
  const server = createServer((req, res) => {
    handle(req, res).catch((e: Error) => {
      if (res.headersSent) return res.end();
      json(res, e instanceof HttpError ? e.status : 500, { error: e.message });
    });
  });
  await new Promise<void>((r, j) => {
    server.once('error', j);
    server.listen(o.port ?? 0, '127.0.0.1', () => r());
  });
  const port = (server.address() as AddressInfo).port;
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, ...(o.devOrigins ?? [])]);

  const tokenOk = (v: unknown) => {
    if (typeof v !== 'string') return false;
    const b = Buffer.from(v);
    return b.length === tokenBuf.length && timingSafeEqual(b, tokenBuf);
  };

  // ---- MCP: a second, narrower secret, published only while you allow MCP clients ----
  const mcpFile = o.mcpEndpointFile ?? endpointFile();
  const mcpToken = Buffer.from(randomBytes(24).toString('base64url'));
  let mcpOn = false;
  const mcpTokenOk = (v: unknown) => {
    if (!mcpOn || typeof v !== 'string') return false;
    const b = Buffer.from(v);
    return b.length === mcpToken.length && timingSafeEqual(b, mcpToken);
  };
  function syncMcp(): void {
    try {
      mcpOn = readConnections(resolveDataDir(loadConfig(o.hubConfig).config)).mcpAccess === true && !!agent;
    } catch {
      mcpOn = false;
    }
    try {
      if (mcpOn) {
        mkdirSync(dirname(mcpFile), { recursive: true });
        const tmp = `${mcpFile}.${process.pid}.tmp`;
        writeFileSync(tmp, `${JSON.stringify({ url: `http://127.0.0.1:${port}`, token: mcpToken.toString(), pid: process.pid, startedAt: new Date().toISOString() })}\n`, { mode: 0o600 });
        renameSync(tmp, mcpFile);
      } else dropMcp();
    } catch {
      /* the switch still decides; a client just cannot find us */
    }
  }
  /** Remove the endpoint only if it is ours (another Pipdo may have taken over). */
  function dropMcp(): void {
    if (readEndpoint(mcpFile)?.token === mcpToken.toString()) rmSync(mcpFile, { force: true });
  }
  syncMcp();

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    // DNS rebinding guard: only our own host names.
    if (!hosts.has(req.headers.host ?? '')) return json(res, 403, { error: 'Wrong host.' });
    if (url.pathname.startsWith('/api/') && req.headers['x-pipdo-mcp'] !== undefined) {
      if (!mcpTokenOk(req.headers['x-pipdo-mcp'])) return json(res, 401, { error: 'MCP access is off. Switch it on in Pipdo → Connections.' });
      // Web pages always send Origin; MCP clients run outside the browser and never do.
      if (req.headers.origin !== undefined) return json(res, 403, { error: 'Not from a web page.' });
      if (!MCP_ROUTES.has(`${req.method} ${url.pathname}`)) return json(res, 403, { error: 'MCP clients can only start, follow, answer and stop tasks.' });
      if (req.method !== 'GET' && !String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: 'Send JSON.' });
      const said = String(req.headers['x-pipdo-client'] ?? '').replace(/[^\w .()-]/g, '').slice(0, 40);
      const via = clientName(said);
      return api(req, res, url, via);
    }
    if (url.pathname.startsWith('/api/')) {
      if (!tokenOk(req.headers['x-cmj-token'])) return json(res, 401, { error: 'Open Pipdo from the Start menu.' });
      if (req.method !== 'GET') {
        if (!origins.has(String(req.headers.origin ?? ''))) return json(res, 403, { error: 'Requests must come from the app window.' });
        if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: 'Send JSON.' });
      }
      return api(req, res, url);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed.' });
    return serveStatic(res, url.pathname);
  }

  async function api(req: IncomingMessage, res: ServerResponse, url: URL, via: string | null = null): Promise<void> {
    const p = url.pathname;
    const m = req.method;
    if (m === 'GET' && p === '/api/overview') return json(res, 200, overview());
    if (m === 'GET' && p === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', ...SECURITY_HEADERS });
      res.write(`data: ${JSON.stringify({ type: 'hello' } satisfies ServerEvent)}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
      req.on('close', () => {
        clearInterval(ping);
        clients.delete(res);
      });
      return;
    }
    if (m === 'GET' && p === '/api/runs') return json(res, 200, { runs: recentRuns(Math.min(Number(url.searchParams.get('limit') ?? 200) || 200, 500)) });
    const runMatch = /^\/api\/runs\/([0-9a-f-]{36})$/.exec(p);
    if (m === 'GET' && runMatch) {
      const found = findRun(runMatch[1] as string);
      return found ? json(res, 200, found.detail()) : json(res, 404, { error: 'No such run.' });
    }
    if (m === 'GET' && p === '/api/models') return json(res, 200, await models(url.searchParams.get('refresh') === '1'));
    if (m === 'GET' && p === '/api/doctor') return json(res, 200, { checks: await doctor() });
    if (m === 'GET' && p === '/api/agent') {
      const a = needAgent();
      a.warm();
      return json(res, 200, a.view());
    }
    if (m === 'GET' && p === '/api/routines') return json(res, 200, await needAgent().routines.view());
    if (m === 'GET' && p === '/api/updates') return json(res, 200, updates.view());
    if (m === 'GET' && p === '/api/apps') return json(res, 200, { apps: await needAgent().apps() });
    if (m === 'GET' && p === '/api/connections') return json(res, 200, await needAgent().connections(url.searchParams.get('refresh') === '1'));

    if (m !== 'POST') return json(res, 404, { error: 'Not found.' });
    const body = await readJson(req, p === '/api/agent/run' || p === '/api/agent/list' ? MAX_TASK_BODY : MAX_BODY);
    if (p === '/api/agent/shortcut') {
      await needAgent().setShortcut(body);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/agent/pin') {
      return json(res, 200, { pins: needAgent().pin(body) });
    }
    if (p === '/api/agent/voice') {
      await needAgent().setVoice(body);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/agent/listen') {
      if (body.on === true && active) throw new HttpError(409, 'Wait for the current routine to finish.');
      await needAgent().listen(body);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/agent/live') {
      const { live } = needAgent();
      if (body.on === true) return json(res, 201, await live.start(body));
      if (body.on === false) live.end();
      else await live.change(body);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/agent/live/say') {
      const { live } = needAgent();
      if (!live.on()) throw new HttpError(409, 'Live is off. Press Start first.');
      if (typeof body.text !== 'string' || !body.text.trim()) throw new HttpError(400, 'Write something first.');
      live.said(body.text);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/updates') return json(res, 200, await updates.set(body));
    if (agent?.listening() && ['/api/agent/run', '/api/agent/list', '/api/runs'].includes(p)) {
      throw new HttpError(409, 'Finish voice input first.');
    }
    if (p === '/api/source-folder') {
      // Only the folder Pipdo runs from. No request data is passed to Explorer.
      await openFolder(REPO);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/runs') {
      startRun(body);
      return json(res, 202, { ok: true });
    }
    if (p === '/api/stop') {
      if (!active) return json(res, 409, { error: 'Nothing is running.' });
      active.view.stopping = true;
      active.controller.abort();
      broadcast({ type: 'active', active: active.view });
      return json(res, 202, { ok: true });
    }
    const dismissMatch = /^\/api\/runs\/([0-9a-f-]{36})\/dismiss$/.exec(p);
    if (dismissMatch) {
      dismiss(dismissMatch[1] as string);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/signin') {
      startSignIn(body);
      return json(res, 202, { ok: true });
    }
    if (p === '/api/open') {
      openFile(body);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/intent') {
      const text = typeof body.text === 'string' ? body.text.slice(0, 500) : '';
      const list = [...workflows.values()].map((w) => ({ id: w.id, name: w.name, today: resolveDate('today', w.timezone) }));
      return json(res, 200, parseIntent(text, list));
    }
    const testMatch = /^\/api\/models\/([a-z0-9-]+)\/test$/.exec(p);
    if (testMatch) return json(res, 200, await testModel(testMatch[1] as string));
    if (p === '/api/agent/run') {
      // Only the server says who asked; a body cannot claim it.
      if (via) body.via = via;
      else delete body.via;
      return json(res, 202, await needAgent().run(body));
    }
    if (p === '/api/agent/list') return json(res, 202, await needAgent().runList(body));
    if (p === '/api/routines') return json(res, 201, needAgent().routines.add(body));
    if (p === '/api/routines/startup') {
      await needAgent().routines.setStartup(body.on === true);
      return json(res, 200, { ok: true });
    }
    const routineMatch = /^\/api\/routines\/([0-9a-f-]{36})(?:\/(run|remove))?$/.exec(p);
    if (routineMatch) {
      const r = needAgent().routines;
      const id = routineMatch[1] as string;
      if (routineMatch[2] === 'run') {
        if (active) throw new HttpError(409, 'Wait for the current routine to finish.');
        if (agent?.listening()) throw new HttpError(409, 'Finish voice input first.');
        const { v, finished } = await r.run(id);
        void finished.catch(() => {});
        return json(res, 202, v);
      }
      if (routineMatch[2] === 'remove') {
        r.remove(id);
        return json(res, 200, { ok: true });
      }
      return json(res, 200, r.update(id, body));
    }
    if (p === '/api/agent/stop') return needAgent().stop(via ?? undefined) ? json(res, 202, { ok: true }) : json(res, 409, { error: 'Nothing is running.' });
    if (p === '/api/agent/pause' || p === '/api/agent/continue') {
      await needAgent().pause(p === '/api/agent/pause', via ? 'mcp' : 'app');
      return json(res, 200, { ok: true });
    }
    if (p === '/api/agent/steer') {
      needAgent().steer(typeof body.text === 'string' ? body.text : '');
      return json(res, 200, { ok: true });
    }
    if (p === '/api/connections/models') {
      const age = body.maxAgeMinutes;
      await needAgent().refreshModels(typeof age === 'number' && age >= 0 ? age * 60_000 : 0);
      return json(res, 200, needAgent().view());
    }
    if (p === '/api/connections/mcp') {
      needAgent().setMcp(body.on === true);
      syncMcp();
      return json(res, 200, { ok: true, on: mcpOn });
    }
    if (p === '/api/connections/paid') {
      needAgent().setPaid(body.on === true);
      return json(res, 200, { ok: true });
    }
    const connMatch = /^\/api\/connections\/([a-z0-9][a-z0-9_-]{0,40})(?:\/(test|signin))?$/i.exec(p);
    if (connMatch) {
      const id = connMatch[1] as string;
      if (connMatch[2] === 'test') return json(res, 200, await needAgent().test(id));
      if (connMatch[2] === 'signin') return json(res, 202, needAgent().signIn(id, body));
      await needAgent().update(id, body);
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'Not found.' });
  }

  function serveStatic(res: ServerResponse, pathname: string): void {
    if (!existsSync(join(uiDir, 'index.html'))) {
      res.writeHead(503, { 'content-type': 'text/html; charset=utf-8', ...SECURITY_HEADERS });
      res.end(NOT_BUILT);
      return;
    }
    let rel: string;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      return json(res, 400, { error: 'Bad path.' });
    }
    let file = resolve(uiDir, `.${rel === '/' ? '/index.html' : rel}`);
    if (file !== uiDir && !file.startsWith(uiDir + sep)) return json(res, 404, { error: 'Not found.' });
    if (!existsSync(file) || statSync(file).isDirectory()) {
      if (extname(rel)) return json(res, 404, { error: 'Not found.' });
      file = join(uiDir, 'index.html'); // app routes fall back to the page
    }
    const isIndex = file === join(uiDir, 'index.html');
    res.writeHead(200, {
      'content-type': MIME[extname(file)] ?? 'application/octet-stream',
      'cache-control': isIndex ? 'no-store' : 'public, max-age=31536000, immutable',
      'content-security-policy': CSP,
      ...SECURITY_HEADERS,
    });
    res.end(readFileSync(file));
  }

  // ---- practice portal ----
  if (o.practice) {
    const wanted = [...workflows.values()].map((w) => new URL(w.source.url)).find((u) => u.hostname === '127.0.0.1');
    if (wanted) {
      const up = await fetch(wanted.origin, { signal: AbortSignal.timeout(1500) }).then(
        () => true,
        () => false,
      );
      if (up) practice = { url: wanted.origin, server: null as unknown as Server };
      else {
        const { startPortal } = await import('../../runner/fixtures/portal.ts');
        // Another program may hold the port. Only the practice routine needs it, so the app opens anyway.
        const p = await startPortal(Number(wanted.port)).catch(() => null);
        if (p) practice = { url: p.url, server: p.server };
      }
    }
  }

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    practiceUrl: practice?.url ?? null,
    close: async () => {
      updates.stop();
      active?.controller.abort();
      mcpOn = false;
      try {
        dropMcp();
      } catch {
        /* already gone */
      }
      agent?.close();
      for (const c of clients) c.end();
      clients.clear();
      practice?.server?.close();
      practice?.server?.closeAllConnections();
      const closed = new Promise<void>((r) => server.close(() => r()));
      server.closeAllConnections();
      await closed;
    },
  };
}

/** The repo (or install) folder: the package.json with "workspaces", walking up from here. */
export function repoHome(): string {
  let dir = import.meta.dirname;
  for (;;) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        if (Array.isArray((JSON.parse(readFileSync(pkg, 'utf8')) as { workspaces?: unknown }).workspaces)) return dir;
      } catch {
        /* keep walking */
      }
    }
    const up = dirname(dir);
    if (up === dir) return process.cwd();
    dir = up;
  }
}
