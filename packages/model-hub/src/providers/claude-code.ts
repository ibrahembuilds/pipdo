import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { num, obj, str } from '../json.ts';
import { newestInFolders, resolveExecutable, runProcess } from '../process.ts';
import type { AskRequest, AskResult, Billing, DataUse, Provider, Usage } from '../types.ts';
import { ProviderError } from '../types.ts';

export interface ClaudeCodeConfig {
  id: string;
  label?: string;
  model?: string | null;
  /** Path to claude.exe. Auto-detected when omitted. */
  command?: string;
  billing?: Billing;
  dataUse?: DataUse;
  /** Empty folder the CLI runs in, so it loads no project files. */
  workDir: string;
  timeoutMs?: number;
}

/**
 * Where the official Claude Code binary can be. The VS Code extension ships its own copy,
 * which keeps working even when the global npm install is broken.
 */
export function claudeFallbacks(): string[] {
  const home = homedir();
  return [
    join(home, '.local', 'bin', 'claude.exe'),
    ...newestInFolders(join(home, '.vscode', 'extensions'), 'anthropic.claude-code-', ['resources', 'native-binary', 'claude.exe']),
    ...newestInFolders(join(home, '.cursor', 'extensions'), 'anthropic.claude-code-', ['resources', 'native-binary', 'claude.exe']),
  ];
}

/** True only when `claude auth status` clearly says no account is signed in. Older versions without it count as signed in. */
export function signedOut(stdout: string): boolean {
  try {
    return (JSON.parse(stdout.trim()) as { loggedIn?: unknown }).loggedIn === false;
  } catch {
    return false;
  }
}

/** Parse `claude -p --output-format json` output. */
export function parseClaudeJson(providerId: string, stdout: string): { text: string; model: string; usage: Usage } {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(stdout.trim()) as Record<string, unknown>;
  } catch {
    throw new ProviderError(providerId, 'Claude Code did not return JSON', stdout.slice(0, 500));
  }
  const text = str(data.result) ?? '';
  if (data.is_error === true || data.subtype !== 'success') {
    throw new ProviderError(providerId, `Claude Code reported an error: ${text || String(data.subtype)}`);
  }
  // A small helper model may also appear. The main model costs the most; tokens break ties
  // (output alone misleads on one-word replies).
  let model = 'default';
  let best: [number, number] = [-1, -1];
  const mu = obj(data.modelUsage) ?? {};
  for (const [name, raw] of Object.entries(mu)) {
    const u = obj(raw) ?? {};
    const cost = num(u.costUSD) ?? 0;
    const tokens = (num(u.inputTokens) ?? 0) + (num(u.outputTokens) ?? 0) + (num(u.cacheReadInputTokens) ?? 0) + (num(u.cacheCreationInputTokens) ?? 0);
    if (cost > best[0] || (cost === best[0] && tokens > best[1])) {
      best = [cost, tokens];
      model = name;
    }
  }
  const u = obj(data.usage) ?? {};
  const input = (num(u.input_tokens) ?? 0) + (num(u.cache_read_input_tokens) ?? 0) + (num(u.cache_creation_input_tokens) ?? 0);
  return {
    text,
    model,
    usage: { inputTokens: input, outputTokens: num(u.output_tokens), costUsd: num(data.total_cost_usd) },
  };
}

/**
 * Claude through the official, unmodified Claude Code CLI, signed in with the user's own
 * subscription through Anthropic's login. This code never reads or stores Claude tokens.
 * Tools, MCP servers and settings files are switched off: a council seat only answers.
 */
export function createClaudeCode(cfg: ClaudeCodeConfig): Provider {
  const resolve = () => resolveExecutable('claude', { explicit: cfg.command, fallbacks: claudeFallbacks() });
  return {
    id: cfg.id,
    label: cfg.label ?? 'Claude (Claude Code CLI)',
    kind: 'agent-cli',
    billing: cfg.billing ?? 'subscription',
    dataUse: cfg.dataUse ?? 'standard',
    leavesDevice: true,
    model: cfg.model ?? 'default',

    async available() {
      const r = resolve();
      if (!r.path) return { ok: false, detail: ['Claude Code not found.', ...r.notes].join(' ') };
      const v = await runProcess(r.path, { args: ['--version'], timeoutMs: 20_000 }).catch((e: Error) => ({ code: -1, stdout: '', stderr: e.message }));
      if (v.code !== 0) return { ok: false, detail: `found ${r.path} but it did not start: ${v.stderr.trim().slice(0, 200)}` };
      // Claude Code answers this itself; only its yes or no is read, never a token.
      const s = await runProcess(r.path, { args: ['auth', 'status'], timeoutMs: 20_000 }).catch(() => null);
      if (s && signedOut(s.stdout)) return { ok: false, detail: 'found Claude Code but not logged in' };
      const apiKeyNote = process.env.ANTHROPIC_API_KEY ? ' ANTHROPIC_API_KEY is set, so calls bill that key, not the subscription.' : '';
      const notes = r.notes.length ? ` (${r.notes.join('; ')})` : '';
      return { ok: true, detail: `${v.stdout.trim()} at ${r.path}${notes}${apiKeyNote}` };
    },

    async ask(req: AskRequest): Promise<AskResult> {
      const r = resolve();
      if (!r.path) throw new ProviderError(cfg.id, 'Claude Code not found', r.notes.join('; '));
      mkdirSync(cfg.workDir, { recursive: true });
      const args = ['-p', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', '--setting-sources', 'local', '--tools', ''];
      if (cfg.model) args.push('--model', cfg.model);
      if (req.system) args.push('--system-prompt', req.system);
      const prompt = req.json ? `${req.prompt}\n\nReturn only a JSON object.` : req.prompt;
      // A host app is not a nested Claude Code session; drop the marker this dev session sets.
      const env = { ...process.env };
      delete env.CLAUDECODE;
      const res = await runProcess(r.path, { args, stdin: prompt, cwd: cfg.workDir, env, timeoutMs: req.timeoutMs ?? cfg.timeoutMs ?? 300_000, signal: req.signal });
      if (res.timedOut) throw new ProviderError(cfg.id, `timed out after ${res.ms} ms`);
      if (res.aborted) throw new ProviderError(cfg.id, 'cancelled');
      if (res.code !== 0 && !res.stdout.trim()) throw new ProviderError(cfg.id, `exit code ${res.code}`, res.stderr.slice(0, 800));
      const parsed = parseClaudeJson(cfg.id, res.stdout);
      return { providerId: cfg.id, model: parsed.model, text: parsed.text, ms: res.ms, usage: parsed.usage };
    },
  };
}
