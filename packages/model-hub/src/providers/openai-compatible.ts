import { num, obj, str } from '../json.ts';
import type { AskRequest, AskResult, Billing, DataUse, Provider } from '../types.ts';
import { ProviderError } from '../types.ts';

export interface OpenAICompatibleConfig {
  id: string;
  label?: string;
  /** e.g. https://openrouter.ai/api/v1, http://127.0.0.1:11434/v1 (Ollama), http://127.0.0.1:1234/v1 (LM Studio). */
  baseUrl: string;
  model: string;
  /** Name of the environment variable holding the key. Local servers need none. */
  apiKeyEnv?: string;
  /** Key saved in the app, used when the environment variable is not set. */
  secret?: () => string | undefined;
  billing?: Billing;
  dataUse?: DataUse;
  /** True for servers on this laptop. Nothing leaves the device. */
  local?: boolean;
  timeoutMs?: number;
  /** Injected in tests. */
  fetchImpl?: typeof fetch;
}

/**
 * One adapter for every OpenAI-compatible chat API: OpenRouter, Gemini (Google's compatible endpoint),
 * Ollama, LM Studio, OpenAI, Anthropic's compatibility endpoint.
 */
export function createOpenAICompatible(cfg: OpenAICompatibleConfig): Provider {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const doFetch = cfg.fetchImpl ?? fetch;
  const key = () => (cfg.apiKeyEnv ? process.env[cfg.apiKeyEnv] || cfg.secret?.() : undefined);
  const isLocal = cfg.local === true;
  const headers = (): Record<string, string> => {
    const h: Record<string, string> = { 'content-type': 'application/json' };
    const k = key();
    if (k) h.authorization = `Bearer ${k}`;
    return h;
  };

  return {
    id: cfg.id,
    label: cfg.label ?? `${cfg.model} @ ${base}`,
    kind: 'chat-api',
    billing: cfg.billing ?? (isLocal ? 'local' : 'per-token'),
    dataUse: cfg.dataUse ?? (isLocal ? 'on-device' : 'standard'),
    leavesDevice: !isLocal,
    model: cfg.model,

    async available() {
      if (cfg.apiKeyEnv && !key()) return { ok: false, detail: `add your key in Connections, or set the ${cfg.apiKeyEnv} environment variable` };
      if (!isLocal) return { ok: true, detail: `key from ${cfg.apiKeyEnv && process.env[cfg.apiKeyEnv] ? cfg.apiKeyEnv : 'Connections (encrypted)'}; ${base}` };
      try {
        const r = await doFetch(`${base}/models`, { headers: headers(), signal: AbortSignal.timeout(2_000) });
        return r.ok ? { ok: true, detail: `local server answering at ${base}` } : { ok: false, detail: `local server at ${base} returned ${r.status}` };
      } catch {
        return { ok: false, detail: `no local server at ${base} (is it running?)` };
      }
    },

    async ask(req: AskRequest): Promise<AskResult> {
      if (cfg.apiKeyEnv && !key()) throw new ProviderError(cfg.id, `missing ${cfg.apiKeyEnv}`);
      const messages: { role: string; content: string }[] = [];
      if (req.system) messages.push({ role: 'system', content: req.system });
      messages.push({ role: 'user', content: req.prompt });
      const body: Record<string, unknown> = { model: cfg.model, messages, stream: false };
      if (req.json) body.response_format = { type: 'json_object' };
      const signals = [AbortSignal.timeout(req.timeoutMs ?? cfg.timeoutMs ?? 180_000)];
      if (req.signal) signals.push(req.signal);
      const started = Date.now();
      let res: Response;
      try {
        res = await doFetch(`${base}/chat/completions`, { method: 'POST', headers: headers(), body: JSON.stringify(body), signal: AbortSignal.any(signals) });
      } catch (e) {
        throw new ProviderError(cfg.id, `request failed: ${(e as Error).message}`);
      }
      const raw = await res.text();
      if (!res.ok) throw new ProviderError(cfg.id, `HTTP ${res.status}`, raw.slice(0, 800));
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        throw new ProviderError(cfg.id, 'response was not JSON', raw.slice(0, 500));
      }
      const choices = Array.isArray(data.choices) ? data.choices : [];
      const message = obj(obj(choices[0])?.message);
      const text = (str(message?.content) ?? '').trim();
      if (!text) throw new ProviderError(cfg.id, 'empty answer', raw.slice(0, 500));
      const u = obj(data.usage) ?? {};
      return {
        providerId: cfg.id,
        model: str(data.model) ?? cfg.model,
        text,
        ms: Date.now() - started,
        usage: { inputTokens: num(u.prompt_tokens), outputTokens: num(u.completion_tokens), costUsd: num(u.cost) },
      };
    },
  };
}
