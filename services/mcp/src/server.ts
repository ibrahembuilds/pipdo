#!/usr/bin/env node
/**
 * Pipdo as an MCP server (stdio). Claude Code, Codex or any MCP client starts this file; it hands
 * computer work to the Pipdo app that is already running on this PC, through the MCP-only routes.
 * Every task still goes through Pipdo's safety check, its on-screen pill, mouse-to-pause and Esc Esc.
 * Sensitive actions are approved by the person at the screen only; nothing here can approve them.
 *
 *   claude mcp add pipdo -- node <pipdo>/services/mcp/src/server.ts
 */
import { createInterface } from 'node:readline';
import type { AgentMode, AgentTaskView, AgentView } from '../../app-server/src/api-types.ts';
import { endpointFile, readEndpoint } from './endpoint.ts';

export const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const VERSION = '0.3.0';
/** Codex gives a tool 60 s by default; return before that and let the caller follow with pipdo_status. */
const DEFAULT_WAIT_S = 50;
const MAX_WAIT_S = 600;

type Json = Record<string, unknown>;
interface Rpc {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Json;
}

export interface PipdoMcpOptions {
  endpointFile?: string;
  fetch?: typeof fetch;
  /** How often to look at the task while waiting. */
  pollMs?: number;
  /** Sends notifications (progress) to the client. */
  notify?: (msg: Json) => void;
}

class PipdoError extends Error {}

const NOT_ON = 'Pipdo is not reachable. Open Pipdo on this PC, then in Connections switch on “Let Claude Code and Codex use Pipdo”.';

const waitProp = { type: 'number', minimum: 0, maximum: MAX_WAIT_S, description: `Seconds to wait for the result before returning (default ${DEFAULT_WAIT_S}). If it is still working, follow it with pipdo_status.` };

export const TOOLS = [
  {
    name: 'pipdo_do_task',
    title: 'Do a task on this PC',
    description:
      'Hand a task on this Windows PC to Pipdo. Pipdo looks at the screen, then clicks and types in real desktop apps: video editors, browsers, Office, any app. ' +
      'Use it for work that needs the screen, not for what you can do with files or shell commands. Describe the goal in plain words, with names of files, apps and people. ' +
      'how: "mouse" (default) moves the pointer and types like a person; the user sees every move and can pause (move the mouse) or stop (Esc twice). ' +
      '"background" works inside one window while the user keeps using the PC; it suits classic desktop apps and forms, and ends with state "mouse" when a step needs the pointer (run it again with how "mouse" if the user agrees). ' +
      'Sensitive actions wait for the user to approve them on screen. Returns when the task ends, when Pipdo asks a question (answer with pipdo_reply), or after wait_seconds.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', minLength: 1, maxLength: 4000, description: 'What to do, e.g. "In Clipchamp, trim the first 10 seconds of interview.mp4 and export it in 1080p."' },
        how: { type: 'string', enum: ['mouse', 'background'], description: 'mouse (default): with the pointer, visible. background: inside one window, the pointer stays with the user.' },
        wait_seconds: waitProp,
      },
      required: ['task'],
      additionalProperties: false,
    },
    annotations: { title: 'Do a task on this PC', readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  },
  {
    name: 'pipdo_show_me',
    title: 'Show the user where to click',
    description: 'Pipdo points at the controls on screen step by step without clicking or typing, so the user can do it. Use it when the user wants to learn or stay in control.',
    inputSchema: { type: 'object', properties: { task: { type: 'string', minLength: 1, maxLength: 4000, description: 'What the user wants to do, e.g. "Save this file as PDF".' }, wait_seconds: waitProp }, required: ['task'], additionalProperties: false },
    annotations: { title: 'Show the user where to click', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'pipdo_ask_screen',
    title: 'Ask about the screen',
    description: 'Ask a question about what is on the screen now (an error message, a chart, which app is open). Pipdo looks and answers without changing anything.',
    inputSchema: { type: 'object', properties: { question: { type: 'string', minLength: 1, maxLength: 4000 }, wait_seconds: waitProp }, required: ['question'], additionalProperties: false },
    annotations: { title: 'Ask about the screen', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'pipdo_status',
    title: 'Task status',
    description: 'What Pipdo is doing now, or how a task ended: its steps, its summary, and any question it is waiting on. Give task_id to follow one task; give wait_seconds to wait for it to end.',
    inputSchema: { type: 'object', properties: { task_id: { type: 'string', maxLength: 64 }, wait_seconds: { ...waitProp, description: 'Seconds to wait for the task to end or ask something (default 0: answer now).' } }, additionalProperties: false },
    annotations: { title: 'Task status', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'pipdo_reply',
    title: 'Answer Pipdo or add a note',
    description:
      'Answer the question Pipdo is waiting on, or send a note while it works (e.g. "use Chrome", "save it to Documents"). ' +
      'If you do not know the answer, ask your user first. Never guess a recipient, a payment, or a file to overwrite or delete. This cannot approve sensitive actions; only the user can, on screen.',
    inputSchema: { type: 'object', properties: { text: { type: 'string', minLength: 1, maxLength: 1000 } }, required: ['text'], additionalProperties: false },
    annotations: { title: 'Answer Pipdo or add a note', readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'pipdo_pause',
    title: 'Pause or continue Pipdo',
    description: 'Pause the running task after the step it is on (on: true), or let it continue (on: false). The user can also continue it from the bar on screen.',
    inputSchema: { type: 'object', properties: { on: { type: 'boolean', description: 'true to pause, false to continue.' } }, required: ['on'], additionalProperties: false },
    annotations: { title: 'Pause or continue Pipdo', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'pipdo_stop',
    title: 'Stop Pipdo',
    description: 'Stop the task Pipdo is working on (and the rest of a task list).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Stop Pipdo', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

const ENDED: Record<string, string> = {
  done: 'Done',
  shown: 'Shown on screen',
  asked: 'Answered',
  stopped: 'Stopped',
  takeover: 'Stopped: the user took over the mouse or keyboard',
  failed: 'Failed',
  limit: 'Stopped at the step limit',
  mouse: 'Needs the mouse for the next step (run it again with how "mouse" if the user agrees)',
};

/** A task as text for the calling AI, plus the same facts as data. */
export function describe(t: AgentTaskView, extra?: string): { text: string; data: Json } {
  const steps = t.steps.slice(-30).map((s, i, all) => `${t.steps.length - all.length + i + 1}. ${s.text}${s.status === 'done' ? '' : ` (${s.status})`}${s.note ? ` – ${s.note}` : ''}`);
  const status = t.state === 'running' ? (t.question ? 'Waiting for an answer' : t.phase === 'confirm' ? 'Waiting for the user to approve on screen' : t.paused ? 'Paused by the user' : 'Working') : (ENDED[t.state] ?? t.state);
  const lines = [`Pipdo task ${t.id}: ${status}.`, `Task: ${t.task}`];
  if (t.summary) lines.push(`Result: ${t.summary}`);
  if (t.question) lines.push(`Pipdo asks: “${t.question}” Answer with pipdo_reply. If you do not know what the user wants, ask them; never guess. The user can also answer on screen.`);
  if (t.phase === 'confirm' && t.confirm) lines.push(`Needs the user's approval on screen: ${t.confirm}. Only the user can approve it.`);
  if (steps.length) lines.push('Steps:', ...steps);
  if (extra) lines.push(extra);
  return {
    text: lines.join('\n'),
    data: { id: t.id, state: t.state, status, task: t.task, mode: t.mode, summary: t.summary, question: t.question, steps: t.steps.map((s) => ({ text: s.text, status: s.status })), ms: t.ms, startedAt: t.startedAt, endedAt: t.endedAt },
  };
}

export function createPipdoMcp(o: PipdoMcpOptions = {}) {
  const doFetch = o.fetch ?? fetch;
  const pollMs = o.pollMs ?? 600;
  let client = 'MCP client';
  const cancels = new Map<string | number, AbortController>();
  /** Task id -> the question we already answered; Pipdo shows it until the agent reads the answer. */
  const answered = new Map<string, string>();

  async function call<T>(method: 'GET' | 'POST', path: string, body?: Json): Promise<T> {
    const ep = readEndpoint(o.endpointFile ?? endpointFile());
    if (!ep) throw new PipdoError(NOT_ON);
    let res: Response;
    const send = () =>
      doFetch(ep.url + path, {
        method,
        headers: { 'x-pipdo-mcp': ep.token, 'x-pipdo-client': client, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20_000),
      });
    try {
      // A kept-open connection can drop on a busy PC. Reading again is safe; a task is never sent twice.
      res = await send().catch(async (e: Error) => {
        if (method !== 'GET' || e.name === 'TimeoutError') throw e;
        await new Promise((r) => setTimeout(r, 300));
        return send();
      });
    } catch {
      throw new PipdoError(`Pipdo is not running at its last address. ${NOT_ON}`);
    }
    const data = (await res.json().catch(() => ({}))) as Json;
    if (res.status === 401) throw new PipdoError(`Pipdo refused the connection: it restarted or the switch is off. ${NOT_ON}`);
    if (!res.ok) throw new PipdoError(typeof data.error === 'string' ? data.error : `Pipdo answered ${res.status}.`);
    return data as T;
  }

  function find(v: AgentView, id: string | null): AgentTaskView | null {
    if (!id) return v.running ?? v.recent[0] ?? null;
    if (v.running?.id === id) return v.running;
    return v.recent.find((t) => t.id === id) ?? null;
  }

  /** Watch one task until it ends, asks a question, or the wait is over. */
  async function follow(id: string, waitS: number, signal: AbortSignal, progressToken?: unknown) {
    const until = Date.now() + waitS * 1000;
    let seen = -1;
    for (;;) {
      const t = find(await call<AgentView>('GET', '/api/agent'), id);
      if (!t) return { text: `Pipdo no longer lists task ${id}.`, data: { id, state: 'unknown' } };
      const open = t.question && t.question !== answered.get(t.id);
      if (t.state !== 'running') answered.delete(t.id);
      if (t.state !== 'running' || open) return describe(t);
      if (progressToken !== undefined && t.steps.length !== seen && o.notify) {
        seen = t.steps.length;
        o.notify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken, progress: seen, message: t.steps.at(-1)?.text ?? 'Starting' } });
      }
      if (Date.now() >= until || signal.aborted) return describe(t, `Still working. Call pipdo_status with task_id "${t.id}" to keep following, or pipdo_stop to stop it.`);
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }

  const waitOf = (a: Json, d: number) => Math.min(MAX_WAIT_S, Math.max(0, typeof a.wait_seconds === 'number' && Number.isFinite(a.wait_seconds) ? a.wait_seconds : d));
  const text = (a: Json, key: string) => {
    const v = a[key];
    if (typeof v !== 'string' || !v.trim()) throw new PipdoError(`Give ${key} as text.`);
    return v.trim();
  };

  async function start(mode: AgentMode, task: string, a: Json, signal: AbortSignal, progressToken?: unknown) {
    if (mode === 'drive' && a.how !== undefined && a.how !== 'mouse' && a.how !== 'background') throw new PipdoError('Give how as "mouse" or "background".');
    if (mode === 'drive' && a.how === 'background') mode = 'background';
    const v = await call<AgentTaskView>('POST', '/api/agent/run', { task, mode });
    return follow(v.id, waitOf(a, DEFAULT_WAIT_S), signal, progressToken);
  }

  async function tool(name: string, a: Json, signal: AbortSignal, progressToken?: unknown): Promise<{ text: string; data?: Json }> {
    switch (name) {
      case 'pipdo_do_task':
        return start('drive', text(a, 'task'), a, signal, progressToken);
      case 'pipdo_show_me':
        return start('watch', text(a, 'task'), a, signal, progressToken);
      case 'pipdo_ask_screen':
        return start('ask', text(a, 'question'), a, signal, progressToken);
      case 'pipdo_status': {
        const id = typeof a.task_id === 'string' && a.task_id ? a.task_id : null;
        const v = await call<AgentView>('GET', '/api/agent');
        const t = find(v, id);
        if (!t) return { text: id ? `Pipdo has no task ${id}.` : 'Pipdo has not done any tasks yet.' };
        if (t.state === 'running' && waitOf(a, 0) > 0) return follow(t.id, waitOf(a, 0), signal, progressToken);
        return describe(t);
      }
      case 'pipdo_reply': {
        const reply = text(a, 'text');
        const now = (await call<AgentView>('GET', '/api/agent')).running;
        await call('POST', '/api/agent/steer', { text: reply });
        if (now?.question) answered.set(now.id, now.question);
        return { text: 'Sent to Pipdo. Call pipdo_status with wait_seconds to follow the task.' };
      }
      case 'pipdo_pause': {
        if (typeof a.on !== 'boolean') throw new PipdoError('Give on as true (pause) or false (continue).');
        await call('POST', a.on ? '/api/agent/pause' : '/api/agent/continue', {});
        return { text: a.on ? 'Pipdo pauses after the step it is on. Call pipdo_pause with on false to continue.' : 'Pipdo goes on with the task.' };
      }
      case 'pipdo_stop':
        await call('POST', '/api/agent/stop', {}).catch((e: Error) => {
          if (!/Nothing is running/.test(e.message)) throw e;
        });
        return { text: 'Pipdo is stopping (or nothing was running).' };
      default:
        throw new PipdoError(`Unknown tool ${name}.`);
    }
  }

  /** One JSON-RPC message in; the response out, or null for notifications. */
  async function handle(msg: Rpc): Promise<Json | null> {
    const id = msg.id;
    const isRequest = id !== undefined && id !== null;
    const ok = (result: Json) => ({ jsonrpc: '2.0', id, result });
    const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
    if (typeof msg !== 'object' || msg === null || typeof msg.method !== 'string') return isRequest ? fail(-32600, 'Invalid request.') : null;
    const p = (msg.params ?? {}) as Json;

    if (!isRequest) {
      if (msg.method === 'notifications/cancelled') cancels.get(p.requestId as string | number)?.abort();
      return null;
    }
    switch (msg.method) {
      case 'initialize': {
        const info = p.clientInfo as { name?: unknown } | undefined;
        if (typeof info?.name === 'string') client = info.name.replace(/[^\w .()-]/g, '').slice(0, 40) || client;
        const asked = typeof p.protocolVersion === 'string' ? p.protocolVersion : '';
        return ok({
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'pipdo', title: 'Pipdo', version: VERSION },
          instructions:
            'Pipdo does work on this Windows PC by looking at the screen and clicking and typing in real apps. Use pipdo_do_task for screen work (editing in a video editor, using a website or desktop app), pipdo_ask_screen to read the screen. ' +
            'One task runs at a time. When Pipdo asks a question, ask your user if you are not sure; never guess recipients, payments or files to delete.',
        });
      }
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: TOOLS });
      case 'tools/call': {
        const name = String(p.name ?? '');
        const args = (p.arguments ?? {}) as Json;
        const meta = p._meta as { progressToken?: unknown } | undefined;
        const ctl = new AbortController();
        cancels.set(id, ctl);
        try {
          const r = await tool(name, args, ctl.signal, meta?.progressToken);
          return ok({ content: [{ type: 'text', text: r.text }], ...(r.data ? { structuredContent: r.data } : {}) });
        } catch (e) {
          if (!TOOLS.some((t) => t.name === name)) return fail(-32602, `Unknown tool ${name}.`);
          return ok({ content: [{ type: 'text', text: (e as Error).message }], isError: true });
        } finally {
          cancels.delete(id);
        }
      }
      default:
        return fail(-32601, `Method not found: ${msg.method}`);
    }
  }

  return { handle };
}

/** Newline-delimited JSON-RPC on stdin/stdout. Logs go to stderr, never stdout. */
export function serveStdio(o: PipdoMcpOptions = {}): void {
  const send = (m: Json) => process.stdout.write(`${JSON.stringify(m)}\n`);
  const mcp = createPipdoMcp({ ...o, notify: send });
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error.' } });
      return;
    }
    for (const m of Array.isArray(parsed) ? parsed : [parsed]) {
      void mcp.handle(m as Rpc).then((r) => r && send(r), (e: Error) => process.stderr.write(`pipdo-mcp: ${e.message}\n`));
    }
  });
  rl.on('close', () => process.exit(0));
}

if (import.meta.main) serveStdio();
