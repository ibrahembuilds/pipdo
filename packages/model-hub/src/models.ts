import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { ProviderConfig } from './config.ts';
import { resolveExecutable, runProcess } from './process.ts';
import { claudeFallbacks } from './providers/claude-code.ts';

/**
 * Which models each service offers right now, asked from the service itself. A model that comes out
 * tomorrow shows up here without a new version of this app. Asking sends no message, so it uses
 * nothing from your plan, and for services that charge per use it costs nothing.
 */
export interface ModelInfo {
  /** What the service is asked for: "sonnet", "gpt-6.3-astra", "qwen3-vl:8b". */
  id: string;
  /** What people read: "Sonnet 5.6". */
  name: string;
  /** The exact version behind an alias, so a new release is noticed. */
  resolved?: string;
  note?: string;
  /** Effort levels it takes, lowest first. Absent: the service did not say. */
  efforts?: string[];
  defaultEffort?: string;
  /** Whether it can look at pictures. Absent: the service did not say. */
  images?: boolean;
  /** The service's own default. */
  isDefault?: boolean;
  /** An earlier version, kept by the service for those who want it. */
  older?: boolean;
  /** Costs nothing to use. Absent: the service did not say. */
  free?: boolean;
  /** When it came out, in seconds since 1970. */
  released?: number;
}

export const NOTE_MAX = 90;
const clean = (v: unknown, max = NOTE_MAX): string => {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};
const ID = /^[\w.:/@+\-~]{1,120}$/;
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strs = (v: unknown): string[] => arr(v).filter((x): x is string => typeof x === 'string');

/** Drop entries without a usable id, and repeats. */
function tidy(list: ModelInfo[]): ModelInfo[] {
  const seen = new Set<string>();
  return list.filter((m) => ID.test(m.id) && !seen.has(m.id) && (seen.add(m.id), true)).slice(0, 600);
}

// ---------------------------------------------------------------- reading each service's answer

/** Claude Code's `initialize` answer. "default" repeats another entry, so it only marks that one. */
export function parseClaudeModels(models: unknown): ModelInfo[] {
  const rows = arr(models).map(rec);
  const def = rows.find((r) => r.value === 'default')?.resolvedModel;
  return tidy(
    rows
      .filter((r) => r.value !== 'default' && typeof r.value === 'string')
      .map((r) => {
        const efforts = strs(r.supportedEffortLevels);
        const older = r.overflow === true;
        return {
          id: r.value as string,
          name: clean(r.displayName, 60) || (r.value as string),
          ...(typeof r.resolvedModel === 'string' ? { resolved: r.resolvedModel } : {}),
          note: clean(r.description),
          efforts,
          images: true,
          ...(older ? { older } : def && r.resolvedModel === def ? { isDefault: true } : {}),
        };
      }),
  );
}

/** Levels worth offering for one look at the screen. "ultra" hands work to more agents, "none" does not think at all. */
const LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const levels = (v: string[]) => LEVELS.filter((l) => v.includes(l));

/** Codex's `model/list` answer. */
export function parseCodexModels(data: unknown): ModelInfo[] {
  return tidy(
    arr(data)
      .map(rec)
      .filter((r) => r.hidden !== true && typeof (r.model ?? r.id) === 'string')
      .map((r) => ({
        id: String(r.model ?? r.id),
        name: clean(r.displayName, 60) || String(r.model ?? r.id),
        note: clean(r.description),
        efforts: levels(strs(arr(r.supportedReasoningEfforts).map((e) => rec(e).reasoningEffort))),
        ...(typeof r.defaultReasoningEffort === 'string' ? { defaultEffort: r.defaultReasoningEffort } : {}),
        images: Array.isArray(r.inputModalities) ? r.inputModalities.includes('image') : true,
        ...(r.isDefault === true ? { isDefault: true } : {}),
        // Codex names a successor on models it is retiring, or says so in the description.
        ...(r.upgrade || /^(previous generation|legacy)\b/i.test(clean(r.description)) ? { older: true } : {}),
      })),
  );
}

/** `opencode models --verbose`: a "provider/model" line, then that model as JSON. */
export function parseOpenCodeModels(stdout: string): ModelInfo[] {
  const out: ModelInfo[] = [];
  const lines = stdout.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const id = (lines[i] ?? '').trim();
    if (!/^[\w.-]+\/\S+$/.test(id) || (lines[i + 1] ?? '').trim() !== '{') continue;
    let end = i + 2;
    while (end < lines.length && lines[end] !== '}') end++;
    try {
      const m = rec(JSON.parse(lines.slice(i + 1, end + 1).join('\n')));
      const cost = rec(m.cost);
      const input = rec(rec(m.capabilities).input);
      const released = typeof m.release_date === 'string' ? Date.parse(m.release_date) / 1000 : NaN;
      out.push({
        id,
        name: clean(m.name, 60) || id,
        images: input.image === true,
        // A missing price is not a free one, and OpenCode shows OpenRouter's variable prices as 0.
        free: cost.input === 0 && cost.output === 0 && (!id.startsWith('openrouter/') || /[:/]free$/.test(id)),
        efforts: levels(Object.keys(rec(m.variants))),
        ...(Number.isFinite(released) ? { released } : {}),
        ...(m.status === 'deprecated' ? { older: true } : {}),
      });
    } catch {
      /* one unreadable entry never hides the rest */
    }
    i = end;
  }
  return tidy(out);
}

/** OpenRouter's public list, newest first. Only models that read pictures and answer in text. */
export function parseOpenRouterModels(data: unknown): ModelInfo[] {
  return tidy(
    arr(data)
      .map(rec)
      // Batch versions answer hours later.
      .filter((r) => typeof r.id === 'string' && !/:batch$/.test(r.id))
      .map((r) => {
        const a = rec(r.architecture);
        const price = rec(r.pricing);
        const n = (v: unknown) => (v === undefined || v === null || v === '' ? NaN : Number(v));
        const each = (v: unknown) => {
          const x = n(v) * 1e6;
          return x >= 100 ? x.toFixed(0) : x.toFixed(2).replace(/\.?0+$/, '');
        };
        const [i, o] = [n(price.prompt), n(price.completion)];
        const free = i === 0 && o === 0 && /[:/]free$/.test(r.id as string);
        return {
          id: r.id as string,
          name: clean(r.name, 60) || (r.id as string),
          note: free ? 'Free' : i > 0 && o >= 0 ? `$${each(price.prompt)} in · $${each(price.completion)} out per million tokens` : 'Price depends on the model it picks',
          images: strs(a.input_modalities).includes('image') && strs(a.output_modalities).includes('text'),
          free,
          efforts: strs(r.supported_parameters).includes('reasoning') ? ['low', 'medium', 'high'] : [],
          ...(typeof r.created === 'number' ? { released: r.created } : {}),
        };
      })
      .sort((a, b) => (b.released ?? 0) - (a.released ?? 0)),
  );
}

/** Gemini's list (ids come as "models/…"). Keeps the chat models that look at pictures. */
export function parseGeminiModels(data: unknown): ModelInfo[] {
  const nice = (id: string) => id.split('-').map((w) => (/^\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
  return tidy(
    arr(data)
      .map(rec)
      .filter((r) => typeof r.id === 'string')
      .map((r) => ({ id: (r.id as string).replace(/^models\//, ''), label: clean(r.display_name, 60) }))
      .filter((r) => /^gemini-/.test(r.id) && !/embedding|tts|image|audio|live|robotics|aqa|computer-use/.test(r.id))
      .map((r) => ({ id: r.id, name: r.label || nice(r.id), images: true, ...(/-latest$/.test(r.id) ? { isDefault: r.id === 'gemini-flash-latest', note: 'Always the newest' } : {}) }))
      .sort((a, b) => Number(/-latest$/.test(b.id)) - Number(/-latest$/.test(a.id)) || b.id.localeCompare(a.id, undefined, { numeric: true })),
  );
}

// ---------------------------------------------------------------- asking

/** Start one of the official apps, send lines, and wait for the answer that `pick` accepts. */
function talk<T>(exe: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, first: object, pick: (msg: Record<string, unknown>, send: (o: object) => void) => T | undefined, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let over = false;
    const finish = (f: () => void) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      child.stdin.end();
      // Both apps leave when their input closes; this is for one that does not.
      setTimeout(() => child.exitCode === null && child.kill(), 1500).unref();
      f();
    };
    const timer = setTimeout(() => finish(() => reject(new Error('It took too long to list its models.'))), timeoutMs);
    const send = (o: object) => void child.stdin.write(`${JSON.stringify(o)}\n`);
    child.stdin.on('error', () => {});
    child.on('error', (e) => finish(() => reject(e)));
    child.on('exit', () => finish(() => reject(new Error('It closed before listing its models.'))));
    createInterface({ input: child.stdout }).on('line', (line) => {
      let msg: Record<string, unknown>;
      try {
        msg = rec(JSON.parse(line));
      } catch {
        return;
      }
      try {
        const got = pick(msg, send);
        if (got !== undefined) finish(() => resolve(got));
      } catch (e) {
        finish(() => reject(e as Error));
      }
    });
    send(first);
  });
}

export interface AskOptions {
  /** An empty folder to start the apps in, so no project's settings are read. */
  workDir: string;
  key?: string;
  timeoutMs?: number;
  /** Tests replace the network. */
  fetch?: typeof fetch;
}

async function getJson(url: string, o: AskOptions, init: RequestInit = {}): Promise<unknown> {
  const r = await (o.fetch ?? fetch)(url, { ...init, headers: { ...(o.key ? { authorization: `Bearer ${o.key}` } : {}), ...(init.body ? { 'content-type': 'application/json' } : {}) }, signal: AbortSignal.timeout(o.timeoutMs ?? 15_000), redirect: 'error' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/** Ollama says for each model whether it can see. */
async function ollamaModels(root: string, o: AskOptions): Promise<ModelInfo[]> {
  const tags = arr(rec(await getJson(`${root}/api/tags`, o)).models).map(rec).slice(0, 40);
  return tidy(
    await Promise.all(
      tags.map(async (t): Promise<ModelInfo> => {
        const id = String(t.model ?? t.name ?? '');
        const caps = await getJson(`${root}/api/show`, o, { method: 'POST', body: JSON.stringify({ model: id }) }).then((s) => rec(s).capabilities, () => undefined);
        const size = rec(t.details).parameter_size;
        return { id, name: id, free: true, ...(typeof size === 'string' ? { note: `${size} parameters` } : {}), ...(Array.isArray(caps) ? { images: caps.includes('vision'), ...(caps.includes('thinking') ? {} : { efforts: [] }) } : {}) };
      }),
    ),
  );
}

async function lmStudioModels(root: string, o: AskOptions): Promise<ModelInfo[]> {
  const rows = arr(rec(await getJson(`${root}/api/v0/models`, o)).data).map(rec);
  return tidy(rows.filter((r) => r.type === 'vlm' || r.type === 'llm').map((r) => ({ id: String(r.id ?? ''), name: String(r.id ?? ''), free: true, images: r.type === 'vlm', ...(r.state === 'loaded' ? { note: 'Loaded now' } : {}) })));
}

/** Ask a connection which models it has. Throws when the service cannot say. */
export async function listModels(pc: ProviderConfig, o: AskOptions): Promise<ModelInfo[]> {
  const timeoutMs = o.timeoutMs ?? 30_000;
  switch (pc.type) {
    case 'claude-code': {
      const exe = resolveExecutable('claude', { explicit: pc.command, fallbacks: claudeFallbacks() }).path;
      if (!exe) throw new Error('Claude Code is not installed.');
      const env = { ...process.env };
      delete env.CLAUDECODE;
      const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--setting-sources', 'local', '--tools', ''];
      return talk(exe, args, o.workDir, env, { type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } }, (m) => {
        if (m.type !== 'control_response') return undefined;
        // The answer also describes the account; only the model list is read.
        const list = parseClaudeModels(rec(rec(m.response).response).models);
        if (!list.length) throw new Error('This version of Claude Code does not list its models.');
        return list;
      }, timeoutMs);
    }
    case 'codex': {
      const exe = resolveExecutable('codex', { explicit: pc.command }).path;
      if (!exe) throw new Error('Codex is not installed.');
      return talk(exe, ['app-server'], o.workDir, process.env, { id: 1, method: 'initialize', params: { clientInfo: { name: 'pipdo', title: 'Pipdo', version: '1' } } }, (m, send) => {
        if (m.id === 1) {
          if (m.error) throw new Error('This version of Codex does not list its models.');
          send({ method: 'initialized' });
          send({ id: 2, method: 'model/list', params: {} });
          return undefined;
        }
        if (m.id !== 2) return undefined;
        const list = parseCodexModels(rec(m.result).data);
        if (!list.length) throw new Error('This version of Codex does not list its models.');
        return list;
      }, timeoutMs);
    }
    case 'opencode': {
      const exe = resolveExecutable('opencode', { explicit: pc.command }).path;
      if (!exe) throw new Error('OpenCode is not installed.');
      const r = await runProcess(exe, { args: ['models', '--verbose'], cwd: o.workDir, timeoutMs });
      const list = parseOpenCodeModels(r.stdout);
      if (!list.length) throw new Error('OpenCode did not list its models.');
      return list;
    }
    default: {
      if (!pc.baseUrl) throw new Error('No address.');
      const base = pc.baseUrl.replace(/\/$/, '');
      if (/openrouter\.ai/.test(base)) return parseOpenRouterModels(rec(await getJson(`${base}/models`, { ...o, key: undefined })).data);
      if (pc.local) {
        const root = base.replace(/\/v1$/, '');
        const own = await ollamaModels(root, o).catch(() => lmStudioModels(root, o)).catch(() => null);
        if (own?.length) return own;
      }
      const rows = rec(await getJson(`${base}/models`, o)).data;
      if (/generativelanguage/.test(base)) return parseGeminiModels(rows);
      return tidy(arr(rows).map(rec).map((r) => ({ id: String(r.id ?? ''), name: String(r.id ?? '') })));
    }
  }
}
