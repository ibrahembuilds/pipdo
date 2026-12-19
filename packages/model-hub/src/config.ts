import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { applyConnections, readConnections } from './connections.ts';
import { UsageLedger, withLedger } from './ledger.ts';
import type { Policy } from './policy.ts';
import { createClaudeCode } from './providers/claude-code.ts';
import { createCodex } from './providers/codex.ts';
import { createOpenAICompatible } from './providers/openai-compatible.ts';
import { createOpenCode } from './providers/opencode.ts';
import { readSecret } from './secrets.ts';
import type { Billing, DataUse, Provider } from './types.ts';

export interface ProviderConfig {
  id: string;
  type: 'claude-code' | 'codex' | 'opencode' | 'openai-compatible';
  label?: string;
  model?: string | null;
  /** Model the screen agent uses with this service; falls back to model. */
  agentModel?: string | null;
  /** Effort the screen agent asks for (low, medium, high, ...); null is the service's default. */
  agentEffort?: string | null;
  enabled?: boolean;
  billing?: Billing;
  dataUse?: DataUse;
  command?: string;
  baseUrl?: string;
  apiKeyEnv?: string;
  local?: boolean;
  timeoutMs?: number;
}

export interface HubConfig {
  /** Where the ledger and seat folders live. Relative paths are from the repo root. */
  dataDir: string;
  policy: Policy;
  council: { seats: string[]; chairman: string; timeoutMs?: number };
  providers: ProviderConfig[];
}

function isWorkspaceRoot(dir: string): boolean {
  const pkg = join(dir, 'package.json');
  if (!existsSync(pkg)) return false;
  try {
    return Array.isArray((JSON.parse(readFileSync(pkg, 'utf8')) as { workspaces?: unknown }).workspaces);
  } catch {
    return false;
  }
}

/** Walk up from this file to the npm workspace root (the package.json with "workspaces"). */
export function repoRoot(start: string = import.meta.dirname): string {
  let dir = start;
  for (;;) {
    if (isWorkspaceRoot(dir)) return dir;
    const up = dirname(dir);
    if (up === dir) return process.cwd();
    dir = up;
  }
}

/**
 * Load config/models.json, or config/models.example.json when the user has not made their own yet,
 * with the choices made in the app's Connections screen (.data/connections.json) laid on top.
 */
export function loadConfig(path?: string): { config: HubConfig; path: string } {
  const root = repoRoot();
  const candidates = path ? [resolve(path)] : [join(root, 'config', 'models.json'), join(root, 'config', 'models.example.json')];
  for (const c of candidates) {
    if (existsSync(c)) {
      const raw = JSON.parse(readFileSync(c, 'utf8')) as HubConfig;
      return { config: applyConnections(raw, readConnections(resolveDataDir(raw))), path: c };
    }
  }
  throw new Error(`No config found. Tried: ${candidates.join(', ')}`);
}

export function resolveDataDir(config: HubConfig): string {
  return isAbsolute(config.dataDir) ? config.dataDir : join(repoRoot(), config.dataDir);
}

export function buildProvider(pc: ProviderConfig, dataDir: string): Provider {
  const workDir = join(dataDir, 'seats', pc.id);
  const common = { id: pc.id, label: pc.label, billing: pc.billing, dataUse: pc.dataUse, timeoutMs: pc.timeoutMs };
  switch (pc.type) {
    case 'claude-code':
      return createClaudeCode({ ...common, model: pc.model, command: pc.command, workDir });
    case 'codex':
      return createCodex({ ...common, model: pc.model, command: pc.command, workDir });
    case 'opencode':
      if (!pc.model) throw new Error(`provider ${pc.id}: opencode needs a model like "opencode/<name>"`);
      return createOpenCode({ ...common, model: pc.model, command: pc.command, workDir });
    case 'openai-compatible':
      if (!pc.baseUrl || !pc.model) throw new Error(`provider ${pc.id}: needs baseUrl and model`);
      return createOpenAICompatible({
        ...common,
        baseUrl: pc.baseUrl,
        model: pc.model,
        apiKeyEnv: pc.apiKeyEnv,
        local: pc.local,
        // A key pasted in the app (encrypted with Windows DPAPI) when the environment variable is not set.
        secret: pc.apiKeyEnv ? () => readSecret(dataDir, pc.id) : undefined,
      });
    default:
      throw new Error(`provider ${(pc as ProviderConfig).id}: unknown type ${(pc as ProviderConfig).type}`);
  }
}

/** Build every enabled provider, each wrapped with the usage ledger and the subscription cap. */
export function buildHub(config: HubConfig): { providers: Map<string, Provider>; ledger: UsageLedger; dataDir: string } {
  const dataDir = resolveDataDir(config);
  const ledger = new UsageLedger(join(dataDir, 'usage.json'));
  const providers = new Map<string, Provider>();
  for (const pc of config.providers) {
    if (pc.enabled === false) continue;
    providers.set(pc.id, withLedger(buildProvider(pc, dataDir), ledger, config.policy.subscriptionDailyCap));
  }
  return { providers, ledger, dataDir };
}
