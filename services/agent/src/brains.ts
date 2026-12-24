import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { ProviderConfig } from '../../../packages/model-hub/src/config.ts';
import { resolveExecutable, runProcess } from '../../../packages/model-hub/src/process.ts';
import { claudeFallbacks } from '../../../packages/model-hub/src/providers/claude-code.ts';
import { parseCodexEvents } from '../../../packages/model-hub/src/providers/codex.ts';
import { parseOpenCodeEvents } from '../../../packages/model-hub/src/providers/opencode.ts';
import { systemPrompt } from './prompt.ts';

/**
 * The "brain" is the AI that looks at each screenshot and writes the next commands.
 * Every brain streams: commands start running before the reply is finished.
 */

export interface Shot {
  mime: 'image/jpeg' | 'image/png';
  data: string; // base64
  w: number;
  h: number;
}

export interface TurnOutput {
  text: string;
  ms: number;
  firstMs?: number;
  usage?: { inputTokens?: number; outputTokens?: number };
}

export interface Brain {
  readonly id: string;
  readonly model: string;
  /** How hard the model thinks before answering; null means the service's own default. */
  readonly effort?: string | null;
  /** Keeps the conversation itself (only the new step is sent each turn). */
  readonly stateful: boolean;
  /** Positions on a 0-grid scale (Gemini) instead of screenshot pixels. */
  readonly grid?: number;
  /** extra: more pictures after the screenshot, such as examples you attached to the task. */
  turn(text: string, shot: Shot, onText: (chunk: string) => void, signal: AbortSignal, extra?: Shot[]): Promise<TurnOutput>;
  close(): void;
}

export class BrainError extends Error {}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
}

function stopped(): BrainError {
  return new BrainError('Stopped.');
}

// ---------------------------------------------------------------- Claude Code (your subscription)

interface ClaudeTurn {
  resolve: (o: TurnOutput) => void;
  reject: (e: Error) => void;
  onText: (chunk: string) => void;
  text: string;
  started: number;
  firstAt?: number;
}

/**
 * One live Claude Code session (official CLI, signed in with your plan) that stays open for the
 * whole task, so each step costs about a second instead of a fresh start. Tools are off: it only
 * reads the screenshot and answers. This code never reads Claude's sign-in tokens.
 */
export class ClaudeSession implements Brain {
  readonly id: string;
  readonly model: string;
  readonly stateful = true;
  private child: ChildProcessWithoutNullStreams;
  private current: ClaudeTurn | null = null;
  private dead: Error | null = null;
  private stderr = '';
  private used = false;

  readonly effort: string | null;

  constructor(opts: { id: string; model: string | null; effort?: string | null; workDir: string; system: string; command?: string }) {
    this.id = opts.id;
    this.model = opts.model ?? 'default';
    this.effort = opts.effort ?? null;
    const r = resolveExecutable('claude', { explicit: opts.command, fallbacks: claudeFallbacks() });
    if (!r.path) throw new BrainError('Claude Code isn’t installed on this PC. Open Connections to install it and sign in once.');
    mkdirSync(opts.workDir, { recursive: true });
    const args = [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--no-session-persistence', '--strict-mcp-config', '--setting-sources', 'local', '--tools', '', '--system-prompt', opts.system,
    ];
    if (opts.model) args.push('--model', opts.model);
    if (opts.effort) args.push('--effort', opts.effort);
    const env = { ...process.env };
    delete env.CLAUDECODE;
    delete env.CLAUDE_CODE_ENTRYPOINT;
    this.child = spawn(r.path, args, { cwd: opts.workDir, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stdin.on('error', () => {});
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (d: string) => {
      if (this.stderr.length < 4000) this.stderr += d;
    });
    createInterface({ input: this.child.stdout }).on('line', (l) => this.onLine(l));
    this.child.on('exit', (code) => {
      this.dead = new BrainError(`Claude Code stopped (exit ${code}). ${this.stderr.trim().slice(-400)}`.trim());
      this.current?.reject(this.dead);
      this.current = null;
    });
    this.child.on('error', (e) => {
      this.dead = new BrainError(`Claude Code did not start: ${e.message}`);
    });
  }

  /** True until the first turn: a warm session nobody has used. */
  get fresh(): boolean {
    return !this.used && !this.dead;
  }

  private onLine(line: string): void {
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    const cur = this.current;
    if (!cur) return;
    if (m.type === 'stream_event') {
      const ev = m.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
      if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && ev.delta.text) {
        cur.firstAt ??= Date.now();
        cur.text += ev.delta.text;
        cur.onText(ev.delta.text);
      }
      return;
    }
    if (m.type === 'result') {
      this.current = null;
      const result = typeof m.result === 'string' ? m.result : '';
      if (m.is_error === true || (m.subtype !== undefined && m.subtype !== 'success')) {
        cur.reject(new BrainError(result || `Claude Code reported ${String(m.subtype)}`));
        return;
      }
      // No partial messages (older CLI): the whole reply arrives at once.
      if (!cur.text && result) cur.onText(result);
      const u = (m.usage ?? {}) as Record<string, number>;
      cur.resolve({
        text: cur.text || result,
        ms: Date.now() - cur.started,
        firstMs: cur.firstAt ? cur.firstAt - cur.started : undefined,
        usage: { inputTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), outputTokens: u.output_tokens },
      });
    }
  }

  turn(text: string, shot: Shot, onText: (chunk: string) => void, signal: AbortSignal, extra: Shot[] = []): Promise<TurnOutput> {
    if (this.dead) return Promise.reject(this.dead);
    if (this.current) return Promise.reject(new BrainError('busy'));
    if (signal.aborted) return Promise.reject(stopped());
    this.used = true;
    return new Promise<TurnOutput>((resolve, reject) => {
      const onAbort = () => {
        this.current = null;
        this.close();
        reject(stopped());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      const done = <T>(f: (v: T) => void) => (v: T) => {
        signal.removeEventListener('abort', onAbort);
        f(v);
      };
      this.current = { resolve: done(resolve), reject: done(reject), onText, text: '', started: Date.now() };
      const msg = {
        type: 'user',
        message: {
          role: 'user',
          content: [...[shot, ...extra].map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.mime, data: im.data } })), { type: 'text', text }],
        },
      };
      this.child.stdin.write(`${JSON.stringify(msg)}\n`);
    });
  }

  close(): void {
    try {
      this.child.stdin.end();
    } catch {
      // gone
    }
    const pid = this.child.pid;
    setTimeout(() => {
      if (this.child.exitCode === null) killTree(pid);
    }, 800).unref();
  }
}

// ---------------------------------------------------------------- OpenAI-compatible APIs

/**
 * OpenRouter, Gemini (Google's compatible endpoint), Ollama, LM Studio, OpenAI: one streaming
 * chat call per step with the screenshot attached. Stateless: each step carries a short history.
 */
export class ChatApiBrain implements Brain {
  readonly id: string;
  readonly model: string;
  readonly stateful = false;
  readonly grid?: number;
  private base: string;
  private key: () => string | undefined;
  private system: string;
  readonly effort: string | null;

  constructor(opts: { id: string; baseUrl: string; model: string; effort?: string | null; key: () => string | undefined; system: string; grid?: number }) {
    this.id = opts.id;
    this.model = opts.model;
    this.effort = opts.effort ?? null;
    this.grid = opts.grid;
    this.base = opts.baseUrl.replace(/\/+$/, '');
    this.key = opts.key;
    this.system = opts.system;
  }

  async turn(text: string, shot: Shot, onText: (chunk: string) => void, signal: AbortSignal, extra: Shot[] = []): Promise<TurnOutput> {
    const started = Date.now();
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    const k = this.key();
    if (k) headers.authorization = `Bearer ${k}`;
    const body: Record<string, unknown> = {
      model: this.model,
      stream: true,
      // Thinking counts against the answer's length, so give it room when asked to think.
      max_tokens: this.effort ? 4000 : 600,
      messages: [
        { role: 'system', content: this.system },
        { role: 'user', content: [{ type: 'text', text }, ...[shot, ...extra].map((im) => ({ type: 'image_url', image_url: { url: `data:${im.mime};base64,${im.data}` } }))] },
      ],
    };
    // OpenRouter takes reasoning.effort; OpenAI-style services (Gemini, Ollama, LM Studio) take reasoning_effort.
    if (this.effort) {
      if (/openrouter\.ai/i.test(this.base)) body.reasoning = { effort: this.effort, exclude: true };
      else body.reasoning_effort = this.effort;
    }
    let res: Response;
    try {
      res = await fetch(`${this.base}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) });
    } catch (e) {
      if (signal.aborted) throw stopped();
      throw new BrainError(`Could not reach ${this.base}: ${(e as Error).message}`);
    }
    if (!res.ok || !res.body) {
      const detail = (await res.text().catch(() => '')).slice(0, 400);
      if (/image|vision|multimodal/i.test(detail)) throw new BrainError(`${this.model} cannot look at screenshots. Pick a model that can see images.`);
      throw new BrainError(`${this.model} answered ${res.status}: ${detail}`);
    }
    let out = '';
    let firstAt: number | undefined;
    let usage: TurnOutput['usage'];
    let buf = '';
    const decoder = new TextDecoder();
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buf += decoder.decode(chunk, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          const l = line.trim();
          if (!l.startsWith('data:')) continue;
          const data = l.slice(5).trim();
          if (data === '[DONE]') continue;
          let j: { choices?: { delta?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number }; error?: { message?: string } };
          try {
            j = JSON.parse(data);
          } catch {
            continue;
          }
          if (j.error?.message) throw new BrainError(j.error.message);
          const piece = j.choices?.[0]?.delta?.content;
          if (piece) {
            firstAt ??= Date.now();
            out += piece;
            onText(piece);
          }
          if (j.usage) usage = { inputTokens: j.usage.prompt_tokens, outputTokens: j.usage.completion_tokens };
        }
      }
    } catch (e) {
      if (signal.aborted) throw stopped();
      throw e instanceof BrainError ? e : new BrainError((e as Error).message);
    }
    return { text: out, ms: Date.now() - started, firstMs: firstAt ? firstAt - started : undefined, usage };
  }

  close(): void {}
}

// ---------------------------------------------------------------- Codex and OpenCode (one run per step)

abstract class CliBrain implements Brain {
  readonly id: string;
  readonly model: string;
  readonly stateful = false;
  protected workDir: string;
  protected system: string;
  protected command?: string;
  readonly effort: string | null;
  private n = 0;

  constructor(opts: { id: string; model: string | null; effort?: string | null; workDir: string; system: string; command?: string }) {
    this.id = opts.id;
    this.model = opts.model ?? 'default';
    this.effort = opts.effort ?? null;
    this.workDir = opts.workDir;
    this.system = opts.system;
    this.command = opts.command;
    mkdirSync(this.workDir, { recursive: true });
  }

  protected abstract run(images: string[], prompt: string, signal: AbortSignal): Promise<string>;

  async turn(text: string, shot: Shot, onText: (chunk: string) => void, signal: AbortSignal, extra: Shot[] = []): Promise<TurnOutput> {
    const started = Date.now();
    const n = ++this.n;
    const images = [shot, ...extra].map((im, i) => {
      const file = join(this.workDir, `screen-${process.pid}-${n}-${i}.${im.mime === 'image/png' ? 'png' : 'jpg'}`);
      writeFileSync(file, Buffer.from(im.data, 'base64'));
      return file;
    });
    try {
      const prompt = `<instructions>\n${this.system}\nDo not run any tools or shell commands. Only reply with command lines.\n</instructions>\n\n${text}`;
      const out = await this.run(images, prompt, signal);
      onText(out);
      return { text: out, ms: Date.now() - started };
    } finally {
      for (const f of images) rmSync(f, { force: true });
    }
  }

  close(): void {}
}

export class CodexBrain extends CliBrain {
  protected async run(images: string[], prompt: string, signal: AbortSignal): Promise<string> {
    const r = resolveExecutable('codex', { explicit: this.command });
    if (!r.path) throw new BrainError('Codex isn’t installed on this PC. Open Connections to install it and sign in once.');
    const outFile = join(this.workDir, `answer-${process.pid}-${Date.now()}.txt`);
    const args = ['exec', ...images.flatMap((f) => ['-i', f]), '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '--json', '-o', outFile, '-C', this.workDir];
    if (this.model !== 'default') args.push('-m', this.model);
    if (this.effort) args.push('-c', `model_reasoning_effort="${this.effort}"`);
    const res = await runProcess(r.path, { args, stdin: prompt, cwd: this.workDir, timeoutMs: 180_000, signal });
    if (res.aborted) throw stopped();
    let text = '';
    try {
      text = readFileSync(outFile, 'utf8');
    } catch {
      text = parseCodexEvents(res.stdout).lastMessage ?? '';
    } finally {
      rmSync(outFile, { force: true });
    }
    if (!text.trim()) throw new BrainError(parseCodexEvents(res.stdout).error ?? `Codex gave no answer (exit ${res.code}).`);
    return text;
  }
}

export class OpenCodeBrain extends CliBrain {
  protected async run(images: string[], prompt: string, signal: AbortSignal): Promise<string> {
    const r = resolveExecutable('opencode', { explicit: this.command });
    if (!r.path) throw new BrainError('OpenCode isn’t installed on this PC. Open Connections to install it.');
    const args = ['run', '-m', this.model, '--format', 'json', '--agent', 'plan', '--pure', ...images.flatMap((f) => ['-f', f])];
    if (this.effort) args.push('--variant', this.effort);
    const res = await runProcess(r.path, { args, stdin: prompt, cwd: this.workDir, timeoutMs: 180_000, signal });
    if (res.aborted) throw stopped();
    const ev = parseOpenCodeEvents(res.stdout);
    if (!ev.text) throw new BrainError(ev.error ?? `OpenCode gave no answer (exit ${res.code}).`);
    return ev.text;
  }
}

// ---------------------------------------------------------------- factory

/** Which services can look at screenshots, and the model the agent uses by default. */
export const AGENT_DEFAULT_MODEL: Record<string, string | null> = {
  'claude-code': 'sonnet',
  codex: null,
};

export function agentModel(pc: ProviderConfig): string | null {
  if (pc.agentModel !== undefined && pc.agentModel !== null && pc.agentModel !== '') return pc.agentModel;
  if (pc.type in AGENT_DEFAULT_MODEL) return AGENT_DEFAULT_MODEL[pc.type] ?? pc.model ?? null;
  return pc.model ?? null;
}

/** Effort levels to offer for each kind of service while it has not said which ones a model takes, lowest first. */
export const EFFORTS: Record<ProviderConfig['type'], string[]> = {
  'claude-code': ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['low', 'medium', 'high'],
  opencode: ['minimal', 'high', 'max'],
  'openai-compatible': ['low', 'medium', 'high'],
};

/** Every level a kind of service understands; which ones a model takes comes from its live list. */
const ACCEPTS: Record<ProviderConfig['type'], string[]> = {
  'claude-code': EFFORTS['claude-code'],
  codex: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  opencode: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  'openai-compatible': ['minimal', 'low', 'medium', 'high'],
};

/** The effort the agent uses with this service, or null for the service's own default. */
export function agentEffort(pc: ProviderConfig): string | null {
  const e = pc.agentEffort;
  return e && ACCEPTS[pc.type]?.includes(e) ? e : null;
}

/** Gemini models are trained to point on a 0-1000 grid. */
export function gridFor(model: string | null): number | undefined {
  return model && /gemini/i.test(model) ? 1000 : undefined;
}

export function createBrain(pc: ProviderConfig, opts: { dataDir: string; system?: string; secret?: (id: string) => string | undefined }): Brain {
  const workDir = join(opts.dataDir, 'agent', pc.id);
  const model = agentModel(pc);
  const effort = agentEffort(pc);
  const grid = pc.type === 'openai-compatible' ? gridFor(model) : undefined;
  const system = opts.system ?? systemPrompt(grid);
  switch (pc.type) {
    case 'claude-code':
      return new ClaudeSession({ id: pc.id, model, effort, workDir, system, command: pc.command });
    case 'codex':
      return new CodexBrain({ id: pc.id, model, effort, workDir, system, command: pc.command });
    case 'opencode':
      if (!model) throw new BrainError(`${pc.id} needs a model.`);
      return new OpenCodeBrain({ id: pc.id, model, effort, workDir, system, command: pc.command });
    case 'openai-compatible': {
      if (!pc.baseUrl || !model) throw new BrainError(`${pc.id} needs an address and a model.`);
      const env = pc.apiKeyEnv;
      const key = () => (env ? process.env[env] || opts.secret?.(pc.id) : undefined);
      if (env && !key()) throw new BrainError(`Add your ${pc.label ?? pc.id} key in Connections first.`);
      return new ChatApiBrain({ id: pc.id, baseUrl: pc.baseUrl, model, effort, key, system, grid });
    }
    default:
      throw new BrainError(`Unknown service type for ${(pc as ProviderConfig).id}.`);
  }
}
