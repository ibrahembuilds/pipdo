import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { num, obj, parseJsonLines, str } from '../json.ts';
import { resolveExecutable, runProcess } from '../process.ts';
import type { AskRequest, AskResult, Billing, DataUse, Provider, Usage } from '../types.ts';
import { ProviderError } from '../types.ts';

export interface CodexConfig {
  id: string;
  label?: string;
  model?: string | null;
  command?: string;
  billing?: Billing;
  dataUse?: DataUse;
  workDir: string;
  timeoutMs?: number;
}

/** Read `codex exec --json` events: final message, token usage, errors. */
export function parseCodexEvents(stdout: string): { lastMessage?: string; usage: Usage; error?: string; model?: string } {
  const usage: Usage = {};
  let lastMessage: string | undefined;
  let error: string | undefined;
  let model: string | undefined;
  for (const ev of parseJsonLines(stdout)) {
    const type = str(ev.type);
    if (type === 'turn.completed') {
      const u = obj(ev.usage) ?? {};
      usage.inputTokens = (usage.inputTokens ?? 0) + (num(u.input_tokens) ?? 0);
      usage.outputTokens = (usage.outputTokens ?? 0) + (num(u.output_tokens) ?? 0);
    } else if (type === 'item.completed') {
      const item = obj(ev.item);
      if (item && (item.type === 'agent_message' || item.item_type === 'assistant_message')) {
        lastMessage = str(item.text) ?? lastMessage;
      }
    } else if (type === 'turn.failed') {
      error = str(obj(ev.error)?.message) ?? 'turn failed';
    } else if (type === 'error') {
      error = str(ev.message) ?? 'error';
    } else if (type === 'thread.started' || type === 'session.created') {
      model = str(ev.model) ?? model;
    }
  }
  return { lastMessage, usage, error, model };
}

/**
 * Codex through the official `codex exec`, signed in with the user's ChatGPT plan.
 * Runs in a read-only sandbox in an empty folder; the prompt arrives on stdin.
 */
export function createCodex(cfg: CodexConfig): Provider {
  const resolve = () => resolveExecutable('codex', { explicit: cfg.command });
  return {
    id: cfg.id,
    label: cfg.label ?? 'Codex (ChatGPT plan)',
    kind: 'agent-cli',
    billing: cfg.billing ?? 'subscription',
    dataUse: cfg.dataUse ?? 'standard',
    leavesDevice: true,
    model: cfg.model ?? 'default',

    async available() {
      const r = resolve();
      if (!r.path) return { ok: false, detail: ['Codex CLI not found.', ...r.notes].join(' ') };
      const s = await runProcess(r.path, { args: ['login', 'status'], timeoutMs: 20_000 }).catch((e: Error) => ({ code: -1, stdout: '', stderr: e.message }));
      const status = `${s.stdout}${s.stderr}`.trim().split(/\r?\n/)[0] ?? '';
      if (s.code !== 0) return { ok: false, detail: `found ${r.path} but not logged in: ${status.slice(0, 200)}` };
      return { ok: true, detail: `${status} (${r.path})` };
    },

    async ask(req: AskRequest): Promise<AskResult> {
      const r = resolve();
      if (!r.path) throw new ProviderError(cfg.id, 'Codex CLI not found', r.notes.join('; '));
      mkdirSync(cfg.workDir, { recursive: true });
      const outFile = join(cfg.workDir, `last-message-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`);
      const args = ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '--json', '-o', outFile, '-C', cfg.workDir];
      if (cfg.model) args.push('-m', cfg.model);
      // codex exec has no system-prompt flag, so instructions lead the prompt.
      let prompt = req.system ? `<instructions>\n${req.system}\n</instructions>\n\n${req.prompt}` : req.prompt;
      if (req.json) prompt += '\n\nReturn only a JSON object.';
      const res = await runProcess(r.path, { args, stdin: prompt, cwd: cfg.workDir, timeoutMs: req.timeoutMs ?? cfg.timeoutMs ?? 300_000, signal: req.signal });
      let fileText: string | undefined;
      try {
        fileText = readFileSync(outFile, 'utf8');
      } catch {
        fileText = undefined;
      } finally {
        rmSync(outFile, { force: true });
      }
      if (res.timedOut) throw new ProviderError(cfg.id, `timed out after ${res.ms} ms`);
      if (res.aborted) throw new ProviderError(cfg.id, 'cancelled');
      const ev = parseCodexEvents(res.stdout);
      const text = (fileText ?? ev.lastMessage ?? '').trim();
      if (ev.error && !text) throw new ProviderError(cfg.id, ev.error);
      if (res.code !== 0 && !text) throw new ProviderError(cfg.id, `exit code ${res.code}`, res.stderr.slice(0, 800));
      if (!text) throw new ProviderError(cfg.id, 'empty answer', res.stderr.slice(0, 800));
      return { providerId: cfg.id, model: cfg.model ?? ev.model ?? 'default', text, ms: res.ms, usage: ev.usage };
    },
  };
}
