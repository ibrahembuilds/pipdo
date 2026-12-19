import { mkdirSync } from 'node:fs';
import { num, obj, parseJsonLines, str } from '../json.ts';
import { resolveExecutable, runProcess } from '../process.ts';
import type { AskRequest, AskResult, Billing, DataUse, Provider, Usage } from '../types.ts';
import { ProviderError } from '../types.ts';

export interface OpenCodeConfig {
  id: string;
  label?: string;
  /** provider/model, e.g. "opencode/deepseek-v4.1-flash-free" or "openrouter/google/gemma-4-31b-it:free". */
  model: string;
  command?: string;
  billing?: Billing;
  dataUse?: DataUse;
  workDir: string;
  timeoutMs?: number;
}

/** Read `opencode run --format json` events: text parts, tokens and cost from step_finish, errors. */
export function parseOpenCodeEvents(stdout: string): { text: string; usage: Usage; error?: string } {
  const parts: string[] = [];
  const usage: Usage = {};
  let error: string | undefined;
  for (const ev of parseJsonLines(stdout)) {
    const type = str(ev.type);
    const part = obj(ev.part);
    if (type === 'text' && part) {
      const t = str(part.text);
      if (t) parts.push(t);
    } else if (type === 'step_finish' && part) {
      const tk = obj(part.tokens) ?? {};
      usage.inputTokens = (usage.inputTokens ?? 0) + (num(tk.input) ?? 0) + (num(obj(tk.cache)?.read) ?? 0);
      usage.outputTokens = (usage.outputTokens ?? 0) + (num(tk.output) ?? 0) + (num(tk.reasoning) ?? 0);
      usage.costUsd = (usage.costUsd ?? 0) + (num(part.cost) ?? 0);
    } else if (type === 'error') {
      const e = obj(ev.error);
      error = str(obj(e?.data)?.message) ?? str(e?.message) ?? str(e?.name) ?? 'error';
    }
  }
  return { text: parts.join('').trim(), usage, error };
}

/**
 * Any model OpenCode can reach (its free models, OpenRouter, xAI, ...), through `opencode run`.
 * Uses the read-only "plan" agent in an empty folder. A warm `opencode serve` comes later.
 */
export function createOpenCode(cfg: OpenCodeConfig): Provider {
  const resolve = () => resolveExecutable('opencode', { explicit: cfg.command });
  return {
    id: cfg.id,
    label: cfg.label ?? `OpenCode: ${cfg.model}`,
    kind: 'agent-cli',
    billing: cfg.billing ?? 'per-token',
    dataUse: cfg.dataUse ?? 'standard',
    leavesDevice: true,
    model: cfg.model,

    async available() {
      const r = resolve();
      if (!r.path) return { ok: false, detail: ['OpenCode not found.', ...r.notes].join(' ') };
      const v = await runProcess(r.path, { args: ['--version'], timeoutMs: 20_000 }).catch((e: Error) => ({ code: -1, stdout: '', stderr: e.message }));
      if (v.code !== 0) return { ok: false, detail: `found ${r.path} but it did not start` };
      return { ok: true, detail: `OpenCode ${v.stdout.trim()}, model ${cfg.model}` };
    },

    async ask(req: AskRequest): Promise<AskResult> {
      const r = resolve();
      if (!r.path) throw new ProviderError(cfg.id, 'OpenCode not found', r.notes.join('; '));
      mkdirSync(cfg.workDir, { recursive: true });
      const args = ['run', '-m', cfg.model, '--format', 'json', '--agent', 'plan', '--pure'];
      let prompt = req.system ? `<instructions>\n${req.system}\n</instructions>\n\n${req.prompt}` : req.prompt;
      if (req.json) prompt += '\n\nReturn only a JSON object.';
      const res = await runProcess(r.path, { args, stdin: prompt, cwd: cfg.workDir, timeoutMs: req.timeoutMs ?? cfg.timeoutMs ?? 300_000, signal: req.signal });
      if (res.timedOut) throw new ProviderError(cfg.id, `timed out after ${res.ms} ms`);
      if (res.aborted) throw new ProviderError(cfg.id, 'cancelled');
      const ev = parseOpenCodeEvents(res.stdout);
      if (!ev.text) throw new ProviderError(cfg.id, ev.error ?? `no answer (exit code ${res.code})`, res.stderr.slice(0, 800));
      return { providerId: cfg.id, model: cfg.model, text: ev.text, ms: res.ms, usage: ev.usage };
    },
  };
}
